import { captureOperationalFailure } from "./monitoring";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { isFinalAssessmentDefinition, versionedRuleDefinitionSchema } from "@niq-scoring/contracts/versioned-definition";
import { initialReportAiConfig, REPORT_AI_MODEL, REPORT_AI_SCHEMA_VERSION } from "@niq-scoring/contracts/report-ai";
import { classifyScore } from "@niq-scoring/scoring-engine/versioned";
import { BindingError } from "./assessment-binding";
import { ruleChecksum } from "./rule-routes";
import type { DeploymentIdentity, ScoringStore } from "./store";
import type { ReportTraceStore } from "./report-trace-store";
import type { ReportGenerationStore } from "./report-generation-store";
import { MAX_REPORT_JOB_ATTEMPTS, type ReportContentJobStore } from "./report-content-job-store";
import { withReportProductImages } from "./report-product-images";
import { buildDeterministicReportFallback, ReportFallbackError } from "./report-fallback";
import { manageReportAgents } from "./report-manager";
import { buildApprovedReportEditorial } from "./report-approved-editorial";
import { writeApprovedReportNarrative } from "./report-approved-narrative";
import { approvedFoodCandidates, approvedFoodGuideContext, buildApprovedFoodGuide, finalizeFoodSuggestions, foodSuggestionSources } from "./report-approved-food";
import { relevantReportGlossary } from "./approved-report-sections";
import { createReportAgentWorkers, isTransientReportModelError, ReportAttemptLost, ReportTraceError } from "./report-agent-worker";
import { REPORT_AI_ACTIVE_MODEL, ReportModelError, type ReportTextProvider } from "./openrouter-report-client";
import { eligibleClinicianToxicityOptions, matchedReportPacket, reportContentRequestSchema, reportEvidence, reportPacketForModel, reportToxicityOptionsRequestSchema, validateReportFacts, validateReportSelection, type ReportContentRequest } from "./report-content";

