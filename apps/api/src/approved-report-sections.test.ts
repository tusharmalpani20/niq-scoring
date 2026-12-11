import { expect, test } from "bun:test";
import { createFinalAssessmentTemplate } from "@niq-scoring/contracts/final-assessment-template";
import { emptyToxicityGuidance, TOXICITY_WORKBOOK_STATUSES } from "@niq-scoring/contracts/toxicity-workbook";
import { eligibleClinicianToxicityOptions, matchedReportPacket, reportContentRequestSchema, reportEvidence, validateReportFacts } from "./report-content";
import { buildDeterministicReportFallback } from "./report-fallback";

const chemotherapy = "current_cancer_treatment_chemotherapy";
const kidneyDisease = "co_morbidities_kidney_disease";
const date = "2026-11-28";
const kidneyFluidNote = "Fluid recommendations will be as per the nephrologist’s advice.";

function fixture() {
  const definition = createFinalAssessmentTemplate("Approved report");
  definition.reportGuidance!.nutrition.find(row => row.riskCategoryId === "moderate")!.targets = {
    energy: { min: 30, max: 35 }, protein: { min: 1.2, max: 1.5 }, fluids: { min: 30, max: 35 },
  };
  definition.reportGuidance!.nutritionTargetExceptions = {
    adjustedWeight: { minimumBmi: 30, idealWeightBmi: 25, weightDifferenceFactor: 0.25 },
    kidneyFluidNote,
    fluidRestrictionNote: "Does not apply to patients with a fluid restriction.",
    kidneyProteinRules: [
      { dialysisStatusId: "haemodialysis", protein: { min: 1.2, max: 1.5 } },
      { dialysisStatusId: "not_on_dialysis", ckdStages: { minStage: 3, maxStage: 5 }, protein: { min: 0.8, max: 1 } },
    ],
  };
  definition.carePlanGuidance!.nutritionCalculations = {
    glimBmi: {
      population: "global", requiresSixMonthWeight: true, ageCutoffYears: 70,
      underAgeCutoff: { severeBelow: 18.5, normalFrom: 20 },
      atOrAboveAgeCutoff: { severeBelow: 20, normalFrom: 22 },
    },
    cachexia: { requiresSixMonthWeight: true, noLossBand: "at_risk", cachexiaFromPercent: 5, cachexiaThroughPercent: 10 },
    weightProjection: {
      requiresCompleteInputs: true, horizonDays: 14,
      triggers: {
        minimumTreatments: 2, tumourTypeId: "tumour_type_metastatic_secondary",
        appetiteIds: ["appetite_status_reduced", "appetite_status_no_appetite"],
      }, noFlagsLossPercent: 0, oneFlagLossPercent: 2, multipleFlagsLossPercent: 5,
    },
  };
  definition.carePlanGuidance!.cycleGuidance = {
    guides: [{
      days: 21, overview: "Timing varies with the treatment schedule. Carboplatin can affect platelets. Immune-related effects can occur at any time.",
      phases: [{ label: "Hot zone", startDay: 1, endDay: 6 }, { label: "Nadir", startDay: 7, endDay: 14 }],
      sections: [
        { id: "taxanes", title: "1. Taxanes (paclitaxel, docetaxel)",
          panels: [
            { heading: "Pre-cycle", guidance: "Toxicities: Steroid-premedication hyperglycaemia (D0–2)" },
            { heading: "Hot zone", guidance: "TOXICITIES / WATCH\nFluid retention (docetaxel), acute nausea (peak D1–5), myalgia, extended effect (D25)" },
            { heading: "Nadir", guidance: "Toxicities: neutropenia, mucositis and diarrhoea (D5–12), taste change (D2–14), fluid retention (docetaxel)" },
          ] },
        { id: "parp_inhibitors", title: "PARP inhibitors",
          panels: [{ heading: "Nadir", guidance: "Different class." }] },
      ],
    }],
    references: [{ id: "1", text: "Cycle source 1" }],
  };
  const workbook = emptyToxicityGuidance();
  const variants = Object.fromEntries(TOXICITY_WORKBOOK_STATUSES.map(status => [status, {
    intervention: `Saved guidance for ${status}.`, escalation: "Report severe symptoms promptly.",
    actionOwner: "ONCOLOGIST: review", rationale: "This may reduce oral intake.", referenceIds: ["1"],
  }])) as (typeof workbook.rules)[number]["variants"];
  workbook.references = [{ id: "1", text: "Drug source 1" }, { id: "2", text: "Unmatched reference" }];
  workbook.rules = [
    { row: 5, classId: "taxanes", classLabel: "Taxanes", effect: "Mucositis", risk: { frequencyPoints: 3, intakeImpactPoints: 3 },
      variants, treatmentTypeId: chemotherapy },
    { row: 20, classId: "taxanes", classLabel: "Taxanes", effect: "Pemetrexed protocol premedication", risk: null,
      variants, treatmentTypeId: chemotherapy },
    { row: 97, classId: null, classLabel: "All cytotoxic chemotherapy", effect: "Neutropenia", risk: null,
      variants, treatmentTypeId: chemotherapy },
  ];
  definition.reportGuidance!.toxicityWorkbook = workbook;
  const facts = reportContentRequestSchema.parse({
    reportFormat: "approved_niq", assessmentReference: "synthetic", resultReference: "test-result", idempotencyKey: "test-request",
    facts: {
      reviewedScore: 21, drugClassIds: ["taxanes"], treatmentTypeIds: [chemotherapy], confirmedToxicityIds: [],
      ageYears: 70, bmi: 21, heightCm: 163, weightSixMonthsKg: 62, cycleDays: 21,
      tumourTypeIds: ["tumour_type_solid", "tumour_type_metastatic_secondary"],
      assessmentAnswers: { current_weight_kg: 56, appetite_status: "appetite_status_reduced" },
      assessmentDate: date, observations: [],
    },
  }).facts;
  return { definition, facts };
}

test("the approved report matches the selected cycle and workbook variant, with stable linked sources", () => {
  const { definition, facts } = fixture();
  const packet = matchedReportPacket(definition, facts, "moderate", date, [], "approved_niq");
  expect(packet.approvedSections).toMatchObject({
    version: 1,
    cycle: { days: 21, phases: [{ label: "Hot zone", endDay: 6 }, { label: "Nadir", startDay: 7 }],
      overview: "Timing varies with the treatment schedule. Immune-related effects can occur at any time.",
      sections: [{ title: "Taxanes", panels: expect.arrayContaining([
        { heading: "Nadir", guidance: "Toxicities: neutropenia, mucositis and diarrhoea (D5–12), taste change (D2–14)" },
        { heading: "Hot zone", guidance: "TOXICITIES / WATCH\nacute nausea (peak D1–5), myalgia, extended effect (D25)" },
      ]) }],
      windows: [
        { label: "Steroid-premedication hyperglycaemia", startDay: 0, endDay: 2, phase: "Pre-cycle", classLabel: "Taxanes" },
        { label: "Acute nausea", startDay: 1, endDay: 5, phase: "Hot zone", classLabel: "Taxanes", qualifier: "peak" },
        { label: "Taste change", startDay: 2, endDay: 14, phase: "Nadir", classLabel: "Taxanes" },
        { label: "Mucositis and diarrhoea", startDay: 5, endDay: 12, phase: "Nadir", classLabel: "Taxanes" },
      ],
      phaseEffects: [
        { label: "Myalgia", phase: "Hot zone", classLabel: "Taxanes" },
        { label: "Neutropenia", phase: "Nadir", classLabel: "Taxanes" },
      ] },
    drugClassRows: [
      { id: "workbook_5", classId: "taxanes", riskDots: 3, intervention: "Saved guidance for moderately_nourished.", referenceIds: ["drug:1"] },
      { id: "workbook_97", classId: null, effect: "Neutropenia", referenceIds: ["drug:1"] },
    ],
    references: [{ id: "drug:1", text: "Drug source 1" }, { id: "cycle:1", text: "Cycle source 1" }],
  });
  expect(packet.possibleToxicities.map(row => row.id)).toEqual(["workbook_5", "workbook_97"]);
  expect(packet.toxicityInterventions).toEqual([]);
  expect(eligibleClinicianToxicityOptions(definition, [chemotherapy], ["taxanes"]).map(row => row.id))
    .toEqual(["workbook_5", "workbook_97"]);
  expect(validateReportFacts(definition, { ...facts, confirmedToxicityIds: ["workbook_5"] })).toBe(true);
  expect(validateReportFacts(definition, { ...facts, confirmedToxicityIds: ["workbook_20"] })).toBe(false);
  expect(reportEvidence(definition, facts, { id: "moderate", label: "Moderate" }, packet).find(row => row.id === "possible:toxicity:workbook_5")?.text)
    .toContain("candidate: Mucositis");
  expect(matchedReportPacket(definition, { ...facts, drugClassIds: ["other"] }, "moderate", date, [], "approved_niq").possibleToxicities).toEqual([]);
});

