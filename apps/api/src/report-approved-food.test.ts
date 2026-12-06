import { expect, test } from "bun:test";
import { approvedFoodCandidates, approvedFoodGuideContext, buildApprovedFoodGuide, finalizeFoodSuggestions,
  foodSuggestionSources, reviewedFoodGuideIds, selectFoodIdsForReview } from "./report-approved-food";
import { foodExclusions } from "./report-food-catalog";

const dietPreferenceId = "vegetarian" as const;
const swallowing = [{ id: "fact:assessment_gastrointestinal_symptoms_gastrointestinal_symptoms_dysphagia",
  text: "Assessment records Gastrointestinal symptoms: Dysphagia." }];

test("builds three vegetarian plate groups and a sourced protein ladder from verified servings", () => {
  const guide = buildApprovedFoodGuide(approvedFoodGuideContext({ dietPreferenceId }, swallowing));
  expect(guide.allergyStatus).toBe("unknown");
  expect(guide.plateGroups.map(row => row.id)).toEqual(["protein", "starch", "vegetables"]);
  expect(guide.proteinLadder.map(({ foodId, servingGrams, proteinGrams }) => [foodId, servingGrams, proteinGrams])).toEqual([
    ["cooked_lentils", 99, 8.9], ["cooked_mung_beans", 101, 7.1], ["soft_tofu", 90, 6.5], ["plain_yogurt", 113, 5.9],
  ]);
  expect(guide.proteinLadder.every(row => row.servingLabel && guide.sources.some(source => source.id === row.sourceId && source.url))).toBe(true);
  expect(guide.careNotes?.some(note => note.text.includes("food texture confirmed by your care team"))).toBe(true);
  expect(guide.limit.some(item => item.text.includes("unpasteurized milk"))).toBe(true);
});

test("fills both food panels with reviewed choices and limits triggered by recorded symptoms", () => {
  const context = approvedFoodGuideContext({ dietPreferenceId }, [...swallowing,
    { id: "fact:assessment_dietary_symptoms_dietary_symptoms_nausea", text: "Assessment records dietary symptoms: Nausea." },
  ]);
  const guide = buildApprovedFoodGuide(context, ["cooked_lentils", "plain_yogurt", "cooked_oats", "mashed_pumpkin"]);
  expect(guide.eatMore.map(item => item.text)).toEqual([
    "Boiled lentils, unsalted", "Choose plain low-fat yogurt made with pasteurized milk if you tolerate it.",
    "Oats cooked in water, unsalted", "Boiled and mashed pumpkin, unsalted",
  ]);
  expect(guide.limit).toHaveLength(5);
  expect(guide.limit.map(item => item.sourceId)).toEqual([
    "assessment_diet_preference", "food_safety_iddsi_texture", "food_safety_nci_nausea",
    "food_safety_nci_nausea", "food_safety_fda_raw_milk",
  ]);
  expect(finalizeFoodSuggestions(guide).eatMore[0]?.text)
    .toBe("Ask your care team whether boiled lentils, unsalted, fits the texture they advised.");
});

test("excludes recorded allergens and defers examples for unresolved restrictions", () => {
  const restricted = buildApprovedFoodGuide(approvedFoodGuideContext({ dietPreferenceId, foodRestrictions: {
    status: "recorded", exclusions: ["milk", "soy"],
  } }, []));
  expect(restricted.proteinLadder.map(row => row.foodId)).toEqual(["cooked_lentils", "cooked_chickpeas", "cooked_mung_beans"]);
  expect(restricted.limit[0]?.text).toBe("Avoid foods containing milk and soy, as recorded in your food restrictions. Check ingredient labels.");
  expect(restricted.exclusions).toEqual(["milk", "soy"]);
  const unresolved = buildApprovedFoodGuide(approvedFoodGuideContext({ dietPreferenceId, foodRestrictions: {
    status: "unresolved", exclusions: ["milk"],
  } }, swallowing));
  expect(unresolved.plateGroups).toEqual([]);
  expect(unresolved.proteinLadder).toEqual([]);
  expect(unresolved.eatMore).toEqual([]);
  expect(unresolved.careNotes?.some(note => note.text.includes("Confirm the foods and ingredients"))).toBe(true);
  expect(unresolved.exclusions).toEqual(["milk"]);
  expect(unresolved.limit).toEqual([{ sourceId: "assessment_food_restrictions",
    text: "Avoid foods containing milk, as recorded in your food restrictions. Check ingredient labels." }]);
});

