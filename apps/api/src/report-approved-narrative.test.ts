import { expect, test } from "bun:test";
import { writeApprovedReportNarrative } from "./report-approved-narrative";
import { eligibleFoodCandidates } from "./report-food-catalog";
import { ReportModelError } from "./openrouter-report-client";
import type { ReportNarrative } from "./report-content";

const empty = { text: "", evidenceIds: [] };
const reviewId = "fact:niq_risk";
const baseline: ReportNarrative = {
  overview: empty, keyFindings: empty, actionSummary: empty,
  overallSummary: { text: "The assessment identifies moderate nutrition risk.", evidenceIds: [reviewId] },
  nutritionAdvice: { text: "Use the agreed nutrition plan.", evidenceIds: ["rule:nutrition:mapping"] },
  treatmentAdvice: empty, conditionAdvice: empty, effectsAdvice: empty, foodSafetyAdvice: empty, monitoringSummary: empty,
  redFlagsAdvice: { text: "If the documented warning sign occurs, contact the oncology team.", evidenceIds: ["rule:nutrition:mapping"] },
};
const input = {
  baseline, writerPrompt: "Use plain language.", reviewerPrompt: "Verify each claim.",
  evidence: [
    { id: reviewId, text: "NIQ risk: Moderate Risk; reviewed score 21" },
    { id: "rule:nutrition:mapping", text: `${baseline.nutritionAdvice.text} ${baseline.redFlagsAdvice!.text}` },
  ],
  glossary: [{ term: "NIQ risk", definition: "A score category used for nutrition screening." }],
};
const supported = {
  overview: empty, keyFindings: empty, effectsAdvice: empty,
  overallSummary: { text: "The nutrition assessment shows moderate risk.", evidenceIds: [reviewId] },
};
const accepted = { accepted: true, reason: "" };
const acceptedReview = { overview: accepted, keyFindings: accepted, overallSummary: accepted, effectsAdvice: accepted };

test("the approved writer revises ungrounded numbers and cannot overwrite rule-owned care", async () => {
  const calls: string[] = [];
  const result = await writeApprovedReportNarrative({ ...input, invoke: async (step, _system, user, schema) => {
    calls.push(step);
    expect(user).toContain(input.glossary[0]!.definition);
    if (step === "reviewer") return acceptedReview;
    expect(Object.keys(schema.properties as object)).toEqual(["overview", "keyFindings", "overallSummary", "effectsAdvice", "patientPlan"]);
    if (step === "writer") return { ...supported, overallSummary: { text: "The reviewed score is 99.", evidenceIds: [reviewId] } };
    expect(user).toContain("overallSummary:UNSUPPORTED_NUMBER");
    return supported;
  } });
  expect(calls).toEqual(["writer", "revision", "reviewer"]);
  expect(result).toEqual({ ...baseline, ...supported });
});

test("a reviewer rejection prevents publication of the model's wording", async () => {
  const calls: string[] = [];
  const result = await writeApprovedReportNarrative({ ...input, invoke: async step => {
    calls.push(step);
    return step === "reviewer"
      ? { ...acceptedReview, overallSummary: { accepted: false, reason: "A concrete source claim needs correction." } } : supported;
  } });
  expect(result).toBeNull();
  expect(calls).toEqual(["writer", "reviewer", "revision", "reviewer"]);
});

test("a rejected rewrite preserves reported symptom actions and can keep the reviewed overview", async () => {
  const effectIds = ["fact:assessment_symptom_nausea", "possible:toxicity:workbook_nausea"];
  const effectsAdvice = { text: "Choose small, frequent, bland meals if you feel nauseated.", evidenceIds: effectIds };
  const result = await writeApprovedReportNarrative({
    ...input,
    baseline: { ...baseline, effectsAdvice },
    evidence: [...input.evidence,
      { id: effectIds[0]!, text: "The assessment records nausea." },
      { id: effectIds[1]!, text: "Nausea: Choose bland meals and eat small portions more often." },
    ],
    invoke: async step => step === "reviewer"
      ? { ...acceptedReview, effectsAdvice: { accepted: false, reason: "The condition was dropped." } }
      : { ...supported, effectsAdvice: { text: "Try eating bland foods in smaller amounts more often.", evidenceIds: effectIds } },
  });
  expect(result?.overallSummary).toEqual(supported.overallSummary);
  expect(result?.effectsAdvice).toEqual(effectsAdvice);
});

test("a missing field verdict cannot approve an unreviewed passage", async () => {
  const result = await writeApprovedReportNarrative({ ...input, invoke: async step => step === "reviewer"
    ? { overview: accepted, keyFindings: accepted, effectsAdvice: accepted } : supported });
  expect(result).toBeNull();
});