test("the approved calculations use recorded inputs and leave missing or ineligible results absent", () => {
  const { definition, facts } = fixture();
  const result = matchedReportPacket(definition, facts, "moderate", date, [], "approved_niq").approvedSections;
  expect(result).toMatchObject({
    nutritionTargets: { energy: { perDay: { min: 1680, max: 1960 } }, weightBasis: "actual" },
    glimBmi: { band: "moderate_low_bmi", ageYears: 70 },
    cachexia: { band: "cachexia" },
    weightProjection: { horizonDays: 14, lossPercent: 5, baselineWeightKg: 56 },
  });
  expect(result?.weightProjection?.projectedWeightKg).toBeCloseTo(53.2, 5);
  const incomplete = matchedReportPacket(definition, { ...facts, weightSixMonthsKg: undefined, tumourTypeIds: undefined, cycleDays: undefined }, "moderate", date, [], "approved_niq").approvedSections;
  expect(incomplete).not.toHaveProperty("glimBmi");
  expect(incomplete).not.toHaveProperty("cachexia");
  expect(incomplete).not.toHaveProperty("weightProjection");
  expect(incomplete).not.toHaveProperty("cycle");
});

test("kidney protein uses the nutrition category unless a configured exception applies", () => {
  const { definition, facts } = fixture();
  definition.reportGuidance!.nutrition.find(row => row.riskCategoryId === "low")!.targets = {
    energy: { min: 25, max: 30 }, protein: { min: 1, max: 1.2 }, fluids: { min: 30, max: 35 },
  };
  const renal = { ...facts, coMorbidityIds: [kidneyDisease], kidneyDiseaseTypeId: "ckd" as const };
  const cases = [
    { dialysisStatusId: "not_on_dialysis", min: 56, max: 67.2 }, // CKD stage is unavailable.
    { dialysisStatusId: "peritoneal_dialysis", min: 56, max: 67.2 },
    { dialysisStatusId: undefined, min: 56, max: 67.2 },
    { dialysisStatusId: "haemodialysis", min: 67.2, max: 84 },
  ] as const;
  for (const { dialysisStatusId, min, max } of cases) {
    const targets = matchedReportPacket(definition, { ...renal, dialysisStatusId }, "low", date, [], "approved_niq").approvedSections?.nutritionTargets;
    expect(targets?.protein?.perDay).toEqual({ min, max });
    expect(targets?.energy?.perDay).toEqual({ min: 1400, max: 1680 });
    expect(targets).not.toHaveProperty("fluid");
    expect(targets?.notes).toEqual([kidneyFluidNote]);
  }
});

test("approved report guidance repeats the calculated protein target without changing the saved rule", () => {
  const { definition, facts } = fixture();
  const source = definition.reportGuidance!.toxicityWorkbook!.rules[0]!;
  const general = "• Maintain energy intake of approximately 25–30 kcal/kg/day and protein intake of 1–1.5 g/kg/day, with a protein source at each meal.";
  const classAdvice = "• Keep protein above 1 g protein/kg/day to support muscle.\n• A snack provides 6 g of protein per serving.\n• Protein should be individualised (1.2–1.5 g/kg) according to clinical condition.\n• Aim for 45 g protein/day.\n• Review if protein intake falls below 0.8 g/kg/day.\n• Retain the separate 0.5 g/kg/day dose specified by the care team.";
  const escalation = "• Escalate if protein intake falls below 0.7 g/kg/day.";
  const variant = { ...source.variants.well_nourished, intervention: classAdvice, escalation };
  source.variants.well_nourished = variant;
  definition.reportGuidance!.toxicityWorkbook!.rules.push({ ...source, row: 98, classId: null,
    effect: "Reduced intake · weight loss", variants: { ...source.variants, well_nourished: { ...variant, intervention: general } } });
  definition.reportGuidance!.nutrition.find(row => row.riskCategoryId === "low")!.targets = {
    energy: { min: 25, max: 30 }, protein: { min: 1, max: 1.2 }, fluids: { min: 30, max: 35 },
  };
  const classification = { id: "low", label: "Low Risk" };
  for (const [dialysisStatusId, expected, daily] of [["peritoneal_dialysis", "1–1.2", "56–67.2"], ["haemodialysis", "1.2–1.5", "67.2–84"]] as const) {
    const renal = { ...facts, coMorbidityIds: [kidneyDisease], dialysisStatusId };
    const packet = matchedReportPacket(definition, renal, classification.id, date, [], "approved_niq");
    expect(packet.approvedSections?.drugClassRows.find(row => row.id === "workbook_98")?.intervention)
      .toBe(general.replace("1–1.5 g/kg/day", `${expected} g/kg/day`));
    expect(packet.approvedSections?.drugClassRows[0]?.intervention)
      .toBe(classAdvice.replace("above 1 g protein/kg/day", `${expected} g protein/kg/day`)
        .replace("1.2–1.5 g/kg)", `${expected} g/kg/day)`).replace("45 g protein/day", `${daily} g protein/day`));
    expect(packet.approvedSections?.drugClassRows[0]?.escalation).toBe(escalation);
    const evidence = reportEvidence(definition, renal, classification, packet, { forModel: true });
    expect(evidence.find(item => item.id === "possible:toxicity:workbook_98")?.text)
      .toContain(`protein intake of ${expected} g/kg/day, with a protein source at each meal.`);
  }
  expect(definition.reportGuidance!.toxicityWorkbook!.rules.at(-1)?.variants.well_nourished.intervention).toBe(general);
  expect(source.variants.well_nourished.intervention).toBe(classAdvice);
});

test("a newly diagnosed assessment can show a weight projection before treatment", () => {
  const { definition, facts } = fixture();
  const beforeTreatment = {
    ...facts, treatmentStatusId: "treatment_status_newly_diagnosed",
    treatmentTypeIds: [], drugClassIds: [], tumourTypeIds: ["tumour_type_solid"], weightSixMonthsKg: undefined,
  };
  const sections = matchedReportPacket(definition, beforeTreatment, "moderate", date, [], "approved_niq").approvedSections;
  expect(sections?.weightProjection).toMatchObject({
    horizonDays: 14, lossPercent: 2, baselineWeightKg: 56,
  });
  expect(sections?.weightProjection?.projectedWeightKg).toBeCloseTo(54.88, 5);
  expect(sections).not.toHaveProperty("glimBmi");
});

