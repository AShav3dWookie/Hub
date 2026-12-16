import { describe, it, expect } from "vitest";
import { watchPromptTitle } from "./watches.js";

describe("watchPromptTitle", () => {
  it("names a film with its year", () => {
    expect(watchPromptTitle({ kind: "movie", title: "Dune: Part Two", year: 2024, season: null })).toBe(
      "Finished Dune: Part Two (2024). Rate it?",
    );
  });

  it("leaves the year out when there is none", () => {
    expect(watchPromptTitle({ kind: "movie", title: "Heat", year: null, season: null })).toBe("Finished Heat. Rate it?");
  });

  it("names a season by number, not year", () => {
    expect(watchPromptTitle({ kind: "tv_season", title: "Severance", year: 2022, season: 2 })).toBe(
      "Finished Severance S2. Rate it?",
    );
  });
});
