import { faceScanScoringConfigSchema } from "./face-scan-scoring";
import { stressScoringConfigSchema } from "./stress-scoring";
import { carePlanGuidanceSchema } from "./care-plan-guidance";
import { reportAiConfigSchema } from "./report-ai";
import { toxicityWorkbookSchema } from "./toxicity-workbook";
import { z } from "zod";
import { answerValueSchema, answersSchema, optionSchema, rangeSchema, ruleIdSchema, sourceSchema } from "./rule-definition";

export const FINAL_ASSESSMENT_PROFILE = "NIQ_FINAL_ASSESSMENT" as const;
export const FINAL_ASSESSMENT_FORMAT_VERSION = 2 as const;
export const FINAL_ASSESSMENT_PROVISIONAL_STATUS = "DEVELOPMENT_PLACEHOLDER" as const;
export const riskCategoryColorSchema = z.union([
  z.enum(["green", "amber", "red", "neutral", "blue", "purple"]),
  z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a six-digit hex color, such as #2563EB."),
]);
export type RiskCategoryColor = z.infer<typeof riskCategoryColorSchema>;

const label = z.string().trim().min(1).max(200);
const finiteNonNegative = z.number().finite().nonnegative();
const scoreMappingSchema = z.object({ optionId: ruleIdSchema, points: finiteNonNegative }).strict();
const sourceList = z.array(sourceSchema).max(30).default([]);

export const finalAssessmentOptionSchema = optionSchema;

const commonField = {
  id: ruleIdSchema,
  label,
  help: z.string().max(4000).default(""),
  unit: z.string().max(40).default(""),
  sources: sourceList,
};

const optionsScoringSchema = z.object({
  kind: z.literal("options"),
  aggregation: z.literal("sum"),
  points: z.array(scoreMappingSchema).max(200),
}).strict();

const conditionalPathSchema = z.object({
  id: ruleIdSchema,
  label,
  points: finiteNonNegative,
  children: z.array(z.object({ id: ruleIdSchema, label, points: finiteNonNegative }).strict()).max(20),
}).strict();

const conditionalScoringSchema = z.object({
  kind: z.literal("conditional"),
  normalPoints: z.array(scoreMappingSchema).max(20),
  palliative: z.object({
    optionId: z.literal("treatment_status_palliative_care"),
    paths: z.array(conditionalPathSchema).max(10),
  }).strict(),
}).strict();

const countScoringSchema = z.object({
  kind: z.literal("count"),
  pointsPerCount: finiteNonNegative,
}).strict();

const rangeScoringSchema = z.object({
  kind: z.literal("ranges"),
  bands: z.array(rangeSchema.extend({ id: ruleIdSchema, points: finiteNonNegative })).max(20),
}).strict();

const derivedScoringSchema = z.object({
  kind: z.literal("derived"),
  outcomes: z.array(z.object({ id: ruleIdSchema, label, points: finiteNonNegative }).strict()).min(1).max(10),
  mapping: z.array(z.object({ inputOptionId: ruleIdSchema, outcomeId: ruleIdSchema }).strict()).max(20),
}).strict();

const selectFieldSchema = z.object({ ...commonField, kind: z.literal("select"), options: z.array(finalAssessmentOptionSchema).min(1).max(50), scoring: optionsScoringSchema }).strict();
const multiSelectFieldSchema = z.object({ ...commonField, kind: z.literal("multi_select"), options: z.array(finalAssessmentOptionSchema).min(1).max(200), scoring: optionsScoringSchema }).strict();
const yesNoFieldSchema = z.object({ ...commonField, kind: z.literal("yes_no"), options: z.array(finalAssessmentOptionSchema).length(2), scoring: optionsScoringSchema }).strict();
const conditionalFieldSchema = z.object({ ...commonField, kind: z.literal("conditional"), options: z.array(finalAssessmentOptionSchema).min(1).max(20), scoring: conditionalScoringSchema }).strict();
const countFieldSchema = z.object({ ...commonField, kind: z.literal("count"), options: z.array(finalAssessmentOptionSchema).length(2), countInputId: z.literal("previous_surgery_count"), scoring: countScoringSchema }).strict();
const calculatedFieldSchema = z.object({ ...commonField, kind: z.literal("calculated"), inputIds: z.tuple([z.literal("previous_weight_kg"), z.literal("current_weight_kg")]), formula: z.literal("(previousWeightKg - currentWeightKg) / previousWeightKg * 100"), scoring: rangeScoringSchema }).strict();
const derivedFieldSchema = z.object({ ...commonField, kind: z.literal("derived"), sourceInputId: z.literal("dietary_intake"), scoring: derivedScoringSchema }).strict();