test("offers reviewed discussion examples for kidney disease with incomplete assessment details", () => {
  const facts = {
    dietPreferenceId: "non_vegetarian",
    coMorbidityIds: ["co_morbidities_kidney_disease"],
  } satisfies Parameters<typeof approvedFoodGuideContext>[0];
  const context = approvedFoodGuideContext(facts, []);
  const candidates = approvedFoodCandidates(context);
  expect(candidates.map(food => food.id)).toEqual(["stewed_chicken", "cooked_rice", "mashed_zucchini", "boiled_carrots"]);
  const selected = selectFoodIdsForReview(["cooked_rice", "boiled_carrots", "unlisted"], candidates);
  expect(selected).toEqual(["stewed_chicken", "cooked_rice", "boiled_carrots"]);
  const guide = buildApprovedFoodGuide(context, selected);
  expect(guide.discussionExamples?.map(item => item.text)).toEqual(["Stewed chicken breast, meat only", "Cooked white rice, unsalted", "Boiled carrots, unsalted"]);
  expect(guide.discussionExamples?.every(item => guide.sources.some(source => source.id === item.sourceId && source.url))).toBe(true);
  expect(guide.allergyStatus).toBe("unknown");
  expect(guide.careNotes?.[0]?.text).toContain("confirm food choices and protein portions");
  expect(guide.limit[0]?.text).toContain("lower-sodium alternatives");
  expect(guide.plateGroups.map(group => group.id)).toEqual(["protein", "starch", "vegetables"]);
  expect(guide.proteinLadder).toMatchObject([{ foodId: "stewed_chicken", servingGrams: 95, proteinGrams: 27.5 }]);
  expect(guide.eatMore).toEqual([]);
  expect(buildApprovedFoodGuide(context, []).discussionExamples).toBeUndefined();

  const restricted = approvedFoodGuideContext({ ...facts, foodRestrictions: { status: "recorded", exclusions: ["rice"] } }, []);
  expect(approvedFoodCandidates(restricted).map(food => food.id)).toEqual(["stewed_chicken", "mashed_zucchini", "boiled_carrots"]);
  const sources = foodSuggestionSources(guide);
  const revised = finalizeFoodSuggestions(buildApprovedFoodGuide(restricted), sources, [
    { id: "discussion-1", text: "Ask your dietitian about the rice example." },
    { id: "discussion-2", text: "Ask your dietitian about the carrot example." },
  ]);
  expect(revised.discussionExamples?.map(item => item.text)).not.toContain("Ask your dietitian about the rice example.");
  expect(revised.discussionExamples?.map(item => item.text)).toContain("Ask your dietitian about the carrot example.");
  expect(revised.discussionExamples?.map(item => item.text)).toContain("Ask your care team whether stewed chicken breast, meat only, could be a protein option for you.");
  expect(revised.discussionExamples?.every(item => !/\brice\b/i.test(item.text))).toBe(true);
  expect(finalizeFoodSuggestions(buildApprovedFoodGuide(context, [])).discussionExamples).toBeUndefined();
  expect(foodSuggestionSources(buildApprovedFoodGuide(restricted)).every(source => !source.text.includes("as recorded in your food restrictions"))).toBe(true);
  const unknownAllergiesOnDialysis = approvedFoodGuideContext({ ...facts, dialysisStatusId: "haemodialysis" }, []);
  expect(approvedFoodCandidates(unknownAllergiesOnDialysis)).toEqual(candidates);
  expect(approvedFoodCandidates(approvedFoodGuideContext(facts, swallowing))).toEqual([]);
  const unresolved = approvedFoodGuideContext({ ...facts, foodRestrictions: { status: "unresolved", exclusions: [] } }, []);
  expect(approvedFoodCandidates(unresolved)).toEqual([]);
});

test("bounds restriction tips to the Application payload limits", () => {
  const guide = buildApprovedFoodGuide(approvedFoodGuideContext({ dietPreferenceId, foodRestrictions: {
    status: "recorded", exclusions: [...foodExclusions],
  } }, []));
  expect(guide.limit.length).toBeLessThanOrEqual(8);
  expect(guide.limit.every(tip => tip.text.length <= 240)).toBe(true);
});

