import { evaluateGlimBmi, type NutritionalStatus } from "@niq-scoring/contracts/care-plan-guidance";
import { resolveCarePlanGuidance, type CarePlanFacts, type MatchedCarePlan } from "@niq-scoring/contracts/care-plan-resolver";
import { hasRecordedCancerType } from "@niq-scoring/contracts/cancer-type-ids";
import { kidneyProteinRules, type FinalAssessmentDefinition } from "@niq-scoring/contracts/final-assessment";
import { effectiveProductPhaseMapDisplay, productIdentityName, productPlanItems, type ProductPhaseMapDisplay, type ProductPlan } from "@niq-scoring/contracts/product-guidance";
import { toxicityWorkbookRiskDots } from "@niq-scoring/contracts/toxicity-workbook";
import { evaluateCachexia } from "@niq-scoring/scoring-engine/cachexia";
import { evaluateWeightProjection } from "@niq-scoring/scoring-engine/weight-projection";
import { buildCycleActions } from "./approved-report-cycle-actions";
import { buildApprovedMonitoring } from "./approved-report-monitoring";
import { useCalculatedProtein } from "./approved-report-protein";
import { publishedSupplementReferences } from "./approved-report-supplement-references";
import type { ReportContentRequest } from "./report-content";

type Facts = ReportContentRequest["facts"];

export function recordedDietaryIntake(definition: FinalAssessmentDefinition, facts: Facts): string | undefined {
  return definition.supportingInputs?.find(input => input.id === "dietary_intake")?.options
    .find(option => option.id === facts.assessmentAnswers?.dietary_intake)?.label;
}

type Range = { min: number; max: number };
type DailyTarget = { perKg: Range; perDay: Range };
type Reference = { id: string; text: string; url?: string };
type WorkbookRow = NonNullable<NonNullable<FinalAssessmentDefinition["reportGuidance"]>["toxicityWorkbook"]>["rules"][number];

const chemotherapy = "current_cancer_treatment_chemotherapy";
const immunotherapy = "current_cancer_treatment_immunotherapy";
const kidneyDisease = "co_morbidities_kidney_disease";
const cardiacDisease = "co_morbidities_cardiac_disease";
const cardiacFluidGuidance = "Sodium and fluid advice is individualised and set with the oncologist or cardiologist.";
// Individual regimens are not collected by the class picker. These are the
// named agents found in the approved drug and cycle source text.
const namedCancerDrug = /\b(?:paclitaxel|nab-paclitaxel|docetaxel|cisplatin|carboplatin|oxaliplatin|pemetrexed|gemcitabine|methotrexate|cytarabine|capecitabine|fluorouracil|5-FU|pembrolizumab|nivolumab|doxorubicin|epirubicin|cyclophosphamide|ifosfamide|bendamustine|temozolomide|dacarbazine|vincristine|vinorelbine|eribulin|irinotecan|etoposide|topotecan|cetuximab|panitumumab|erlotinib|gefitinib|afatinib|osimertinib|bevacizumab|ramucirumab|sunitinib|pazopanib|lenvatinib|sorafenib|regorafenib|cabozantinib|trastuzumab|pertuzumab|lapatinib|tucatinib|T-DM1|T-DXd|olaparib|niraparib|rucaparib|palbociclib|ribociclib|abemaciclib|everolimus|bortezomib|carfilzomib|lenalidomide|thalidomide|tamoxifen|abiraterone|enzalutamide|azacitidine|decitabine)\b/iu;

function classOnlyAdvice(text: string): string {
  return text.split(/\r?\n/u).filter(line => !namedCancerDrug.test(line)).join("\n").trim();
}

