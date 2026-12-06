import { expect, test } from "bun:test";
import { createFinalAssessmentTemplate } from "@niq-scoring/contracts/final-assessment-template";
import { matchedReportPacket, reportContentRequestSchema, reportEvidence } from "./report-content";
import { countInterpretationWords, MAX_NUTRITION_INTERPRETATION_WORDS } from "./report-language-policy";
import { requiredCoverageSources } from "./report-coverage";
import { buildDeterministicReportFallback } from "./report-fallback";
import { writeApprovedReportNarrative } from "./report-approved-narrative";

function approvedInterpretationCase(intake?: string, treatmentStatusId = "treatment_status_newly_diagnosed",
  plannedTreatmentStartDate?: string) {
  const definition = createFinalAssessmentTemplate("Approved interpretation");
  const classification = { id: "moderate", label: "Moderate Risk" };
  const facts = reportContentRequestSchema.parse({
    assessmentReference: "synthetic", resultReference: "synthetic-result", idempotencyKey: "eating-and-treatment",
    reportFormat: "approved_niq", facts: {
      reviewedScore: 23, treatmentStatusId, assessmentDate: "2026-12-06", plannedTreatmentStartDate,
      treatmentTypeIds: plannedTreatmentStartDate ? ["current_cancer_treatment_chemotherapy"] : [], drugClassIds: [],
      confirmedToxicityIds: [], observations: [],
      assessmentAnswers: { appetite_status: "appetite_status_no_appetite", dietary_intake: intake },
    },
  }).facts;
  const guidance = matchedReportPacket(definition, facts, classification.id, facts.assessmentDate, [], "approved_niq");
  const evidence = reportEvidence(definition, facts, classification, guidance, { forModel: true });
  const baseline = buildDeterministicReportFallback({ facts, classification, guidance, evidence }).narrative;
  return { evidence, baseline };
}

test("the approved writer and fallback distinguish reported appetite from recorded food intake", async () => {
  for (const [answer, wording] of [
    ["dietary_intake_normal", "normal food intake"],
    ["dietary_intake_reduced", "reduced food intake"],
    [undefined, undefined],
  ] as const) {
    const input = approvedInterpretationCase(answer);
    const findings = input.baseline.keyFindings;
    expect(findings.text).toContain("no appetite");
    if (wording) {
      expect(findings.text).toContain(wording);
      expect(findings.evidenceIds).toContain("fact:dietary_intake");
    } else {
      expect(findings.text).not.toContain("food intake");
      expect(findings.evidenceIds).not.toContain("fact:dietary_intake");
    }
    await writeApprovedReportNarrative({
      ...input, glossary: [], writerPrompt: "", reviewerPrompt: "",
      invoke: async (step, _system, user) => {
        if (step === "writer") {
          expect(user.includes('"id":"fact:dietary_intake"')).toBe(Boolean(answer));
          return approvedEdition(input.baseline, findings);
        }
        return acceptAllInterpretationEdits;
      },
    });
  }
});

const accept = { accepted: true, reason: "" };
const acceptAllInterpretationEdits = { overview: accept, keyFindings: accept, overallSummary: accept, effectsAdvice: accept };
function approvedEdition(baseline: ReturnType<typeof approvedInterpretationCase>["baseline"], keyFindings: typeof baseline.keyFindings) {
  return { overview: baseline.overview, keyFindings, overallSummary: baseline.overallSummary, effectsAdvice: baseline.effectsAdvice };
}

test("the approved interpretation keeps authoritative facts even when a reviewer accepts a bad draft", async () => {
  const input = approvedInterpretationCase("dietary_intake_normal", "treatment_status_newly_diagnosed", "2026-12-20");
  const baseline = input.baseline.keyFindings;
  const write = (text: string) => writeApprovedReportNarrative({
    ...input, glossary: [], writerPrompt: "", reviewerPrompt: "",
    invoke: async step => step === "reviewer" ? acceptAllInterpretationEdits : approvedEdition(input.baseline, {
      text, evidenceIds: text ? baseline.evidenceIds : [],
    }),
  });
  for (const text of [
    baseline.text.replace("moderately malnourished", "well nourished"),
    baseline.text.replace(/, with the patient currently classified as moderately malnourished/u, ""),
    baseline.text.replace(/The patient is newly diagnosed[^.]*\./iu, ""),
    baseline.text.replace(/The patient is newly diagnosed[^.]*\./iu, "The patient is currently receiving cytotoxic chemotherapy."),
    baseline.text + " The patient is currently receiving cytotoxic chemotherapy.",
    baseline.text + " Cytotoxic chemotherapy is ongoing.",
    baseline.text + " The patient is on cytotoxic chemotherapy.",
    baseline.text + " The first infusion was already given.",
    baseline.text + " Her nutritional assessment shows severe undernutrition.",
    baseline.text + " The patient is well nourished.",
    baseline.text.replace("normal food intake", "reduced food intake"),
    "",
  ]) {
    expect(text).not.toBe(baseline.text);
    const report = await write(text.trim());
    expect((report ?? input.baseline).keyFindings).toEqual(baseline);
  }
  const supported = baseline.text + " Appetite remains a concern for this assessment.";
  expect((await write(supported))?.keyFindings.text).toBe(supported);
});

