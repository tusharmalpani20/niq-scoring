import { z } from "zod";

const lossPercent = z.number().positive().max(100);

export const cachexiaRuleSchema = z.object({
  requiresSixMonthWeight: z.literal(true),
  noLossBand: z.literal("at_risk"),
  cachexiaFromPercent: lossPercent,
  cachexiaThroughPercent: lossPercent,
}).strict().refine(rule => rule.cachexiaFromPercent < rule.cachexiaThroughPercent, {
  path: ["cachexiaThroughPercent"],
  message: "The upper weight-loss cutoff must be higher than the lower cutoff.",
});

export type CachexiaRule = z.infer<typeof cachexiaRuleSchema>;
