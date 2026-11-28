import { z } from "zod";

export const WEIGHT_PROJECTION_TRIGGERS = {
  minimumTreatments: 2,
  tumourTypeId: "tumour_type_metastatic_secondary",
  appetiteIds: ["appetite_status_reduced", "appetite_status_no_appetite"],
} as const;

const lossPercent = z.number().positive().max(100);

export const weightProjectionRuleSchema = z.object({
  requiresCompleteInputs: z.literal(true),
  // Earlier saved rules did not store the projection period.
  horizonDays: z.literal(14).optional(),
  triggers: z.object({
    minimumTreatments: z.literal(WEIGHT_PROJECTION_TRIGGERS.minimumTreatments),
    tumourTypeId: z.literal(WEIGHT_PROJECTION_TRIGGERS.tumourTypeId),
    appetiteIds: z.tuple([z.literal(WEIGHT_PROJECTION_TRIGGERS.appetiteIds[0]), z.literal(WEIGHT_PROJECTION_TRIGGERS.appetiteIds[1])]),
  }).strict(),
  noFlagsLossPercent: z.literal(0),
  oneFlagLossPercent: lossPercent,
  multipleFlagsLossPercent: lossPercent,
}).strict().refine(rule => rule.oneFlagLossPercent < rule.multipleFlagsLossPercent, {
  path: ["multipleFlagsLossPercent"],
  message: "The loss for two or three flags must be greater than the loss for one flag.",
});

export type WeightProjectionRule = z.infer<typeof weightProjectionRuleSchema>;