export const finalAssessmentFieldSchema = z.discriminatedUnion("kind", [
  selectFieldSchema,
  multiSelectFieldSchema,
  yesNoFieldSchema,
  conditionalFieldSchema,
  countFieldSchema,
  calculatedFieldSchema,
  derivedFieldSchema,
]);

export const finalAssessmentSupportingInputSchema = z.discriminatedUnion("id", [
  z.object({ id: z.literal("palliative_status"), label, kind: z.literal("select"), options: z.array(finalAssessmentOptionSchema).length(2), required: z.literal(false), sources: sourceList }).strict(),
  z.object({ id: z.literal("palliative_timing"), label, kind: z.literal("select"), options: z.array(finalAssessmentOptionSchema).length(3), required: z.literal(false), sources: sourceList }).strict(),
  z.object({ id: z.literal("previous_surgery_count"), label, kind: z.literal("number"), unit: z.literal("surgeries"), required: z.literal(false), sources: sourceList }).strict(),
  z.object({ id: z.literal("previous_weight_kg"), label, kind: z.literal("number"), unit: z.literal("kg"), required: z.literal(false), sources: sourceList }).strict(),
  z.object({ id: z.literal("current_weight_kg"), label, kind: z.literal("number"), unit: z.literal("kg"), required: z.literal(false), sources: sourceList }).strict(),
  z.object({ id: z.literal("dietary_intake"), label, kind: z.literal("select"), options: z.array(finalAssessmentOptionSchema).length(6), required: z.literal(false), sources: sourceList }).strict(),
]);

export const finalAssessmentSectionSchema = z.object({
  id: ruleIdSchema,
  title: label,
  description: z.string().max(2000),
  accent: z.enum(["orange", "green", "grey", "purple", "beige"]),
  fields: z.array(finalAssessmentFieldSchema).min(1).max(20),
}).strict();

export const finalRiskCategorySchema = rangeSchema.extend({
  id: ruleIdSchema,
  label,
  interpretation: z.string().max(4000),
  // Older versioned definitions predate category colors.
  color: riskCategoryColorSchema.optional(),
  sources: sourceList,
}).strict();

export const finalAssessmentSampleSchema = z.object({
  id: ruleIdSchema,
  name: label,
  answers: answersSchema,
  expected: z.object({
    complete: z.boolean(),
    score: finiteNonNegative.nullable(),
    classificationId: ruleIdSchema.nullable().optional(),
  }).strict(),
}).strict();

/** Drug classes are captured for guidance, never as questionnaire scoring fields. */
export const drugClassConfigSchema = z.object({
  classes: z.array(z.object({ id: ruleIdSchema, label, guidance: z.string().max(4000).optional() }).strict()).max(200),
  suggestions: z.array(z.object({ cancerTypeId: ruleIdSchema.nullable(), treatmentTypeId: ruleIdSchema, classId: ruleIdSchema }).strict()).max(2000),
}).strict();

/** Assessment context for food guidance. These choices never earn scoring points. */
export function foodRestrictionOptionId(label: string): string {
  return label.trim().toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
}