test("weight projection preserves the recorded precision until the report formats it", () => {
  const { definition, facts } = fixture();
  const beforeTreatment = {
    ...facts, treatmentStatusId: "treatment_status_newly_diagnosed",
    treatmentTypeIds: [], drugClassIds: [], tumourTypeIds: ["tumour_type_solid"],
    assessmentAnswers: { current_weight_kg: 63.503, appetite_status: "appetite_status_normal" },
  };
  const project = (candidate: typeof beforeTreatment) =>
    matchedReportPacket(definition, candidate, "moderate", date, [], "approved_niq").approvedSections?.weightProjection;
  expect(project(beforeTreatment)).toEqual({
    horizonDays: 14, lossPercent: 0, baselineWeightKg: 63.503, projectedWeightKg: 63.503,
  });
  const reducedAppetite = project({ ...beforeTreatment, assessmentAnswers: {
    ...beforeTreatment.assessmentAnswers, appetite_status: "appetite_status_reduced",
  } });
  expect(reducedAppetite?.projectedWeightKg).toBeCloseTo(62.23294, 5);
});

test("the December GLIM results follow saved assessment options when six-month weight is recorded", () => {
  const { definition, facts } = fixture();
  const calculate = (answers: typeof facts.assessmentAnswers, weightSixMonthsKg?: number) => {
    const request = reportContentRequestSchema.parse({
      assessmentReference: "synthetic", resultReference: "test-result", idempotencyKey: "test-request",
      facts: { ...facts, assessmentAnswers: answers, weightSixMonthsKg },
    });
    expect(validateReportFacts(definition, request.facts)).toBe(true);
    return matchedReportPacket(definition, request.facts, "moderate", date, [], "approved_niq").approvedSections;
  };
  expect(calculate({ stage: "stage_metastatic" })).not.toHaveProperty("glimCriteria");
  definition.carePlanGuidance!.nutritionCalculations!.glimCriterionResults = true;
  const complete = calculate({
    stage: "stage_metastatic", dietary_symptoms: ["dietary_symptoms_muscle_loss"],
    appetite_status: "appetite_status_no_appetite", current_weight_kg: 56,
  }, 62);
  expect(complete).toMatchObject({
    glimCriteria: { inflammation: "met", muscleMass: "met", foodIntake: "met" },
    glimBmi: { band: "moderate_low_bmi" },
    cachexia: { band: "cachexia", cutoffs: { from: 5, through: 10 } },
  });
  const local = calculate({ stage: "stage_locally_advanced", appetite_status: "appetite_status_normal" }, 62);
  expect(local?.glimCriteria).toEqual({ inflammation: "likely", muscleMass: "not_recorded", foodIntake: "normal" });
  const incomplete = calculate({ stage: "stage_locally_advanced", appetite_status: "appetite_status_normal" });
  expect(incomplete).not.toHaveProperty("glimCriteria");
  expect(incomplete).not.toHaveProperty("glimBmi");
  expect(incomplete).not.toHaveProperty("cachexia");
  expect(calculate({ stage: "stage_localized", appetite_status: "appetite_status_reduced" }, 62)?.glimCriteria)
    .toEqual({ inflammation: "likely", muscleMass: "not_recorded", foodIntake: "met" });
  expect(calculate(undefined, 62)?.glimCriteria)
    .toEqual({ inflammation: "not_recorded", muscleMass: "not_recorded", foodIntake: "not_recorded" });
});

test("cardiac fluid guidance withholds the default range and retains the kidney-specific rules when both apply", () => {
  const { definition, facts } = fixture();
  const cardiac = "co_morbidities_cardiac_disease";
  const targets = (coMorbidityIds: string[]) => matchedReportPacket(definition,
    { ...facts, coMorbidityIds, dialysisStatusId: "haemodialysis" }, "moderate", date, [], "approved_niq"
  ).approvedSections?.nutritionTargets;
  const general = targets([]);
  expect(general?.fluid?.perDay).toEqual({ min: 1680, max: 1960 });
  const cardiacTargets = targets([cardiac]);
  expect(cardiacTargets?.fluid).toBeUndefined();
  expect(cardiacTargets?.energy).toEqual(general?.energy);
  expect(cardiacTargets?.protein).toEqual(general?.protein);
  expect(cardiacTargets?.notes).toEqual(["Sodium and fluid advice is individualised and set with the oncologist or cardiologist."]);
  expect(targets([cardiac, kidneyDisease])).toEqual(targets([kidneyDisease]));
});

test("cycle actions use the recorded guide and the matching workbook class, preserving escalation timing", () => {
  const { definition, facts } = fixture();
  const workbook = definition.reportGuidance!.toxicityWorkbook!;
  const taxanes = workbook.rules[0]!;
  const allClasses = workbook.rules.find(row => row.row === 97)!;
  const variant = (intervention: string, escalation = "") => ({
    ...taxanes.variants, moderately_nourished: { ...taxanes.variants.moderately_nourished, intervention, escalation },
  });
  workbook.rules.push({
    ...taxanes, row: 10, effect: "Nausea · vomiting",
    variants: variant("• Antiemetic prophylaxis follows emetic risk and is prescribed by the oncologist.\n• Small, frequent, bland meals."),
  });
  allClasses.variants = variant("• Follow standard food-safety practice (hand hygiene, thoroughly cooked food, safe storage).",
    "• RED FLAG: Fever of 100°F or above: consult the oncologist immediately for treatment.");
  const guide = definition.carePlanGuidance!.cycleGuidance!.guides[0]!;
  guide.phases.push({ label: "Pre-cycle", startDay: 15, endDay: 21 });
  guide.sections[0]!.panels[2]!.guidance = "Toxicities: Mucositis, neutropenia";
  const getCycle = (input = facts) => matchedReportPacket(definition, input, "moderate", date, [], "approved_niq").approvedSections?.cycle;
  expect(getCycle()?.actions).toEqual([
    { phase: "Pre-cycle", label: "Nausea prevention", text: "Antiemetic prophylaxis follows emetic risk and is prescribed by the oncologist.", referenceIds: ["drug:1"] },
    { phase: "Hot zone", label: "If nausea occurs", text: "Small, frequent, bland meals.", referenceIds: ["drug:1"] },
    { phase: "Nadir", label: "Food safety", text: "Follow standard food-safety practice (hand hygiene, thoroughly cooked food, safe storage).", referenceIds: ["drug:1"] },
    { phase: "Nadir", label: "Fever at any time", text: "Fever of 100°F or above: consult the oncologist immediately for treatment.", referenceIds: ["drug:1"] },
  ]);
  expect(getCycle({ ...facts, cycleDays: undefined })).toBeUndefined();
  expect(getCycle({ ...facts, cycleDays: 14 })).toBeUndefined();
  expect(getCycle({ ...facts, drugClassIds: ["other"] })).toBeUndefined();
  expect(getCycle({ ...facts, drugClassIds: [] })?.actions).toBeUndefined();
  for (const [days, nadirStart, nadirEnd] of [[14, 6, 10], [28, 7, 14]] as const) {
    definition.carePlanGuidance!.cycleGuidance!.guides.push({
      ...guide, days, phases: [
        { label: "Hot zone", startDay: 1, endDay: nadirStart - 1 },
        { label: "Nadir", startDay: nadirStart, endDay: nadirEnd },
        ...(days === 28 ? [{ label: "Recovery" as const, startDay: 15, endDay: 21 }] : []),
        { label: "Pre-cycle", startDay: days === 28 ? 22 : 11, endDay: days },
      ],
      sections: [{ ...guide.sections[0]!, panels: [...guide.sections[0]!.panels,
        { heading: "Recovery", guidance: "Gradual recovery of blood counts; monitor persistent toxicities." }] }],
    });
    const selected = getCycle({ ...facts, cycleDays: days });
    expect(selected?.days).toBe(days);
    expect(selected?.phases.find(phase => phase.label === "Nadir")?.startDay).toBe(nadirStart);
    expect(selected?.actions?.find(action => action.phase === "Recovery")?.text)
      .toBe(days === 28 ? "Monitor persistent toxicities." : undefined);
  }
});