test("the approved interpretation retains the supplied follow-up that references treatment timing", async () => {
  const input = approvedInterpretationCase("dietary_intake_normal", "treatment_status_under_treatment");
  const followUp = {
    id: "interpretation:follow-up:fixture",
    text: "The dietitian should review food intake and weight each treatment cycle to check for any decline.",
  };
  const baseline = input.baseline.keyFindings;
  const draft = {
    text: `${baseline.text} Appetite remains a concern. ${followUp.text}`,
    evidenceIds: [...baseline.evidenceIds, followUp.id],
  };
  const report = await writeApprovedReportNarrative({
    ...input, evidence: [...input.evidence, followUp], glossary: [], writerPrompt: "", reviewerPrompt: "",
    invoke: async step => step === "reviewer" ? acceptAllInterpretationEdits : approvedEdition(input.baseline, draft),
  });
  expect(report?.keyFindings).toEqual(draft);
});

test("fallback retains palliative status even when a treatment modality is documented", () => {
  const { baseline } = approvedInterpretationCase(undefined, "treatment_status_palliative_care", "2026-12-20");
  expect(baseline.keyFindings.text).toContain("receiving palliative care");
  expect(baseline.keyFindings.text).toContain("cytotoxic chemotherapy planned");
  expect(baseline.keyFindings.evidenceIds).toContain("fact:treatment_status");
});

test("the approved interpretation receives the consolidated Excel category names", () => {
  const definition = createFinalAssessmentTemplate("Approved interpretation category names");
  const date = "2026-12-06";
  const facts = reportContentRequestSchema.parse({
    assessmentReference: "synthetic", resultReference: "synthetic-result", idempotencyKey: "category-names",
    reportFormat: "approved_niq", facts: { reviewedScore: 18, treatmentTypeIds: [], drugClassIds: [],
      confirmedToxicityIds: [], assessmentDate: date, observations: [] },
  }).facts;

  for (const [id, risk, expected] of [
    ["low", "Low Risk", "Well nourished"],
    ["moderate", "Moderate Risk", "Moderately malnourished"],
    ["high", "High Risk", "Malnourished"],
  ] as const) {
    const packet = matchedReportPacket(definition, facts, id, date, [], "approved_niq");
    const evidence = reportEvidence(definition, facts, { id, label: risk }, packet, { forModel: true });
    expect(evidence.find(row => row.id === "fact:nutritional_status")?.text)
      .toBe(`Nutritional status for this risk category: ${expected}.`);
  }
});

test("interpretation receives the recorded activity and appetite labels alongside risk and weight evidence", () => {
  const definition = createFinalAssessmentTemplate("Interpretation test");
  const fields = definition.sections.flatMap(section => section.fields);
  const activity = fields.find(field => field.id === "functional_capacity")!;
  const appetite = fields.find(field => field.id === "appetite_status")!;
  if (!("options" in activity) || !("options" in appetite)) throw new Error("Expected option fields");
  const activityOption = activity.options.find(option => /Reduced Activity/i.test(option.label))!;
  const appetiteOption = appetite.options.find(option => /^Normal$/i.test(option.label))!;
  const facts = reportContentRequestSchema.parse({ assessmentReference: "test-assessment", resultReference: "test-result", idempotencyKey: "test-request", facts: {
    reviewedScore: 23, treatmentTypeIds: [], drugClassIds: [], confirmedToxicityIds: [], assessmentDate: "2026-10-15",
    assessmentAnswers: { functional_capacity: activityOption.id, appetite_status: appetiteOption.id, previous_weight_kg: 62, current_weight_kg: 64 },
  } }).facts;
  const packet = matchedReportPacket(definition, facts, "moderate", facts.assessmentDate);
  const evidence = reportEvidence(definition, facts, { id: "moderate", label: "Moderate Risk" }, packet);
  expect(evidence.find(row => row.id === `fact:assessment_functional_capacity_${activityOption.id}`)?.text).toContain(activityOption.label);
  expect(evidence.find(row => row.id === `fact:assessment_appetite_status_${appetiteOption.id}`)?.text).toContain(appetiteOption.label);
  expect(evidence.find(row => row.id === "fact:niq_risk")?.text).toContain("23");
  expect(evidence.find(row => row.id === "fact:weight_direction")?.text).toContain("3.2%");
});

