import { describe, it, expect } from "vitest";
import { formatWatchedDate } from "./watchDate.js";

describe("formatWatchedDate", () => {
  it("writes the local day as YYYY-MM-DD", () => {
    const local = new Date(2026, 6, 5, 23, 30);
    expect(formatWatchedDate(local.toISOString())).toBe("2026-07-05");
  });

  it("gives nothing for a date it can't read", () => {
    expect(formatWatchedDate("not a date")).toBe("");
  });
});