const defaultFoodRestrictionLabels: Readonly<Record<string, string | undefined>> = {
  lactose: "Lactose intolerance",
  gluten: "Gluten sensitivity",
};
const reservedFoodRestrictionIds = new Set(["other_allergy", "other_intolerance", "other_food_allergy", "other_food_intolerance"]);
export const foodRestrictionConfigSchema = z.object({
  options: z.array(z.object({
    id: ruleIdSchema.refine(id => !reservedFoodRestrictionIds.has(id), "This identifier is reserved for write-in choices."),
    label: z.string().trim().min(1).max(100),
  }).strict()).max(50),
}).strict().superRefine(({ options }, context) => {
  const ids = new Set<string>();
  const names = new Set<string>();
  options.forEach(({ id, label }, index) => {
    const name = label.normalize("NFKC").toLocaleLowerCase();
    const defaultLabel = Object.hasOwn(defaultFoodRestrictionLabels, id) ? defaultFoodRestrictionLabels[id] : undefined;
    if (defaultLabel ? label !== defaultLabel : id !== foodRestrictionOptionId(label)) {
      context.addIssue({ code: "custom", path: ["options", index, "label"], message: "A food restriction identifier must match its label." });
    }
    if (ids.has(id)) context.addIssue({ code: "custom", path: ["options", index, "id"], message: "Each food restriction needs a unique identifier." });
    if (names.has(name)) context.addIssue({ code: "custom", path: ["options", index, "label"], message: "Each food restriction needs a unique label." });
    ids.add(id);
    names.add(name);
  });
});

/** Versioned source guidance for report composition. Toxicities describe possibilities. */
export const TOXICITY_SYMPTOM_FIELD_IDS = ["gastrointestinal_symptoms", "dietary_symptoms", "appetite_status"] as const;
export const TOXICITY_NON_SYMPTOM_OPTION_IDS = ["dietary_symptoms_no_problem", "appetite_status_normal"] as const;

export const toxicityMatchSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("assessment_answer"),
    // `anyOf` is retained for saved versions. `operator` defaults to "any";
    // "all" requires every listed answer. References are version-validated.
    anyOf: z.array(z.object({ fieldId: ruleIdSchema, optionId: ruleIdSchema }).strict()).min(1).max(50),
    operator: z.enum(["any", "all"]).optional(),
  }).strict(),
  // Uses the two measured weights, not the score band that combines gain and
  // no change. A weight direction is an observation, never a drug diagnosis.
  z.object({ mode: z.literal("weight_change"), direction: z.enum(["gain", "loss"]) }).strict(),
  z.object({ mode: z.literal("clinician_confirmation") }).strict(),
]);

const nutritionTargetRangeSchema = z.object({
  min: z.number().finite().positive(),
  max: z.number().finite().positive(),
}).strict().refine(range => range.max >= range.min, {
  path: ["max"],
  message: "Maximum must be at least the minimum.",
});

// The factors are per kg of body weight per day, in kcal, grams and mL respectively.
export const nutritionTargetRangesSchema = z.object({
  energy: nutritionTargetRangeSchema,
  protein: nutritionTargetRangeSchema,
  fluids: nutritionTargetRangeSchema,
}).strict();

// IDs and labels match NIQ Application's dialysis_status assessment field.
export const DIALYSIS_STATUS_OPTIONS = [
  { id: "haemodialysis", label: "On haemodialysis" },
  { id: "peritoneal_dialysis", label: "On peritoneal dialysis" },
  { id: "not_on_dialysis", label: "Not on dialysis" },
] as const;

const ckdStageRangeSchema = z.object({
  minStage: z.number().int().min(1).max(5),
  maxStage: z.number().int().min(1).max(5),
}).strict().refine(range => range.maxStage >= range.minStage, {
  path: ["maxStage"],
  message: "Maximum CKD stage must be at least the minimum stage.",
});

