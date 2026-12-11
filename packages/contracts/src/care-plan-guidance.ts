import { z } from "zod";
import { ruleIdSchema } from "./rule-definition";
import { oncologyGuidanceSchema, initialOncologyGuidance, nutritionalStatusSchema, type NutritionalStatus } from "./oncology-guidance-template";
import { productGuidanceSchema, initialProductGuidance } from "./product-guidance-template";
import { withProductPhaseMapDefaults } from "./product-guidance";
import { cycleGuidanceSchema } from "./cycle-guidance";
import { glimBmiRuleSchema } from "./glim-bmi";
import { cachexiaRuleSchema } from "./cachexia";
import { weightProjectionRuleSchema } from "./weight-projection";

export { nutritionalStatusSchema };
export type { NutritionalStatus };
export { cycleGuidanceSchema, type CycleGuidance } from "./cycle-guidance";
export { evaluateGlimBmi, glimBmiRuleSchema, type GlimBmiRule } from "./glim-bmi";
export { cachexiaRuleSchema, type CachexiaRule } from "./cachexia";
export { weightProjectionRuleSchema, WEIGHT_PROJECTION_TRIGGERS, type WeightProjectionRule } from "./weight-projection";
export const RADIOTHERAPY_TREATMENT_ID = "current_cancer_treatment_radiation";

export const otherSupplementsSchema = z.object({
  entries: z.array(z.object({
    id: ruleIdSchema,
    nutrient: z.string().trim().min(1).max(180),
    reason: z.string().trim().min(1).max(2000).optional(),
    action: z.string().trim().min(1).max(2000).optional(),
    referenceIds: z.array(ruleIdSchema).max(20),
  }).strict()).max(60),
  references: z.array(z.object({
    id: ruleIdSchema,
    number: z.string().trim().min(1).max(20),
    text: z.string().trim().min(1).max(2000),
  }).strict()).max(100),
}).strict().superRefine(({ entries, references }, context) => {
  function unique(values: readonly string[], path: string, label: string) {
    if (new Set(values).size !== values.length) context.addIssue({ code: "custom", path: [path], message: `${label} must be unique.` });
  }
  const ids = new Set(references.map(reference => reference.id));
  unique(references.map(reference => reference.id), "references", "Reference identifiers");
  unique(references.map(reference => reference.number), "references", "Reference numbers");
  unique(entries.map(entry => entry.id), "entries", "Supplement identifiers");
  for (const [index, entry] of entries.entries()) {
    if (new Set(entry.referenceIds).size !== entry.referenceIds.length || entry.referenceIds.some(id => !ids.has(id))) {
      context.addIssue({ code: "custom", path: ["entries", index, "referenceIds"], message: "Choose distinct references from the Other supplements list." });
    }
  }
});

/** Every rule version owns its own clinical mapping and editable workbook guidance. */
export const carePlanGuidanceSchema = z.object({
  riskStatusMapping: z.array(z.object({
    riskCategoryId: ruleIdSchema,
    nutritionalStatus: nutritionalStatusSchema,
  }).strict()).max(20),
  preConditioningStartPolicy: z.enum(["date_window", "relative_guidance"]).optional(),
  surgicalOverlapPolicy: z.enum(["surgical_priority", "clinician_choice"]),
  oncology: oncologyGuidanceSchema,
  cycleGuidance: cycleGuidanceSchema.optional(),
  nutritionCalculations: z.object({
    glimBmi: glimBmiRuleSchema.optional(), cachexia: cachexiaRuleSchema.optional(), weightProjection: weightProjectionRuleSchema.optional(),
    glimCriterionResults: z.boolean().optional(),
  }).strict().optional(),
  otherSupplements: otherSupplementsSchema.optional(),
  products: productGuidanceSchema,
}).strict();

export type CarePlanGuidance = z.infer<typeof carePlanGuidanceSchema>;

/** Fixed defaults apply on draft edits; published definitions retain their saved policies. */
export function withCurrentCarePlanDefaults(guidance: CarePlanGuidance): CarePlanGuidance {
  return { ...guidance, preConditioningStartPolicy: "relative_guidance", surgicalOverlapPolicy: "surgical_priority",
    products: withProductPhaseMapDefaults(guidance.products) };
}

/** Defaults refer to stable risk IDs; renaming a category does not change its mapping. */
export function initialCarePlanGuidance(): CarePlanGuidance {
  return carePlanGuidanceSchema.parse({
    riskStatusMapping: [
      { riskCategoryId: "low", nutritionalStatus: "well_nourished" },
      { riskCategoryId: "moderate", nutritionalStatus: "moderately_nourished" },
      { riskCategoryId: "high", nutritionalStatus: "severely_malnourished" },
    ],
    preConditioningStartPolicy: "relative_guidance",
    surgicalOverlapPolicy: "surgical_priority",
    oncology: initialOncologyGuidance(),
    products: initialProductGuidance(),
  });
}