test("across-cycle panels retain selected class effects and require checkpoint treatment", () => {
  const { definition, facts } = fixture();
  const guide = definition.carePlanGuidance!.cycleGuidance!.guides[0]!;
  const heading = "Late / cumulative across cycles";
  const checkpointClass = "immune_checkpoint_inhibitors";
  const immuneGuidance = "Toxicities: Immune-related colitis, thyroid dysfunction, hepatitis, diabetes, pneumonitis, myocarditis";
  guide.sections[0]!.panels.push({ heading, guidance: "Toxicities: Peripheral neuropathy, fluid retention (docetaxel), nail changes" });
  guide.sections.push(
    { id: "platinum", title: "Platinum agents", panels: [{ heading,
      guidance: "Toxicities: Neuropathy, magnesium and potassium loss, anaemia, renal effects" }] },
    { id: "checkpoint", title: "Checkpoint inhibitors", panels: [{ heading, guidance: immuneGuidance }] },
  );
  const selected = { ...facts, drugClassIds: ["taxanes", "platinum_agents", checkpointClass] };
  const getCycle = (input = selected) => matchedReportPacket(definition, input, "moderate", date, [], "approved_niq").approvedSections?.cycle;
  const chemoOnly = getCycle();
  expect(chemoOnly?.sections.flatMap(section => section.panels).filter(panel => panel.heading === heading))
    .toEqual([
      { heading, guidance: "Toxicities: Peripheral neuropathy, nail changes" },
      { heading, guidance: "Toxicities: Neuropathy, magnesium and potassium loss, anaemia, renal effects" },
    ]);
  const combined = getCycle({ ...selected, treatmentTypeIds: [chemotherapy, "current_cancer_treatment_immunotherapy"] });
  expect(combined?.sections.find(section => section.id === "checkpoint")?.panels).toEqual([{ heading, guidance: immuneGuidance }]);
  const noCheckpoint = getCycle({ ...selected, drugClassIds: ["taxanes"], treatmentTypeIds: [chemotherapy, "current_cancer_treatment_immunotherapy"] });
  expect(noCheckpoint?.sections.some(section => section.id === "checkpoint")).toBe(false);
});

test("cycle guidance retains a class-wide hydration check and preserves a named drug qualifier on its lab list", () => {
  const { definition, facts } = fixture();
  const cycle = definition.carePlanGuidance!.cycleGuidance!.guides[0]!;
  cycle.sections[0]!.panels[0]!.guidance = "Toxicities: Hydration status; baseline Mg, K and creatinine (cisplatin)";
  const section = matchedReportPacket(definition, facts, "moderate", date, [], "approved_niq").approvedSections?.cycle;
  expect(section?.sections[0]?.panels[0]?.guidance).toBe("Toxicities: Hydration status");
});

test("Monitor puts matched pre-cycle magnesium guidance in Follow-up", () => {
  const { definition, facts } = fixture();
  definition.carePlanGuidance!.cycleGuidance!.guides[0]!.sections.push({
    id: "platinum", title: "Platinum agents",
    panels: [{ heading: "Pre-cycle", guidance: "Toxicities: Hydration status, baseline Mg" }],
  });
  const report = matchedReportPacket(definition, { ...facts, drugClassIds: ["platinum_agents"] },
    "moderate", date, [], "approved_niq").approvedSections;
  const magnesium = report?.monitoring?.measurements.find(row => row.id === "electrolytes");
  expect(magnesium).toEqual({ id: "electrolytes", parameter: "Magnesium",
    followUp: "Pre-cycle magnesium (platinum guidance).", referenceIds: ["cycle:1"] });
});

test("Monitor shows the matched nutrition steps and timing without importing unapproved sample thresholds", () => {
  const { definition, facts } = fixture();
  const workbook = definition.reportGuidance!.toxicityWorkbook!;
  const variants = (intervention: string, escalation: string) => Object.fromEntries(
    TOXICITY_WORKBOOK_STATUSES.map(status => [status, {
      intervention, escalation, actionOwner: "ONCOLOGIST: review", rationale: "", referenceIds: ["1"],
    }]),
  ) as (typeof workbook.rules)[number]["variants"];
  workbook.rules.push(
    { row: 98, classId: null, classLabel: "All cytotoxic classes", effect: "Reduced intake · weight loss",
      risk: null, treatmentTypeId: chemotherapy,
      variants: variants("• Stepwise: dietary counselling and an enriched diet, then medical nutrition, then enteral nutrition if oral intake remains inadequate.",
        "• Intake below 50% of requirement for more than 1 week, or 50–75% for more than 2 weeks: medical nutrition indicated.\n• Weight loss of 5% or more within 6 months (GLIM threshold).") },
    { row: 6, classId: "taxanes", classLabel: "Taxanes", effect: "Fluid retention", risk: null, treatmentTypeId: chemotherapy,
      variants: variants("• Daily morning weight on the same scale.\n• Sodium and fluid advice is individualised and set with the oncologist or cardiologist.\n• Assess intake and muscle mass, not weight alone.", "") },
    { row: 7, classId: "taxanes", classLabel: "Taxanes", effect: "Steroid-premedication hyperglycaemia", risk: null, treatmentTypeId: chemotherapy,
      variants: variants("• Glucose monitoring and any glucose-lowering treatment as directed by the oncologist.",
        "• Glucose above the target set by the oncologist, or thirst, frequent urination, blurred vision or vomiting.") },
    { row: 14, classId: "platinum_agents", classLabel: "Platinum agents", effect: "Nephrotoxicity", risk: null, treatmentTypeId: chemotherapy,
      variants: variants("• Use the plan set by the oncologist.", "• Serum creatinine rise of 0.3 mg/dL or more within 48 hours, reduced urine output or new oedema.") },
  );
  workbook.rules[0]!.variants = variants("• Monitor dietary intake and body weight, with dietitian review during each treatment cycle.", "");
  facts.assessmentAnswers!.dietary_intake = "dietary_intake_reduced";
  expect(validateReportFacts(definition, facts)).toBe(true);
  const monitor = matchedReportPacket(definition, facts, "moderate", date, [], "approved_niq").approvedSections?.monitoring;
  expect(monitor?.steps.map(step => step.key)).toEqual(["counselling", "oral", "enteral"]);
  expect(monitor?.steps[1]).toMatchObject({
    trigger: "Intake below 50% of requirement for more than 1 week, or 50–75% for more than 2 weeks: medical nutrition indicated.",
    referenceIds: ["drug:1"],
  });
  expect(monitor?.steps[2]).toMatchObject({ trigger: "If oral intake remains inadequate." });
  expect(monitor?.measurements).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "weight", baseline: "56 kg", followUp: expect.stringContaining("Daily morning weight") }),
    expect.objectContaining({ id: "intake", baseline: "Reduced Intake / less than usual", followUp: expect.stringContaining("each treatment cycle"), trigger: monitor?.steps[1]?.trigger }),
    expect.objectContaining({ id: "muscle_mass" }),
    expect.objectContaining({ id: "glucose", trigger: expect.stringContaining("target set by the oncologist") }),
  ]));
  expect(JSON.stringify(monitor)).not.toMatch(/creatinine|parenteral|below 60%|before cycle 2|250 mg/i);
  expect(monitor?.checklist).toContainEqual({ id: "fluid_sodium", label: "Confirm sodium and fluid advice with the oncologist or cardiologist." });
  const missing = matchedReportPacket(definition, { ...facts, assessmentAnswers: {} }, "moderate", date, [], "approved_niq").approvedSections;
  expect(missing?.monitoring?.measurements?.find(row => row.id === "weight")?.baseline).toBeUndefined();
  expect(missing?.monitoring?.measurements?.find(row => row.id === "intake")?.baseline).toBeUndefined();
  const other = matchedReportPacket(definition, { ...facts, drugClassIds: ["other"], treatmentTypeIds: [] },
    "moderate", date, [], "approved_niq").approvedSections;
  expect(other?.monitoring?.steps ?? []).toEqual([]);
  expect(other?.monitoring?.measurements).toEqual([
    { id: "weight", parameter: "Body weight", baseline: "56 kg", referenceIds: [] },
    { id: "intake", parameter: "Dietary intake", baseline: "Reduced Intake / less than usual", referenceIds: [] },
  ]);
});

