import type { CachexiaRule } from "@niq-scoring/contracts/care-plan-guidance";
import { weightLossInRange } from "./weight-loss-range";

export type CachexiaBand = "at_risk" | "pre_cachexia" | "cachexia" | "refractory";

export function evaluateCachexia(rule: CachexiaRule | undefined, inputs: {
  currentWeightKg?: number | null;
  sixMonthWeightKg?: number | null;
}): CachexiaBand | null {
  const { currentWeightKg, sixMonthWeightKg } = inputs;
  if (!rule || sixMonthWeightKg == null || !Number.isFinite(sixMonthWeightKg) || sixMonthWeightKg <= 0
    || currentWeightKg == null || !Number.isFinite(currentWeightKg) || currentWeightKg <= 0) return null;
  if (currentWeightKg >= sixMonthWeightKg) return rule.noLossBand;

  // Use the same exact decimal comparison as the NIQ weight-loss score.
  if (!weightLossInRange(sixMonthWeightKg, currentWeightKg, {
    min: rule.cachexiaFromPercent, max: null, minInclusive: true, maxInclusive: false,
  })) return "pre_cachexia";
  return weightLossInRange(sixMonthWeightKg, currentWeightKg, {
    min: null, max: rule.cachexiaThroughPercent, minInclusive: false, maxInclusive: true,
  }) ? "cachexia" : "refractory";
}