export function matchingWorkbookRows(definition: FinalAssessmentDefinition, facts: Pick<Facts, "drugClassIds" | "treatmentTypeIds">): WorkbookRow[] {
  if (facts.drugClassIds.includes("other")) return [];
  const treatments = new Set(facts.treatmentTypeIds);
  const classes = new Set(facts.drugClassIds);
  return definition.reportGuidance?.toxicityWorkbook?.rules.filter(row =>
    treatments.has(row.treatmentTypeId) && (row.classId === null || classes.has(row.classId))
    && !namedCancerDrug.test(row.effect)) ?? [];
}

export const workbookReportId = (row: WorkbookRow) => `workbook_${row.row}`;

function buildDrugClassRows(definition: FinalAssessmentDefinition, facts: Facts, status: NutritionalStatus | null, protein?: DailyTarget) {
  const workbook = definition.reportGuidance?.toxicityWorkbook;
  if (!workbook || !status) return [];
  return matchingWorkbookRows(definition, facts).flatMap(row => {
    const variant = row.variants[status];
    const frequencyBasis = variant.frequencyBasis ?? row.frequencyBasis;
    let intervention = classOnlyAdvice(variant.intervention);
    let escalation = classOnlyAdvice(variant.escalation);
    // This source line repeats a generic target for a single adverse effect.
    // Only the report's approved Nutrition by risk rules supply numeric targets.
    if (row.classId === "parp_inhibitors" && /anaemia/iu.test(row.effect)) {
      intervention = intervention.replace(/Energy about [^\r\n]+?, with a protein source at each meal/iu, "Include a protein source at each meal");
      if (status !== "well_nourished") intervention = intervention.replace(/^•\s*In well nourished:[^\r\n]*$/gimu, "").trim();
    }
    // The early/late protocol in this class entry needs an exact medication.
    if (row.classId === "topoisomerase_inhibitors" && /^diarrhoea\s*$/iu.test(row.effect)) {
      intervention = intervention.split("\n").filter(line => !/^\s*•?\s*(?:early|late)[ -]/iu.test(line)).join("\n");
      escalation = escalation.split("\n").filter(line => !/^\s*•?\s*(?:early|late)[ -]/iu.test(line)).join("\n");
    }
    if (!intervention) return [];
    return [{
      id: workbookReportId(row), classId: row.classId, classLabel: row.classLabel, treatmentTypeId: row.treatmentTypeId,
      effect: row.effect.trim(), riskDots: toxicityWorkbookRiskDots(workbook.riskMatrix, row.risk, status),
      ...(frequencyBasis ? { frequencyBasis } : {}),
      intervention: useCalculatedProtein(intervention, protein), escalation,
      actionOwner: classOnlyAdvice(variant.actionOwner), rationale: classOnlyAdvice(variant.rationale),
      referenceIds: variant.referenceIds.map(id => `drug:${id}`),
    }];
  });
}

// Source groups can cover several modalities. Match only classes that
// unambiguously represent the saved source group.
const cycleGroup = [
  [/^taxanes\b/iu, ["taxanes"]],
  [/^platinum agents\b/iu, ["platinum_agents"]],
  [/^antimetabolites\b/iu, ["antimetabolites"]],
  [/^checkpoint inhibitors\b/iu, ["immune_checkpoint_inhibitors"]],
  [/^anthracyclines\b/iu, ["anthracyclines"]],
  [/^alkylating agents\b/iu, ["alkylating_agents"]],
  [/^vinca alkaloids\b/iu, ["vinca_alkaloids"]],
  [/^topoisomerase inhibitors\b/iu, ["topoisomerase_inhibitors"]],
  [/^anti-egfr antibodies\b/iu, ["anti_egfr_agents"]],
  [/^her2-directed agents\b/iu, ["her2_targeted_antibodies"]],
  [/^parp inhibitors\b/iu, ["parp_inhibitors"]],
  [/^cdk4\/6 inhibitors\b/iu, ["cdk4_6_inhibitors"]],
  [/^mtor inhibitors\b/iu, ["mtor_inhibitors"]],
] as const;

