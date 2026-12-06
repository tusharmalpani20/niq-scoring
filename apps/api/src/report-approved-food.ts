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
export type FoodChoice = Pick<FoodCandidate, "id" | "label" | "group">;
type Source = { id: string; title: string; url?: string };
type Tip = { text: string; sourceId: string };
export type FoodSuggestionEdit = { id: string; text: string };
export type FoodSuggestionSource = FoodSuggestionEdit & { kind: "eatMore" | "limit"; requiresTextureReview?: true };
export type ApprovedFoodGuide = {
  plateGroups: { id: FoodGroup; label: string; foods: string[] }[];
  proteinLadder: { foodId: string; label: string; servingGrams: number; servingLabel?: string; proteinGrams: number; sourceId: string }[];
  eatMore: Tip[];
  discussionExamples?: Tip[];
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
const kidneyDietSource = {
  id: "renal_food_niddk_ckd",
  title: "NIDDK, Healthy Eating for Adults with Chronic Kidney Disease",
  url: "https://www.niddk.nih.gov/health-information/kidney-disease/chronic-kidney-disease-ckd/healthy-eating-adults-chronic-kidney-disease",
};
const haemodialysisDietSource = {
  id: "renal_food_niddk_haemodialysis",
  title: "NIDDK, Eating & Nutrition for Hemodialysis",
  url: "https://www.niddk.nih.gov/health-information/kidney-disease/kidney-failure/hemodialysis/eating-nutrition",
};
const kidneyFoodExampleSource = {
  id: "renal_food_niddk_potassium_examples",
  title: "NIDDK, Potassium: Tips for People with Chronic Kidney Disease",
  url: "https://www.niddk.nih.gov/-/media/Files/Health-Information/Health-Professionals/Kidney-Disease/PotassiumTipsforPeopleCKD_EN.pdf",
};
const kidneyCod: FoodCandidate = {
  id: "renal_fresh_fish", label: "Baked Atlantic cod", group: "protein",
  portionLabel: "3 oz", servingGrams: 85, proteinGrams: 19.41, naturallySoft: false,
  exclusions: ["fish"], diets: ["non_vegetarian"],
  source: {
    id: "usda_sr28_cod_15016", title: "USDA Standard Reference, Atlantic cod, cooked with dry heat (NDB 15016)",
    url: "https://www.ars.usda.gov/ARSUserFiles/80400535/Data/SR/SR28/reports/sr28fg15.pdf#page=145",
  },
};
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

function guideContext(facts: Pick<ReportContentRequest["facts"], "dietPreferenceId" | "foodRestrictions" |
  "kidneyDiseaseTypeId" | "dialysisStatusId" | "coMorbidityIds">, evidence: ReportEvidence[]) {
  const restrictions: FoodRestrictions = facts.foodRestrictions ?? { status: "unknown", exclusions: [] };
  const swallowingDifficulty = evidence.some(row => row.id.startsWith("fact:assessment_gastrointestinal_symptoms_")
    && /\b(?:dysphagia|swallowing difficulties|difficulty swallowing)\b/iu.test(row.text));
  const kidney = Boolean(facts.kidneyDiseaseTypeId) || facts.coMorbidityIds?.includes("co_morbidities_kidney_disease") === true
    || hasMatchedKidneyCondition(evidence);
  const nausea = evidence.some(row => /^fact:assessment_(?:gastrointestinal|dietary)_symptoms_/u.test(row.id)
    && /\bnausea\b/iu.test(row.text));
  return { diet: facts.dietPreferenceId, restrictions, swallowingDifficulty, kidney,
    dialysisStatusId: facts.dialysisStatusId, ...(nausea ? { nausea } : {}) };
}
export type FoodGuideContext = ReturnType<typeof guideContext>;
export { guideContext as approvedFoodGuideContext };

function kidneyFoodChoices({ diet, dialysisStatusId, restrictions, swallowingDifficulty }: FoodGuideContext): FoodCandidate[] {
  // These are comparison examples for this dialysis type. The renal dietitian
  // sets portions and any individual restrictions.
  if (dialysisStatusId !== "haemodialysis" || !diet || swallowingDifficulty
    || restrictions.status === "unknown" || restrictions.status === "unresolved") return [];
  const verifiedFoods = eligibleFoodCandidates({ diet, restrictions });
  const proteins = verifiedFoods.filter(food => food.id === "stewed_chicken")
    .map(food => ({ ...food, id: "renal_fresh_chicken" }));
  if (kidneyCod.diets.includes(diet) && kidneyCod.exclusions.every(exclusion => !restrictions.exclusions.includes(exclusion))) {
    proteins.push(kidneyCod);
  }
  const sides = verifiedFoods.filter(food => food.id === "cooked_rice" || food.id === "boiled_carrots")
    .map(food => ({ ...food, id: `renal_${food.id}` }));
  return [...proteins, ...sides];
}

const kidneyDiscussionQuestions = new Map<string, (food: string) => string>([
  ["stewed_chicken", food => `Would ${food} fit my protein plan?`],
  ["cooked_rice", food => `Could ${food} work as a plain side?`],
  ["mashed_zucchini", food => `How might ${food} fit into a meal?`],
  ["boiled_carrots", food => `What about ${food} as another vegetable option?`],
]);

function kidneyFoodGuide(context: FoodGuideContext) {
  const { diet, dialysisStatusId, restrictions, swallowingDifficulty } = context;
  const discussionOnly = dialysisStatusId !== "haemodialysis" || restrictions.status === "unknown";
  if (!discussionOnly) return { candidates: kidneyFoodChoices(context), discussionOnly };
  const candidates = diet && !swallowingDifficulty && restrictions.status !== "unresolved"
    ? eligibleFoodCandidates({ diet, restrictions }).filter(food => kidneyDiscussionQuestions.has(food.id))
    : [];
  return { candidates, discussionOnly };
}

export function approvedFoodCandidates(context: FoodGuideContext): FoodChoice[] {
  const { diet, restrictions, swallowingDifficulty, kidney } = context;
  if (kidney) return kidneyFoodGuide(context).candidates;
  return diet ? eligibleFoodCandidates({ diet, restrictions, requiresTextureReview: swallowingDifficulty }) : [];
}

export function selectFoodIds(raw: unknown, candidates: readonly FoodChoice[]): string[] {
  if (!Array.isArray(raw) || raw.length > maxFoodGuideSelections) return [];
  const allowed = new Set(candidates.map(({ id }) => id));
  return [...new Set(raw.filter((id): id is string => typeof id === "string" && allowed.has(id)))];
}

export function selectFoodIdsForReview(raw: unknown, candidates: readonly FoodChoice[]): string[] {
  // Include the small renal comparison set in the independent review so each
  // available food group can be displayed unless the reviewer finds a conflict.
  if (candidates.every(food => food.id.startsWith("renal_"))) return candidates.map(food => food.id);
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
  if (kidney && restrictions.status !== "unresolved") {
    const source = context.dialysisStatusId === "haemodialysis" ? haemodialysisDietSource : kidneyDietSource;
    const swap = diet === "non_vegetarian" ? "processed meats" : "packaged foods";
    limit.push(tip(source, `Ask about fresh, lower-sodium alternatives to ${swap}.`));
  }
  if (restrictions.status === "unresolved") {
    careNotes.push(tip(restrictionSource, "Confirm the foods and ingredients to avoid with your care team before using a food guide."));
  }
  if (restrictions.exclusions.length) {
    const names = restrictions.exclusions.map(displayExclusion);
    const list = new Intl.ListFormat("en-GB");
    for (let start = 0; start < names.length; start += 5) {
      limit.push(tip(restrictionSource, `Avoid foods containing ${list.format(names.slice(start, start + 5))}, as recorded in your food restrictions. Check ingredient labels.`));
    }
  }
  if (restrictions.status !== "unresolved") {
    if (diet && dietLimits[diet]) limit.push(tip(dietSource, dietLimits[diet]!));
    // Keep case-specific limits separate from the recorded exclusions.
    if (swallowingDifficulty && limit.length < 8) limit.push(tip(textureSource,
      "Check with your care team before eating dry, crunchy or crumbly foods, such as crackers, whole nuts or seeds."));
    if (nausea) {
      if (limit.length < 8) limit.push(tip(nauseaSource, "Avoid strong food smells if they make your nausea worse."));
      if (limit.length < 8) limit.push(tip(nauseaSource, "Limit fried or greasy foods if they make you feel sick."));
    }
  }
  if (!diet) careNotes.push(tip(dietSource, "Confirm your diet preference with your care team so they can suggest suitable foods."));

  const kidneyGuide = kidney ? kidneyFoodGuide(context) : null;
  const candidates = kidneyGuide?.candidates
    ?? (diet ? eligibleFoodCandidates({ diet, restrictions, requiresTextureReview: swallowingDifficulty }) : []);
  const byFood = new Map(candidates.map(food => [food.id, food]));
  const chosen = approvedIds === undefined ? candidates : selectFoodIds(approvedIds, candidates).map(id => byFood.get(id)!);
  // Only eligible, reviewed foods reach these questions. The shared kidney
  // note asks the care team to confirm food choices and portions.
  const discussionExamples = kidneyGuide?.discussionOnly ? chosen.flatMap(food => {
    const question = kidneyDiscussionQuestions.get(food.id);
    if (!question) return [];
    const label = food.label.toLowerCase().replace(/, (.+)$/, " ($1)");
    return [tip(food.group === "protein" ? kidneyDietSource : kidneyFoodExampleSource, question(label))];
  }) : [];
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
  const eatMore = kidneyGuide?.discussionOnly ? [] : plateGroups.flatMap(group => chosen.filter(food => food.group === group.id)
    .slice(0, group.id === "protein" ? 3 : 2).map(food => {
      if (kidney) return tip(food.group === "protein" ? haemodialysisDietSource : kidneyFoodExampleSource,
        `Discuss ${food.label.toLowerCase()} with your renal dietitian.`);
      return food.id === "plain_yogurt"
        ? tip(pasteurizationSource, "Choose plain low-fat yogurt made with pasteurized milk if you tolerate it.")
        : tip(food.source, food.label);
    }));
  if (diet && !kidneyGuide?.discussionOnly && approvedIds !== undefined && candidates.length && !hasPlateAndLadderCoverage(chosen, candidates))
    careNotes.push(tip(foodReviewSource, "Ask your care team to complete the food guide for your needs."));
  else if (diet && !chosen.length && !kidney && restrictions.status !== "unresolved")
    careNotes.push(tip(restrictionSource, "Ask your care team which foods suit your recorded diet and restrictions."));
  return { plateGroups, proteinLadder, eatMore, limit,
    ...(discussionExamples.length ? { discussionExamples } : {}),
    ...(careNotes.length ? { careNotes } : {}), sources: [...bySource.values()], allergyStatus: restrictions.status,
    ...(restrictions.exclusions.length ? { exclusions: restrictions.exclusions } : {}) };
}

const hasKidneyFoodNote = (guide: ApprovedFoodGuide) => guide.careNotes?.some(note => note.sourceId === kidneySource.id);
const hasSwallowingFoodNote = (guide: ApprovedFoodGuide) => guide.careNotes?.some(note => note.sourceId === swallowingSource.id);

export function foodSuggestionSources(guide: ApprovedFoodGuide, candidates: readonly FoodChoice[] = []): FoodSuggestionSource[] {
  if (!guide.discussionExamples?.length) {
    if (!guide.eatMore.length || hasKidneyFoodNote(guide)) return [];
    // The selected plate may include foods outside the default card's top picks.
    const needsTextureReview = hasSwallowingFoodNote(guide);
    return candidates.filter(food => food.id !== "plain_yogurt")
      .map(food => ({ id: `eat-more-${food.id}`, kind: "eatMore", text: food.label,
        ...(needsTextureReview ? { requiresTextureReview: true as const } : {}) }));
  }
  // Fixed discussion questions, allergy, diet, and swallowing instructions bypass model editing.
  return guide.limit.flatMap(({ sourceId, text }, index) => [kidneyDietSource.id, haemodialysisDietSource.id, nauseaSource.id].includes(sourceId)
    ? [{ id: `limit-${index}`, kind: "limit" as const, text }] : []);
}

export function finalizeFoodSuggestions(guide: ApprovedFoodGuide, sources: readonly FoodSuggestionSource[] = [],
  edits: readonly FoodSuggestionEdit[] = []): ApprovedFoodGuide {
  const byId = new Map(edits.map(({ id, text }) => [id, text]));
  const needsTextureReview = hasSwallowingFoodNote(guide);
  const apply = (tips: Tip[], kind: FoodSuggestionSource["kind"]) => tips.map(tip => {
    // A suggestion for a food removed by the eligibility review cannot appear.
    const source = sources.find(source => source.kind === kind && source.text === tip.text);
    const text = source && byId.get(source.id);
    if (text) return { ...tip, text };
    if (kind === "limit" || tip.sourceId === pasteurizationSource.id) return tip;
    // A declined rewrite leaves the vetted food eligible. Keep the guidance
    // useful without adding a symptom claim, meal plan or serving instruction.
    const group = guide.plateGroups.find(group => group.foods.includes(tip.text));
    const option = group?.id === "vegetables" ? "vegetable" : group?.id ?? "food";
    const food = tip.text.toLowerCase();
    const foodPhrase = food.includes(", ") ? `${food},` : food;
    if (needsTextureReview) return { ...tip, text: `Ask your care team whether ${foodPhrase} fits the texture they advised.` };
    return { ...tip, text: `Add ${foodPhrase} as a ${option} option if you tolerate it.` };
  });
  return { ...guide,
    eatMore: hasKidneyFoodNote(guide) ? guide.eatMore : apply(guide.eatMore, "eatMore"),
    limit: apply(guide.limit, "limit") };
}