test("fallback interpretation is a paragraph and every possible-effect card carries its care", async () => {
  const { buildDeterministicReportFallback } = await import("./report-fallback");
  const definition = createFinalAssessmentTemplate("Complete care test");
  const fields = definition.sections.flatMap(section => section.fields);
  const optionId = (fieldId: string, label: RegExp) => {
    const field = fields.find(row => row.id === fieldId)!;
    if (!("options" in field)) throw new Error("Expected option field");
    return field.options.find(row => label.test(row.label))!.id;
  };
  const facts = reportContentRequestSchema.parse({ assessmentReference: "a", resultReference: "r", idempotencyKey: "complete-care", facts: {
    reviewedScore: 23, treatmentTypeIds: ["current_cancer_treatment_chemotherapy"], drugClassIds: ["antimetabolites"], confirmedToxicityIds: [], assessmentDate: "2026-10-15",
    treatmentStatusId: "treatment_status_newly_diagnosed", plannedTreatmentStartDate: "2026-10-20",
    observations: [{ id: "bmi", label: "BMI", value: "24.4", unit: "kg/m²" }],
    assessmentAnswers: { dietary_symptoms: ["dietary_symptoms_mouth_sores"], previous_weight_kg: 62, current_weight_kg: 64,
      gastrointestinal_symptoms: [optionId("gastrointestinal_symptoms", /nausea/i), optionId("gastrointestinal_symptoms", /dysphagia/i)],
      appetite_status: optionId("appetite_status", /^Normal$/i), functional_capacity: optionId("functional_capacity", /Reduced Activity/i) },
  } }).facts;
  const packet = matchedReportPacket(definition, facts, "moderate", facts.assessmentDate);
  const evidence = reportEvidence(definition, facts, { id: "moderate", label: "Moderate Risk" }, packet);
  const result = buildDeterministicReportFallback({ facts, classification: { id: "moderate", label: "Moderate Risk" }, guidance: packet, evidence });
  expect(result.narrative.keyFindings.text).not.toContain("\n");
  const paragraph = result.narrative.keyFindings.text.replace(/\*\*/g, "");
  expect(paragraph).toStartWith("The NIQ assessment indicates moderate nutritional risk");
  expect(paragraph.split(".")[0]).toContain("moderately nourished");
  expect(paragraph).toContain("newly diagnosed");
  expect(paragraph).toContain("cytotoxic chemotherapy planned.");
  expect(paragraph).not.toMatch(/adequate food intake|treatment is underway/i);
  expect(result.narrative.keyFindings.evidenceIds).toContain("fact:nutritional_status");
  expect(result.narrative.keyFindings.evidenceIds).toContain("fact:treatment_status");
  expect(countInterpretationWords(paragraph)).toBeLessThanOrEqual(MAX_NUTRITION_INTERPRETATION_WORDS);
  expect(paragraph).not.toMatch(/kg|BMI|Assessment records/);
  expect(paragraph).toContain("The patient reports nausea, difficulty swallowing and mouth sores, with a normal appetite and reduced activity.");
  expect(paragraph).not.toMatch(/[;—]/u);
  expect(result.guidance.possibleToxicities.length).toBeGreaterThan(0);
  const mouth = result.guidance.possibleToxicities.find(row => /mouth|mucositis/i.test(row.expectedToxicity));
  expect(mouth?.summary).toMatch(/soft|moist/i);
  expect(mouth?.summary).not.toMatch(/reported separately|refer to|see reported/i);
  const summaries = result.guidance.possibleToxicities.map(row => row.summary).join(" ");
  expect(summaries).not.toContain("Adequate protein and energy.");
  const readableSummaries = summaries.replace(/\*\*/g, "");
  expect(readableSummaries).toContain("Replace fluid losses with oral rehydration solution and other fluids.");
  expect(readableSummaries).toContain("Choose low-residue soft foods (rice, banana, boiled potato, curd/buttermilk if tolerated).");
  expect(readableSummaries).toContain("Eat small, frequent meals.");
  expect(readableSummaries).toContain("Take your prescribed anti-nausea medicines on schedule.");
  expect(readableSummaries).toContain("If vomiting occurs, take small sips of oral rehydration solution.");
  expect(readableSummaries).toContain("unable to keep fluids down for 24");
});

