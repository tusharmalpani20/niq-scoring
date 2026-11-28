import { expect, test } from "bun:test";
import { OpenAIReportClient } from "./openai-report-client";
import type { ProviderAttempt, ReportModelInput } from "./openrouter-report-client";

const input = {
  step: "manager",
  system: "Use only supplied evidence",
  user: "Synthetic test input",
  schema: {
    type: "object", properties: { result: { type: "string" } }, required: ["result"], additionalProperties: false,
  },
} satisfies ReportModelInput;

const assistantMessage = (part: object) => ({ type: "message", role: "assistant", content: [part] });
const reply = {
  id: "resp_test",
  status: "completed",
  model: "test-model",
  output: [{ type: "reasoning", summary: [] }, assistantMessage({ type: "output_text", text: '{"result":"ok"}' })],
  usage: { input_tokens: 42, input_tokens_details: { cached_tokens: 0 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 10 } },
};

test("sends the unchanged structured schema directly to OpenAI with server credentials and tracks usage", async () => {
  const client = new OpenAIReportClient("test-key", "manager-model", "worker-model", async (url, options) => {
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(options.method).toBe("POST");
    expect(new Headers(options.headers).get("Authorization")).toBe("Bearer test-key");
    expect(JSON.parse(String(options.body))).toEqual({
      model: "manager-model", instructions: input.system, input: [{ role: "user", content: input.user }],
      max_output_tokens: 8000, store: false, tools: [], tool_choice: "none", reasoning: { effort: "medium" },
      text: { format: { type: "json_schema", name: "niq_report_manager", strict: true, schema: input.schema } },
    });
    return Response.json(reply);
  });
  expect(await client.complete(input)).toMatchObject({
    content: { result: "ok" },
    usage: { model: "test-model", provider: "OpenAI", generationId: "resp_test", promptTokens: 42, cachedInputTokens: 0,
      completionTokens: 20, reasoningTokens: 10, costUsd: null },
  });
});

test("retries confirmed truncation up to the worker budget and reports every attempt", async () => {
  const events: string[] = [];
  const attempts: ProviderAttempt[] = [];
  const client = new OpenAIReportClient("test-key", "manager-model", "worker-model", async (_url, options) => {
    const body = JSON.parse(String(options.body));
    expect(body.model).toBe("worker-model");
    events.push(`request-${body.max_output_tokens}`);
    return Response.json({ ...reply, status: "incomplete", incomplete_details: { reason: "max_output_tokens" } });
  });
  await expect(client.complete({
    ...input,
    step: "reviewer",
    beforeAttempt: async () => { events.push("before"); },
    onAttempt: async attempt => { events.push("recorded"); attempts.push(attempt); },
  })).rejects.toMatchObject({ code: "MODEL_OUTPUT_LIMIT", usage: { completionTokens: 20 } });
  expect(events).toEqual([6000, 12000, 24000].flatMap(budget => ["before", `request-${budget}`, "recorded"]));
  expect(attempts.map(attempt => [attempt.attempt, attempt.finishReason, attempt.errorCode])).toEqual(
    [1, 2, 3].map(attempt => [attempt, "length", "MODEL_OUTPUT_LIMIT"]),
  );
});

test.each([
  ["MODEL_HTTP_401", () => new Response("untrusted error text", { status: 401 })],
  ["MODEL_RATE_LIMITED", () => Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 })],
  ["MODEL_PAYMENT_REQUIRED", () => Response.json({ error: { code: "insufficient_quota" } }, { status: 429 })],
  ["MODEL_CONTENT_FILTER", () => Response.json({ ...reply, status: "incomplete", incomplete_details: { reason: "content_filter" } })],
  ["MODEL_REFUSAL", () => Response.json({ ...reply, output: [assistantMessage({ type: "refusal", refusal: "untrusted refusal" })] })],
  ["MODEL_INVALID_RESPONSE", () => Response.json({ ...reply, output: [{ type: "function_call" }] })],
  ["MODEL_INVALID_JSON", () => Response.json({ ...reply, output: [assistantMessage({ type: "output_text", text: "invalid" })] })],
])("normalizes %s and makes only one request", async (code, makeResponse) => {
  let requests = 0;
  const client = new OpenAIReportClient("test-key", "manager-model", "worker-model", async () => {
    requests++;
    return makeResponse();
  });
  await expect(client.complete(input)).rejects.toMatchObject({ message: code, code });
  expect(requests).toBe(1);
});

test("does not retry when the attempt recorder rejects", async () => {
  let requests = 0;
  const client = new OpenAIReportClient("test-key", "manager-model", "worker-model", async () => {
    requests++;
    return Response.json({ ...reply, status: "incomplete", incomplete_details: { reason: "max_output_tokens" } });
  });
  await expect(client.complete({ ...input, onAttempt: async () => { throw new Error("Lease lost"); } })).rejects.toThrow("Lease lost");
  expect(requests).toBe(1);
});