const kidneyProteinRuleSchema = z.discriminatedUnion("dialysisStatusId", [
  z.object({
    dialysisStatusId: z.enum(["haemodialysis", "peritoneal_dialysis"]),
    protein: nutritionTargetRangeSchema,
  }).strict(),
  z.object({
    dialysisStatusId: z.literal("not_on_dialysis"),
    ckdStages: ckdStageRangeSchema,
    protein: nutritionTargetRangeSchema,
  }).strict(),
]);

const nutritionExceptionFields = {
  adjustedWeight: z.object({
    minimumBmi: z.number().finite().positive(),
    idealWeightBmi: z.number().finite().positive(),
    weightDifferenceFactor: z.number().finite().min(0).max(1),
  }).strict().refine(rule => rule.idealWeightBmi <= rule.minimumBmi, {
    path: ["idealWeightBmi"],
    message: "Ideal-weight BMI must be at or below the minimum BMI for the rule.",
  }),
  kidneyFluidNote: z.string().trim().min(1).max(1000),
  fluidRestrictionNote: z.string().trim().min(1).max(1000),
};

export const editableNutritionTargetExceptionsSchema = z.object({
  ...nutritionExceptionFields,
  kidneyProteinRules: z.array(kidneyProteinRuleSchema).max(DIALYSIS_STATUS_OPTIONS.length)
    .refine(rules => new Set(rules.map(rule => rule.dialysisStatusId)).size === rules.length, {
      message: "Choose a different dialysis status for each protein rule.",
    }),
}).strict();

export const nutritionTargetExceptionsSchema = z.union([
  editableNutritionTargetExceptionsSchema,
  // Preserve saved versions until the exceptions are explicitly edited.
  z.object({
    ...nutritionExceptionFields,
    haemodialysisProtein: nutritionTargetRangeSchema,
    nonDialysisCkdProtein: ckdStageRangeSchema.safeExtend({ protein: nutritionTargetRangeSchema }).optional(),
  }).strict(),
]);

export function kidneyProteinRules(exceptions: z.infer<typeof nutritionTargetExceptionsSchema>): z.infer<typeof kidneyProteinRuleSchema>[] {
  if ("kidneyProteinRules" in exceptions) return exceptions.kidneyProteinRules;
  const rules: z.infer<typeof kidneyProteinRuleSchema>[] = [
    { dialysisStatusId: "haemodialysis", protein: exceptions.haemodialysisProtein },
  ];
  const ckd = exceptions.nonDialysisCkdProtein;
  if (ckd) rules.push({
    dialysisStatusId: "not_on_dialysis",
    ckdStages: { minStage: ckd.minStage, maxStage: ckd.maxStage },
    protein: ckd.protein,
  });
  return rules;
}

export const reportGuidanceSchema = z.object({
  // Workbook rows are reviewed here before they are connected to report generation.
  toxicityWorkbook: toxicityWorkbookSchema.optional(),
  nutrition: z.array(z.object({
    id: ruleIdSchema, label, riskCategoryId: ruleIdSchema.nullable(),
    coreStrategy: z.string().trim().min(1).max(4000).optional(),
    clinicalActions: z.string().trim().min(1).max(8000).optional(),
    targets: nutritionTargetRangesSchema.optional(),
    proteinTargetNote: z.string().trim().min(1).max(1000).optional(),
    enabled: z.boolean(), source: sourceSchema,
  }).strict().refine(row => row.targets !== undefined || (row.coreStrategy !== undefined && row.clinicalActions !== undefined), {
    path: ["targets"],
    message: "A nutrition rule requires structured targets or both saved guidance fields.",
  })).max(30),
  nutritionTargetExceptions: nutritionTargetExceptionsSchema.optional(),
  toxicity: z.array(z.object({
    id: ruleIdSchema, classId: ruleIdSchema, treatmentTypeId: ruleIdSchema,
    // Historical topic labels remain readable, but selecting guidance no longer
    // depends on a predicted toxicity. New rows may leave this blank.
    expectedToxicity: z.string().trim().max(200).default(""), nutritionalInterventions: z.string().trim().min(1).max(8000),
    // Optional class-level wording when the source row also names an individual drug.
    classLevelToxicity: label.optional(), classLevelInterventions: z.string().trim().min(1).max(8000).optional(),
    // Absent on historical rows: an unmapped row needs review and is never
    // evidence of a patient-confirmed effect.
    match: toxicityMatchSchema.optional(),
    enabled: z.boolean(), requiresDrugConfirmation: z.boolean(), source: sourceSchema,
  }).strict()).max(500),
}).strict();