test("publishes only independently reviewed food suggestions tied to supplied options", async () => {
  const foodSuggestions = [
    { id: "discussion-0", kind: "discussion", text: "Cooked white rice, unsalted" },
    { id: "discussion-1", kind: "discussion", text: "Boiled carrots, unsalted" },
    { id: "limit-0", kind: "limit", text: "Limit fried or greasy foods if they make you feel sick." },
  ] as const;
  const rice = { id: "discussion-0", text: "If nausea makes eating hard, ask your dietitian whether cooked white rice, unsalted, might suit you." };
  const fried = { id: "limit-0", text: "If greasy meals make you feel sick, limit fried and greasy foods." };
  const result = await writeApprovedReportNarrative({ ...input, foodSuggestions, invoke: async (step, _system, user) => {
    if (step === "reviewer") {
      expect(user).toContain(rice.text);
      expect(user).toContain(fried.text);
      expect(user).not.toContain("100 g");
      expect(user).not.toContain("Unlisted recipe.");
      return { ...acceptedReview, approvedFoodSuggestionIds: ["discussion-0", "discussion-1", "invented"] };
    }
    return { ...supported, foodSuggestionEdits: [rice, fried,
      { id: "discussion-1", text: "Ask your dietitian whether 100 g of boiled carrots, unsalted, would suit you." },
      { id: "invented", text: "Unlisted recipe." }] };
  } });
  expect(result?.foodSuggestionEdits).toEqual([rice]);
});

test("retains four eligible soft proteins unless the reviewer gives a source-backed reason", async () => {
  const foodCandidates = eligibleFoodCandidates({ diet: "vegetarian", requiresTextureReview: true });
  const result = await writeApprovedReportNarrative({ ...input, foodCandidates, invoke: async (step, _system, user, schema) => {
    if (step === "reviewer") {
      const properties = schema.properties as { foodExclusions: { items: { properties: { foodId: { enum: string[] } } } } };
      expect(properties.foodExclusions.items.properties.foodId.enum).toContain("soft_tofu");
      expect(user).toContain('"soft_tofu"');
      return { ...acceptedReview, foodExclusions: [
        { foodId: "soft_tofu", reason: " ", evidenceId: reviewId },
        { foodId: "cooked_mung_beans", reason: "A restriction conflicts with this food.", evidenceId: "missing_source" },
      ] };
    }
    return { ...supported, foodChoiceIds: ["cooked_lentils", "cooked_mung_beans", "plain_yogurt", "cooked_oats", "not_in_catalog"] };
  } });
  expect(result?.foodApprovedIds).toEqual(["cooked_lentils", "cooked_mung_beans", "soft_tofu", "plain_yogurt", "cooked_oats"]);
});

test("preserves an evidence-backed food exclusion during prose revision", async () => {
  const foodCandidates = eligibleFoodCandidates({ diet: "vegetarian", requiresTextureReview: true });
  const foodEvidence = { id: "fact:assessment_food_restrictions", text: "The assessment records a soy allergy." };
  const calls: string[] = [];
  const result = await writeApprovedReportNarrative({ ...input, foodCandidates, evidence: [...input.evidence, foodEvidence], invoke: async step => {
    calls.push(step);
    if (step === "reviewer") {
      return calls.length === 2
        ? { ...acceptedReview, foodExclusions: [{ foodId: "soft_tofu", reason: "Tofu contains soy, which the assessment records as an allergy.", evidenceId: foodEvidence.id }],
          overallSummary: { accepted: false, reason: "Revise the summary." } }
        : { ...acceptedReview, foodExclusions: [] };
    }
    return { ...supported, foodChoiceIds: ["cooked_lentils", "soft_tofu", "plain_yogurt"] };
  } });
  expect(calls).toEqual(["writer", "reviewer", "revision", "reviewer"]);
  expect(result?.foodApprovedIds).toEqual(["cooked_lentils", "cooked_mung_beans", "plain_yogurt"]);
  expect(result?.overallSummary).toEqual(supported.overallSummary);
});

test("a transient model failure reaches the durable worker for retry", async () => {
  await expect(writeApprovedReportNarrative({ ...input, invoke: async () => {
    throw new ReportModelError("MODEL_TIMEOUT");
  } })).rejects.toMatchObject({ code: "MODEL_TIMEOUT" });
  await expect(writeApprovedReportNarrative({ ...input, invoke: async () => {
    throw new ReportModelError("MODEL_CONTENT_FILTER");
  } })).resolves.toBeNull();
});

test("malformed provider output gets one bounded revision", async () => {
  const calls: string[] = [];
  const result = await writeApprovedReportNarrative({ ...input, invoke: async step => {
    calls.push(step);
    if (step === "writer") throw new ReportModelError("MODEL_INVALID_JSON");
    return step === "reviewer" ? acceptedReview : supported;
  } });
  expect(calls).toEqual(["writer", "revision", "reviewer"]);
  expect(result?.overallSummary).toEqual(supported.overallSummary);
});

