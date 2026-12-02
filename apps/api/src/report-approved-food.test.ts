import { expect, test } from "bun:test";
import { approvedFoodGuideContext, buildApprovedFoodGuide, reviewedFoodGuideIds } from "./report-approved-food";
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
    "Boiled lentils, unsalted", "Plain low-fat yogurt made with pasteurized milk, if tolerated.",
    "Oats cooked in water, unsalted", "Boiled and mashed pumpkin, unsalted",
  ]);
  expect(guide.limit).toHaveLength(5);
  expect(guide.limit.map(item => item.sourceId)).toEqual([
    "assessment_diet_preference", "food_safety_iddsi_texture", "food_safety_nci_nausea",
    "food_safety_nci_nausea", "food_safety_fda_raw_milk",
  ]);
});

test("excludes recorded allergens and defers examples for unclear restrictions or kidney disease", () => {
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
  const renal = buildApprovedFoodGuide(approvedFoodGuideContext({ dietPreferenceId, coMorbidityIds: ["co_morbidities_kidney_disease"] }, []));
  expect(renal.proteinLadder).toEqual([]);
  expect(renal.careNotes?.[0]?.text).toContain("recorded kidney condition");
});

test("bounds restriction tips to the Application payload limits", () => {
  const guide = buildApprovedFoodGuide(approvedFoodGuideContext({ dietPreferenceId, foodRestrictions: {
    status: "recorded", exclusions: [...foodExclusions],
  } }, []));
  expect(guide.limit.length).toBeLessThanOrEqual(8);
  expect(guide.limit.every(tip => tip.text.length <= 240)).toBe(true);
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
