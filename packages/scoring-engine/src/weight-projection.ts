import { WEIGHT_PROJECTION_TRIGGERS, type WeightProjectionRule } from "@niq-scoring/contracts/care-plan-guidance";

const supportedTreatments = new Set([
  "current_cancer_treatment_chemotherapy", "current_cancer_treatment_radiation", "current_cancer_treatment_immunotherapy",
  "current_cancer_treatment_hormonal", "current_cancer_treatment_targeted",
]);
const supportedTumourTypes = new Set([
  "tumour_type_solid", "tumour_type_haematological", "tumour_type_in_situ", WEIGHT_PROJECTION_TRIGGERS.tumourTypeId,
]);
const supportedAppetites = new Set(["appetite_status_normal", ...WEIGHT_PROJECTION_TRIGGERS.appetiteIds]);

/** Return the projected percentage reduction from the recorded assessment inputs. */
export function evaluateWeightProjection(rule: WeightProjectionRule | undefined, inputs: {
  treatmentTypeIds?: readonly string[] | null;
  treatmentStatusId?: string | null;
  tumourTypeId?: string | null;
  appetiteId?: string | null;
}): number | null {
  const { treatmentStatusId, tumourTypeId, appetiteId } = inputs;
  const beforeTreatment = treatmentStatusId === "treatment_status_newly_diagnosed";
  // Some earlier assessments retained planned choices after hiding current treatment.
  const treatmentTypeIds = beforeTreatment ? [] : inputs.treatmentTypeIds ?? [];
  if (!rule || (!beforeTreatment && !treatmentTypeIds.length)
    || treatmentTypeIds.some(id => !supportedTreatments.has(id))
    || !tumourTypeId || !supportedTumourTypes.has(tumourTypeId)
    || !appetiteId || !supportedAppetites.has(appetiteId)) return null;

  const flags = Number(new Set(treatmentTypeIds).size >= rule.triggers.minimumTreatments)
    + Number(tumourTypeId === rule.triggers.tumourTypeId)
    + Number(rule.triggers.appetiteIds.some(id => id === appetiteId));
  if (flags === 0) return rule.noFlagsLossPercent;
  return flags === 1 ? rule.oneFlagLossPercent : rule.multipleFlagsLossPercent;
}
