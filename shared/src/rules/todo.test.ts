import { describe, it, expect } from "vitest";
import { pickTodo, type PickableTodo } from "./todo.js";

const todo = (id: number, priority: PickableTodo["priority"]): PickableTodo => ({ id, priority });

describe("pickTodo", () => {
  const items = [todo(1, "low"), todo(2, "medium"), todo(3, "high"), todo(4, "high"), todo(5, "high")];

  it("picks from the most urgent priority that has anything", () => {
    for (const day of ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]) {
      expect(pickTodo(items, day)?.priority).toBe("high");
    }
    expect(pickTodo([todo(1, "low"), todo(2, "medium")], "2026-12-01")?.id).toBe(2);
    expect(pickTodo([todo(1, "low")], "2026-12-01")?.id).toBe(1);
  });

  it("picks the same item for the same day, whatever order the items came in", () => {
    const again = [...items].reverse();
    expect(pickTodo(again, "2026-12-01")).toEqual(pickTodo(items, "2026-12-01"));
  });

  it("varies across days, so one high-priority item doesn't come up every morning", () => {
    const picks = new Set(
      Array.from({ length: 14 }, (_, d) => pickTodo(items, `2026-12-${String(d + 1).padStart(2, "0")}`)?.id),
    );
    expect(picks.size).toBeGreaterThan(1);
    expect([...picks].every((id) => [3, 4, 5].includes(id!))).toBe(true);
  });

  it("leaves out skipped items, dropping a tier once all of it is skipped", () => {
    const first = pickTodo(items, "2026-12-01")!;
    const second = pickTodo(items, "2026-12-01", new Set([first.id]))!;
    expect(second.id).not.toBe(first.id);
    expect(second.priority).toBe("high");

    expect(pickTodo(items, "2026-12-01", new Set([3, 4, 5]))?.id).toBe(2);
    expect(pickTodo(items, "2026-12-01", new Set([1, 2, 3, 4, 5]))).toBeNull();
  });

  it("is null for an empty list", () => {
    expect(pickTodo([], "2026-12-01")).toBeNull();
  });
});
