import { captureOperationalFailure } from "./monitoring";
import { installFaceScanRoutes } from "./face-scan-routes";
import type { FaceScanWorkflow } from "./face-scan-workflow";
import { installOrganizationInfoRoute } from "./organization-info";
import { RuleStoreError } from "./rule-store";
import { installAssessmentRoutes } from "./assessment-routes";
import { installReportAiRoutes } from "./report-ai-routes";
import { MemoryReportTraceStore, type ReportTraceStore } from "./report-trace-store";
import { MemoryReportGenerationStore, type ReportGenerationStore } from "./report-generation-store";
import { MemoryReportContentJobStore, type ReportContentJobStore } from "./report-content-job-store";
import type { ReportTextProvider } from "./openrouter-report-client";
import { ruleChecksum } from "./rule-routes";
import { installRuleRoutes } from "./rule-routes";
import { installProductRoutes } from "./product-routes";
import { DuplicateClientNameError } from "./lib/client-name";
import { installRecordDeletion } from "./record-deletion";
import { encryptActivationToken, decryptActivationToken, activationExchangeCredential } from "./lib/activation-secret";
import {
  activationExchangeSchema, activationTokenInputSchema, calculateRequestSchema,
   deploymentConfigurationRequestSchema, createDeploymentSchema,
  createClientSchema, entitlementInputSchema, PROVISIONAL_SCORING_VERSION,
  PROVISIONAL_VERSION_STATUS, suggestDeploymentLabel, ulidSchema, updateEnabledSchema, versionAssignmentInputSchema,
} from "@niq-scoring/contracts";
import { calculateProvisionalScore } from "@niq-scoring/scoring-engine";
import { installAdminAuth } from "./admin-auth";
import { adminMutationAudit, type AdminMutationAudit } from "./admin-mutation-audit";
import { type AdminAuthStore } from "./admin-auth-store";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { createEntityId } from "./lib/id";
import { StubFaceScanAdapter, type FaceScanAdapter } from "./face-scan";
import type { DeploymentIdentity, ScoringStore } from "./store";
import { parseListPage } from "./list-page";

