import { z } from "zod";

const bmiBandSchema = z.object({
  severeBelow: z.number().positive(),
  normalFrom: z.number().positive(),
}).strict().refine(band => band.severeBelow < band.normalFrom, {
  path: ["normalFrom"],
  message: "The normal BMI cutoff must be higher than the severe BMI cutoff.",
});

export const glimBmiRuleSchema = z.object({
  population: z.literal("global"),
  requiresSixMonthWeight: z.literal(true),
  ageCutoffYears: z.number().int().positive(),
  underAgeCutoff: bmiBandSchema,
  atOrAboveAgeCutoff: bmiBandSchema,
}).strict();

export type GlimBmiRule = z.infer<typeof glimBmiRuleSchema>;
export type GlimBmiBand = "severe_low_bmi" | "moderate_low_bmi" | "not_low_bmi";

/** The BMI band is one GLIM criterion. The historical weight is an eligibility gate. */
export function evaluateGlimBmi(rule: GlimBmiRule | undefined, inputs: {
  ageYears?: number | null;
  bmi?: number | null;
  sixMonthWeightKg?: number | null;
}): GlimBmiBand | null {
  const { ageYears, bmi, sixMonthWeightKg } = inputs;
  if (!rule || sixMonthWeightKg == null || !Number.isFinite(sixMonthWeightKg) || sixMonthWeightKg <= 0
    || ageYears == null || !Number.isFinite(ageYears) || ageYears < 0
    || bmi == null || !Number.isFinite(bmi) || bmi <= 0) return null;

  const band = ageYears < rule.ageCutoffYears ? rule.underAgeCutoff : rule.atOrAboveAgeCutoff;
  if (bmi < band.severeBelow) return "severe_low_bmi";
  return bmi < band.normalFrom ? "moderate_low_bmi" : "not_low_bmi";
}
