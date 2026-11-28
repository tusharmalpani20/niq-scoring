# Report text generation in Scoring

NIQ Scoring owns rule matching and report text generation. NIQ Application sends a
pseudonymous, structured fact packet after final clinical approval and uses the
returned text in the automatically generated PDF. Scoring does not accept names, raw documents, face images,
or free-form clinical notes at this endpoint.

## Configuration and deployment

- A rule version may contain `reportAi`: `enabled`, `model`, `writerPrompt`, and
  `reviewerPrompt`. Its model field remains `openai/gpt-6-luna` for compatibility;
  server-owned stage assignments select the actual model for each call.
- All provider adapters share the same report workers and role routing. OpenRouter
  uses `openai/gpt-6-luna-pro` for the manager and `openai/gpt-6-luna` for the
  other workers. Both roles default to `gpt-6-luna` on direct OpenAI and the
  local Codex proxy.
- The editable prompts are user-role content. Fixed safety and evidence rules are
  server-owned system-role content. Editing an active rule is prohibited by the
  existing rule lifecycle; copy it to a draft to change prompts.
- Older active versions without `reportAi` use the fixed `baseline-v1` prompt
  configuration. The response and usage log identify this fallback.
- Apply the Scoring migrations, including `0028_report_content_jobs`. Set
  `REPORT_AI_PROVIDER=openrouter`, `OPENROUTER_API_KEY` and
  `REPORT_AI_PROVIDER_ENABLED=true` when switching to OpenRouter. Use
  `REPORT_AI_PROVIDER=codex_proxy` to keep the local proxy selected. Changing model
  assignments does not change this provider setting. The provider is disabled by default; the key is never
  returned to Application or the admin UI.
- For direct OpenAI, set `OPENAI_API_KEY` in the Scoring server's local `.env`,
  select `REPORT_AI_PROVIDER=openai` with `NODE_ENV=development` and
  `REPORT_AI_PROVIDER_ENABLED=true`, then restart the Scoring API. The
  `OPENAI_REPORT_MANAGER_MODEL` and `OPENAI_REPORT_WORKER_MODEL` select
  `gpt-6-luna` for all direct OpenAI stages. Requests set `store: false`. Use synthetic assessment data
  for development checks. Restore `REPORT_AI_PROVIDER=openrouter` and restart to
  use the original routing and models.
- OpenRouter requests require Azure routing, zero data retention, denied provider
  data collection, and no provider fallback. A response that explicitly identifies
  another provider is rejected. If OpenRouter has no Azure zero-retention endpoint
  for this model, generation fails closed. Verify this with the deployment's actual
  OpenRouter account before clinical use.

## API

Application uses `POST /v1/assessments/report-content/jobs` to submit a durable
job and `GET /v1/assessments/report-content/jobs/:runId` to read its status and
completed response. Both require the deployment bearer credential. Repeating a
submission with the same idempotency key and facts returns the same job. The
older synchronous `POST /v1/assessments/report-content` remains available.

The submission
It accepts the pinned assessment reference, a completed Scoring result reference,
an idempotency key, and reviewed structured facts with the completed assessment
date. The reviewed score must equal
the referenced Scoring result. Risk, treatment, drug class, co-morbidity, toxicity,
and observation IDs are checked against the pinned rule and allowlists.

Application is the trusted source for the remaining clinical facts in this release.
It derives them from the completed submission and reviewed score, then sends only
the allowlisted fields. Scoring does not retain a second assessment-answer snapshot
and therefore cannot independently compare those facts with the original answers.
Any other integration using a deployment credential must uphold the same boundary.

Scoring resolves only matched guidance. The response contains eleven narrative
fields with evidence IDs, resolved guidance, result and rule provenance, model,
prompt/schema versions, run ID, status, and issue codes. Possible treatment
toxicities carry conditional nutrition guidance and remain separate from confirmed
toxicity interventions. Source wording that names an individual drug is withheld
when only a class is known. The response
does not contain the full rule definition, editable prompts, or source tables.
When no single Products & doses rule is selected, Scoring omits the product plan
and product exception wording from the report packet. Other matched sections can
still be generated.

New Application requests select `reportFormat: "approved_niq"`. The matched
packet returns `guidance.approvedSections` with calculated nutrition targets,
applicable GLIM BMI and cachexia results, qualifying weight projection, the
selected cycle guide, the status-specific toxicity table, and linked references.
Scoring uses the assessment's pinned rule version. The narrative prompts receive
confirmed assessment facts, applicable evidence, and relevant glossary
definitions. The writer edits the summary and reported-symptom prose. The
reviewer returns a verdict for every field, and only approved edits can replace
their grounded baseline. The manager ranks the summary's eligible priority rows
by ID after review. The report layout reads measurements, quantities, dates,
scores, and reference links from the structured fields.

For legacy report requests, the coordinator holds the pinned matched evidence and decides whether a
draft can issue. It calls specialized writer, reviewer, coverage, intervention
summary, and highlighter workers. The writer can repair passages after reviewer
or coverage findings. Local schema and evidence checks are independent of the
model reviewer. Coverage checks matched nutrition, treatment-status, drug-class,
treatment, and product-exception guidance, preserving distinct source meaning,
possible-effect summaries must pass their own audit, and highlighting may only
mark exact phrases from approved text. The coordinator makes the final `READY`
or `REVIEW_REQUIRED` decision; workers cannot approve their own output.

These are distinct role-specific model calls inside one durable Scoring job, not
separately queued services. The job store persists input, status, lease, attempts,
and the final response; the generation store records each worker call and fences
late attempts. Active model work renews both attempt-fenced leases every 30 seconds.
If either renewal fails, that attempt stops before another model step or final
approval. Temporary availability, timeout and rate-limit failures on approved
durable jobs retry under the same job ID. A restart can reuse completed calls
when the prior prompt, inputs, schema, provider and model match exactly. An
orderly shutdown releases its current job, and an abrupt shutdown recovers
through the database lease. If the provider is disabled, retries are exhausted, or its output needs review,
the coordinator tries a deterministic fallback from pinned matched rules. The
fallback issues `READY` only when its source and coverage checks pass. Missing
source evidence or invalid output fails rather than producing unsupported
patient advice.
Application stores the PDF after final clinical approval of the assessment.
There is no separate manual report approval in this workflow.

`GET /admin/report-ai/models` lists the allowed model. `GET /admin/report-ai/runs`
supports `page`, `pageSize`, and optional `clientId`. It returns run status and
per-call provider, token, cost, latency, and error metadata. It omits patient
references, prompts, evidence, generated text, and raw provider responses.

AI usage and run-trace administrative endpoints require explicit
`REPORT_DIAGNOSTICS_ENABLED=true`, independently of `NODE_ENV`. The default is
false. This does not disable report generation or restricted trace persistence.

## Rules fallback after agent failure

When model calls fail or bounded agent review cannot approve the draft, the job
publishes a deterministic presentation of its pinned, matched rules. Diagnosis
combinations and topic keywords do not veto this path. General recommendations
remain source-backed; matched kidney individualisation guidance accompanies
general nutrition and treatment advice without selecting new numeric targets.
Patient-facing text does not identify fallback, model failures or rule internals.
The generation mode and reasons remain in private operational traces.

Source membership, nonempty matched guidance, complete coverage, response-schema
limits, assessment binding and job leases remain mandatory. These checks protect
against missing or invented content and are separate from agent disagreement.