export function installReportAiRoutes(app: Hono, options: {
  scoringStore: ScoringStore;
  runStore: ReportGenerationStore;
  traceStore: ReportTraceStore;
  jobStore: ReportContentJobStore;
  authenticate: (c: Context) => Promise<DeploymentIdentity | null>;
  provider?: ReportTextProvider;
  platformEnabled: boolean;
  developmentToolsEnabled: boolean;
}) {
  const { scoringStore, runStore, traceStore, jobStore, authenticate, provider, platformEnabled } = options;

  app.get("/admin/report-ai/models", c => c.json({ models: [{ id: REPORT_AI_MODEL, label: "GPT-6 Luna", provider: "OpenRouter" }] }));
  app.get("/admin/report-ai/runs", async c => {
    if (!options.developmentToolsEnabled) return c.json({ error: "NOT_FOUND" }, 404);
    const page = Number(c.req.query("page") ?? "1");
    const pageSize = Number(c.req.query("pageSize") ?? "20");
    const clientId = c.req.query("clientId");
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
      || clientId && !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(clientId)) return c.json({ error: "INVALID_REQUEST" }, 400);
    const result = await runStore.list({ page, pageSize, ...(clientId ? { clientId } : {}) });
    const overview = await scoringStore.overview();
    const clients = new Map(overview.clients.map(client => [client.id, client.name]));
    const deployments = new Map(overview.deployments.map(deployment => [deployment.id, deployment.name]));
    return c.json({ ...result, items: result.items.map(item => ({ ...item, clientName: clients.get(item.clientId) ?? "Unknown client", deploymentName: deployments.get(item.deploymentId) ?? "Unknown deployment" })) });
  });

  // This content-bearing endpoint inherits the admin session guard. Usage lists
  // and deployment endpoints must never include prompts or assessment-derived text.
  app.get("/admin/report-ai/runs/:runId/trace", async c => {
    c.header("Cache-Control", "no-store");
    if (!options.developmentToolsEnabled) return c.json({ error: "NOT_FOUND" }, 404);
    const runId = c.req.param("runId");
    if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(runId)) return c.json({ error: "INVALID_REQUEST" }, 400);
    const trace = await traceStore.read(runId);
    return trace ? c.json(trace) : c.json({ error: "REPORT_RUN_NOT_FOUND" }, 404);
  });

  app.post("/v1/assessments/report-toxicity-options", async c => {
    c.header("Cache-Control", "no-store");
    const identity = await authenticate(c);
    if (!identity) return c.json({ error: "UNAUTHORIZED" }, 401);
    const parsed = reportToxicityOptionsRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "INVALID_REQUEST", issues: parsed.error.issues }, 400);
    const input = parsed.data;
    try {
      const { binding, rule } = await scoringStore.bindAssessment({ identity, assessmentReference: input.assessmentReference, platformEnabled, create: false });
      const definition = versionedRuleDefinitionSchema.parse(rule.definition);
      if (!isFinalAssessmentDefinition(definition)) return c.json({ error: "VERSION_UNAVAILABLE" }, 409);
      const stored = await scoringStore.completedScoringResult({ identity, assessmentReference: binding.assessmentReference, resultReference: input.resultReference });
      if (!stored) return c.json({ error: "SCORING_RESULT_NOT_FOUND" }, 404);
      const result = z.object({ result: z.object({ resultReference: z.string(), assessmentReference: z.string(), bindingId: z.string(), ruleVersionId: z.string(), checksum: z.string(), score: z.number().nullable() }).passthrough() }).passthrough().safeParse(stored);
      if (!result.success || result.data.result.resultReference !== input.resultReference || result.data.result.assessmentReference !== binding.assessmentReference
        || result.data.result.bindingId !== binding.id || result.data.result.ruleVersionId !== rule.id || result.data.result.checksum !== binding.checksum) return c.json({ error: "INVALID_SCORING_RESULT" }, 409);
      if (result.data.result.score === null) return c.json({ error: "SCORE_UNAVAILABLE" }, 409);
      if (!validateReportSelection(definition, input.treatmentTypeIds, input.drugClassIds)) return c.json({ error: "INVALID_REPORT_FACTS" }, 400);
      return c.json({ assessmentReference: binding.assessmentReference, resultReference: input.resultReference,
        ruleVersionId: rule.id, checksum: binding.checksum,
        options: eligibleClinicianToxicityOptions(definition, input.treatmentTypeIds, input.drugClassIds) });
    } catch (cause) {
      if (cause instanceof BindingError) return c.json({ error: cause.code }, cause.code === "ASSESSMENT_NOT_FOUND" ? 404 : 409);
      throw cause;
    }
  });

  const generateReport = async (c: Context, identity: DeploymentIdentity, input: ReportContentRequest, allowFallback = true,
    jobLease?: { id: string; attemptId: string; attempts: number; signal?: AbortSignal }, forceFallback = false): Promise<Response> => {
    if (!provider && !allowFallback) return c.json({ error: "REPORT_AI_NOT_CONFIGURED" }, 503);
    try {
      const { binding, rule } = await scoringStore.bindAssessment({ identity, assessmentReference: input.assessmentReference, platformEnabled, create: false });
      const definition = versionedRuleDefinitionSchema.parse(rule.definition);
      if (!isFinalAssessmentDefinition(definition)) return c.json({ error: "VERSION_UNAVAILABLE" }, 409);
      const aiConfig = definition.reportAi ?? initialReportAiConfig();
      if (!aiConfig.enabled) return c.json({ error: "REPORT_AI_DISABLED" }, 409);
      if (aiConfig.model !== REPORT_AI_MODEL) return c.json({ error: "REPORT_MODEL_UNAVAILABLE" }, 409);
      const stored = await scoringStore.completedScoringResult({ identity, assessmentReference: binding.assessmentReference, resultReference: input.resultReference });
      if (!stored) return c.json({ error: "SCORING_RESULT_NOT_FOUND" }, 404);
      const result = z.object({ result: z.object({ resultReference: z.string(), assessmentReference: z.string(), bindingId: z.string(), ruleVersionId: z.string(), checksum: z.string(), score: z.number().nullable() }).passthrough() }).passthrough().safeParse(stored);
      if (!result.success || result.data.result.resultReference !== input.resultReference || result.data.result.assessmentReference !== binding.assessmentReference
        || result.data.result.bindingId !== binding.id || result.data.result.ruleVersionId !== rule.id || result.data.result.checksum !== binding.checksum) return c.json({ error: "INVALID_SCORING_RESULT" }, 409);
      if (result.data.result.score !== input.facts.reviewedScore) return c.json({ error: "REVIEWED_SCORE_MISMATCH" }, 409);
      if (!validateReportFacts(definition, input.facts)) return c.json({ error: "INVALID_REPORT_FACTS" }, 400);
      const classification = classifyScore(definition, input.facts.reviewedScore);
      if (!classification) return c.json({ error: "UNMATCHED_CLASSIFICATION" }, 422);
      if (input.facts.reviewedRiskCategoryId && classification.id !== input.facts.reviewedRiskCategoryId) return c.json({ error: "RISK_CATEGORY_MISMATCH" }, 409);
      const productCatalog = await scoringStore.products.list();
      const approvedPresentation = input.reportFormat === "approved_niq";
      const guidance = matchedReportPacket(definition, input.facts, classification.id, input.facts.assessmentDate, productCatalog, input.reportFormat);
      const evidence = reportEvidence(definition, input.facts, { id: classification.id, label: classification.label }, guidance);
      const foodContext = approvedPresentation ? approvedFoodGuideContext(input.facts, evidence) : undefined;
      const foodCandidates = foodContext ? approvedFoodCandidates(foodContext) : [];
      const foodSelectionTrace = (reviewed?: string[]) => foodContext
        ? { foodGuideOrigin: reviewed?.length ? "agent_reviewed" : reviewed ? "agent_withheld" : foodCandidates.length ? "rules_fallback" : "withheld",
          ...(reviewed ? { reviewedFoodCount: reviewed.length } : {}) }
        : {};
      if (evidence.length > 500 || JSON.stringify(evidence).length > 80_000) return c.json({ error: "REPORT_CONTEXT_TOO_LARGE" }, 422);
      const baselineVersion = definition.reportAi ? `rule-${rule.id}-r${rule.revision}-schema4-prompt102-manager5` : "baseline-v102-manager5";
      const approvedPromptFamily = `${baselineVersion}-approved-niq-`;
      const promptVersion = approvedPresentation ? `${approvedPromptFamily}33` : baselineVersion;
      const fingerprintFor = (version: string) => ruleChecksum({ endpoint: "report-content", assessmentReference: binding.assessmentReference, resultReference: input.resultReference,
        checksum: binding.checksum, promptVersion: version, facts: input.facts });
      const fingerprint = fingerprintFor(promptVersion);
      const reservation = await runStore.reserve({ clientId: identity.clientId, deploymentId: identity.deploymentId, assessmentReference: binding.assessmentReference,
        resultReference: input.resultReference, ruleVersionId: rule.id, checksum: binding.checksum, idempotencyKey: input.idempotencyKey,
        fingerprint, model: provider?.model ?? REPORT_AI_ACTIVE_MODEL, promptVersion, schemaVersion: REPORT_AI_SCHEMA_VERSION },
        // A persisted approved job can outlive a prompt revision. Recompute
        // the earlier fingerprint from the exact same pinned source facts.
        approvedPresentation && jobLease ? prior => prior.schemaVersion === REPORT_AI_SCHEMA_VERSION
          && prior.promptVersion.startsWith(approvedPromptFamily) && prior.fingerprint === fingerprintFor(prior.promptVersion)
          : undefined);
      if (reservation.status === "CONFLICT") return c.json({ error: "IDEMPOTENCY_CONFLICT" }, 409);
      if (reservation.status === "IN_PROGRESS") return c.json({ error: "REQUEST_IN_PROGRESS" }, 409);
      if (reservation.status === "DUPLICATE") return c.json(reservation.run.response as never);
      if (reservation.status !== "NEW") return c.json({ error: "REQUEST_IN_PROGRESS" }, 409);
      const runId = reservation.run.id;
      const attemptId = reservation.run.attemptId;
      const lostAttempt = async () => {
        if (jobLease?.signal?.aborted) await runStore.finish(runId, attemptId, "FAILED", null, "REPORT_WORKER_INTERRUPTED");
        return c.json({ error: "REQUEST_IN_PROGRESS" }, 409);
      };
      let assertLease = () => {};
      const recordTrace = async (stage: string, payload: unknown) => {
        if (jobLease?.signal?.aborted) throw new ReportAttemptLost();
        let saved: boolean;
        try { saved = await traceStore.appendEvent(runId, attemptId, { stage, payload }); }
        catch { throw new ReportTraceError(); }
        if (!saved) throw new ReportAttemptLost();
      };
      const fallbackResponse = async (reason: { code: string; issues?: string[] }) => {
        await recordTrace("fallback_selected", reason);
        const fallback = buildDeterministicReportFallback({ facts: input.facts,
          classification: { id: classification.id, label: classification.label }, guidance, evidence });
        assertLease();
        if (jobLease && !await jobStore.renew(jobLease.id, jobLease.attemptId)) throw new ReportAttemptLost();
        const response = { runId, status: "READY" as const, assessmentReference: binding.assessmentReference,
          resultReference: input.resultReference, ruleVersionId: rule.id, checksum: binding.checksum,
          classification: { id: classification.id, label: classification.label }, model: "rule-fallback",
          promptVersion, schemaVersion: REPORT_AI_SCHEMA_VERSION, generationMode: "RULE_FALLBACK" as const,
          guidance: withReportProductImages(fallback.guidance, productCatalog), narrative: fallback.narrative,
          ...(approvedPresentation ? { editorial: buildApprovedReportEditorial({ classification, evidence, narrative: fallback.narrative,
            drugClassRows: fallback.guidance.approvedSections?.drugClassRows ?? [],
            ...(foodContext ? { foodGuide: finalizeFoodSuggestions(buildApprovedFoodGuide(foodContext)) } : {}) }) } : {}),
          issues: [], omittedNarrativeFields: [] };
        await recordTrace("run_complete", { status: "READY", generationMode: "RULE_FALLBACK", ...foodSelectionTrace() });
        if (!await runStore.finish(runId, attemptId, "READY", response)) throw new ReportAttemptLost();
        return c.json(response);
      };
      try { await recordTrace("run_started", { promptVersion, schemaVersion: REPORT_AI_SCHEMA_VERSION, checksum: binding.checksum }); }
      catch (error) {
        if (error instanceof ReportAttemptLost) return await lostAttempt();
        captureOperationalFailure("trace_storage", error);
        await runStore.finish(runId, attemptId, "FAILED", null, "REPORT_TRACE_UNAVAILABLE");
        return c.json({ error: "REPORT_TRACE_UNAVAILABLE", runId }, 503);
      }
      if (allowFallback && (!provider || forceFallback)) {
        try { return await fallbackResponse({ code: forceFallback ? "REVIEW_RECOVERY" : "PROVIDER_NOT_CONFIGURED" }); }
        catch (error) {
          if (error instanceof ReportAttemptLost) return await lostAttempt();
          const code = error instanceof ReportFallbackError || error instanceof ReportTraceError ? error.code : "REPORT_GENERATION_FAILED";
          captureOperationalFailure("report_generation", error);
          await runStore.finish(runId, attemptId, "FAILED", null, code);
          return c.json({ error: code, runId }, 422);
        }
      }
      const { invoke, assertActive, stop } = createReportAgentWorkers({ provider: provider!, runStore, traceStore, runId, attemptId,
        ...(jobLease ? { jobLease: { store: jobStore, id: jobLease.id, attemptId: jobLease.attemptId },
          ...(jobLease.signal ? { signal: jobLease.signal } : {}), resumeCompletedCalls: approvedPresentation } : {}) });
      assertLease = assertActive;
      try {
        // Keep calendar dates in local scoring and fallback, outside all model prompts.
        const modelGuidance = reportPacketForModel(guidance);
        const modelEvidence = reportEvidence(definition, input.facts, classification, modelGuidance, { forModel: true });
        if (approvedPresentation) {
          const baseline = buildDeterministicReportFallback({ facts: input.facts, classification, guidance: modelGuidance, evidence: modelEvidence });
          const foodSuggestions = foodContext ? foodSuggestionSources(buildApprovedFoodGuide(foodContext), foodCandidates) : [];
          const written = await writeApprovedReportNarrative({ invoke, evidence: modelEvidence,
            glossary: relevantReportGlossary(definition, modelEvidence.map(row => row.text)),
            baseline: baseline.narrative, drugClassRows: baseline.guidance.approvedSections?.drugClassRows ?? [],
            foodCandidates, foodSuggestions, writerPrompt: aiConfig.writerPrompt, reviewerPrompt: aiConfig.reviewerPrompt });
          if (!written) return await fallbackResponse({ code: "EDITORIAL_REVIEW_EXHAUSTED" });
          const { patientPlan, clinicianManagement, foodApprovedIds, foodSuggestionEdits, ...editorialNarrative } = written;
          const foodGuide = foodContext
            ? finalizeFoodSuggestions(buildApprovedFoodGuide(foodContext, foodApprovedIds), foodSuggestions, foodSuggestionEdits)
            : undefined;
          const editorial = buildApprovedReportEditorial({ classification, evidence, narrative: editorialNarrative,
            drugClassRows: baseline.guidance.approvedSections?.drugClassRows ?? [], ...(patientPlan ? { patientPlan } : {}),
            ...(clinicianManagement ? { clinicianManagement } : {}),
            ...(foodGuide ? { foodGuide } : {}) });
          const response = { runId, status: "READY" as const, assessmentReference: binding.assessmentReference,
            resultReference: input.resultReference, ruleVersionId: rule.id, checksum: binding.checksum,
            classification: { id: classification.id, label: classification.label }, model: provider?.model ?? REPORT_AI_ACTIVE_MODEL,
            promptVersion, schemaVersion: REPORT_AI_SCHEMA_VERSION, generationMode: "AGENT" as const,
            guidance: withReportProductImages({ ...baseline.guidance, carePlan: guidance.carePlan }, productCatalog), narrative: editorialNarrative, editorial,
            issues: [], omittedNarrativeFields: [] };
          assertActive();
          if (jobLease && !await jobStore.renew(jobLease.id, jobLease.attemptId)) throw new ReportAttemptLost();
          await recordTrace("run_complete", { status: "READY", generationMode: "AGENT", ...foodSelectionTrace(foodApprovedIds),
            ...(foodSuggestions.length ? { reviewedFoodSuggestionCount: foodSuggestionEdits?.length ?? 0 } : {}) });
          if (!await runStore.finish(runId, attemptId, "READY", response)) throw new ReportAttemptLost();
          return c.json(response);
        }
        const { status, narrative: approvedNarrative, issues, omittedNarrativeFields, interventionSummaries, sectionOrigins, targetResolutions } = await manageReportAgents({
          aiConfig, evidence: modelEvidence, guidance: modelGuidance, classification: { id: classification.id, label: classification.label }, invoke,
          sectionFallback: () => buildDeterministicReportFallback({ facts: input.facts,
            classification: { id: classification.id, label: classification.label }, guidance: modelGuidance, evidence: modelEvidence }).narrative,
        });
        const response = { runId, status, assessmentReference: binding.assessmentReference, resultReference: input.resultReference,
          ruleVersionId: rule.id, checksum: binding.checksum, classification: { id: classification.id, label: classification.label },
          model: provider?.model ?? REPORT_AI_ACTIVE_MODEL, promptVersion, schemaVersion: REPORT_AI_SCHEMA_VERSION,
          generationMode: Object.values(sectionOrigins).includes("rule_fallback") ? "SECTION_FALLBACK" as const : "AGENT" as const, sectionOrigins, targetResolutions,
          guidance: { ...withReportProductImages(guidance, productCatalog), possibleToxicities: guidance.possibleToxicities.map(row => ({ ...row, summary: status === "READY" ? interventionSummaries.find(item => item.evidenceId === `possible:toxicity:${row.id}`)?.text ?? "" : "" })) }, narrative: approvedNarrative, issues,
          omittedNarrativeFields };
        assertActive();
        if (targetResolutions.length) await recordTrace("source_conflicts_resolved", { targetResolutions });
        if (Object.values(sectionOrigins).includes("rule_fallback")) await recordTrace("section_recovery", { sectionOrigins, status, issues });
        await recordTrace("agent_review_complete", { status, issues, omittedNarrativeFields, sectionOrigins, targetResolutions });
        // The bounded model reviews may disagree even after scoped repairs.
        // Keep their exact concerns privately, then issue a fresh presentation
        // of the pinned sources rather than publishing the rejected AI draft.
        // The deterministic builder retains matched rules and their qualifications;
        // missing source evidence and invalid output remain errors.
        if (status === "REVIEW_REQUIRED" && allowFallback)
          return await fallbackResponse({ code: "BOUNDED_REVIEW_EXHAUSTED", issues });
        await recordTrace("run_complete", { status, generationMode: response.generationMode });
        if (!await runStore.finish(runId, attemptId, status, response)) return c.json({ error: "REQUEST_IN_PROGRESS" }, 409);
        return c.json(response);
      } catch (error) {
        if (error instanceof ReportAttemptLost || jobLease?.signal?.aborted) return await lostAttempt();
        // The rule fallback does not depend on a model-generated checklist.
        // Model planning failures use the same source checks as later failures.
        const retryProvider = approvedPresentation && jobLease && jobLease.attempts < MAX_REPORT_JOB_ATTEMPTS
          && isTransientReportModelError(error);
        if (allowFallback && !retryProvider && !(error instanceof ReportFallbackError) && !(error instanceof ReportTraceError)) {
          const code = error instanceof ReportModelError ? error.code : "REPORT_GENERATION_FAILED";
          try { return await fallbackResponse({ code }); }
          catch (fallbackError) { error = fallbackError; }
        }
        const code = error instanceof ReportFallbackError || error instanceof ReportTraceError || error instanceof ReportModelError ? error.code : "REPORT_GENERATION_FAILED";
        if (!(error instanceof ReportTraceError)) {
          try { await recordTrace("run_failed", { code }); }
          catch (traceError) {
            if (traceError instanceof ReportAttemptLost) return await lostAttempt();
          }
        }
        captureOperationalFailure("report_generation", error);
        if (!await runStore.finish(runId, attemptId, "FAILED", null, code)) return c.json({ error: "REQUEST_IN_PROGRESS" }, 409);
        return c.json({ error: code, runId },
          error instanceof ReportFallbackError ? 422 : error instanceof ReportModelError && error.code === "MODEL_PAYMENT_REQUIRED" ? 402 : 503);
      } finally { stop(); }
    } catch (cause) {
      if (cause instanceof BindingError) return c.json({ error: cause.code }, cause.code === "ASSESSMENT_NOT_FOUND" ? 404 : 409);
      throw cause;
    }
  };

  app.post("/v1/assessments/report-content", async c => {
    c.header("Cache-Control", "no-store");
    const identity = await authenticate(c);
    if (!identity) return c.json({ error: "UNAUTHORIZED" }, 401);
    const parsed = reportContentRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "INVALID_REQUEST", issues: parsed.error.issues }, 400);
    return generateReport(c, identity, parsed.data);
  });

  app.post("/v1/assessments/report-content/jobs", async c => {
    c.header("Cache-Control", "no-store");
    const identity = await authenticate(c);
    if (!identity) return c.json({ error: "UNAUTHORIZED" }, 401);
    const parsed = reportContentRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "INVALID_REQUEST", issues: parsed.error.issues }, 400);
    const fingerprint = ruleChecksum({ endpoint: "report-content-job", input: parsed.data });
    const submission = await jobStore.submit(identity, parsed.data, fingerprint);
    if (submission.status === "CONFLICT") return c.json({ error: "IDEMPOTENCY_CONFLICT" }, 409);
    return c.json({ runId: submission.job.id, status: submission.job.status }, 202);
  });

  app.get("/v1/assessments/report-content/jobs/:runId", async c => {
    c.header("Cache-Control", "no-store");
    const identity = await authenticate(c);
    if (!identity) return c.json({ error: "UNAUTHORIZED" }, 401);
    const job = await jobStore.get(c.req.param("runId"), identity);
    if (!job) return c.json({ error: "REPORT_JOB_NOT_FOUND" }, 404);
    // A failed model attempt can still belong to a queued durable retry. Poll
    // this job, rather than treating a transient run failure as a new request.
    const retryScheduled = job.status === "QUEUED" && job.attempts > 0 && job.leaseExpiresAt !== null;
    return c.json({ runId: job.id, status: job.status, attempts: job.attempts, retryScheduled,
      nextAttemptAt: retryScheduled ? job.leaseExpiresAt!.toISOString() : null,
      ...(job.response !== null ? { response: job.response } : {}),
      ...(job.errorCode ? { errorCode: job.errorCode } : {}) });
  });

  return async (signal?: AbortSignal) => {
    if (signal?.aborted) return;
    const job = await jobStore.claim();
    if (!job || !job.attemptId) return;
    const context = { json: (value: unknown, status?: unknown) => Response.json(value, { status: typeof status === "number" ? status : 200 }) } as unknown as Context;
    try {
      if (signal?.aborted) return;
      const recoveringReview = job.response !== null && typeof job.response === "object"
        && (job.response as { status?: unknown }).status === "REVIEW_REQUIRED";
      const input = recoveringReview ? { ...job.input,
        idempotencyKey: `auto-review-job:${ruleChecksum({ jobId: job.id, fingerprint: job.fingerprint })}` } : job.input;
      const result = await generateReport(context, job.identity, input, true,
        { id: job.id, attemptId: job.attemptId, attempts: job.attempts, ...(signal ? { signal } : {}) }, recoveringReview);
      if (signal?.aborted) return;
      const payload = await result.json() as Record<string, unknown>;
      const status = payload.status === "READY" && Array.isArray(payload.issues) && !payload.issues.length ? "READY" : "FAILED";
      if (status === "FAILED" && (result.status >= 500 || payload.error === "REQUEST_IN_PROGRESS")) {
        await jobStore.retry(job.id, job.attemptId, String(payload.error ?? "REPORT_GENERATION_FAILED"));
        return;
      }
      // Technical failures held by the clinical coordinator are not clinical
      // rejections. Preserve the safe cause without replaying manager/writer.
      const modelIssue = payload.status === "REVIEW_REQUIRED" && Array.isArray(payload.issues)
        ? payload.issues.find((issue: unknown) => typeof issue === "string" && /^MODEL_[A-Z0-9_]{1,64}$/.test(issue)) : undefined;
      if (status === "FAILED") captureOperationalFailure("report_generation");
      await jobStore.finish(job.id, job.attemptId, status, status === "FAILED" ? null : payload,
        status === "FAILED" ? String(payload.error ?? modelIssue ?? (payload.status === "REVIEW_REQUIRED" ? "AUTOMATIC_REVIEW_RECOVERY_FAILED" : "REPORT_GENERATION_FAILED")) : undefined);
    } catch (error) {
      if (signal?.aborted) return;
      captureOperationalFailure("report_worker", error);
      await jobStore.retry(job.id, job.attemptId, "REPORT_GENERATION_FAILED");
    } finally {
      if (signal?.aborted) await jobStore.release(job.id, job.attemptId);
    }
  };
}
