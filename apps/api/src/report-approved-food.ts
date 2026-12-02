import { z } from "zod";
import {
  eligibleFoodCandidates,
  type FoodCandidate,
  type FoodDiet,
  type FoodRestrictions,
} from "./report-food-catalog";
import { hasMatchedKidneyCondition, type ReportEvidence, type ReportContentRequest } from "./report-content";

const groupLabels = { protein: "Protein foods", starch: "Grains and starches", vegetables: "Vegetables" } as const;
type FoodGroup = keyof typeof groupLabels;
type Source = { id: string; title: string; url?: string };
type Tip = { text: string; sourceId: string };
export type ApprovedFoodGuide = {
  plateGroups: { id: FoodGroup; label: string; foods: string[] }[];
  proteinLadder: { foodId: string; label: string; servingGrams: number; servingLabel?: string; proteinGrams: number; sourceId: string }[];
  eatMore: Tip[];
  limit: Tip[];
  careNotes?: Tip[];
  sources: Source[];
  allergyStatus: FoodRestrictions["status"];
  exclusions?: FoodRestrictions["exclusions"];
};

const dietSource = { id: "assessment_diet_preference", title: "Recorded diet preference" };
const restrictionSource = { id: "assessment_food_restrictions", title: "Recorded food restriction information" };
const swallowingSource = { id: "assessment_swallowing", title: "Recorded swallowing difficulty" };
const kidneySource = { id: "assessment_kidney_condition", title: "Recorded kidney condition" };
const foodReviewSource = { id: "food_guide_review", title: "Food guide review" };
const pasteurizationSource = {
  id: "food_safety_fda_raw_milk",
  title: "U.S. Food and Drug Administration, The Dangers of Raw Milk",
  url: "https://www.fda.gov/food/buy-store-serve-safe-food/dangers-raw-milk-unpasteurized-milk-can-pose-serious-health-risk",
};
const textureSource = {
  id: "food_safety_iddsi_texture",
  title: "International Dysphagia Diet Standardisation Initiative, Adult Consumer Handouts",
  url: "https://www.iddsi.org/images/Publications-Resources/PatientHandouts/English/Adults/consumer_handouts_for_adults_all_levels.pdf",
};
const nauseaSource = {
  id: "food_safety_nci_nausea",
  title: "National Cancer Institute, Nausea and Vomiting and Cancer",
  url: "https://www.cancer.gov/about-cancer/treatment/side-effects/nausea-vomiting",
};
const dietLimits: Partial<Record<FoodDiet, string>> = {
  vegetarian: "Choose foods without eggs, fish, poultry or meat to match the recorded vegetarian preference.",
  eggetarian: "Choose foods without fish, poultry or meat to match the recorded eggetarian preference.",
  jain: "Choose foods without eggs, fish, poultry or meat to match the recorded Jain preference.",
};
const displayExclusion = (exclusion: string) => exclusion.replaceAll("_", " ");

export const maxFoodGuideSelections = 12;
const maxProteinLadderEntries = 6;

function guideContext(facts: Pick<ReportContentRequest["facts"], "dietPreferenceId" | "foodRestrictions" | "kidneyDiseaseTypeId" | "coMorbidityIds">, evidence: ReportEvidence[]) {
  const restrictions: FoodRestrictions = facts.foodRestrictions ?? { status: "unknown", exclusions: [] };
  const swallowingDifficulty = evidence.some(row => row.id.startsWith("fact:assessment_gastrointestinal_symptoms_")
    && /\b(?:dysphagia|swallowing difficulties|difficulty swallowing)\b/iu.test(row.text));
  const kidney = Boolean(facts.kidneyDiseaseTypeId) || facts.coMorbidityIds?.includes("co_morbidities_kidney_disease") === true
    || hasMatchedKidneyCondition(evidence);
  const nausea = evidence.some(row => /^fact:assessment_(?:gastrointestinal|dietary)_symptoms_/u.test(row.id)
    && /\bnausea\b/iu.test(row.text));
  return { diet: facts.dietPreferenceId, restrictions, swallowingDifficulty, kidney, ...(nausea ? { nausea } : {}) };
}
export type FoodGuideContext = ReturnType<typeof guideContext>;
export { guideContext as approvedFoodGuideContext };

export function approvedFoodCandidates(context: FoodGuideContext) {
  const { diet, restrictions, swallowingDifficulty, kidney } = context;
  if (!diet || kidney || restrictions.status === "unresolved") return [];
  return eligibleFoodCandidates({ diet, restrictions, requiresTextureReview: swallowingDifficulty });
}

export function selectFoodIds(raw: unknown, candidates: readonly FoodCandidate[]): string[] {
  if (!Array.isArray(raw) || raw.length > maxFoodGuideSelections) return [];
  const allowed = new Set(candidates.map(({ id }) => id));
  return [...new Set(raw.filter((id): id is string => typeof id === "string" && allowed.has(id)))];
}

export function selectFoodIdsForReview(raw: unknown, candidates: readonly FoodCandidate[]): string[] {
  const selected = selectFoodIds(raw, candidates);
  const proteins = candidates.filter(food => food.group === "protein").map(food => food.id);
  // Where every eligible protein fits on the ladder, each should reach review.
  if (proteins.length > maxProteinLadderEntries) return selected;
  return [...new Set([...proteins, ...selected])].slice(0, maxFoodGuideSelections);
}

const foodExclusionSchema = z.object({ foodId: z.string(), reason: z.string().trim().min(1).max(350), evidenceId: z.string().min(1) }).strict();

