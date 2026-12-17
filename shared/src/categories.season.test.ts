import { describe, it, expect } from "vitest";
import { CATEGORY_FIELDS, LOGGABLE_CATEGORIES } from "./categories.js";

/** Slice 4 (jellyfin-watch-logging): a TV log can carry its season. */
describe("CATEGORY_FIELDS.hasSeason", () => {
  it("AC4.1: TV has a season and no other category does", () => {
    const withSeason = LOGGABLE_CATEGORIES.filter((c) => CATEGORY_FIELDS[c].hasSeason);
    expect(withSeason).toEqual(["tv"]);
  });
});
