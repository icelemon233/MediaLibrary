import { describe, expect, it } from "vitest";
import { groupDateInput, normalizeGroupDates } from "./group-dates";
import type { PlanGroup } from "../../shared/types";

describe("organize group dates", () => {
  it("treats legacy sentinel and missing dates as blank without inventing a date", () => {
    expect(groupDateInput("0001-01-01")).toBe("");
    expect(groupDateInput("")).toBe("");
    expect(groupDateInput(null)).toBe("");
    expect(groupDateInput("2026-11-14")).toBe("2026-11-14");
  });

  it("normalizes restored drafts without changing the source or losing other fields", () => {
    const group: PlanGroup = {
      id: "fixture",
      name: "日常",
      category: "daily",
      start: "2026-11-14",
      end: "0001-01-01",
      confirmed: true,
      fileIds: ["fixture-file"],
    };
    const normalized = normalizeGroupDates(group);
    expect(normalized.end).toBe("");
    expect(normalized.start).toBe("2026-11-14");
    expect(normalized.fileIds).toEqual(["fixture-file"]);
    expect(group.end).toBe("0001-01-01");
  });
});
