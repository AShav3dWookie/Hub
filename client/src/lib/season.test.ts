import { describe, it, expect } from "vitest";
import { parseSeason, seasonLabel } from "./season.js";

describe("parseSeason", () => {
  it.each([
    ["3", 3],
    [" 12 ", 12],
    ["", null],
    ["0", null],
    ["2.5", null],
    ["-1", null],
    ["abc", null],
    ["99999999999999999999", null],
  ])("reads %j as %s", (text, expected) => {
    expect(parseSeason(text)).toBe(expected);
  });

  it("labels a season the way the history shows it", () => {
    expect(seasonLabel(3)).toBe("S3");
  });
});
