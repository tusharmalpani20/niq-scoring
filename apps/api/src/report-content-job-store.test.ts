import { expect, test } from "bun:test";
import { MemoryReportContentJobStore, REPORT_JOB_LEASE_MS } from "./report-content-job-store";
import type { ReportContentRequest } from "./report-content";

const identity = { credentialId: "test-credential", clientId: "test-client", deploymentId: "test-deployment" };
const input: ReportContentRequest = { assessmentReference: "test-assessment", resultReference: "test-result",
  idempotencyKey: "test-job-key", reportFormat: "approved_niq",
  facts: { reviewedScore: 12, treatmentTypeIds: [], drugClassIds: [], confirmedToxicityIds: [],
    assessmentDate: "2026-01-02", observations: [] },
};

test("a lost worker claim is recoverable after the heartbeat lease expires", async () => {
  let now = new Date("2026-01-02T00:00:00Z");
  const store = new MemoryReportContentJobStore(() => now);
  await store.submit(identity, input, "test-job-fingerprint");
  const first = (await store.claim())!;
  expect(await store.claim()).toBeNull();
  now = new Date(now.getTime() + REPORT_JOB_LEASE_MS);
  const next = (await store.claim())!;
  expect(next.id).toBe(first.id);
  expect(next.attemptId).not.toBe(first.attemptId);
  expect(next.attempts).toBe(2);
  expect(await store.finish(first.id, first.attemptId!, "READY", {})).toBe(false);
  expect(await store.release(first.id, first.attemptId!)).toBe(false);
  expect(await store.finish(next.id, next.attemptId!, "READY", { status: "READY" })).toBe(true);
});

test.skipIf(process.env.REPORT_JOB_DATABASE_TEST !== "1")("PostgreSQL reclaims expired leases and releases an interrupted job without changing its ID", async () => {
  const { default: postgres } = await import("postgres");
  const { PostgresReportContentJobStore } = await import("./report-content-job-store");
  const database = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    await database`create temporary table report_content_jobs (
      id varchar(26) primary key, credential_id text, client_id text, deployment_id text, idempotency_key text,
      fingerprint text, input jsonb, status text, response jsonb, error_code text, attempt_id varchar(26),
      attempts integer not null default 0, lease_expires_at timestamptz, created_at timestamptz default now()
    )`;
    const store = new PostgresReportContentJobStore(database);
    await store.submit(identity, input, "test-job-fingerprint");
    const original = (await store.claim())!;
    expect(await store.claim()).toBeNull();
    await database`update report_content_jobs set lease_expires_at=clock_timestamp()-interval '1 second' where id=${original.id}`;
    const replacement = (await store.claim())!;
    expect(replacement).toMatchObject({ id: original.id, attempts: 2, status: "PROCESSING" });
    expect(await store.release(original.id, original.attemptId!)).toBe(false);
    expect(await store.finish(original.id, original.attemptId!, "READY", {})).toBe(false);
    expect(await store.release(replacement.id, replacement.attemptId!)).toBe(true);
    expect(await store.get(replacement.id, identity)).toMatchObject({ status: "QUEUED", attemptId: null, attempts: 1, leaseExpiresAt: null });
    const again = (await store.claim())!;
    expect(again).toMatchObject({ id: original.id, attempts: 2 });
    expect(await store.finish(again.id, again.attemptId!, "READY", { status: "READY" })).toBe(true);
    expect((await store.get(again.id, identity))?.response).toEqual({ status: "READY" });
  } finally { await database.end(); }
});