test("interpretation uses matched rationale only for symptoms recorded in the assessment", async () => {
  const { buildDeterministicReportFallback } = await import("./report-fallback");
  const definition = createFinalAssessmentTemplate("Intake interpretation");
  const classification = { id: "moderate", label: "Moderate Risk" };
  const facts = reportContentRequestSchema.parse({ assessmentReference: "a", resultReference: "r", idempotencyKey: "intake-interpretation", facts: {
    reviewedScore: 23, treatmentTypeIds: [], drugClassIds: [], confirmedToxicityIds: [], assessmentDate: "2026-10-15",
    assessmentAnswers: { gastrointestinal_symptoms: ["gastrointestinal_symptoms_nausea"] },
  } }).facts;
  const packet = matchedReportPacket(definition, facts, classification.id, facts.assessmentDate, [], "approved_niq");
  packet.approvedSections!.drugClassRows = [
    { id: "nausea", classId: null, classLabel: "Chemotherapy", treatmentTypeId: "current_cancer_treatment_chemotherapy",
      effect: "Nausea · vomiting", rationale: "Nausea and vomiting can reduce food intake.", intervention: "Small frequent meals.",
      actionOwner: "", escalation: "", referenceIds: [], riskDots: null },
    { id: "mouth", classId: null, classLabel: "Chemotherapy", treatmentTypeId: "current_cancer_treatment_chemotherapy",
      effect: "Mucositis", rationale: "Painful eating caps oral intake.", intervention: "Soft foods.",
      actionOwner: "", escalation: "", referenceIds: [], riskDots: null },
  ];
  const evidence = reportEvidence(definition, facts, classification, packet);
  expect(evidence.filter(row => row.id.startsWith("interpretation:impact:"))).toEqual([{
    id: "interpretation:impact:nausea", text: "Reported symptom match: Nausea. Approved rationale for Nausea · vomiting: Nausea and vomiting can reduce food intake.",
  }]);
  const interpretation = buildDeterministicReportFallback({ facts, classification, guidance: packet, evidence }).narrative.keyFindings;
  expect(interpretation.text.replaceAll("**", "")).toContain("If nausea persists, it may reduce food intake.");
  expect(interpretation.text).not.toMatch(/vomit|mucositis/i);
  expect(interpretation.evidenceIds).toContain("interpretation:impact:nausea");

  facts.assessmentAnswers!.dietary_symptoms = ["dietary_symptoms_mouth_sores"];
  const withMouthSores = reportEvidence(definition, facts, classification, packet);
  const combined = buildDeterministicReportFallback({ facts, classification, guidance: packet, evidence: withMouthSores }).narrative.keyFindings;
  expect(combined.text.replaceAll("**", "")).toContain("If mouth sores persist, they may make eating painful.");
  expect(combined.evidenceIds).toContain("interpretation:impact:mouth");
  expect(combined.text).not.toMatch(/vomit/i);
  const treatmentEvidence = [...withMouthSores,
    { id: "fact:treatment_status", text: "Recorded treatment status: Under Treatment." },
    { id: "fact:treatment_type_current_cancer_treatment_chemotherapy", text: "Recorded current cancer treatment: Chemotherapy (Cytotoxic)." },
  ];
  const treated = buildDeterministicReportFallback({ facts, classification, guidance: packet, evidence: treatmentEvidence }).narrative.keyFindings;
  expect(treated.text).toContain("The patient is currently receiving cytotoxic chemotherapy.");
  expect(treated.text.replaceAll("**", "")).toEndWith("If mouth sores persist, they may make eating painful.");

  packet.approvedSections!.drugClassRows[0]!.intervention += "\nMonitor dietary intake and body weight, with dietitian review during each treatment cycle.";
  expect(reportEvidence(definition, facts, classification, packet).some(row => row.id.startsWith("interpretation:follow-up:"))).toBe(false);
  facts.treatmentStatusId = "treatment_status_under_treatment";
  facts.treatmentTypeIds = ["current_cancer_treatment_chemotherapy"];
  const withReview = reportEvidence(definition, facts, classification, packet);
  const withClosing = buildDeterministicReportFallback({ facts, classification, guidance: packet, evidence: withReview }).narrative.keyFindings;
  expect(withClosing.text.replaceAll("**", "")).toEndWith("The dietitian should review food intake and weight each treatment cycle to check for any decline.");
  expect(withClosing.evidenceIds).toContain("interpretation:follow-up:nausea");
});