test("Monitor shows each recorded baseline independently before treatment without a matching follow-up rule", () => {
  const { definition, facts } = fixture();
  const newlyDiagnosed = { ...facts, treatmentStatusId: "treatment_status_newly_diagnosed", drugClassIds: [], treatmentTypeIds: [] };
  const monitoring = (assessmentAnswers: typeof facts.assessmentAnswers) => matchedReportPacket(definition,
    { ...newlyDiagnosed, assessmentAnswers }, "moderate", date, [], "approved_niq").approvedSections?.monitoring;
  const weight = { id: "weight", parameter: "Body weight", baseline: "70 kg", referenceIds: [] };
  const intake = { id: "intake", parameter: "Dietary intake", baseline: "Normal Intake", referenceIds: [] };
  expect(monitoring({ current_weight_kg: 70, dietary_intake: "dietary_intake_normal" })?.measurements).toEqual([weight, intake]);
  expect(monitoring({ current_weight_kg: 70 })?.measurements).toEqual([weight]);
  expect(monitoring({ dietary_intake: "dietary_intake_normal" })?.measurements).toEqual([intake]);
  expect(monitoring({})).toEqual({ beforeTreatment: true, steps: [], measurements: [], checklist: [] });
});

test("before treatment Monitor keeps the supplement plan and ignores retained treatment rules", () => {
  const { definition, facts } = fixture();
  const report = matchedReportPacket(definition, {
    ...facts, cancerTypeId: "cancer_1", treatmentStatusId: "treatment_status_newly_diagnosed",
    assessmentAnswers: { ...facts.assessmentAnswers, dietary_intake: "dietary_intake_reduced" },
  }, "moderate", date, [], "approved_niq");
  expect(report.approvedSections?.monitoring).toMatchObject({ beforeTreatment: true, steps: [
    { key: "oral", guidance: "See Supplements for the selected plan.", included: true },
  ] });
  expect(report.approvedSections?.monitoring?.measurements.map(row => row.id)).toEqual(["weight", "intake"]);
  expect(report.approvedSections?.monitoring?.treatmentChecks).toBeUndefined();
});

test("Monitor uses only the selected drug class and nutrition status for treatment checks", () => {
  const { definition, facts } = fixture();
  const workbook = definition.reportGuidance!.toxicityWorkbook!;
  const targeted = "current_cancer_treatment_targeted";
  const classes = ["tyrosine_kinase_inhibitors", "cdk4_6_inhibitors"];
  const rule = (row: number, classId: string, classLabel: string): (typeof workbook.rules)[number] => ({
    ...workbook.rules[0]!, row, classId, classLabel, treatmentTypeId: targeted, effect: "Decreased appetite · weight loss",
    variants: { ...workbook.rules[0]!.variants, moderately_nourished: {
      intervention: "• Small, frequent meals.\n• Dietitian review each cycle.\n• In moderately malnourished: Weekly weight and intake review.\n• In well nourished: Monitor weight weekly.",
      escalation: "• Report low intake to the oncology team.\n• Check specifically for cabozantinib toxicity.",
      actionOwner: "ONCOLOGIST: Review persistent weight loss.\nDIETITIAN: Encourage adequate fluids and monitor weight and intake.", rationale: "", referenceIds: ["1"],
    } },
  });
  workbook.rules.push(rule(51, classes[0]!, "Tyrosine kinase inhibitors"), rule(59, classes[1]!, "CDK4/6 inhibitors"));
  const getMonitor = (drugClassIds: string[], treatmentTypeIds = [targeted]) => matchedReportPacket(definition, {
    ...facts, drugClassIds, treatmentTypeIds, treatmentStatusId: "treatment_status_under_treatment",
  }, "moderate", date, [], "approved_niq").approvedSections?.monitoring;
  expect(getMonitor([classes[0]!])?.treatmentChecks).toEqual([{
    id: "workbook_51", treatmentLabel: "Tyrosine kinase inhibitors", effect: "Decreased appetite · weight loss",
    checks: ["Dietitian review each cycle.", "In moderately malnourished: Weekly weight and intake review.", "ONCOLOGIST: Review persistent weight loss.",
      "DIETITIAN: Encourage adequate fluids and monitor weight and intake."],
    escalations: ["Report low intake to the oncology team."], referenceIds: ["drug:1"],
  }]);
  expect(getMonitor([classes[0]!], ["current_cancer_treatment_immunotherapy"])?.treatmentChecks).toEqual([]);
});

test("Monitor uses the radiation guidance scoped to its matched nutrition category", () => {
  const { definition, facts } = fixture();
  const radiation = "current_cancer_treatment_radiation";
  const redFlag = "Persistent vomiting: prompt medical assessment.";
  const enteral = "If intake remains inadequate despite counselling, fortification and ONS, assess promptly for enteral nutrition.";
  const oncology = definition.carePlanGuidance!.oncology;
  oncology.radiotherapy = oncology.radiotherapy.map(row => ({ ...row, guidance: [
    ...(row.nutritionalStatus === "moderately_nourished" ? ["• Provide regular meals and 2–3 snacks; fortify foods and add ONS if intake is insufficient."] : []),
    "Monitoring and red-flag notes", `• Monitor weight and intake (${row.nutritionalStatus}).`,
    ...(row.nutritionalStatus === "severely_malnourished" ? [`• ${enteral}`] : []), `• ${redFlag}`,
  ].join("\n") }));
  const getMonitor = (risk: string) => matchedReportPacket(definition, {
    ...facts, treatmentTypeIds: [radiation], drugClassIds: [], treatmentStatusId: "treatment_status_under_treatment",
  }, risk, date, [], "approved_niq").approvedSections?.monitoring;
  expect(getMonitor("low")?.steps).toEqual([]);
  expect(getMonitor("moderate")?.steps.map(step => step.key)).toEqual(["oral"]);
  expect(getMonitor("high")?.steps).toMatchObject([{ key: "enteral", trigger: enteral }]);
  expect(getMonitor("high")?.treatmentChecks).toMatchObject([{ treatmentLabel: "Radiation therapy",
    checks: ["Monitor weight and intake (severely_malnourished)."], escalations: [redFlag] }]);
});

