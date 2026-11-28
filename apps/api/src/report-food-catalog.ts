/**
 * USDA FoodData Central SR Legacy, April 2018, CC0. Each record was checked in
 * the official archive against food.csv, food_portion.csv, and protein
 * (nutrient 1003, g per 100 g edible portion) in food_nutrient.csv.
 * https://fdc.nal.usda.gov/download-datasets/
 *
 * Half-cup examples use half of the source cup weight. The food state on the
 * label matches the source; the example quantities are comparison measures.
 */
export const foodExclusions = [
  "milk", "lactose", "gluten", "wheat", "soy", "egg", "fish", "shellfish",
  "peanut", "tree_nut", "sesame", "lentils", "mung_bean", "chickpea", "pea",
  "rice", "oats", "pumpkin", "carrot", "green_bean", "chicken", "potato",
  "banana", "spinach", "zucchini", "butternut_squash", "quinoa",
] as const;

export type FoodExclusion = typeof foodExclusions[number];
export type FoodDiet = "vegetarian" | "non_vegetarian" | "eggetarian" | "jain";
export type FoodRestrictions = {
  status: "unknown" | "none_reported" | "recorded" | "unresolved";
  exclusions: readonly FoodExclusion[];
};
export type FoodCandidate = {
  id: string;
  label: string;
  group: "protein" | "starch" | "vegetables";
  portionLabel: string;
  servingGrams: number;
  proteinGrams: number;
  /** Flags softer forms for review. Swallowing safety still depends on prescribed texture. */
  naturallySoft: boolean;
  source: { id: string; title: string; url: string };
  exclusions: readonly FoodExclusion[];
  diets: readonly FoodDiet[];
};

type CompositionEntry = Omit<FoodCandidate, "proteinGrams" | "source"> & {
  fdcId: number;
  proteinPer100Grams: number;
};

const plantDiets = ["vegetarian", "non_vegetarian", "eggetarian", "jain"] as const;
const otherVegetarianDiets = ["vegetarian", "non_vegetarian", "eggetarian"] as const;
const archiveUrl = "https://fdc.nal.usda.gov/download-datasets/";

const srLegacy2018: readonly CompositionEntry[] = [
  {
    id: "cooked_lentils", label: "Boiled lentils, unsalted", group: "protein", naturallySoft: true,
    fdcId: 172421, proteinPer100Grams: 9.02, servingGrams: 198 / 2, portionLabel: "½ cup",
    exclusions: ["lentils"], diets: plantDiets,
  },
  {
    id: "cooked_mung_beans", label: "Boiled mung beans, unsalted", group: "protein", naturallySoft: true,
    fdcId: 174257, proteinPer100Grams: 7.02, servingGrams: 202 / 2, portionLabel: "½ cup",
    exclusions: ["mung_bean"], diets: plantDiets,
  },
  {
    id: "soft_tofu", label: "Soft tofu, calcium sulfate and nigari", group: "protein", naturallySoft: true,
    fdcId: 172449, proteinPer100Grams: 7.17, servingGrams: 90, portionLabel: "⅕ block",
    exclusions: ["soy"], diets: plantDiets,
  },
  {
    id: "plain_yogurt", label: "Plain low-fat yogurt", group: "protein", naturallySoft: true,
    fdcId: 170886, proteinPer100Grams: 5.25, servingGrams: 113, portionLabel: "4 oz portion",
    exclusions: ["milk", "lactose"], diets: otherVegetarianDiets,
  },
  {
    id: "cooked_chickpeas", label: "Boiled chickpeas, unsalted", group: "protein", naturallySoft: false,
    fdcId: 173757, proteinPer100Grams: 8.86, servingGrams: 164 / 2, portionLabel: "½ cup",
    exclusions: ["chickpea"], diets: plantDiets,
  },
  {
    id: "boiled_egg", label: "Hard-boiled egg", group: "protein", naturallySoft: false,
    fdcId: 173424, proteinPer100Grams: 12.58, servingGrams: 50, portionLabel: "1 large egg",
    exclusions: ["egg"], diets: ["eggetarian", "non_vegetarian"],
  },
  {
    id: "stewed_chicken", label: "Stewed chicken breast, meat only", group: "protein", naturallySoft: false,
    fdcId: 171478, proteinPer100Grams: 28.98, servingGrams: 95, portionLabel: "½ breast",
    exclusions: ["chicken"], diets: ["non_vegetarian"],
  },
  {
    id: "cooked_oats", label: "Oats cooked in water, unsalted", group: "starch", naturallySoft: true,
    fdcId: 173905, proteinPer100Grams: 2.54, servingGrams: 175, portionLabel: "¾ cup",
    // This generic oatmeal record does not identify an allergy-safe brand.
    exclusions: ["oats", "gluten", "wheat"], diets: plantDiets,
  },
  {
    id: "cooked_rice", label: "Cooked white rice, unsalted", group: "starch", naturallySoft: false,
    fdcId: 169757, proteinPer100Grams: 2.69, servingGrams: 158 / 2, portionLabel: "½ cup",
    exclusions: ["rice"], diets: plantDiets,
  },
  {
    id: "cooked_quinoa", label: "Cooked quinoa", group: "starch", naturallySoft: false,
    fdcId: 168917, proteinPer100Grams: 4.4, servingGrams: 185 / 2, portionLabel: "½ cup",
    exclusions: ["quinoa"], diets: plantDiets,
  },
  {
    id: "mashed_pumpkin", label: "Boiled and mashed pumpkin, unsalted", group: "vegetables", naturallySoft: true,
    fdcId: 168449, proteinPer100Grams: 0.72, servingGrams: 245 / 2, portionLabel: "½ cup, mashed",
    exclusions: ["pumpkin"], diets: plantDiets,
  },
  {
    id: "mashed_zucchini", label: "Boiled and mashed zucchini, unsalted", group: "vegetables", naturallySoft: true,
    fdcId: 169292, proteinPer100Grams: 1.14, servingGrams: 120, portionLabel: "½ cup, mashed",
    exclusions: ["zucchini"], diets: plantDiets,
  },
  {
    id: "boiled_carrots", label: "Boiled carrots, unsalted", group: "vegetables", naturallySoft: false,
    fdcId: 170394, proteinPer100Grams: 0.76, servingGrams: 78, portionLabel: "½ cup, sliced",
    exclusions: ["carrot"], diets: otherVegetarianDiets,
  },
];

export function eligibleFoodCandidates({ diet, restrictions, requiresTextureReview = false }: {
  diet?: FoodDiet;
  restrictions?: FoodRestrictions;
  requiresTextureReview?: boolean;
}): FoodCandidate[] {
  if (!diet || restrictions?.status === "unresolved" ||
    (restrictions?.status === "recorded" && !restrictions.exclusions.length)) return [];

  const exclusions = new Set(restrictions?.exclusions);
  return srLegacy2018.filter(food =>
    food.diets.includes(diet) &&
    (!requiresTextureReview || food.naturallySoft) &&
    food.exclusions.every(exclusion => !exclusions.has(exclusion)),
  ).map(({ fdcId, proteinPer100Grams, ...food }) => ({
    ...food,
    proteinGrams: Number((food.servingGrams * proteinPer100Grams / 100).toFixed(1)),
    source: {
      id: `food:fdc:${fdcId}`,
      title: `USDA FoodData Central, SR Legacy (April 2018), FDC ID ${fdcId}`,
      url: archiveUrl,
    },
  }));
}
