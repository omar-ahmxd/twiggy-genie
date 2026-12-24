import { describe, expect, it } from "vitest";
import { reconfirmReasons, violations } from "../src/core/kernel";
import type { Dish, Profile } from "../src/core/types";

const open = { id: "R1", name: "Test Kitchen", isOpen: true };
const dish = (over: Partial<Dish> = {}) => ({
  id: "D1", name: "Test Dish", allergens: [], vegType: "veg", jainFriendly: true, ...over,
}) as Dish;
const reasons = (profile: Profile, d: Dish, r = open) => violations(profile, d, r).map((v) => v.reason);

describe("diet", () => {
  it.each([
    ["veg", "veg", false, true], ["veg", "egg", false, false], ["veg", "nonveg", false, false],
    ["jain", "veg", true, true], ["jain", "veg", false, false],
    ["jain", "egg", true, false], ["jain", "nonveg", true, false], // mislabelled rows stay blocked
    ["eggetarian", "veg", false, true], ["eggetarian", "egg", false, true], ["eggetarian", "nonveg", false, false],
    ["nonveg", "veg", false, true], ["nonveg", "egg", false, true], ["nonveg", "nonveg", false, true],
  ] as const)("%s profile, %s dish, jain_friendly=%s: allowed=%s", (diet, vegType, jainFriendly, allowed) => {
    expect(reasons({ diet, allergens: [] }, dish({ vegType, jainFriendly }))).toEqual(allowed ? [] : ["diet"]);
  });
});

describe("allergens", () => {
  it.each(["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const)("blocks %s and names it", (allergen) => {
    const found = violations({ diet: "nonveg", allergens: [allergen] }, dish({ allergens: ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] }), open);
    expect(found).toMatchObject([{ reason: "allergen", offending: [allergen] }]);
  });
  it("allows allergens the user does not have", () => {
    expect(reasons({ diet: "veg", allergens: ["peanut"] }, dish({ allergens: ["tree_nut", "dairy"] }))).toEqual([]);
  });
});

it("reports every broken rule, allergen first", () => {
  expect(reasons({ diet: "veg", allergens: ["egg"] }, dish({ vegType: "egg", allergens: ["egg"] }), { ...open, isOpen: false }))
    .toEqual(["allergen", "diet", "restaurant_closed"]);
});

it.each([
  [2000, null, 0], [2001, null, 1], [500, 500, 0], [501, 500, 1], [2500, 400, 2], [2500, 3000, 1],
])("total %i with budget %s needs %i reasons to reconfirm", (total, budget, count) => {
  expect(reconfirmReasons(total, budget)).toHaveLength(count);
});
