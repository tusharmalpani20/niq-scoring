import type { CarePlanGuidance } from "@niq-scoring/contracts/care-plan-guidance";

type Supplements = NonNullable<CarePlanGuidance["otherSupplements"]>;
const internalCosmeticWorkbook = /\bNIQ[_ ]Report[_ ]Format[_ ]Cosmetic[_ ]Changes[_ ]Rule[_ ]Set(?:\s*\(\d+\))?\.xlsx\b/iu;
const calciumPublication = "Longvah T, et al. Indian Food Composition Tables 2017. National Institute of Nutrition, Hyderabad.";

/**
 * Support approved rule versions pinned before the Calcium citation was corrected.
 * D11 points to Reference 16 in the approved sample, whose bibliography names this publication.
 */
export function publishedSupplementReferences(supplements: Supplements): Supplements {
  const calciumReferences = new Set(supplements.entries
    .filter(entry => /^calcium$/i.test(entry.nutrient.trim()))
    .flatMap(entry => entry.referenceIds));
  const references = supplements.references.flatMap(reference => {
    if (!internalCosmeticWorkbook.test(reference.text)) return [reference];
    return calciumReferences.has(reference.id) && reference.number === "16" && /\bD11\b.*\bReference 16\b/isu.test(reference.text)
      ? [{ ...reference, text: calciumPublication }] : [];
  });
  const visibleReferenceIds = new Set(references.map(reference => reference.id));
  return {
    references,
    entries: supplements.entries.map(entry => ({
      ...entry, referenceIds: entry.referenceIds.filter(id => visibleReferenceIds.has(id)),
    })),
  };
}