test("offers discussion examples for recorded haemodialysis and respects diet, restrictions and review", () => {
  const facts = {
    dietPreferenceId: "non_vegetarian",
    kidneyDiseaseTypeId: "ckd",
    dialysisStatusId: "haemodialysis",
    foodRestrictions: { status: "none_reported", exclusions: [] },
  } satisfies Parameters<typeof approvedFoodGuideContext>[0];
  const context = approvedFoodGuideContext(facts, []);
  const candidates = approvedFoodCandidates(context);
  expect(candidates.map(food => food.id)).toEqual(["renal_fresh_chicken", "renal_fresh_fish", "renal_cooked_rice", "renal_boiled_carrots"]);
  expect(selectFoodIdsForReview(["renal_fresh_fish"], candidates)).toEqual(candidates.map(food => food.id));

  const guide = buildApprovedFoodGuide(context, ["renal_fresh_fish", "renal_cooked_rice", "renal_boiled_carrots", "boiled_egg"]);
  expect(guide.careNotes?.[0]?.text).toContain("confirm food choices and protein portions");
  expect(guide.limit[0]?.text).toContain("fresh, lower-sodium alternatives");
  expect(guide.sources.some(source => source.url?.endsWith("/hemodialysis/eating-nutrition"))).toBe(true);
  expect(guide.proteinLadder).toMatchObject([{ foodId: "renal_fresh_fish", servingGrams: 85, proteinGrams: 19.41 }]);
  expect(guide.plateGroups.map(group => group.id)).toEqual(["protein", "starch", "vegetables"]);
  expect(guide.eatMore).toHaveLength(3);
  expect(guide.eatMore[0]?.text).toMatch(/discuss baked atlantic cod.*renal dietitian/i);

  const withFishAllergy = approvedFoodGuideContext({ ...facts, foodRestrictions: { status: "recorded", exclusions: ["fish"] } }, []);
  expect(approvedFoodCandidates(withFishAllergy).map(food => food.id)).not.toContain("renal_fresh_fish");
  expect(approvedFoodCandidates(approvedFoodGuideContext({ ...facts, dietPreferenceId }, [])).map(food => food.id))
    .toEqual(["renal_cooked_rice", "renal_boiled_carrots"]);
  expect(approvedFoodCandidates(approvedFoodGuideContext({ ...facts, dialysisStatusId: undefined }, [])).map(food => food.id))
    .toEqual(["stewed_chicken", "cooked_rice", "mashed_zucchini", "boiled_carrots"]);
  expect(approvedFoodCandidates(approvedFoodGuideContext(facts, swallowing))).toEqual([]);
  expect(approvedFoodCandidates(approvedFoodGuideContext({ ...facts, foodRestrictions: { status: "unresolved", exclusions: [] } }, []))).toEqual([]);
});

test("keeps selected foods unless the review gives a reason and cites known evidence", () => {
  const context = approvedFoodGuideContext({ dietPreferenceId }, swallowing);
  const chosen = ["plain_yogurt", "cooked_lentils", "mashed_pumpkin"];
  const evidenceId = "fact:assessment_restriction";
  const evidenceIds = new Set([evidenceId]);
  const exclude = (foodId: string) => ({ foodId, evidenceId, reason: "The recorded restriction applies to this food." });
  expect(reviewedFoodGuideIds(undefined, chosen, evidenceIds)).toBeUndefined();
  expect(reviewedFoodGuideIds([false], chosen, evidenceIds)).toEqual(chosen);
  expect(reviewedFoodGuideIds([], chosen, evidenceIds)).toEqual(chosen);
  expect(buildApprovedFoodGuide(context, reviewedFoodGuideIds(undefined, chosen, evidenceIds)).proteinLadder).toHaveLength(4);
  const partial = buildApprovedFoodGuide(context, reviewedFoodGuideIds([exclude("plain_yogurt"), exclude("soft_tofu")], chosen, evidenceIds));
  expect(partial.proteinLadder.map(row => row.foodId)).toEqual(["cooked_lentils"]);
  expect(partial.careNotes?.at(-1)?.text).toContain("complete the food guide");
  const withheld = buildApprovedFoodGuide(context, reviewedFoodGuideIds(chosen.map(exclude), chosen, evidenceIds));
  expect(withheld.proteinLadder).toEqual([]);
  expect(withheld.plateGroups).toEqual([]);
});
