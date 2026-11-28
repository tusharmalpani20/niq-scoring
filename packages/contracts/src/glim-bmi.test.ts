import { expect, test } from "bun:test";
import { evaluateGlimBmi, glimBmiRuleSchema } from "./glim-bmi";

const rule = glimBmiRuleSchema.parse({
  population: "global",
  requiresSixMonthWeight: true,
  ageCutoffYears: 70,
  underAgeCutoff: { severeBelow: 18.5, normalFrom: 20 },
  atOrAboveAgeCutoff: { severeBelow: 20, normalFrom: 22 },
});

test("uses the correct Global BMI band at the age and BMI boundaries", () => {
  const cases = [
    { ageYears: 69, bmi: 18.49, expected: "severe_low_bmi" },
    { ageYears: 69, bmi: 18.5, expected: "moderate_low_bmi" },
    { ageYears: 69, bmi: 19.95, expected: "moderate_low_bmi" },
    { ageYears: 69, bmi: 20, expected: "not_low_bmi" },
    { ageYears: 70, bmi: 19.95, expected: "severe_low_bmi" },
    { ageYears: 70, bmi: 20, expected: "moderate_low_bmi" },
    { ageYears: 70, bmi: 21.95, expected: "moderate_low_bmi" },
    { ageYears: 70, bmi: 22, expected: "not_low_bmi" },
  ];
  for (const { expected, ...inputs } of cases) expect(evaluateGlimBmi(rule, { ...inputs, sixMonthWeightKg: 60 })).toBe(expected);
});

test("withholds a BMI band when the six-month weight or a required input is missing or invalid", () => {
  expect(evaluateGlimBmi(rule, { ageYears: 70, bmi: 18 })).toBeNull();
  for (const sixMonthWeightKg of [null, 0, -1, NaN, Infinity]) {
    expect(evaluateGlimBmi(rule, { ageYears: 70, bmi: 18, sixMonthWeightKg })).toBeNull();
  }
  expect(evaluateGlimBmi(rule, { bmi: 18, sixMonthWeightKg: 60 })).toBeNull();
  expect(evaluateGlimBmi(rule, { ageYears: 70, sixMonthWeightKg: 60 })).toBeNull();
  expect(evaluateGlimBmi(undefined, { ageYears: 70, bmi: 18, sixMonthWeightKg: 60 })).toBeNull();
});