test("Monitor and interpretation use the updated chemotherapy wording by nutrition status", () => {
  const { definition, facts } = fixture();
  const workbook = definition.reportGuidance!.toxicityWorkbook!;
  const nutrition = "Initiate phase-specific nutritional supplementation to improve energy and protein intake and support nutritional recovery.";
  const counselling = "Provide individualised dietary counselling with emphasis on energy-dense, protein-rich meals and snacks.";
  const intake = "Energy intake below 50% of requirements for more than 1 week, or 50–75% for more than 2 weeks: escalate to medical nutrition therapy.";
  const enteral = "Persistent inability to meet nutritional requirements orally: consider enteral nutrition if oral nutritional support remains inadequate and the gastrointestinal tract is functional.";
  const oncologyReview = "ONCOLOGIST: Evaluate persistent reduced intake and unexplained weight loss; assess underlying causes and treatment-related toxicities.";
  const followUp = {
    low: "weight, dietary intake, appetite and nutrition-impact symptoms at every treatment cycle or clinically appropriate intervals.",
    moderate: "body weight, dietary intake, appetite, muscle mass and nutrition-impact symptoms regularly.",
    high: "body weight, muscle mass, dietary intake, hydration and relevant biochemical parameters closely.",
  };
  const variant = (intervention: string, escalation: string, check: string) => ({
    intervention: `${intervention}\n• Monitor ${check}`, escalation, actionOwner: oncologyReview, rationale: "", referenceIds: ["1"],
  });
  workbook.rules.push({ ...workbook.rules[0]!, row: 99, classId: null, classLabel: "All cytotoxic classes", effect: "Reduced intake · weight loss",
    variants: {
      well_nourished: variant("• Provide dietary counselling with emphasis on adequate energy, protein and micronutrient intake.", "", followUp.low),
      moderately_nourished: variant(`• ${nutrition}\n• ${counselling}`, `• ${intake}\n• ${enteral}`, followUp.moderate),
      severely_malnourished: variant("• Initiate intensive, individualised medical nutrition therapy to address nutritional deficits and prevent further weight and muscle loss.",
        "• Persistent inadequate oral intake despite dietary counselling and nutritional supplementation: consider enteral nutrition if the gastrointestinal tract is functional.", followUp.high),
    },
  });
  const getMonitor = (risk: string) => matchedReportPacket(definition, facts, risk, date, [], "approved_niq").approvedSections?.monitoring;
  expect(getMonitor("low")?.steps.map(step => step.key)).toEqual(["counselling"]);
  expect(getMonitor("moderate")?.steps).toMatchObject([{ key: "counselling", guidance: counselling },
    { key: "oral", guidance: nutrition, trigger: intake }, { key: "enteral", trigger: enteral }]);
  expect(getMonitor("high")?.steps.map(step => step.key)).toEqual(["oral", "enteral"]);

  const underTreatment = { ...facts, treatmentStatusId: "treatment_status_under_treatment" };
  for (const [id, check] of Object.entries(followUp)) {
    const classification = { id, label: `${id} risk` };
    const packet = matchedReportPacket(definition, underTreatment, id, date, [], "approved_niq");
    const evidence = reportEvidence(definition, underTreatment, classification, packet);
    const findings = buildDeterministicReportFallback({ facts: underTreatment, classification, guidance: packet, evidence }).narrative.keyFindings;
    expect(findings.text.replaceAll("**", "")).toEndWith(`Follow-up should include monitoring ${check}`);
    expect(findings.evidenceIds).toContain("interpretation:follow-up:workbook_99");
    expect(packet.approvedSections?.monitoring?.treatmentChecks?.find(row => row.id === "workbook_99")?.checks)
      .toEqual([`Monitor ${check}`, oncologyReview]);
  }
  for (const treatmentStatusId of ["treatment_status_post_treatment", "treatment_status_palliative_care"]) {
    const inactive = { ...facts, treatmentStatusId };
    const classification = { id: "low", label: "Low Risk" };
    const packet = matchedReportPacket(definition, inactive, classification.id, date, [], "approved_niq");
    expect(packet.approvedSections?.monitoring?.treatmentChecks?.find(row => row.id === "workbook_99")?.checks)
      .toEqual([`Monitor ${followUp.low}`]);
    expect(reportEvidence(definition, inactive, classification, packet).some(row => row.id.startsWith("interpretation:follow-up:"))).toBe(false);
  }
});

test("the approved EON phase map uses the selected cart and enabled treatment plans for its nutritional status", () => {
  const { definition, facts } = fixture();
  const assessment = { ...facts, treatmentStatusId: "treatment_status_newly_diagnosed", cancerTypeId: "cancer_1",
    plannedTreatmentStartDate: "2026-12-06" };
  const packet = (recorded = assessment) => matchedReportPacket(definition, recorded, "moderate", date, [], "approved_niq");
  expect(packet().approvedSections?.productPhaseMap).toEqual({
    commonProducts: ["Es-Invigour"],
    phases: [
      { stage: "pre_conditioning", products: ["Es Fortitude Nourish"], duration: "You can start these supplements 15 days before your treatment." },
      { stage: "during_treatment", products: ["Es Fortitude Protect"], duration: "Minimum 90 days during treatment" },
      { stage: "post_treatment", products: ["Es Fortitude Recover"], duration: "365 days or more after treatment" },
    ],
  });
  expect(packet({ ...assessment, drugClassIds: ["other"] }).approvedSections?.productPhaseMap).toBeUndefined();
  definition.carePlanGuidance!.products.plans.find(row => row.stage === "post_treatment" && row.nutritionalStatus === "moderately_nourished")!.enabled = false;
  const partial = packet().approvedSections?.productPhaseMap;
  expect(partial?.commonProducts).toEqual([]);
  expect(partial?.phases.map(row => row.stage)).toEqual(["pre_conditioning", "during_treatment"]);
});

test("the EON phase map displays Nourish for the pancreatic exception and the marker returns during treatment", () => {
  const { definition, facts } = fixture();
  const exception = definition.carePlanGuidance!.products.notes.find(row => row.kind === "pancreatic_nourish_exclusion")!;
  delete exception.phaseMapDisplay;
  const assessment = { ...facts, cancerTypeId: "cancer_6", treatmentStatusId: "treatment_status_newly_diagnosed" };
  const packet = (recorded = assessment) => matchedReportPacket(definition, recorded, "moderate", date, [], "approved_niq");
  const before = packet();
  expect(before.carePlan.products.plans[0]).toMatchObject({ stage: "pre_conditioning", items: [
    { productName: "Es-Invigour", quantityPerDay: 1 },
  ] });
  const during = packet({ ...assessment, treatmentStatusId: "treatment_status_under_treatment" });
  expect(during.carePlan.products.plans[0]).toMatchObject({ stage: "during_treatment", items: [
    { productName: "Es-Invigour", quantityPerDay: 1 }, { productName: "Es Fortitude Protect", quantityPerDay: 2 },
  ] });
  for (const { approvedSections } of [before, during]) {
    expect(approvedSections?.productPhaseMap?.commonProducts).toEqual(["Es-Invigour"]);
    expect(approvedSections?.productPhaseMap?.phases.map(phase => [phase.stage, phase.products, "hideCurrentMarker" in phase])).toEqual([
      ["pre_conditioning", ["Es Fortitude Nourish"], true],
      ["during_treatment", ["Es Fortitude Protect"], false],
      ["post_treatment", ["Es Fortitude Recover"], false],
    ]);
    expect(approvedSections?.productPhaseMap?.phases[0]).not.toHaveProperty("duration");
  }
  exception.enabled = false;
  expect(packet().approvedSections?.productPhaseMap?.phases[0]).not.toHaveProperty("hideCurrentMarker");
});

test("saved phase-map display overrides the inherited arrow and supplement settings without changing the plan", () => {
  const { definition, facts } = fixture();
  const assessment = { ...facts, cancerTypeId: "cancer_6", treatmentStatusId: "treatment_status_newly_diagnosed" };
  const exception = definition.carePlanGuidance!.products.notes.find(row => row.kind === "pancreatic_nourish_exclusion")!;
  const report = () => matchedReportPacket(definition, assessment, "moderate", date, [], "approved_niq");
  const approved = report();
  exception.phaseMapDisplay = { stage: "pre_conditioning", arrow: "show", supplement: { mode: "hide", productName: "Es Fortitude Nourish" } };
  const changed = report();
  expect(changed.carePlan.products.plans).toEqual(approved.carePlan.products.plans);
  expect(changed.approvedSections?.productPhaseMap?.phases[0]).toMatchObject({ stage: "pre_conditioning", products: [] });
  expect(changed.approvedSections?.productPhaseMap?.phases[0]).not.toHaveProperty("hideCurrentMarker");
  exception.phaseMapDisplay = null;
  expect(report().approvedSections?.productPhaseMap?.phases[0]).toEqual(changed.approvedSections?.productPhaseMap?.phases[0]);
});