test("report packet applies only the approved legacy Invigour preparation correction", () => {
  const definition = createFinalAssessmentTemplate("Preparation correction test");
  const plan = definition.carePlanGuidance!.products.plans.find(row => row.id === "product_pre_conditioning_moderately_nourished")!;
  definition.carePlanGuidance!.products.notes = [];
  const legacyPreparation = "Mix in 150 mL water and consume immediately after preparation.";
  plan.items = [{ productName: "Es-Invigour", quantityPerDay: 1, timesPerDay: 1, mealTiming: "After breakfast", preparation: legacyPreparation }];
  plan.productNames = ["Es-Invigour"];
  const facts = reportContentRequestSchema.parse({ assessmentReference: "a", resultReference: "r", idempotencyKey: "prep-test", facts: {
    reviewedScore: 23, treatmentTypeIds: [], drugClassIds: [], confirmedToxicityIds: [], assessmentDate: "2026-10-15",
    treatmentStatusId: "treatment_status_newly_diagnosed", plannedTreatmentStartDate: "2026-10-20", cancerTypeId: "cancer_1",
  } }).facts;
  const corrected = matchedReportPacket(definition, facts, "moderate", facts.assessmentDate);
  expect(corrected.carePlan.products.plans[0]?.items?.[0]).toEqual({ ...plan.items[0]!, preparation: "Mix 1 sachet in 150 mL water and consume immediately after preparation." });
  expect(plan.items[0]!.preparation).toBe(legacyPreparation);
  expect(corrected.carePlan.products.plans[0]?.items?.[0]).not.toHaveProperty("unit");
  plan.items[0]!.productName = "Nourish";
  plan.productNames = ["Nourish"];
  expect(matchedReportPacket(definition, facts, "moderate", facts.assessmentDate).carePlan.products.plans[0]?.items?.[0]?.preparation).toBe(legacyPreparation);
  plan.items[0]!.productName = "Invigour";
  plan.productNames = ["Invigour"];
  plan.items[0]!.preparation = "Mix 2 sachets in 200 mL water.";
  expect(matchedReportPacket(definition, facts, "moderate", facts.assessmentDate).carePlan.products.plans[0]?.items?.[0]?.preparation).toBe("Mix 2 sachets in 200 mL water.");
});

test("a matched planned-surgery reminder reaches the report without a selected product plan", async () => {
  const { buildDeterministicReportFallback } = await import("./report-fallback");
  const definition = createFinalAssessmentTemplate("Planned surgery reminder");
  const classification = { id: "moderate", label: "Moderate Risk" };
  const facts = reportContentRequestSchema.parse({ assessmentReference: "a", resultReference: "r", idempotencyKey: "planned-surgery", facts: {
    reviewedScore: 23, treatmentTypeIds: [], drugClassIds: [], confirmedToxicityIds: [], assessmentDate: "2026-10-15",
    cancerTypeId: "cancer_1", dietPreferenceId: "non_vegetarian",
    surgicalStatusId: "cancer_surgical_status_planned", plannedSurgeryDate: "2026-10-22",
  } }).facts;
  const reminderId = "rule:exception:surgery_planned_liss";
  const guidance = matchedReportPacket(definition, facts, classification.id, facts.assessmentDate);
  expect(guidance.carePlan.products).toMatchObject({ status: "none", plans: [], catalog: [],
    notes: [{ kind: "surgery_planned_liss" }] });

  const evidence = reportEvidence(definition, facts, classification, guidance);
  expect(requiredCoverageSources(evidence)).toContainEqual(expect.objectContaining({
    id: reminderId, field: "treatmentAdvice", text: "Planned surgery: Start Liss WH only after surgery.",
  }));
  expect(evidence.some(row => row.id.startsWith("rule:product:"))).toBe(false);
  const fallback = buildDeterministicReportFallback({ facts, classification, guidance, evidence });
  expect(fallback.narrative.treatmentAdvice.evidenceIds).toContain(reminderId);
  const text = fallback.narrative.treatmentAdvice.text.replaceAll("**", "");
  expect(text).toContain("Start Liss WH only after surgery.");
  expect(text.match(/Liss WH/g)).toHaveLength(1);
  expect(text).not.toContain("planned surgery date");
  expect(text).not.toMatch(/\b(?:sachets?|scoops?|per day)\b/i);

  for (const excludedFacts of [
    { ...facts, plannedSurgeryDate: "2026-10-23" },
    { ...facts, dietPreferenceId: "vegetarian" as const },
  ]) {
    const excluded = matchedReportPacket(definition, excludedFacts, classification.id, facts.assessmentDate);
    expect(excluded.carePlan.products.notes).toEqual([]);
  }
});

