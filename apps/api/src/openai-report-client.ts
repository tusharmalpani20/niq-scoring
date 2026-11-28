import { REPORT_OUTPUT_BUDGETS, ReportModelError, type ModelCompletion, type ReportModelInput, type ReportStep, type ReportTextProvider } from "./openrouter-report-client";
import { reportModelForStep } from "./report-model-routing";

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

const tokenCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function requestError(status: number, error: unknown): ReportModelError {
  const { code } = asRecord(error);
  if (code === "insufficient_quota" || status === 402) return new ReportModelError("MODEL_PAYMENT_REQUIRED");
  if (status === 429) return new ReportModelError("MODEL_RATE_LIMITED");
  if (status >= 500) return new ReportModelError("MODEL_UNAVAILABLE");
  if (code === "context_length_exceeded") return new ReportModelError("MODEL_CONTEXT_LIMIT");
  if (code === "content_policy_violation") return new ReportModelError("MODEL_CONTENT_FILTER");
  if (status === 200) return new ReportModelError("MODEL_UNAVAILABLE");
  return new ReportModelError(`MODEL_HTTP_${status}`);
}

function readCompletion(output: unknown): unknown {
  if (!Array.isArray(output)) throw new ReportModelError("MODEL_INVALID_RESPONSE");
  const text: string[] = [];
  for (const item of output) {
    const { type, role, content } = asRecord(item);
    if (type === "reasoning") continue;
    if (type !== "message" || role !== "assistant" || !Array.isArray(content)) {
      throw new ReportModelError("MODEL_INVALID_RESPONSE");
    }
    for (const part of content) {
      const piece = asRecord(part);
      if (piece.type === "refusal") throw new ReportModelError("MODEL_REFUSAL");
      if (piece.type !== "output_text" || typeof piece.text !== "string") {
        throw new ReportModelError("MODEL_INVALID_RESPONSE");
      }
      text.push(piece.text);
    }
  }
  if (!text.length) throw new ReportModelError("MODEL_INVALID_RESPONSE");
  try {
    return JSON.parse(text.join(""));
  } catch {
    throw new ReportModelError("MODEL_INVALID_JSON");
  }
}

export class OpenAIReportClient implements ReportTextProvider {
  readonly provider = "OpenAI";

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly workerModel: string,
    private readonly request: (url: string, options: RequestInit) => Promise<Response> = fetch,
  ) {}

  modelForStep(step: ReportStep): string {
    return reportModelForStep(step, this.model, this.workerModel);
  }

  async complete(input: ReportModelInput): Promise<ModelCompletion> {
    const model = this.modelForStep(input.step);
    const { initial, maximum } = REPORT_OUTPUT_BUDGETS[input.step];
    let maxTokens = initial;
    for (let attempt = 1; ; attempt++) {
      // The coordinator checks that the worker still owns the job before every request.
      await input.beforeAttempt?.();
      if (input.signal?.aborted) throw new ReportModelError("MODEL_ABORTED");
      const started = performance.now();
      const timeout = AbortSignal.timeout(120_000);
      const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
      const usage: ModelCompletion["usage"] = {
        model, provider: this.provider, generationId: null, promptTokens: null, cachedInputTokens: null,
        completionTokens: null, reasoningTokens: null, reasoningEffort: "medium", costUsd: null, latencyMs: 0,
      };
      let finishReason: string | null = null;
      let content: unknown;
      let failure: ReportModelError | undefined;
      try {
        const response = await this.request(OPENAI_RESPONSES_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
          signal,
          redirect: "error",
          body: JSON.stringify({
            model,
            instructions: input.system,
            input: [{ role: "user", content: input.user }],
            store: false,
            tools: [],
            tool_choice: "none",
            reasoning: { effort: "medium" },
            max_output_tokens: maxTokens,
            text: { format: { type: "json_schema", name: `niq_report_${input.step}`, strict: true, schema: input.schema } },
          }),
        });
        const body = asRecord(await response.json().catch((error: unknown) => {
          if (error instanceof SyntaxError) return null;
          throw error;
        }));
        const tokens = asRecord(body.usage);
        usage.promptTokens = tokenCount(tokens.input_tokens);
        usage.cachedInputTokens = tokenCount(asRecord(tokens.input_tokens_details).cached_tokens);
        usage.completionTokens = tokenCount(tokens.output_tokens);
        usage.reasoningTokens = tokenCount(asRecord(tokens.output_tokens_details).reasoning_tokens);
        if (typeof body.model === "string" && /^[a-zA-Z0-9._-]+$/.test(body.model)) usage.model = body.model;
        if (typeof body.id === "string" && /^resp_[a-zA-Z0-9_-]+$/.test(body.id)) usage.generationId = body.id;
        if (!response.ok || body.error) throw requestError(response.status, body.error);
        if (body.status === "incomplete") {
          const { reason } = asRecord(body.incomplete_details);
          if (reason === "max_output_tokens") {
            finishReason = "length";
            throw new ReportModelError("MODEL_OUTPUT_LIMIT");
          }
          if (reason === "content_filter") {
            finishReason = "content_filter";
            throw new ReportModelError("MODEL_CONTENT_FILTER");
          }
        }
        if (body.status === "failed" || body.status === "cancelled") throw new ReportModelError("MODEL_UNAVAILABLE");
        if (body.status !== "completed") throw new ReportModelError("MODEL_INVALID_RESPONSE");
        finishReason = "stop";
        content = readCompletion(body.output);
      } catch (error) {
        const code = error instanceof ReportModelError ? error.code : input.signal?.aborted ? "MODEL_ABORTED"
          : timeout.aborted ? "MODEL_TIMEOUT" : "MODEL_UNAVAILABLE";
        failure = new ReportModelError(code, usage);
      }
      usage.latencyMs = Math.round(performance.now() - started);
      await input.onAttempt?.({ attempt, maxTokens, finishReason, errorCode: failure?.code ?? null, usage });
      if (!failure) return { content, usage };
      // Only retry confirmed truncation. A timed-out request may still have completed.
      if (failure.code !== "MODEL_OUTPUT_LIMIT" || maxTokens >= maximum) throw failure;
      maxTokens = Math.min(maxTokens * 2, maximum);
    }
  }
}