const cytotoxicCycleClasses = new Set(["taxanes", "platinum_agents", "antimetabolites", "anthracyclines",
  "alkylating_agents", "vinca_alkaloids", "topoisomerase_inhibitors"]);
const sentenceSplitter = new Intl.Segmenter("en", { granularity: "sentence" });
const cycleToxicityPrefix = /^\s*toxicities(?:\s*\/\s*watch)?\s*:?\s*/iu;

function classOnlyCycleText(guidance: string, heading: string): string {
  const prefix = cycleToxicityPrefix.exec(guidance)?.[0] ?? "";
  const body = guidance.slice(prefix.length);
  // Pre-cycle lists can qualify several comma-separated tests with one named
  // drug. Keep that list together before discarding the drug-specific clause.
  const items = /^pre-cycle\b/iu.test(heading)
    ? body.split(/;\s*(?![^()]*\))/u)
    : body.split(/[,;]\s*(?![^()]*\))/u);
  const safe = items.filter(item => !namedCancerDrug.test(item)).join(", ").trim();
  return safe ? `${prefix}${safe}` : "";
}

type CycleEffect = { label: string; classLabel: string; phase: string };

function daySpan(text: string, cycleDays: number) {
  const match = /\b(?:(peak|from about|about|from)\s+)?D(\d{1,2})(?:\s*[–—-]\s*D?(\d{1,2}))?\b/iu.exec(text);
  if (!match) return undefined;
  const startDay = Number(match[2]);
  const endDay = Number(match[3] ?? match[2]);
  const qualifier = match[1]?.toLowerCase() as "peak" | "about" | "from about" | "from" | undefined;
  return startDay <= endDay && endDay <= cycleDays
    ? { startDay, endDay, ...(qualifier ? { qualifier } : {}) }
    : null;
}

function cycleWatchEffects(guidance: string, heading: string, classLabel: string, days: number) {
  const phase = /^(Pre-cycle|Hot zone|Nadir|Recovery|Late \/ cumulative)/iu.exec(heading)?.[1];
  if (!phase) return [];
  const watch = guidance.replace(cycleToxicityPrefix, "");
  if (watch === guidance) return [];
  return watch.split(/[,;\n]\s*(?![^()]*\))/u).flatMap((item): Array<CycleEffect & { timing?: NonNullable<ReturnType<typeof daySpan>> }> => {
    const value = item.trim().replace(/[.]+$/u, "");
    if (!value || /^(?:baseline|assess|review|monitor|check|record|track)\b/iu.test(value)) return [];
    const timing = daySpan(value, days);
    // An out-of-cycle date still belongs to the source panel, with its original wording.
    if (timing === null || (!timing && !/^(?:hot zone|nadir|recovery)$/iu.test(phase))) return [];
    let label = value
      .replace(/\s*\((?:(?:peak|from about|about|from)\s+)?D\d{1,2}(?:\s*[–—-]\s*D?\d{1,2})?\)/giu, "")
      .replace(/\s*\b(?:(?:peak|from about|about|from)\s+)?D\d{1,2}(?:\s*[–—-]\s*D?\d{1,2})?$/iu, "").trim();
    if (!label) return [];
    label = label[0]!.toLocaleUpperCase() + label.slice(1);
    return [{ label, classLabel, phase, ...(timing ? { timing } : {}) }];
  });
}