export function reviewedFoodGuideIds(raw: unknown, chosenIds: readonly string[], evidenceIds: ReadonlySet<string>): string[] | undefined {
  if (!Array.isArray(raw) || raw.length > maxFoodGuideSelections) return undefined;
  const excludedIds = new Set<string>();
  for (const entry of raw) {
    const exclusion = foodExclusionSchema.safeParse(entry);
    if (exclusion.success && evidenceIds.has(exclusion.data.evidenceId)) excludedIds.add(exclusion.data.foodId);
  }
  return chosenIds.filter(id => !excludedIds.has(id));
}

function hasPlateAndLadderCoverage(chosen: readonly FoodCandidate[], candidates: readonly FoodCandidate[]) {
  const groups = new Set(chosen.map(food => food.group));
  const minProtein = Math.min(3, candidates.filter(food => food.group === "protein").length);
  return chosen.length > 0 && candidates.every(food => groups.has(food.group))
    && chosen.filter(food => food.group === "protein").length >= minProtein;
}

export function buildApprovedFoodGuide(context: FoodGuideContext, approvedIds?: readonly string[]): ApprovedFoodGuide {
  const { diet, restrictions, swallowingDifficulty, kidney, nausea } = context;
  const bySource = new Map<string, Source>();
  const careNotes: Tip[] = [];
  const limit: Tip[] = [];
  const tip = (source: Source, text: string): Tip => {
    bySource.set(source.id, source);
    return { text, sourceId: source.id };
  };
  if (swallowingDifficulty) careNotes.push(tip(swallowingSource, "Use the food texture confirmed by your care team for the recorded swallowing difficulty."));
  if (kidney) careNotes.push(tip(kidneySource, "Ask your care team to confirm food choices and protein portions for the recorded kidney condition."));
  if (restrictions.status === "unresolved") {
    careNotes.push(tip(restrictionSource, "Confirm the foods and ingredients to avoid with your care team before using a food guide."));
  } else if (restrictions.status === "recorded" && restrictions.exclusions.length) {
    const names = restrictions.exclusions.map(displayExclusion);
    const list = new Intl.ListFormat("en-GB");
    for (let start = 0; start < names.length; start += 5) {
      limit.push(tip(restrictionSource, `Avoid foods containing ${list.format(names.slice(start, start + 5))}, as recorded in your food restrictions. Check ingredient labels.`));
    }
  }
  if (restrictions.status !== "unresolved" && diet && dietLimits[diet]) limit.push(tip(dietSource, dietLimits[diet]!));
  // Add case-specific limits without replacing recorded exclusions or assigning
  // a swallowing texture, a drug interaction or a therapeutic diet.
  if (swallowingDifficulty && limit.length < 8) limit.push(tip(textureSource,
    "Check with your care team before eating dry, crunchy or crumbly foods, such as crackers, whole nuts or seeds."));
  if (nausea) {
    if (limit.length < 8) limit.push(tip(nauseaSource, "Avoid strong food smells if they make your nausea worse."));
    if (limit.length < 8) limit.push(tip(nauseaSource, "Limit fried or greasy foods if they make you feel sick."));
  }
  if (!diet) careNotes.push(tip(dietSource, "Confirm your diet preference with your care team so they can suggest suitable foods."));

  const candidates = approvedFoodCandidates(context);
  const byFood = new Map(candidates.map(food => [food.id, food]));
  const chosen = approvedIds === undefined ? candidates : selectFoodIds(approvedIds, candidates).map(id => byFood.get(id)!);
  const groups = Object.entries(groupLabels) as [FoodGroup, string][];
  const plateGroups = groups.flatMap(([id, label]) => {
    const members = chosen.filter(food => food.group === id).slice(0, 3);
    for (const { source } of members) bySource.set(source.id, source);
    return members.length ? [{ id, label, foods: members.map(food => food.label) }] : [];
  });
  const protein = chosen.filter(food => food.group === "protein").slice(0, maxProteinLadderEntries);
  const yogurtIncluded = protein.some(food => food.id === "plain_yogurt");
  if (yogurtIncluded) {
    if (limit.length < 8) limit.push(tip(pasteurizationSource, "Avoid yogurt made from unpasteurized milk."));
    else careNotes.push(tip(pasteurizationSource, "Choose yogurt made with pasteurized milk if you tolerate it."));
  }
  const proteinLadder = protein.sort((a, b) => b.proteinGrams - a.proteinGrams).map(food => {
    bySource.set(food.source.id, food.source);
    return { foodId: food.id, label: food.label, servingGrams: food.servingGrams, servingLabel: food.portionLabel,
      proteinGrams: food.proteinGrams, sourceId: food.source.id };
  });
  const eatMore = plateGroups.flatMap(group => chosen.filter(food => food.group === group.id)
    .slice(0, group.id === "protein" ? 3 : 2).map(food => food.id === "plain_yogurt"
      ? tip(pasteurizationSource, "Plain low-fat yogurt made with pasteurized milk, if tolerated.")
      : tip(food.source, food.label)));
  if (diet && approvedIds !== undefined && candidates.length && !hasPlateAndLadderCoverage(chosen, candidates))
    careNotes.push(tip(foodReviewSource, "Ask your care team to complete the food guide for your needs."));
  else if (diet && !chosen.length && !kidney && restrictions.status !== "unresolved")
    careNotes.push(tip(restrictionSource, "Ask your care team which foods suit your recorded diet and restrictions."));
  return { plateGroups, proteinLadder, eatMore, limit: restrictions.status === "unresolved" ? [] : limit,
    ...(careNotes.length ? { careNotes } : {}), sources: [...bySource.values()], allergyStatus: restrictions.status,
    ...(restrictions.status === "recorded" && restrictions.exclusions.length ? { exclusions: restrictions.exclusions } : {}) };
}