test("only a source-checked and independently reviewed short handout is passed through", async () => {
  const rule = "rule:nutrition:mapping";
  const patientPlan = { habits: [{ text: "Use the agreed nutrition plan.", evidenceIds: [rule] }], symptoms: [] };
  const acceptedResult = await writeApprovedReportNarrative({ ...input, invoke: async (step, _system, user) => {
    if (step === "reviewer") {
      expect(user).toContain(JSON.stringify(patientPlan));
      return { ...acceptedReview, patientPlan: accepted };
    }
    return { ...supported, patientPlan };
  } });
  expect(acceptedResult?.patientPlan).toEqual(patientPlan);
  expect(acceptedResult?.redFlagsAdvice).toEqual(baseline.redFlagsAdvice);

  for (const text of ["Take 500 sachets daily.", patientPlan.habits[0]!.text]) {
    const result = await writeApprovedReportNarrative({ ...input, invoke: async step => step === "reviewer"
      ? { ...acceptedReview, patientPlan: text.includes("500") ? accepted : { accepted: false, reason: "Qualification missing." } }
      : { ...supported, patientPlan: { habits: [{ text, evidenceIds: [rule] }], symptoms: [] } } });
    expect(result?.patientPlan).toBeUndefined();
    expect(result?.redFlagsAdvice).toEqual(baseline.redFlagsAdvice);
  }
});

test("an unsupported handout entry is removed before review without dropping a supported entry", async () => {
  const supportedHabit = { text: "Use the agreed nutrition plan.", evidenceIds: ["rule:nutrition:mapping"] };
  const invalidHabit = { text: "Take 500 sachets daily.", evidenceIds: ["rule:nutrition:mapping"] };
  const patientPlan = { habits: [supportedHabit], symptoms: [] };
  const bloating = { id: "fact:assessment_gastrointestinal_symptoms_bloating",
    text: "Assessment records Gastrointestinal symptoms: Bloating. This does not establish a treatment cause." };
  const invalidSymptom = { title: "Bloating", text: "Change your diet for bloating.", evidenceIds: [bloating.id] };
  const result = await writeApprovedReportNarrative({ ...input, evidence: [...input.evidence, bloating], invoke: async (step, _system, user) => {
    if (step === "reviewer") {
      expect(user).toContain(JSON.stringify(patientPlan));
      expect(user).not.toContain(invalidHabit.text);
      expect(user).not.toContain(invalidSymptom.text);
      return { ...acceptedReview, patientPlan: accepted };
    }
    return { ...supported, patientPlan: { habits: [supportedHabit, invalidHabit], symptoms: [invalidSymptom] } };
  } });
  expect(result?.patientPlan).toEqual(patientPlan);
});

test("clinician management uses independently approved complete source lines and ignores invented selections", async () => {
  const sourceId = "possible:toxicity:workbook_1";
  const intervention = [
    "• Keep protein intake adequate.",
    "• Pre- and post-infusion hydration per protocol, set by the oncologist.",
    "• Maintain oral fluids unless restricted.",
    "• Energy 25 kcal/kg/day.",
    "• Kidney issues (CKD/AKI): no fixed numeric nutrition targets.",
    "• Avoid NSAIDs and unprescribed herbal products unless approved by the oncologist.",
  ].join("\n");
  const lineIds = ["workbook_1:1", "workbook_1:2", "workbook_1:4", "imaginary-row:1"];
  const clinicianManagement = [{ rowId: "workbook_1", lines: [
    "Pre- and post-infusion hydration per protocol, set by the oncologist.",
    "Maintain oral fluids unless restricted.",
    "Kidney issues (CKD/AKI): no fixed numeric nutrition targets.",
    "Avoid NSAIDs and unprescribed herbal products unless approved by the oncologist.",
  ] }];
  const run = (approve: boolean) => writeApprovedReportNarrative({
    ...input,
    evidence: [...input.evidence, { id: sourceId, text: intervention }],
    drugClassRows: [{ id: "workbook_1", effect: "Nephrotoxicity", intervention }],
    invoke: async (step, _system, user, schema) => {
      if (step === "reviewer") {
        expect(user).toContain(JSON.stringify(clinicianManagement));
        expect(Object.keys(schema.properties as object)).toContain("clinicianApprovedRowIds");
        expect(schema.properties).toMatchObject({ clinicianApprovedRowIds: { items: { enum: ["workbook_1"] } } });
        return { ...acceptedReview, clinicianApprovedRowIds: approve ? ["workbook_1", "imaginary-row"] : [] };
      }
      expect(Object.keys(schema.properties as object)).toContain("clinicianLineIds");
      return { ...supported, clinicianLineIds: lineIds };
    },
  });
  expect((await run(true))?.clinicianManagement).toEqual(clinicianManagement);
  expect((await run(false))?.clinicianManagement).toEqual([]);
});
