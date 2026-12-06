import { approvedLine, type RuleRow, type SourceText } from "./approved-report-source-lines";
type Measurement = {
  id: string;
  parameter: string;
  baseline?: string;
  followUp?: string;
  trigger?: string;
  referenceIds?: string[];
};
type Step = {
  key: "counselling" | "oral" | "enteral" | "parenteral";
  guidance?: string;
  trigger?: string;
  included?: boolean;
  referenceIds?: string[];
};
type CycleGuide = {
  sections: { title: string; panels: { heading: string; guidance: string }[] }[];
  referenceIds: string[];
};

function sources(...items: (SourceText | undefined)[]) {
  return [...new Set(items.flatMap(item => item?.referenceIds ?? []))];
}

export function buildApprovedMonitoring(input: {
  rows: readonly RuleRow[];
  cycle: CycleGuide | undefined;
  supplementEntries: readonly { nutrient: string; action?: string | undefined }[] | undefined;
  currentWeightKg: number | undefined;
  dietaryIntake: string | undefined;
  productsSelected: boolean;
  swallowingDifficulty: boolean;
}) {
  const { rows, cycle, supplementEntries, currentWeightKg, dietaryIntake, productsSelected, swallowingDifficulty } = input;
  const find = (pattern: RegExp) => approvedLine(rows, "intervention", pattern);
  const reducedIntake = rows.filter(row => row.classId === null && /^reduced intake · weight loss$/iu.test(row.effect));
  const stagedCare = approvedLine(reducedIntake, "intervention",
    /^Stepwise: dietary counselling and an enriched diet, then medical nutrition, then enteral nutrition if oral intake remains inadequate\.$/iu);
  const intakeTrigger = approvedLine(reducedIntake, "escalation", /^Intake below .+?: medical nutrition indicated\.$/iu);
  const weightTrigger = approvedLine(reducedIntake, "escalation", /^Weight loss of .+ \(GLIM threshold\)\.$/iu);
  const steps: Step[] = [];
  // The workbook sets a trigger for medical nutrition as a whole. The cart
  // selection indicates a plan only and cannot establish an intake threshold.
  if (stagedCare) steps.push({ key: "counselling", guidance: "Dietary counselling and an enriched diet.", referenceIds: stagedCare.referenceIds });
  if (stagedCare || intakeTrigger || productsSelected) steps.push({
    key: "oral", ...(stagedCare ? { guidance: "After dietary counselling and an enriched diet." }
      : productsSelected ? { guidance: "See Supplements for the selected plan." } : {}),
    ...(intakeTrigger ? { trigger: intakeTrigger.text } : {}),
    ...(productsSelected ? { included: true } : {}),
    referenceIds: sources(stagedCare, intakeTrigger),
  });
  if (stagedCare) steps.push({ key: "enteral", trigger: "If oral intake remains inadequate.", referenceIds: stagedCare.referenceIds });

  const eachCycle = find(/^Monitor dietary intake and body weight, with dietitian review during each treatment cycle\.$/iu);
  const morningWeight = find(/^Daily morning weight on the same scale\.$/iu);
  const muscleMass = find(/^Assess intake and muscle mass, not weight alone\.$/iu);
  const mineralTrigger = approvedLine(rows, "escalation", /^Abnormal Mg, K or Ca on laboratory review by the oncologist\.$/iu);
  const creatinine = approvedLine(rows, "escalation", /^Serum creatinine rise of .+ within .+reduced urine output or new oedema\.$/iu);
  const glucose = find(/^Glucose monitoring and any glucose-lowering treatment as directed by the oncologist\.$/iu);
  const glucoseTrigger = approvedLine(rows, "escalation", /^Glucose above the target set by the oncologist, or .+\.$/iu);
  const fluidSodium = find(/^Sodium and fluid advice is individualised and set with the oncologist or cardiologist\.$/iu);
  const platinum = cycle?.sections.find(section => /^platinum agents$/iu.test(section.title));
  const baselineMg = platinum?.panels.some(panel => /^pre-cycle\b/iu.test(panel.heading) && /\bbaseline Mg\b/iu.test(panel.guidance));
  const cycleMinerals = mineralTrigger && supplementEntries?.some(entry =>
    /^magnesium · potassium$/iu.test(entry.nutrient) && /^Replace per each-cycle labs\.?$/iu.test(entry.action ?? ""));
  const mineralFollowUp = [
    baselineMg && "Pre-cycle magnesium (platinum guidance).",
    cycleMinerals && "Use each-cycle lab results to guide magnesium and potassium replacement.",
  ].filter(Boolean).join(" ");
  const routineReview = eachCycle ? "Dietitian review during each treatment cycle." : undefined;
  const weightFollowUp = [routineReview, morningWeight && `Fluid-retention guidance: ${morningWeight.text}`].filter(Boolean).join(" ");

  const measurements: Measurement[] = [];
  if (currentWeightKg || eachCycle || morningWeight || weightTrigger) measurements.push({
    id: "weight", parameter: "Body weight",
    ...(currentWeightKg ? { baseline: `${currentWeightKg} kg` } : {}),
    ...(weightFollowUp ? { followUp: weightFollowUp } : {}),
    ...(weightTrigger ? { trigger: weightTrigger.text } : {}),
    referenceIds: sources(eachCycle, morningWeight, weightTrigger),
  });
  if (muscleMass) measurements.push({ id: "muscle_mass", parameter: "Muscle mass",
    followUp: muscleMass.text, referenceIds: muscleMass.referenceIds });
  if (dietaryIntake || eachCycle || intakeTrigger) measurements.push({ id: "intake", parameter: "Dietary intake",
    ...(dietaryIntake ? { baseline: dietaryIntake } : {}),
    ...(routineReview ? { followUp: routineReview } : {}), ...(intakeTrigger ? { trigger: intakeTrigger.text } : {}),
    referenceIds: sources(eachCycle, intakeTrigger) });
  if (creatinine) measurements.push({ id: "renal", parameter: "Renal function", trigger: creatinine.text, referenceIds: creatinine.referenceIds });
  if (baselineMg || mineralTrigger) measurements.push({
    id: "electrolytes", parameter: mineralTrigger ? "Magnesium, potassium and calcium" : "Magnesium",
    ...(mineralFollowUp ? { followUp: mineralFollowUp } : {}),
    ...(mineralTrigger ? { trigger: mineralTrigger.text } : {}),
    referenceIds: [...(mineralTrigger?.referenceIds ?? []), ...(baselineMg ? cycle?.referenceIds ?? [] : [])],
  });
  if (glucose || glucoseTrigger) measurements.push({ id: "glucose", parameter: "Blood glucose",
    ...(glucose ? { followUp: "As directed by the oncologist (steroid premedication guidance)." } : {}),
    ...(glucoseTrigger ? { trigger: glucoseTrigger.text } : {}), referenceIds: sources(glucose, glucoseTrigger) });
  const nutrientActions = (supplementEntries ?? []).filter(entry => entry.action &&
    /^(?:vitamin B12|vitamin D|iron · folate)$/iu.test(entry.nutrient));
  if (nutrientActions.length && (rows.length || productsSelected)) measurements.push({
    id: "micronutrients", parameter: nutrientActions.map(entry => entry.nutrient).join(", "),
    trigger: nutrientActions.map(entry => `${entry.nutrient}: ${entry.action?.replace(/\.$/u, "")}.`).join(" "),
  });

  const checklist: { id: string; label: string }[] = [];
  if (cycle?.sections.length) checklist.push({ id: "regimen", label: platinum
    ? "Confirm the platinum agent and cycle schedule." : "Confirm the treatment and cycle schedule." });
  if (productsSelected) checklist.push({ id: "product_plan", label: "Confirm the selected EON phase and product plan." });
  if (fluidSodium) checklist.push({ id: "fluid_sodium", label: "Confirm sodium and fluid advice with the oncologist or cardiologist." });
  if (swallowingDifficulty && find(/^Serve warm, soft, moist foods if swallowing discomfort occurs\.$/iu)) {
    checklist.push({ id: "swallowing", label: "Review swallowing difficulty and confirm suitable food texture." });
  }
  if (checklist.length || measurements.length || steps.length) {
    return { steps, measurements, checklist: [...checklist, { id: "patient_handout", label: "Review the patient handout with the patient or caregiver." }] };
  }
  return undefined;
}