test("a supplement explicitly shown in a phase can also appear in the shared band", () => {
  const { definition, facts } = fixture();
  const exception = definition.carePlanGuidance!.products.notes.find(row => row.kind === "pancreatic_nourish_exclusion")!;
  exception.phaseMapDisplay = { stage: "pre_conditioning", arrow: "hide", supplement: { mode: "show", productName: "Es-Invigour" } };
  const assessment = { ...facts, cancerTypeId: "cancer_6", treatmentStatusId: "treatment_status_newly_diagnosed" };
  const map = matchedReportPacket(definition, assessment, "moderate", date, [], "approved_niq").approvedSections?.productPhaseMap;
  expect(map?.commonProducts).toEqual(["Es-Invigour"]);
  expect(map?.phases[0]).toMatchObject({ stage: "pre_conditioning", products: ["Es-Invigour"], hideCurrentMarker: true });
  expect(map?.phases[1]?.products).toEqual(["Es Fortitude Protect"]);
});

test("the EON phase map displays Protect for the leukaemia exception while the prescription uses Invigour", () => {
  const { definition, facts } = fixture();
  const assessment = { ...facts, cancerTypeId: "cancer_19", treatmentStatusId: "treatment_status_newly_diagnosed",
    treatmentTypeIds: [], drugClassIds: [] };
  const packet = matchedReportPacket(definition, assessment, "moderate", date, [], "approved_niq");
  expect(packet.carePlan.products.plans[0]).toMatchObject({ stage: "pre_conditioning", items: [
    { productName: "Es-Invigour", quantityPerDay: 1 }, { productName: "Es Fortitude Nourish", quantityPerDay: 2 },
  ] });
  const during = matchedReportPacket(definition, {
    ...assessment, treatmentStatusId: "treatment_status_under_treatment", treatmentTypeIds: [chemotherapy],
  }, "moderate", date, [], "approved_niq");
  expect(during.carePlan.products.plans[0]).toMatchObject({ stage: "during_treatment", items: [
    { productName: "Es-Invigour", quantityPerDay: 2, timesPerDay: 2 },
  ] });
  expect(during.carePlan.products.plans[0]?.duration).toBe("At least 90 days during treatment");
  for (const { approvedSections } of [packet, during]) {
    expect(approvedSections?.productPhaseMap?.commonProducts).toEqual(["Es-Invigour"]);
    expect(approvedSections?.productPhaseMap?.phases.map(phase => [phase.stage, phase.products, "hideCurrentMarker" in phase])).toEqual([
      ["pre_conditioning", ["Es Fortitude Nourish"], false],
      ["during_treatment", ["Es Fortitude Protect"], true],
      ["post_treatment", ["Es Fortitude Recover"], false],
    ]);
    expect(approvedSections?.productPhaseMap?.phases[1]).not.toHaveProperty("duration");
  }
});

test("surgical phase maps only add Liss WH when it is in the matched prescription", () => {
  const { definition, facts } = fixture();
  const assessment = { ...facts, cancerTypeId: "cancer_1", surgicalStatusId: "cancer_surgical_status_done", surgeryDate: date };
  const packet = (dietPreferenceId: "vegetarian" | "non_vegetarian") =>
    matchedReportPacket(definition, { ...assessment, dietPreferenceId }, "moderate", date, [], "approved_niq");
  const vegetarian = packet("vegetarian");
  expect(vegetarian.carePlan.products.plans[0]).toMatchObject({ stage: "surgical", items: [
    { productName: "Es-Invigour", quantityPerDay: 2 },
  ] });
  const nonVegetarian = packet("non_vegetarian");
  expect(nonVegetarian.carePlan.products.plans[0]).toMatchObject({ stage: "surgical", items: [{ productName: "Liss WH", quantityPerDay: 2 }] });
  const treatmentMap = {
    commonProducts: ["Es-Invigour"], phases: [
      { stage: "pre_conditioning", products: ["Es Fortitude Nourish"] },
      { stage: "during_treatment", products: ["Es Fortitude Protect"] },
      { stage: "post_treatment", products: ["Es Fortitude Recover"] },
    ],
  };
  expect(vegetarian.approvedSections?.productPhaseMap).toMatchObject(treatmentMap);
  expect(vegetarian.approvedSections?.productPhaseMap).toMatchObject({ ...treatmentMap, surgicalProducts: [], showSurgicalMarker: false });
  expect(nonVegetarian.approvedSections?.productPhaseMap).toMatchObject({ ...treatmentMap, surgicalProducts: ["Liss WH"], showSurgicalMarker: true });
  expect(vegetarian.carePlan.products.plans[0]?.duration).toBe(nonVegetarian.carePlan.products.plans[0]?.duration);
});

test("the approved report passes through saved supplement wording and blank calcium fields", () => {
  const { definition, facts } = fixture();
  const before = matchedReportPacket(definition, facts, "moderate", date, [], "approved_niq");
  expect(before.approvedSections?.otherSupplements).toBeUndefined();
  const saved = {
    entries: [
      { id: "b12", nutrient: "Vitamin B12", reason: "Saved reason.", action: "Saved action.", referenceIds: ["ref_13"] },
      { id: "calcium", nutrient: "Calcium", referenceIds: [] },
    ],
    references: [{ id: "ref_13", number: "13", text: "Saved micronutrient reference." }],
  };
  definition.carePlanGuidance!.otherSupplements = saved;
  expect(matchedReportPacket(definition, { ...facts, cancerTypeId: "cancer_1" }, "moderate", date, [], "approved_niq")
    .approvedSections?.otherSupplements).toEqual(saved);
  expect(matchedReportPacket(definition, facts, "moderate", date).approvedSections).toBeUndefined();
});

test("the approved packet resolves the pinned Calcium reference without publishing the internal workbook", () => {
  const { definition, facts } = fixture();
  const calcium = { id: "calcium", nutrient: "Calcium", reason: "Saved calcium guidance.", referenceIds: ["calcium-ref"] };
  const internalSource = "NIQ_Report_Format_Cosmetic_Changes_Rule_Set.xlsx, consilidated sheet!D11, cites Reference 16.";
  const saved = { entries: [calcium], references: [{ id: "calcium-ref", number: "16", text: internalSource }] };
  definition.carePlanGuidance!.otherSupplements = saved;
  const supplements = matchedReportPacket(definition, { ...facts, cancerTypeId: "cancer_1" }, "moderate", date, [], "approved_niq")
    .approvedSections?.otherSupplements;
  expect(supplements).toEqual({
    entries: [calcium],
    references: [{ id: "calcium-ref", number: "16",
      text: "Longvah T, et al. Indian Food Composition Tables 2017. National Institute of Nutrition, Hyderabad." }],
  });
  expect(saved.references[0]?.text).toBe(internalSource);
});

test("the approved report has nutrition guidance and no supplement suggestions when cancer type is unknown", () => {
  const { definition, facts } = fixture();
  definition.carePlanGuidance!.otherSupplements = {
    entries: [{ id: "b12", nutrient: "Vitamin B12", action: "Saved action.", referenceIds: [] }], references: [],
  };
  for (const cancerTypeId of [undefined, "cancer_unknown"]) {
    const assessment = { ...facts, cancerTypeId, treatmentStatusId: "treatment_status_under_treatment" };
    const classification = { id: "moderate", label: "Moderate Risk" };
    expect(validateReportFacts(definition, assessment)).toBe(true);
    const guidance = matchedReportPacket(definition, assessment, classification.id, date, [], "approved_niq");
    expect(guidance.carePlan.products).toMatchObject({ status: "facts_required", plans: [], notes: [], catalog: [] });
    expect(guidance.approvedSections?.productPhaseMap).toBeUndefined();
    expect(guidance.approvedSections?.otherSupplements).toBeUndefined();
    expect(guidance.approvedSections?.monitoring?.measurements?.some(row => row.id === "micronutrients")).not.toBe(true);
    const evidence = reportEvidence(definition, assessment, classification, guidance);
    const fallback = buildDeterministicReportFallback({ facts: assessment, classification, guidance, evidence });
    expect(fallback.guidance.approvedSections?.nutritionTargets).toBeDefined();
    expect(fallback.narrative.overallSummary.text).not.toBe("");
    expect(fallback.narrative.treatmentAdvice.text).not.toContain("Es-Invigour");
  }
});

