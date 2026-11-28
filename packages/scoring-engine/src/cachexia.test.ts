import { expect, test } from "bun:test";
import { cachexiaRuleSchema } from "@niq-scoring/contracts/care-plan-guidance";
import { evaluateCachexia } from "./cachexia";

const rule = cachexiaRuleSchema.parse({
  requiresSixMonthWeight: true, noLossBand: "at_risk", cachexiaFromPercent: 5, cachexiaThroughPercent: 10,
});

test("uses At Risk for stable or increased weight and includes both exact cutoffs in Cachexia", () => {
  const cases = [
    [63.1, "at_risk"],
    [64, "at_risk"],
    [59.946, "pre_cachexia"],
    [59.945, "cachexia"],
    [56.79, "cachexia"],
    [56.789, "refractory"],
  ] as const;
  for (const [currentWeightKg, expected] of cases) {
    expect(evaluateCachexia(rule, { currentWeightKg, sixMonthWeightKg: 63.1 })).toBe(expected);
  }
});

test("returns no cachexia band when either weight is missing or invalid", () => {
  expect(evaluateCachexia(rule, { currentWeightKg: 70 })).toBeNull();
  expect(evaluateCachexia(rule, { sixMonthWeightKg: 70 })).toBeNull();
  for (const invalid of [null, 0, -1, NaN, Infinity]) {
    expect(evaluateCachexia(rule, { currentWeightKg: 70, sixMonthWeightKg: invalid })).toBeNull();
    expect(evaluateCachexia(rule, { currentWeightKg: invalid, sixMonthWeightKg: 70 })).toBeNull();
  }
});