export interface AppOptions {
  store: ScoringStore;
  authStore: AdminAuthStore;
  adminBootstrapToken?: string;
  allowedOrigins: string[];
  secureCookies?: boolean;
  region: string;
  activationTokenEncryptionKey?: string;
  runtimeEnvironment: "development" | "test" | "production";
  reportDiagnosticsEnabled?: boolean;
  provisionalScoringRequested: boolean;
  platformEnabled?: boolean;
  faceScanAdapter?: FaceScanAdapter;
  faceScanWorkflow?: FaceScanWorkflow;
  faceScanWebhookConfirmed?: boolean;
  faceScanWebhookSecret?: string;
  readinessCheck?: () => Promise<boolean>;
  now?: () => Date;
  reportGenerationStore?: ReportGenerationStore;
  reportTraceStore?: ReportTraceStore;
  reportContentJobStore?: ReportContentJobStore;
  onReportJobTick?: (tick: (signal?: AbortSignal) => Promise<void>) => void;
  reportTextProvider?: ReportTextProvider;
}

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomSecret(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

const parseJson = (context: Context) => context.req.json().catch(() => null);

export function createApp(options: AppOptions) {
  const app = new Hono();
  const provisionalScoringEnabled = options.runtimeEnvironment !== "production" && options.provisionalScoringRequested;
  const now = options.now ?? (() => new Date());
  const faceScanAdapter: FaceScanAdapter = options.faceScanAdapter ?? new StubFaceScanAdapter();
  app.use("*", secureHeaders());
  app.use("/v1/*", cors({ origin: options.allowedOrigins }));
  app.use("/admin/*", cors({ origin: options.allowedOrigins, credentials: true }));
  app.use("/auth/*", cors({ origin: options.allowedOrigins, credentials: true }));
  app.use("*", async (context, next) => {
    const incoming = context.req.header("x-request-id");
    context.header("x-request-id", incoming && /^[\x21-\x7e]{1,128}$/.test(incoming) ? incoming : crypto.randomUUID());
    await next();
  });

  installAdminAuth(app, { ...options, authStore: options.authStore });
  installRecordDeletion(app, options.store);
  installRuleRoutes(app, options.store.rules, now);
  installProductRoutes(app, options.store.products);

  const authenticateDeployment = async (context: Context): Promise<DeploymentIdentity | null> => {
    const credential = context.req.header("authorization")?.replace(/^Bearer /, "");
    const match = credential?.match(/^niq_dep_([A-Za-z0-9_-]{8,20})\.([A-Za-z0-9_-]{32,})$/);
    if (!match) return null;
    return options.store.authenticateDeployment(match[1]!, await sha256(credential!));
  };

  app.get("/health", (context) => context.json({ status: "ok", service: "niq-scoring-api", region: options.region }));
  app.get("/ready", async (context) => { const ready = await (options.readinessCheck ?? (async () => true))(); return context.json({ status: ready ? "ready" : "not_ready" }, ready ? 200 : 503); });
  app.get("/admin/overview", async (context) => context.json(await options.store.overview()));
  app.get("/admin/clients", async context => {
    const query = parseListPage(context);
    return query ? context.json(await options.store.listClients(query)) : context.json({ error: "INVALID_REQUEST" }, 400);
  });
  app.get("/admin/clients/:id", async context => {
    const client = await options.store.getClient(context.req.param("id"));
    return client ? context.json({ client }) : context.json({ error: "CLIENT_NOT_FOUND" }, 404);
  });
  app.get("/admin/deployments", async context => {
    const query = parseListPage(context);
    if (!query) return context.json({ error: "INVALID_REQUEST" }, 400);
    const clientId = context.req.query("clientId");
    const hostingType = context.req.query("hostingType");
    const status = context.req.query("status");
    const environment = context.req.query("environment");
    const rule = context.req.query("rule");
    if (clientId && !ulidSchema.safeParse(clientId).success ||
      hostingType && !["NIQ_HOSTED", "CLIENT_CLOUD", "ON_PREMISES", "unspecified"].includes(hostingType) ||
      status && !["enabled", "disabled"].includes(status) ||
      environment && !["development", "test", "staging", "production"].includes(environment) ||
      rule && !["default", "unassigned"].includes(rule) && !ulidSchema.safeParse(rule).success)
      return context.json({ error: "INVALID_REQUEST" }, 400);
    return context.json(await options.store.listDeployments({ ...query, ...(clientId ? { clientId } : {}), ...(hostingType ? { hostingType } : {}), ...(status ? { status } : {}), ...(environment ? { environment } : {}), ...(rule ? { rule } : {}) }));
  });
  app.get("/admin/dashboard", async (context) => context.json(await options.store.dashboard(now())));
  app.get("/admin/dashboard/clients/:id", async context => {
    const dashboard = await options.store.dashboardClient(context.req.param("id"), now());
    return dashboard ? context.json(dashboard) : context.json({ error: "CLIENT_NOT_FOUND" }, 404);
  });
  app.get("/admin/dashboard/summary", async (context) => context.json(await options.store.dashboardSummary(now())));
  app.get("/admin/dashboard/clients", async (context) => {
    const rawPage = context.req.query("page") ?? "1";
    const rawPageSize = context.req.query("pageSize") ?? "5";
    if (!/^[1-9]\d*$/.test(rawPage) || !/^[1-9]\d*$/.test(rawPageSize)) return context.json({ error: "INVALID_REQUEST" }, 400);
    const page = Number(rawPage);
    const pageSize = Number(rawPageSize);
    if (!Number.isSafeInteger(page) || !Number.isSafeInteger(pageSize) || pageSize > 50) return context.json({ error: "INVALID_REQUEST" }, 400);
    return context.json(await options.store.dashboardClients(now(), page, pageSize));
  });
  app.get("/admin/usage/rules", async context => {
    const rawClientId = context.req.query("clientId");
    if (rawClientId !== undefined) {
      const id = ulidSchema.safeParse(rawClientId);
      if (!id.success) return context.json({ error: "INVALID_REQUEST" }, 400);
      if (!(await options.store.overview()).clients.some(client => client.id === id.data)) return context.json({ error: "CLIENT_NOT_FOUND" }, 404);
    }
    return context.json({ rules: await options.store.usageByRule(rawClientId) });
  });
  app.get("/admin/clients/:id/usage", async context => {
    const id = ulidSchema.safeParse(context.req.param("id"));
    if (!id.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    if (!(await options.store.overview()).clients.some(client => client.id === id.data)) return context.json({ error: "CLIENT_NOT_FOUND" }, 404);
    return context.json({ deployments: await options.store.usageByDeployment(id.data, now()) });
  });

  app.post("/admin/clients", async (context) => {
    const parsed = createClientSchema.safeParse(await parseJson(context));
    if (!parsed.success) return context.json({ error: "INVALID_REQUEST", issues: parsed.error.issues }, 400);
    try { return context.json(await options.store.createClient(parsed.data, adminMutationAudit(context)), 201); }
    catch (error) {
      if (error instanceof DuplicateClientNameError) return context.json({ error: "CLIENT_NAME_EXISTS" }, 409);
      throw error;
    }
  });
  app.patch("/admin/clients/:id/enabled", async (context) => updateEnabled(context, options.store.setClientEnabled.bind(options.store)));
  async function replayDeploymentCreate(context: Context, key: string, fingerprint: string) {
    const prior = await options.store.findDeploymentCreate(key);
    if (!prior) return null;
    if (prior.fingerprint !== fingerprint) return context.json({ error: "CREATE_REQUEST_CONFLICT" }, 409);
    if (!prior.deployment) return context.json({ error: "CREATE_REQUEST_DELETED" }, 409);
    const token = prior.activationTokenId && options.activationTokenEncryptionKey
      ? await options.store.getActivationToken(prior.deployment.id, now(), prior.activationTokenId) : null;
    context.header("cache-control", "no-store");
    return context.json({ ...prior.deployment, ...(token ? { activation: { activationToken: decryptActivationToken(token.tokenCiphertext, options.activationTokenEncryptionKey!), expiresAt: token.expiresAt?.toISOString() ?? null } } : {}) });
  }
  async function saveDeploymentConfiguration(context: Context, id: string | null) {
    if (id !== null && !ulidSchema.safeParse(id).success) return context.json({ error: "INVALID_REQUEST" }, 400);
    const parsed = deploymentConfigurationRequestSchema.safeParse(await parseJson(context));
    if (!parsed.success) return context.json({ error: "INVALID_REQUEST", issues: parsed.error.issues }, 400);
    const createKey = id === null ? context.req.header("idempotency-key") : undefined;
    if (createKey && !/^[A-Za-z0-9_-]{16,128}$/.test(createKey)) return context.json({ error: "INVALID_REQUEST" }, 400);
    const fingerprint = createKey ? await sha256(JSON.stringify(parsed.data)) : null;
    if (createKey && fingerprint) {
      const replay = await replayDeploymentCreate(context, createKey, fingerprint);
      if (replay) return replay;
    }
    const current = await options.store.overview();
    const client = current.clients.find(c => c.id === parsed.data.clientId);
    if (!client) return context.json({ error: "CLIENT_NOT_FOUND" }, 404);
    const existing = id ? current.deployments.find(d => d.id === id && d.clientId === client.id) : undefined;
    if (id && !existing) return context.json({ error: "DEPLOYMENT_NOT_FOUND" }, 404);
    if (existing && (existing.environment !== parsed.data.environment || (existing.hostingType && existing.hostingType !== parsed.data.hostingType))) {
      return context.json({ error: "DEPLOYMENT_IDENTITY_IMMUTABLE" }, 409);
    }
    const policy = parsed.data.versionAssignment;
    if (policy.mode === "PINNED") {
      const selected = current.versions.find(v => v.id === policy.scoringRuleVersionId);
      const unchanged = current.assignments.some(a => a.deploymentId === id && a.mode === "PINNED" && a.scoringRuleVersionId === policy.scoringRuleVersionId);
      if (!selected || !unchanged && !(selected.clinicalUsePermitted && ["APPROVED", "ACTIVE"].includes(selected.lifecycle))) return context.json({ error: "VERSION_UNAVAILABLE" }, 409);
    }
    if (!id && !options.activationTokenEncryptionKey) return context.json({ error: "TOKEN_STORAGE_UNAVAILABLE" }, 503);
    const expiresAt = tokenExpiryDate(parsed.data.tokenExpiry);
    if (!id && expiresAt === false) return context.json({ error: "INVALID_TOKEN_EXPIRY" }, 400);
    const activation = id ? undefined : await newActivation(expiresAt === false ? null : expiresAt);
    for (let attempt = 0; attempt < 3; attempt++) {
      const deployments = attempt ? (await options.store.overview()).deployments : current.deployments;
      const name = parsed.data.name ?? existing?.name ?? suggestDeploymentLabel(deployments, client.id, parsed.data.environment);
      if (deployments.some(item => item.clientId === client.id && item.id !== id && item.name.trim().toLowerCase() === name.toLowerCase())) {
        if (createKey && fingerprint) {
          const replay = await replayDeploymentCreate(context, createKey, fingerprint);
          if (replay) return replay;
        }
        return context.json({ error: "DEPLOYMENT_NAME_EXISTS" }, 409);
      }
      try {
        const saved = await options.store.saveDeploymentConfiguration(id, { ...parsed.data, name }, activation?.stored, adminMutationAudit(context), createKey && fingerprint ? { key: createKey, fingerprint } : undefined);
        context.header("cache-control", "no-store");
        return saved ? context.json({ ...saved, ...(activation ? { activation: activation.public } : {}) }, id ? 200 : 201) : context.json({ error: "DEPLOYMENT_NOT_FOUND" }, 404);
      } catch (error) {
        if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "23505") throw error;
        if (createKey && fingerprint) {
          const replay = await replayDeploymentCreate(context, createKey, fingerprint);
          if (replay) return replay;
        }
        if (id || parsed.data.name || attempt === 2) return context.json({ error: "DEPLOYMENT_NAME_EXISTS" }, 409);
      }
    }
    return context.json({ error: "DEPLOYMENT_NAME_EXISTS" }, 409);
  }
  app.post("/admin/deployments/configuration", context => saveDeploymentConfiguration(context, null));
  app.put("/admin/deployments/:id/configuration", context => saveDeploymentConfiguration(context, context.req.param("id")));
  app.post("/admin/deployments", async (context) => {
    const parsed = createDeploymentSchema.safeParse(await parseJson(context));
    return parsed.success ? context.json(await options.store.createDeployment(parsed.data, adminMutationAudit(context)), 201) : context.json({ error: "INVALID_REQUEST", issues: parsed.error.issues }, 400);
  });
  app.patch("/admin/deployments/:id/enabled", async (context) => updateEnabled(context, options.store.setDeploymentEnabled.bind(options.store)));
  app.put("/admin/deployments/:id/entitlement", async (context) => {
    const id = ulidSchema.safeParse(context.req.param("id")); const body = entitlementInputSchema.safeParse(await parseJson(context));
    if (!id.success || !body.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    if (!(await options.store.overview()).deployments.some(d => d.id === id.data)) return context.json({ error: "NOT_FOUND" }, 404);
    await options.store.setEntitlement(id.data, body.data, adminMutationAudit(context)); return context.json({ deploymentId: id.data, ...body.data });
  });
  app.put("/admin/deployments/:id/version-assignment", async (context) => {
    const id = ulidSchema.safeParse(context.req.param("id")); const body = versionAssignmentInputSchema.safeParse(await parseJson(context));
    if (!id.success || !body.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    if (!(await options.store.overview()).deployments.some(d => d.id === id.data)) return context.json({ error: "NOT_FOUND" }, 404);
    if (body.data.mode === "PINNED") {
      const overview = await options.store.overview();
      const pin = body.data.scoringRuleVersionId;
      const selected = overview.versions.find(v => v.id === pin);
      const unchanged = overview.assignments.some(a => a.deploymentId === id.data && a.mode === "PINNED" && a.scoringRuleVersionId === pin);
      if (!selected || !unchanged && !(selected.clinicalUsePermitted && ["APPROVED", "ACTIVE"].includes(selected.lifecycle))) return context.json({ error: "VERSION_UNAVAILABLE" }, 409);
    }
    await options.store.assignVersion(id.data, body.data, adminMutationAudit(context)); return context.json({ deploymentId: id.data, ...body.data });
  });
  function tokenExpiryDate(input: { expiresAt?: string | null | undefined; expiresInMinutes?: number | undefined }): Date | null | false {
    if (input.expiresAt === null) return null;
    const date = input.expiresAt ? new Date(input.expiresAt) : new Date(now().getTime() + (input.expiresInMinutes ?? 10080) * 60_000);
    return date.getTime() > now().getTime() ? date : false;
  }
  async function newActivation(expiresAt: Date | null) {
    const token = `niq_${randomSecret(36)}`;
    return {
      stored: { id: createEntityId(), tokenHash: await sha256(token), tokenCiphertext: encryptActivationToken(token, options.activationTokenEncryptionKey!), expiresAt },
      public: { activationToken: token, expiresAt: expiresAt?.toISOString() ?? null },
    };
  }
  app.get("/admin/deployments/:id/activation-token", async context => {
    context.header("cache-control", "no-store");
    const id = ulidSchema.safeParse(context.req.param("id"));
    if (!id.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    if (!(await options.store.overview()).deployments.some(d => d.id === id.data)) return context.json({ error: "DEPLOYMENT_NOT_FOUND" }, 404);
    if (!options.activationTokenEncryptionKey) return context.json({ error: "TOKEN_STORAGE_UNAVAILABLE" }, 503);
    const token = await options.store.getActivationToken(id.data, now());
    return context.json({ activation: token ? { activationToken: decryptActivationToken(token.tokenCiphertext, options.activationTokenEncryptionKey), expiresAt: token.expiresAt?.toISOString() ?? null } : null });
  });
  app.post("/admin/deployments/:id/activation-token", async context => {
    context.header("cache-control", "no-store");
    const id = ulidSchema.safeParse(context.req.param("id")); const body = activationTokenInputSchema.safeParse(await parseJson(context));
    if (!id.success || !body.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    if (!(await options.store.overview()).deployments.some(d => d.id === id.data)) return context.json({ error: "DEPLOYMENT_NOT_FOUND" }, 404);
    if (!options.activationTokenEncryptionKey) return context.json({ error: "TOKEN_STORAGE_UNAVAILABLE" }, 503);
    const expiresAt = tokenExpiryDate(body.data);
    if (expiresAt === false) return context.json({ error: "INVALID_TOKEN_EXPIRY" }, 400);
    const activation = await newActivation(expiresAt);
    await options.store.storeActivationToken({ ...activation.stored, deploymentId: id.data }, adminMutationAudit(context));
    return context.json(activation.public, 201);
  });

  app.get("/admin/deployments/:id/activation-tokens", async context => {
    context.header("cache-control", "no-store");
    const id = ulidSchema.safeParse(context.req.param("id"));
    if (!id.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    if (!(await options.store.overview()).deployments.some(d => d.id === id.data)) return context.json({ error: "DEPLOYMENT_NOT_FOUND" }, 404);
    const tokens = await options.store.listActivationTokens(id.data);
    return context.json({ tokens: tokens.map(token => ({ ...token, status: token.usedAt ? "Used" : token.revokedAt ? "Revoked" : token.expiresAt && token.expiresAt <= now() ? "Expired" : "Unused" })) });
  });
  app.get("/admin/deployments/:id/activation-tokens/:tokenId", async context => {
    context.header("cache-control", "no-store");
    const id = ulidSchema.safeParse(context.req.param("id")); const tokenId = ulidSchema.safeParse(context.req.param("tokenId"));
    if (!id.success || !tokenId.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    if (!options.activationTokenEncryptionKey) return context.json({ error: "TOKEN_STORAGE_UNAVAILABLE" }, 503);
    const token = await options.store.getActivationToken(id.data, now(), tokenId.data);
    return token ? context.json({ activationToken: decryptActivationToken(token.tokenCiphertext, options.activationTokenEncryptionKey), expiresAt: token.expiresAt?.toISOString() ?? null }) : context.json({ error: "TOKEN_UNAVAILABLE" }, 404);
  });
  app.delete("/admin/deployments/:id/activation-tokens/:tokenId", async context => {
    const id = ulidSchema.safeParse(context.req.param("id")); const tokenId = ulidSchema.safeParse(context.req.param("tokenId"));
    if (!id.success || !tokenId.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    return await options.store.revokeActivationToken(id.data, tokenId.data, now(), adminMutationAudit(context)) ? context.json({ revoked: true }) : context.json({ error: "TOKEN_UNAVAILABLE" }, 409);
  });
  app.delete("/admin/deployments/:id/activation-tokens/:tokenId/credential", async context => {
    context.header("cache-control", "no-store");
    const id = ulidSchema.safeParse(context.req.param("id")); const tokenId = ulidSchema.safeParse(context.req.param("tokenId"));
    if (!id.success || !tokenId.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    const result = await options.store.revokeTokenCredential(id.data, tokenId.data, now(), adminMutationAudit(context));
    return result === "REVOKED" ? context.json({ revoked: true })
      : result === "ALREADY_REVOKED" ? context.json({ error: "CREDENTIAL_ALREADY_REVOKED" }, 409)
      : context.json({ error: "CREDENTIAL_UNAVAILABLE" }, 404);
  });

  app.post("/v1/activate", async (context) => {
    const parsed = activationExchangeSchema.safeParse(await parseJson(context)); if (!parsed.success) return context.json({ error: "INVALID_REQUEST" }, 400);
    if (parsed.data.activationRequestId && !options.activationTokenEncryptionKey) return context.json({ error: "TOKEN_STORAGE_UNAVAILABLE" }, 503);
    const credential = parsed.data.activationRequestId ? activationExchangeCredential(parsed.data.activationToken, parsed.data.activationRequestId, options.activationTokenEncryptionKey!) : `niq_dep_${randomSecret(9).slice(0, 12)}.${randomSecret(32)}`;
    const prefix = credential.slice("niq_dep_".length).split(".")[0]!;
    const exchanged = await options.store.exchangeActivation({ tokenHash: await sha256(parsed.data.activationToken), credentialId: createEntityId(), keyPrefix: prefix, secretHash: await sha256(credential), ...(parsed.data.activationRequestId ? { requestHash: await sha256(parsed.data.activationRequestId) } : {}), ...(parsed.data.clientReference ? { clientReference: parsed.data.clientReference } : {}), now: now() });
    context.header("cache-control", "no-store");
    return exchanged ? context.json({ deploymentId: exchanged.deploymentId, clientId: exchanged.clientId, credential }, 201) : context.json({ error: "ACTIVATION_INVALID_OR_EXPIRED" }, 401);
  });

  app.get("/v1/metadata", async (context) => {
    if (!(await authenticateDeployment(context))) return context.json({ error: "UNAUTHORIZED" }, 401);
    return context.json({ service: "niq-scoring-api", region: options.region, provisionalVersion: { version: PROVISIONAL_SCORING_VERSION, status: PROVISIONAL_VERSION_STATUS, clinicalUsePermitted: false, calculationEnabled: provisionalScoringEnabled }, faceScanProvider: { configured: Boolean(options.faceScanWorkflow), mode: options.faceScanWorkflow ? "careplix" : faceScanAdapter.name } });
  });

  installOrganizationInfoRoute(app, options.store, authenticateDeployment, now);
  installAssessmentRoutes(app, options.store, authenticateDeployment, now, options.platformEnabled ?? true);
  const reportRunStore = options.reportGenerationStore ?? new MemoryReportGenerationStore();
  const reportTraceStore = options.reportTraceStore ?? (reportRunStore instanceof MemoryReportGenerationStore
    ? new MemoryReportTraceStore(reportRunStore) : undefined);
  if (!reportTraceStore) throw new Error("REPORT_TRACE_STORE_REQUIRED");
  const reportJobTick = installReportAiRoutes(app, { scoringStore: options.store, runStore: reportRunStore, traceStore: reportTraceStore,
    jobStore: options.reportContentJobStore ?? new MemoryReportContentJobStore(),
    developmentToolsEnabled: options.reportDiagnosticsEnabled === true,
    authenticate: authenticateDeployment, ...(options.reportTextProvider ? { provider: options.reportTextProvider } : {}), platformEnabled: options.platformEnabled ?? true });
  options.onReportJobTick?.(reportJobTick);

  app.post("/v1/provisional/calculate", async (context) => {
    if (!provisionalScoringEnabled) return context.json({ error: "PROVISIONAL_SCORING_DISABLED" }, 503);
    const identity = await authenticateDeployment(context); if (!identity) return context.json({ error: "UNAUTHORIZED" }, 401);
    const parsed = calculateRequestSchema.safeParse(await parseJson(context));
    if (!parsed.success) return context.json({ error: "INVALID_REQUEST", issues: parsed.error.issues.map(({ path, message }) => ({ path, message })) }, 400);
    const reservation = await options.store.reserveUsage({ identity, clientId: parsed.data.input.clientId, capability: "SCORING", idempotencyKey: parsed.data.idempotencyKey, assessmentReference: parsed.data.input.assessmentReference, fingerprint: ruleChecksum({ endpoint: "provisional", input: parsed.data.input }), platformEnabled: options.platformEnabled ?? true });
    if (reservation.status === "DUPLICATE") return context.json(reservation.response as never);
    if (reservation.status === "REJECTED") return context.json({ error: "SCORING_UNAVAILABLE", reason: reservation.reason }, 409);
    try { const result = calculateProvisionalScore(parsed.data.input, now().toISOString()); const response = { result, idempotencyKey: parsed.data.idempotencyKey }; await options.store.completeUsage(reservation.usageId, response, reservation.leaseToken); return context.json(response); }
    catch (error) { await options.store.failUsage(reservation.usageId, reservation.leaseToken); throw error; }
  });

  installFaceScanRoutes(app, { authenticate: authenticateDeployment,
    ...(options.faceScanWorkflow ? { workflow: options.faceScanWorkflow } : {}),
    ...(options.faceScanWebhookConfirmed ? { webhookConfirmed: true } : {}),
    ...(options.faceScanWebhookSecret ? { webhookSecret: options.faceScanWebhookSecret } : {}),
  });

  app.notFound((context) => context.json({ error: "NOT_FOUND" }, 404));
  app.onError((error, context) => {
    if (error instanceof RuleStoreError) return context.json({ error: error.code }, 409);
    captureOperationalFailure("api_request", error);
    return context.json({ error: "INTERNAL_ERROR" }, 500);
  });
  return app;
}

async function updateEnabled(context: Context, update: (id: string, enabled: boolean, audit?: AdminMutationAudit) => Promise<boolean>) {
  const id = ulidSchema.safeParse(context.req.param("id")); const body = updateEnabledSchema.safeParse(await parseJson(context));
  if (!id.success || !body.success) return context.json({ error: "INVALID_REQUEST" }, 400);
  return (await update(id.data, body.data.enabled, adminMutationAudit(context))) ? context.json({ id: id.data, ...body.data }) : context.json({ error: "NOT_FOUND" }, 404);
}