function matchedCycle(definition: FinalAssessmentDefinition, facts: Facts, drugClassRows: ReturnType<typeof buildDrugClassRows>) {
  const config = definition.carePlanGuidance?.cycleGuidance;
  const guide = config?.guides.find(row => row.days === facts.cycleDays);
  if (!config || !guide || !facts.treatmentTypeIds.includes(chemotherapy) || facts.drugClassIds.includes("other")) return undefined;
  const matches = guide.sections.flatMap(section => {
    const title = section.title.replace(/^\d+\.\s*/u, "");
    const ids = cycleGroup.find(([pattern]) => pattern.test(title))?.[1];
    const cls = definition.drugClassConfig?.classes.find(item => ids?.some(id => id === item.id) && facts.drugClassIds.includes(item.id));
    if (!cls || (cls.id === "immune_checkpoint_inhibitors" && !facts.treatmentTypeIds.includes(immunotherapy))) return [];
    const panels = section.panels.flatMap(({ heading, guidance }) => {
      const safe = namedCancerDrug.test(guidance) ? classOnlyCycleText(guidance, heading) : guidance;
      return safe ? [{ heading, guidance: safe }] : [];
    });
    if (!panels.length) return [];
    const note = section.note ? classOnlyAdvice(section.note) : "";
    return [{ classId: cls.id, section: { id: section.id, title: cls.label, ...(note ? { note } : {}), panels } }];
  });
  const effects = matches.flatMap(({ classId, section }) => cytotoxicCycleClasses.has(classId)
    ? section.panels.flatMap(({ heading, guidance }) => cycleWatchEffects(guidance, heading, section.title, guide.days))
    : []);
  const windows = effects.flatMap(({ timing, ...effect }) => timing ? [{ ...effect, ...timing }] : [])
    .sort((a, b) => a.startDay - b.startDay || a.endDay - b.endDay);
  const phaseEffects = effects.flatMap(({ timing, ...effect }) => timing ? [] : [effect]);
  const sections = matches.map(match => match.section);
  // The workbook cites its sources at the guide level, separately from toxicity rules.
  const referenceIds = config.references.map(ref => `cycle:${ref.id}`);
  const actions = buildCycleActions(guide.phases, matches.filter(({ classId }) => cytotoxicCycleClasses.has(classId))
    .map(({ classId, section }) => ({ classId, panels: section.panels })), drugClassRows, referenceIds);
  const overview = [...sentenceSplitter.segment(guide.overview)].map(item => item.segment.trim())
    .filter(sentence => !namedCancerDrug.test(sentence)).join(" ");
  return { days: guide.days, overview, phases: guide.phases, sections, referenceIds,
    ...(windows.length ? { windows } : {}), ...(phaseEffects.length ? { phaseEffects } : {}), ...(actions.length ? { actions } : {}) };
}

