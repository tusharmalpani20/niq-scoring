import { expect, test } from "bun:test";
import { weightProjectionRuleSchema } from "@niq-scoring/contracts/care-plan-guidance";
import { evaluateWeightProjection } from "./weight-projection";

const rule = weightProjectionRuleSchema.parse({
  requiresCompleteInputs: true,
  triggers: { minimumTreatments: 2, tumourTypeId: "tumour_type_metastatic_secondary", appetiteIds: ["appetite_status_reduced", "appetite_status_no_appetite"] },
  noFlagsLossPercent: 0, oneFlagLossPercent: 2, multipleFlagsLossPercent: 5,
});
const baseline = {
  treatmentTypeIds: ["current_cancer_treatment_chemotherapy"],
  tumourTypeId: "tumour_type_solid",
  appetiteId: "appetite_status_normal",
};

test("matches all eight flag combinations in the projection rule", () => {
  const cases = [
    [true, true, true, 5], [true, true, false, 5], [true, false, true, 5], [false, true, true, 5],
    [true, false, false, 2], [false, true, false, 2], [false, false, true, 2], [false, false, false, 0],
  ] as const;
  for (const [treatment, tumour, appetite, expected] of cases) {
    expect(evaluateWeightProjection(rule, {
      treatmentTypeIds: treatment ? [...baseline.treatmentTypeIds, "current_cancer_treatment_radiation"] : baseline.treatmentTypeIds,
      tumourTypeId: tumour ? "tumour_type_metastatic_secondary" : baseline.tumourTypeId,
      appetiteId: appetite ? "appetite_status_reduced" : baseline.appetiteId,
    })).toBe(expected);
  }
  expect(evaluateWeightProjection(rule, { ...baseline, appetiteId: "appetite_status_no_appetite" })).toBe(2);
  expect(evaluateWeightProjection(rule, { ...baseline, treatmentTypeIds: [...baseline.treatmentTypeIds, ...baseline.treatmentTypeIds] })).toBe(0);
});

test("skips the projection when any required answer is missing or unsupported", () => {
  expect(evaluateWeightProjection(rule, { tumourTypeId: baseline.tumourTypeId, appetiteId: baseline.appetiteId })).toBeNull();
  expect(evaluateWeightProjection(rule, { treatmentTypeIds: baseline.treatmentTypeIds, appetiteId: baseline.appetiteId })).toBeNull();
  expect(evaluateWeightProjection(rule, { treatmentTypeIds: baseline.treatmentTypeIds, tumourTypeId: baseline.tumourTypeId })).toBeNull();
  expect(evaluateWeightProjection(rule, { ...baseline, treatmentTypeIds: [] })).toBeNull();
  expect(evaluateWeightProjection(rule, { ...baseline, treatmentTypeIds: ["current_cancer_treatment_other"] })).toBeNull();
  expect(evaluateWeightProjection(rule, { ...baseline, tumourTypeId: "unknown" })).toBeNull();
  expect(evaluateWeightProjection(rule, { ...baseline, appetiteId: "unknown" })).toBeNull();
});

test("counts zero treatments for a newly diagnosed patient with a recorded tumour type and appetite", () => {
  const beforeTreatment = {
    ...baseline, treatmentStatusId: "treatment_status_newly_diagnosed", treatmentTypeIds: [],
  };
  expect(evaluateWeightProjection(rule, beforeTreatment)).toBe(0);
  expect(evaluateWeightProjection(rule, { ...beforeTreatment, appetiteId: "appetite_status_reduced" })).toBe(2);
  const metastatic = { ...beforeTreatment, tumourTypeId: "tumour_type_metastatic_secondary" };
  expect(evaluateWeightProjection(rule, metastatic)).toBe(2);
  expect(evaluateWeightProjection(rule, { ...metastatic, appetiteId: "appetite_status_reduced" })).toBe(5);
  expect(evaluateWeightProjection(rule, { ...beforeTreatment, appetiteId: null })).toBeNull();
  expect(evaluateWeightProjection(rule, { ...beforeTreatment, tumourTypeId: null })).toBeNull();
  expect(evaluateWeightProjection(rule, { ...beforeTreatment, treatmentStatusId: "treatment_status_under_treatment" })).toBeNull();
});

test("treatments retained on newly diagnosed assessments do not count as active treatments", () => {
  const beforeTreatment = {
    ...baseline, treatmentStatusId: "treatment_status_newly_diagnosed",
    treatmentTypeIds: ["current_cancer_treatment_chemotherapy", "current_cancer_treatment_radiation"],
  };
  expect(evaluateWeightProjection(rule, beforeTreatment)).toBe(0);
  expect(evaluateWeightProjection(rule, { ...beforeTreatment, appetiteId: "appetite_status_reduced" })).toBe(2);
  expect(evaluateWeightProjection(rule, { ...beforeTreatment, treatmentTypeIds: ["current_cancer_treatment_other"] })).toBe(0);
});