test("interpretation uses chart-aligned recorded history before the reported previous-month answer", async () => {
  const { buildDeterministicReportFallback } = await import("./report-fallback");
  const definition = createFinalAssessmentTemplate("Recorded weight comparison");
  const facts = reportContentRequestSchema.parse({ assessmentReference: "a", resultReference: "r", idempotencyKey: "history-comparison", facts: {
    observations: [{ id: "weight_loss_percent", value: "3.2" }],
    reviewedScore: 23, treatmentTypeIds: [], drugClassIds: [], confirmedToxicityIds: [], assessmentDate: "2026-10-15",
    assessmentAnswers: { previous_weight_kg: 62, current_weight_kg: 64 },
    weightComparison: { source: "assessment_history", previousWeightKg: 63, currentWeightKg: 64,
      previousDate: "2026-10-13", currentDate: "2026-10-15", changePercent: 100 / 63 },
  } }).facts;
  const guidance = matchedReportPacket(definition, facts, "moderate", facts.assessmentDate);
  const evidence = reportEvidence(definition, facts, { id: "moderate", label: "Moderate Risk" }, guidance);
  const weight = evidence.find(row => row.id === "fact:weight_direction")!.text;
  expect(weight).toContain("63 kg previously and 64 kg currently (1.6%)");
  expect(weight).not.toContain("1 month ago");
  expect(evidence.some(row => row.id === "fact:weight_loss_percent")).toBe(false);
  const result = buildDeterministicReportFallback({ facts, classification: { id: "moderate", label: "Moderate Risk" }, guidance, evidence });
  const paragraph = result.narrative.keyFindings.text.replace(/\*\*/g, "");
  expect(paragraph).toContain("from 63 to 64 kg, a 1.6% gain");
  expect(paragraph).not.toContain("62 kg");
  expect(paragraph).not.toMatch(/improved|one month ago/);
  expect(result.narrative.overallSummary.text).not.toContain("\n");
  expect(result.narrative.overallSummary.text).not.toMatch(/severe malnutrition|Your selected nutrition support is|Your nutritional status is/);
});

test("recorded weight history requires a real prior date, while reported previous-month comparison stays undated", () => {
  const input = { assessmentReference: "a", resultReference: "r", idempotencyKey: "date-check", facts: {
    reviewedScore: 23, treatmentTypeIds: [], drugClassIds: [], confirmedToxicityIds: [], assessmentDate: "2026-10-15",
    weightComparison: { source: "assessment_history", previousWeightKg: 63, currentWeightKg: 64, currentDate: "2026-10-15", changePercent: 1.6 },
  } };
  expect(reportContentRequestSchema.safeParse(input).success).toBe(false);
  expect(reportContentRequestSchema.safeParse({ ...input, facts: { ...input.facts,
    weightComparison: { ...input.facts.weightComparison, source: "reported_previous_weight", previousLabel: "Weight 1 Month Ago" } } }).success).toBe(true);
});

test("reused Vital IQ measurements retain their capture date and are explicitly historical in model evidence", () => {
  const definition = createFinalAssessmentTemplate("Historical measurement test");
  const facts = reportContentRequestSchema.parse({ assessmentReference: "copy", resultReference: "result", idempotencyKey: "historical", facts: {
    reviewedScore: 23, treatmentTypeIds: [], drugClassIds: [], confirmedToxicityIds: [], assessmentDate: "2026-10-23",
    observations: [{ id: "heart_rate", value: "75", measuredAt: "2026-10-01", measurementSource: "historical", sourceAssessmentReference: "ASM-003545" }],
  } }).facts;
  const evidence = reportEvidence(definition, facts, { id: "moderate", label: "Moderate Risk" }, matchedReportPacket(definition, facts, "moderate", facts.assessmentDate));
  const observation = evidence.find(row => row.id === "fact:heart_rate")!;
  expect(observation.text).toContain("2026-10-01");
  expect(observation.text).toContain("Historical measurement reused");
  expect(observation.text).toContain("not a new scan or a current measurement");
  expect(observation.text).not.toContain("ASM-003545");
});