function positiveObservation(facts: Facts, id: string): number | undefined {
  const observation = facts.observations.find(item => item.id === id && item.measurementSource !== "historical");
  if (!observation) return undefined;
  const value = Number(observation.value);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function rounded(n: number, digits: number): number {
  return Number(n.toFixed(digits));
}

function scaledTarget(perKg: Range, weightKg: number, digits = 0): DailyTarget {
  return { perKg, perDay: { min: rounded(perKg.min * weightKg, digits), max: rounded(perKg.max * weightKg, digits) } };
}

function nutritionTargets(definition: FinalAssessmentDefinition, facts: Facts, riskCategoryId: string, currentWeightKg?: number, bmi?: number, heightCm?: number) {
  const config = definition.reportGuidance;
  const eligible = config?.nutrition.filter(row => row.enabled && row.targets);
  const selected = eligible?.find(row => row.riskCategoryId === riskCategoryId) ?? eligible?.find(row => row.riskCategoryId === null);
  if (!selected?.targets || !currentWeightKg) return undefined;
  const { energy, protein, fluids } = selected.targets;
  const exceptions = config?.nutritionTargetExceptions;
  const adjusted = exceptions?.adjustedWeight;
  const needsAdjustment = Boolean(adjusted && bmi !== undefined && bmi >= adjusted.minimumBmi);
  if (adjusted && (bmi === undefined || (needsAdjustment && !heightCm))) return undefined;
  const idealKg = needsAdjustment && heightCm && adjusted ? adjusted.idealWeightBmi * Math.pow(heightCm / 100, 2) : undefined;
  const weightKg = idealKg !== undefined && adjusted ? idealKg + adjusted.weightDifferenceFactor * (currentWeightKg - idealKg) : currentWeightKg;
  const renal = facts.coMorbidityIds?.includes(kidneyDisease);
  const cardiac = facts.coMorbidityIds?.includes(cardiacDisease);
  // The assessment does not capture CKD stage, so stage-specific rules cannot match here.
  const renalProtein = renal && exceptions ? kidneyProteinRules(exceptions).find(rule =>
    rule.dialysisStatusId !== "not_on_dialysis" && rule.dialysisStatusId === facts.dialysisStatusId)?.protein : undefined;
  const kidneyFluidNote = exceptions?.kidneyFluidNote;
  const restrictionNote = exceptions?.fluidRestrictionNote?.replace(/\bfluide\b/u, "fluid");
  const notes = renal ? (kidneyFluidNote ? [kidneyFluidNote] : [])
    : cardiac ? [cardiacFluidGuidance] : restrictionNote ? [restrictionNote] : [];
  return {
    weightKg: rounded(weightKg, 2), weightBasis: idealKg === undefined ? "actual" as const : "adjusted" as const,
    energy: scaledTarget(energy, weightKg),
    protein: scaledTarget(renalProtein ?? protein, weightKg, 1),
    ...(!renal && !cardiac ? { fluid: scaledTarget(fluids, weightKg) } : {}),
    notes,
  };
}

const treatmentProductStages = ["pre_conditioning", "during_treatment", "post_treatment"] as const;

function phaseProductNames(plan: ProductPlan) {
  const items = productPlanItems(plan);
  const names = items.length ? items.map(item => item.productName) : plan.productNames ?? [];
  return new Map(names.map(name => [productIdentityName(name), name]));
}

function phaseMapSettings(stage: ProductPlan["stage"], notes: MatchedCarePlan["products"]["notes"]) {
  return notes.map(effectiveProductPhaseMapDisplay).filter((display): display is ProductPhaseMapDisplay => display?.stage === stage);
}

function phaseDisplayNames(prescribed: Map<string, string>, settings: ProductPhaseMapDisplay[]) {
  const names = new Map(prescribed);
  const explicitlyShown = new Set<string>();
  for (const { supplement } of settings) {
    if (supplement.mode === "show") {
      const key = productIdentityName(supplement.productName);
      names.set(key, supplement.productName);
      explicitlyShown.add(key);
    }
  }
  // If overlapping exceptions differ, respect any instruction to hide the product.
  for (const { supplement } of settings) {
    if (supplement.mode === "hide") names.delete(productIdentityName(supplement.productName));
  }
  return { names, explicitlyShown };
}

function productPhaseMapDisplay(definition: FinalAssessmentDefinition, facts: CarePlanFacts, selection: MatchedCarePlan["products"] | undefined) {
  if (selection?.status !== "selected" || selection.plans.length !== 1) return {};
  const [selected] = selection.plans;
  if (!selected || !productPlanItems(selected).length) return {};

  const selectedNames = phaseProductNames(selected);
  const surgical = selected.stage === "surgical";
  const surgicalSettings = surgical ? phaseMapSettings("surgical", selection.notes) : [];
  if (surgical && !surgicalSettings.length) return {};

  const phasePlans = treatmentProductStages.flatMap(stage => {
    const phase = stage === selected.stage ? selection : resolveCarePlanGuidance(definition, facts, stage).products;
    const plan = phase.plans[0];
    if (!plan) return [];
    const prescribed = phaseProductNames(plan);
    if (!prescribed.size) return [];
    const settings = phaseMapSettings(stage, phase.notes);
    const display = phaseDisplayNames(prescribed, settings);
    const displayOnlyName = [...display.names.keys()].some(key => !prescribed.has(key));
    return [{ stage, prescribed, ...display, duration: displayOnlyName ? "" : plan.duration.trim(), hideArrow: settings.some(setting => setting.arrow === "hide") }];
  });
  // A shared band represents all three phases, including any adjustment made
  // to a selected treatment phase. A surgical plan is a separate course.
  const common = phasePlans.length === treatmentProductStages.length
    ? [...(surgical ? phasePlans[0]!.names : selectedNames)].filter(([key]) =>
      phasePlans.every(phase => phase.prescribed.has(key) && phase.names.has(key))) : [];
  const commonIds = new Set(common.map(([key]) => key));
  const phaseNames = ({ names, explicitlyShown }: ReturnType<typeof phaseDisplayNames>) =>
    [...names].filter(([key]) => explicitlyShown.has(key) || !commonIds.has(key)).map(([, name]) => name);
  const phases = phasePlans.map(phase => ({
    stage: phase.stage, products: phaseNames(phase),
    ...(phase.hideArrow ? { hideCurrentMarker: true as const } : {}),
    ...(phase.duration ? { duration: phase.duration } : {}),
  }));
  const surgicalProducts = surgical ? phaseNames(phaseDisplayNames(selectedNames, surgicalSettings)) : [];
  return {
    productPhaseMap: {
      commonProducts: common.map(([, name]) => name),
      phases: phases.length ? phases : treatmentProductStages.map(stage => ({ stage, products: [] })),
      ...(surgical ? { surgicalProducts, showSurgicalMarker: surgicalSettings.every(setting => setting.arrow === "show") } : {}),
    },
  };
}

function glimCriterionResults(answers: Facts["assessmentAnswers"]) {
  const stage = answers?.stage;
  const appetite = answers?.appetite_status;
  return {
    inflammation: stage === "stage_metastatic" ? "met"
      : stage === "stage_localized" || stage === "stage_locally_advanced" ? "likely" : "not_recorded",
    muscleMass: answers?.dietary_symptoms?.includes("dietary_symptoms_muscle_loss") ? "met" : "not_recorded",
    foodIntake: appetite === "appetite_status_reduced" || appetite === "appetite_status_no_appetite" ? "met"
      : appetite === "appetite_status_normal" ? "normal" : "not_recorded",
  } as const;
}

export function buildApprovedReportSections(definition: FinalAssessmentDefinition, facts: Facts, carePlanFacts: CarePlanFacts & { riskCategoryId: string },
  care: MatchedCarePlan, approvedFormat: boolean) {
  const status = care.nutritionalStatus;
  const products = approvedFormat ? care.products : undefined;
  const currentWeightKg = facts.assessmentAnswers?.current_weight_kg ?? positiveObservation(facts, "current_weight_kg");
  const heightCm = facts.heightCm ?? positiveObservation(facts, "height_cm");
  const bmi = facts.bmi ?? positiveObservation(facts, "bmi") ??
    (heightCm && currentWeightKg ? rounded(currentWeightKg / Math.pow(heightCm / 100, 2), 1) : undefined);
  const rules = definition.carePlanGuidance?.nutritionCalculations;
  const sixMonthWeightKg = facts.weightSixMonthsKg;
  const glimBand = evaluateGlimBmi(rules?.glimBmi, { ageYears: facts.ageYears ?? null, bmi: bmi ?? null, sixMonthWeightKg: sixMonthWeightKg ?? null });
  const cachexiaBand = evaluateCachexia(rules?.cachexia, { currentWeightKg: currentWeightKg ?? null, sixMonthWeightKg: sixMonthWeightKg ?? null });
  const tumourTypeId = facts.tumourTypeIds?.find(value => value === rules?.weightProjection?.triggers.tumourTypeId)
    ?? facts.tumourTypeIds?.[0];
  const projectionPercent = evaluateWeightProjection(rules?.weightProjection, {
    treatmentTypeIds: facts.treatmentTypeIds, treatmentStatusId: facts.treatmentStatusId ?? null,
    tumourTypeId: tumourTypeId ?? null, appetiteId: facts.assessmentAnswers?.appetite_status ?? null,
  });
  const targets = nutritionTargets(definition, facts, carePlanFacts.riskCategoryId, currentWeightKg, bmi, heightCm);
  const drugClassRows = buildDrugClassRows(definition, facts, status, approvedFormat ? targets?.protein : undefined);
  const cycle = matchedCycle(definition, facts, drugClassRows);
  const usedDrugReferenceIds = new Set(drugClassRows.flatMap(row => row.referenceIds));
  const references: Reference[] = [
    ...(definition.reportGuidance?.toxicityWorkbook?.references ?? []).flatMap(ref => {
      const id = `drug:${ref.id}`;
      return usedDrugReferenceIds.has(id) ? [{ ...ref, id }] : [];
    }),
    ...(cycle ? (definition.carePlanGuidance?.cycleGuidance?.references ?? []).map(ref => ({ ...ref, id: `cycle:${ref.id}` })) : []),
  ];
  const savedSupplements = definition.carePlanGuidance?.otherSupplements;
  const otherSupplements = savedSupplements && hasRecordedCancerType(facts.cancerTypeId) ? publishedSupplementReferences(savedSupplements) : undefined;
  const dietaryIntake = recordedDietaryIntake(definition, facts);
  const monitoring = buildApprovedMonitoring({
    rows: drugClassRows, cycle, supplementEntries: otherSupplements?.entries, currentWeightKg, dietaryIntake,
    nutritionalStatus: status, treatmentGuidance: care.treatmentGuidance,
    treatmentStatusId: facts.treatmentStatusId,
    productsSelected: products?.status === "selected" && products.plans.some(plan => productPlanItems(plan).length > 0),
    swallowingDifficulty: Boolean(facts.assessmentAnswers?.gastrointestinal_symptoms?.includes("gastrointestinal_symptoms_dysphagia")),
  });
  return {
    version: 1 as const, drugClassRows, references,
    ...(targets ? { nutritionTargets: targets } : {}),
    ...(glimBand && bmi !== undefined && facts.ageYears !== undefined ? { glimBmi: { band: glimBand, bmi, ageYears: facts.ageYears } } : {}),
    ...(rules?.glimCriterionResults && sixMonthWeightKg ? { glimCriteria: glimCriterionResults(facts.assessmentAnswers) } : {}),
    ...(cachexiaBand && rules?.cachexia && currentWeightKg && sixMonthWeightKg ? { cachexia: {
      band: cachexiaBand,
      lossPercent: rounded(Math.max(0, (sixMonthWeightKg - currentWeightKg) / sixMonthWeightKg * 100), 1),
      cutoffs: { from: rules.cachexia.cachexiaFromPercent, through: rules.cachexia.cachexiaThroughPercent },
    } } : {}),
    ...(rules?.weightProjection && currentWeightKg && projectionPercent !== null ? { weightProjection: {
      horizonDays: rules.weightProjection.horizonDays ?? 14 as const, lossPercent: projectionPercent,
      baselineWeightKg: currentWeightKg, projectedWeightKg: currentWeightKg * (1 - projectionPercent / 100),
    } } : {}),
    ...(cycle ? { cycle } : {}),
    ...productPhaseMapDisplay(definition, carePlanFacts, products),
    ...(otherSupplements?.entries.length ? { otherSupplements } : {}),
    ...(monitoring ? { monitoring } : {}),
  };
}

export type ApprovedReportSections = ReturnType<typeof buildApprovedReportSections>;

export function relevantReportGlossary(definition: FinalAssessmentDefinition, evidenceTexts: readonly string[]) {
  const searchable = ` ${evidenceTexts.join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return (definition.medicalGlossary ?? []).filter(({ term }) => searchable.includes(
    ` ${term.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `,
  )).slice(0, 24).map(({ term, definition: text }) => ({ term, definition: text }));
}
