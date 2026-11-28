import { describe, expect, test } from "bun:test";
import { eligibleFoodCandidates } from "./report-food-catalog";

describe("C. Act food catalog", () => {
  test("calculates the comparison protein amounts from verified USDA edible weights", () => {
    const rows = eligibleFoodCandidates({ diet: "vegetarian" });
    expect(rows.find(row => row.id === "cooked_lentils")).toMatchObject({
      label: "Boiled lentils, unsalted",
      servingGrams: 99,
      proteinGrams: 8.9,
      source: {
        id: "food:fdc:172421",
        title: "USDA FoodData Central, SR Legacy (April 2018), FDC ID 172421",
        url: "https://fdc.nal.usda.gov/download-datasets/",
      },
    });
    expect(rows.find(row => row.id === "cooked_mung_beans")).toMatchObject({
      servingGrams: 101,
      proteinGrams: 7.1,
    });
    expect(rows.find(row => row.id === "plain_yogurt")).toMatchObject({
      servingGrams: 113,
      proteinGrams: 5.9,
    });
  });

  test("applies the recorded diet to eggs, meat and root vegetables", () => {
    const ids = {
      vegetarian: eligibleFoodCandidates({ diet: "vegetarian" }).map(row => row.id),
      eggetarian: eligibleFoodCandidates({ diet: "eggetarian" }).map(row => row.id),
      nonVegetarian: eligibleFoodCandidates({ diet: "non_vegetarian" }).map(row => row.id),
      jain: eligibleFoodCandidates({ diet: "jain" }).map(row => row.id),
    };
    expect(ids.vegetarian).not.toContain("boiled_egg");
    expect(ids.vegetarian).not.toContain("stewed_chicken");
    expect(ids.eggetarian).toContain("boiled_egg");
    expect(ids.eggetarian).not.toContain("stewed_chicken");
    expect(ids.nonVegetarian).toContain("stewed_chicken");
    expect(ids.jain).toContain("mashed_pumpkin");
    expect(ids.jain).not.toContain("boiled_carrots");
  });

  test("restricts texture candidates and excludes foods matching any recorded restriction", () => {
    const rows = eligibleFoodCandidates({
      diet: "vegetarian",
      restrictions: { status: "recorded", exclusions: ["milk", "soy", "gluten", "lentils"] },
      requiresTextureReview: true,
    });
    expect(rows.map(row => row.id)).toEqual(["cooked_mung_beans", "mashed_pumpkin", "mashed_zucchini"]);
  });

  test("keeps named foods out when the diet or a reported specific restriction is unresolved", () => {
    expect(eligibleFoodCandidates({})).toEqual([]);
    expect(eligibleFoodCandidates({ diet: "vegetarian", restrictions: { status: "unresolved", exclusions: ["milk"] } })).toEqual([]);
    expect(eligibleFoodCandidates({ diet: "vegetarian", restrictions: { status: "recorded", exclusions: [] } })).toEqual([]);
  });
});