test("ideal-body-weight adjustment uses the measured height and the selected risk band", () => {
  const { definition, facts } = fixture();
  const adjusted = { ...facts, heightCm: 160, bmi: undefined, assessmentAnswers: { current_weight_kg: 100 } };
  const targets = matchedReportPacket(definition, adjusted, "moderate", date, [], "approved_niq").approvedSections?.nutritionTargets;
  expect(targets).toMatchObject({
    weightKg: 73, weightBasis: "adjusted",
    energy: { perDay: { min: 2190, max: 2555 } }, protein: { perDay: { min: 87.6, max: 109.5 } },
  });
  const withoutHeight = matchedReportPacket(definition, { ...adjusted, bmi: 39.1, heightCm: undefined }, "moderate", date, [], "approved_niq");
  expect(withoutHeight.approvedSections).not.toHaveProperty("nutritionTargets");
});

test("reported fallback advice cites the exact matched symptom and its class source", () => {
  const { definition, facts } = fixture();
  const classification = { id: "moderate", label: "Moderate risk" };
  const result = (symptomId: string) => {
    const recorded = { ...facts, assessmentAnswers: { ...facts.assessmentAnswers, dietary_symptoms: [symptomId] } };
    const guidance = matchedReportPacket(definition, recorded, classification.id, date, [], "approved_niq");
    const evidence = reportEvidence(definition, recorded, classification, guidance);
    return buildDeterministicReportFallback({ facts: recorded, classification, guidance, evidence }).narrative.effectsAdvice;
  };
  expect(result("dietary_symptoms_mouth_sores").evidenceIds).toEqual([
    "possible:toxicity:workbook_5", "fact:assessment_dietary_symptoms_dietary_symptoms_mouth_sores",
  ]);
  expect(result("dietary_symptoms_dry_mouth")).toEqual({ text: "", evidenceIds: [] });
});

test("reporting one symptom does not move advice only for a co-listed symptom into reported care", () => {
  const { definition, facts } = fixture();
  const example = definition.reportGuidance!.toxicityWorkbook!.rules[0]!;
  example.effect = "Nausea · vomiting";
  example.variants.moderately_nourished.intervention = "For nausea, choose bland meals.\nFor vomiting, take small sips of fluids.";
  const recorded = { ...facts, assessmentAnswers: { ...facts.assessmentAnswers, dietary_symptoms: ["dietary_symptoms_nausea"] } };
  const classification = { id: "moderate", label: "Moderate risk" };
  const guidance = matchedReportPacket(definition, recorded, classification.id, date, [], "approved_niq");
  const evidence = reportEvidence(definition, recorded, classification, guidance);
  const fallback = buildDeterministicReportFallback({ facts: recorded, classification, guidance, evidence });
  expect(fallback.narrative.effectsAdvice.text.replaceAll("**", "")).toContain("For nausea, choose bland meals.");
  expect(fallback.narrative.effectsAdvice.text).not.toContain("vomiting");
  const watch = fallback.guidance.possibleToxicities.find(row => row.id === "workbook_5");
  expect(watch?.summary).toContain("If this effect occurs");
  expect(watch?.summary).toContain("vomiting");
});

test("approved workbook handout preserves complete urgent patient messages and leaves trigger-only thresholds to clinicians", () => {
  const { definition, facts } = fixture();
  const workbook = definition.reportGuidance!.toxicityWorkbook!;
  const fever = "Fever of 100°F or above: consult the oncologist immediately for treatment.";
  const mucositis = workbook.rules[0]!;
  const neutropenia = workbook.rules[2]!;
  const escalation = [
    "• Unable to swallow or drink.",
    "• Diarrhoea of 4 or more stools per day over baseline, blood in stool or dehydration.",
    `• RED FLAG: ${fever}`,
    "Notify the treating team at the next contact.",
    "If creatinine rises, consult the clinician immediately.",
  ].join("\n");
  mucositis.variants = { ...mucositis.variants,
    moderately_nourished: { ...mucositis.variants.moderately_nourished, escalation } };
  neutropenia.variants = { ...neutropenia.variants,
    moderately_nourished: { ...neutropenia.variants.moderately_nourished, escalation: `• RED FLAG: ${fever}` } };
  const classification = { id: "moderate", label: "Moderate risk" };
  const guidance = matchedReportPacket(definition, facts, classification.id, date, [], "approved_niq");
  const evidence = reportEvidence(definition, facts, classification, guidance);
  const result = buildDeterministicReportFallback({ facts, classification, guidance, evidence });
  expect(result.narrative.redFlagsAdvice?.text.replaceAll("**", "")).toBe(fever);
  expect(result.narrative.redFlagsAdvice?.evidenceIds).toEqual(["possible:toxicity:workbook_5", "possible:toxicity:workbook_97"]);
  expect(result.guidance.approvedSections?.drugClassRows[0]?.escalation).toContain("Unable to swallow or drink.");
  expect(result.guidance.approvedSections?.drugClassRows[0]?.escalation).toContain("If creatinine rises, consult the clinician immediately.");
});

test("approved workbook handout adds the matched neuropathy warning alongside existing warnings", () => {
  const { definition, facts } = fixture();
  const workbook = definition.reportGuidance!.toxicityWorkbook!;
  const base = workbook.rules[0]!;
  const reportingNote = "Report this to the oncologists team for appropriate treatment";
  const palpitations = "Low magnesium or potassium raises arrhythmia risk, particularly with cardiac disease: report palpitations at once.";
  const reducedUrine = "Serum creatinine rise of 0.3 mg/dL or more within 48 hours (KDIGO definition of AKI), reduced urine output or new oedema.";
  const neuropathy = "New or worsening numbness or tingling, fine-motor loss (buttons, writing), unsteady gait or falls";
  const persistentNumbness = "Persistent numbness, functional impairment or falls";
  base.effect = "Peripheral neuropathy";
  base.variants = { ...base.variants, moderately_nourished: { ...base.variants.moderately_nourished,
    escalation: `• ${neuropathy}.\n• Severe neuropathy requires treatment review by the oncologist.\nNotify: ${reportingNote}` } };
  workbook.rules.push(...[[13, "Hypomagnesaemia · K, Ca loss", palpitations], [14, "Nephrotoxicity", reducedUrine],
    [15, "Cold dysaesthesia · neuropathy", `${persistentNumbness}.`]].map(([row, effect, trigger]) => ({
    ...base, row: Number(row), effect: String(effect), classId: "platinum_agents", classLabel: "Platinum agents",
    variants: { ...base.variants, moderately_nourished: { ...base.variants.moderately_nourished, escalation: `• ${trigger}\n${reportingNote}` } },
  })));
  const recorded = { ...facts, drugClassIds: ["taxanes", "platinum_agents"] };
  const classification = { id: "moderate", label: "Moderate risk" };
  const guidance = matchedReportPacket(definition, recorded, classification.id, date, [], "approved_niq");
  const evidence = reportEvidence(definition, recorded, classification, guidance);
  const result = buildDeterministicReportFallback({ facts: recorded, classification, guidance, evidence });
  const warnings = result.narrative.redFlagsAdvice!.text.replaceAll("**", "");
  expect(warnings).toContain(`${neuropathy}: report this to your oncology team.`);
  expect(warnings).toContain(`${persistentNumbness}: report this to your oncology team.`);
  expect(warnings).toContain(palpitations);
  expect(warnings).toContain("Reduced urine output or new swelling: report this to your oncology team.");
  expect(warnings).not.toContain("0.3 mg/dL");
  expect(result.narrative.redFlagsAdvice!.evidenceIds).toEqual([
    "possible:toxicity:workbook_13", "possible:toxicity:workbook_5", "possible:toxicity:workbook_14", "possible:toxicity:workbook_15",
  ]);
});
