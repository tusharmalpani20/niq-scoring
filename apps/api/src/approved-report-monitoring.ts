import type { NutritionalStatus } from "@niq-scoring/contracts/care-plan-guidance";
import type { MatchedCarePlan } from "@niq-scoring/contracts/care-plan-resolver";
import { approvedLine, type SourceText } from "./approved-report-source-lines";
import { drugClassMonitoringChecks, radiationMonitoring, type MonitoringRuleRow } from "./approved-report-treatment-monitoring";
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
  rows: readonly MonitoringRuleRow[];
  cycle: CycleGuide | undefined;
  nutritionalStatus: NutritionalStatus | null;
  treatmentGuidance: MatchedCarePlan["treatmentGuidance"];
  treatmentStatusId: string | null | undefined;
  supplementEntries: readonly { nutrient: string; action?: string | undefined }[] | undefined;
  currentWeightKg: number | undefined;
  dietaryIntake: string | undefined;
  productsSelected: boolean;
  swallowingDifficulty: boolean;
}) {
  const { rows, cycle, supplementEntries, currentWeightKg, dietaryIntake, productsSelected, swallowingDifficulty } = input;
  const supplementPlan: Step | undefined = productsSelected ? {
    key: "oral", guidance: "See Supplements for the selected plan.", included: true, referenceIds: [],
  } : undefined;
  const baselines: Measurement[] = [];
  if (currentWeightKg) baselines.push({ id: "weight", parameter: "Body weight", baseline: `${currentWeightKg} kg`, referenceIds: [] });
  if (dietaryIntake) baselines.push({ id: "intake", parameter: "Dietary intake", baseline: dietaryIntake, referenceIds: [] });
  if (input.treatmentStatusId === "treatment_status_newly_diagnosed") return {
    beforeTreatment: true as const, steps: supplementPlan ? [supplementPlan] : [], measurements: baselines, checklist: [],
  };
  const find = (pattern: RegExp) => approvedLine(rows, "intervention", pattern);
  const reducedIntake = rows.filter(row => row.classId === null && /^reduced intake · weight loss$/iu.test(row.effect));
  const stagedCare = approvedLine(reducedIntake, "intervention",
    /^Stepwise: dietary counselling and an enriched diet, then medical nutrition, then enteral nutrition if oral intake remains inadequate\.$/iu);
  const counselling = approvedLine(reducedIntake, "intervention", /^Provide (?:individualised )?dietary counselling\b/iu);
  const nutrition = approvedLine(reducedIntake, "intervention",
    /^(?:Initiate phase-specific nutritional supplementation|Provide appropriate phase-specific nutritional supplementation|Initiate intensive, individualised medical nutrition therapy)\b/iu);
  const intakeTrigger = approvedLine(reducedIntake, "escalation",
    /^(?:Energy )?intake below .+?: (?:medical nutrition indicated|escalate to medical nutrition therapy|consider escalation to medical nutrition team or the oncologists)\.$/iu);
  const weightTrigger = approvedLine(reducedIntake, "escalation",
    /^(?:Weight loss of .+ \(GLIM threshold\)\.|Unintentional weight loss of .+?: trigger nutritional reassessment\b.*)$/iu);
  const enteral = approvedLine(reducedIntake, "escalation", /^Persistent .+: consider enteral nutrition\b/iu);
  const radiation = radiationMonitoring(input.treatmentGuidance);
  // Keep radiation conditions with their treatment when chemotherapy supplies its own ladder.
  const oralGuidance = nutrition ?? (reducedIntake.length ? undefined : radiation.oral);
  const enteralTrigger = enteral ?? (reducedIntake.length ? undefined : radiation.enteral);
  const steps: Step[] = [];
  if (counselling || stagedCare) steps.push({ key: "counselling", guidance: counselling?.text ?? "Dietary counselling and an enriched diet.",
    referenceIds: sources(counselling, stagedCare) });
  const oral = oralGuidance?.text ?? (stagedCare ? "After dietary counselling and an enriched diet." : supplementPlan?.guidance);
  if (oral || intakeTrigger) steps.push({
    key: "oral", ...(oral ? { guidance: oral } : {}),
    ...(intakeTrigger ? { trigger: intakeTrigger.text } : {}),
    ...(productsSelected ? { included: true } : {}),
    referenceIds: sources(oralGuidance, stagedCare, intakeTrigger),
  });
  if (enteralTrigger || stagedCare) steps.push({ key: "enteral", trigger: enteralTrigger?.text ?? "If oral intake remains inadequate.",
    referenceIds: sources(enteralTrigger, stagedCare) });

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
  const treatmentChecks = [
    ...drugClassMonitoringChecks(rows, input.nutritionalStatus, [stagedCare, counselling, oralGuidance, intakeTrigger, weightTrigger, enteral],
      input.treatmentStatusId === "treatment_status_under_treatment"),
    ...radiation.treatmentChecks.map(check => ({ ...check,
      escalations: check.escalations.filter(line => line !== enteralTrigger?.text) })),
  ].filter(check => check.checks.length || check.escalations.length);
  if (checklist.length || measurements.length || steps.length || treatmentChecks.length) {
    checklist.push({ id: "patient_handout", label: "Review the patient handout with the patient or caregiver." });
  }
  return { steps, measurements, treatmentChecks, checklist };
}
