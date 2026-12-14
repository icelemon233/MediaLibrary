import type { PlanGroup } from "../../shared/types";

export function groupDateInput(value: string | null | undefined): string {
  return value && value !== "0001-01-01" ? value : "";
}

export function normalizeGroupDates(group: PlanGroup): PlanGroup {
  return {
    ...group,
    start: groupDateInput(group.start),
    end: groupDateInput(group.end),
  };
}