const medicalGlossaryEntrySchema = z.object({
  id: ruleIdSchema,
  term: label,
  definition: z.string().trim().min(1, "Enter a definition.").max(4000),
  source: sourceSchema.optional(),
}).strict();

export const medicalGlossarySchema = z.array(medicalGlossaryEntrySchema).max(300).superRefine((entries, context) => {
  const ids = new Set<string>();
  const terms = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const term = entry.term.toLowerCase();
    if (ids.has(entry.id)) context.addIssue({ code: "custom", path: [index, "id"], message: "Each medical term needs a unique ID." });
    if (terms.has(term)) context.addIssue({ code: "custom", path: [index, "term"], message: "This medical term already exists." });
    ids.add(entry.id);
    terms.add(term);
  }
});
export type MedicalGlossaryEntry = z.infer<typeof medicalGlossaryEntrySchema>;

export const finalAssessmentDefinitionSchema = z.object({
  formatVersion: z.literal(FINAL_ASSESSMENT_FORMAT_VERSION),
  profile: z.literal(FINAL_ASSESSMENT_PROFILE),
  name: label,
  description: z.string().max(5000),
  sections: z.array(finalAssessmentSectionSchema).length(5),
  supportingInputs: z.array(finalAssessmentSupportingInputSchema).length(6),
  // Absence preserves historical definitions; the evaluator uses the original defaults.
  faceScanScoring: faceScanScoringConfigSchema.optional(),
  // Kept separate from the Overall Health Score; older rule versions have no stress points.
  stressScoring: stressScoringConfigSchema.optional(),
  // Optional so historical versions remain readable without rewriting their definition.
  drugClassConfig: drugClassConfigSchema.optional(),
  foodRestrictionConfig: foodRestrictionConfigSchema.optional(),
  // Historical rule versions predate report guidance and remain readable.
  reportGuidance: reportGuidanceSchema.optional(),
  // Later guidance layers are optional so pinned historical versions keep their meaning.
  carePlanGuidance: carePlanGuidanceSchema.optional(),
  medicalGlossary: medicalGlossarySchema.optional(),
  // Historical approved versions remain readable without AI configuration.
  reportAi: reportAiConfigSchema.optional(),
  riskCategories: z.array(finalRiskCategorySchema).min(1).max(20),
  provisional: z.union([z.object({
    status: z.literal(FINAL_ASSESSMENT_PROVISIONAL_STATUS),
    clinicalUsePermitted: z.literal(false),
    notice: label,
  }).strict(), z.object({ status: z.literal("CLIENT_CONFIRMED"), clinicalUsePermitted: z.literal(true), notice: label }).strict()]),
  interventions: z.object({ status: z.literal("NOT_APPLICABLE"), note: label }).strict(),
  samples: z.array(finalAssessmentSampleSchema).max(100),
}).strict();

export type FinalAssessmentDefinition = z.infer<typeof finalAssessmentDefinitionSchema>;
export type FinalAssessmentSection = FinalAssessmentDefinition["sections"][number];
export type FinalAssessmentField = FinalAssessmentSection["fields"][number];
export type FinalAssessmentOption = z.infer<typeof finalAssessmentOptionSchema>;
export type FinalAssessmentSupportingInput = FinalAssessmentDefinition["supportingInputs"][number];
export type FinalAssessmentAnswers = z.infer<typeof answersSchema>;
export type FinalAssessmentAnswerValue = z.infer<typeof answerValueSchema>;
export type FinalAssessmentRiskCategory = FinalAssessmentDefinition["riskCategories"][number];
