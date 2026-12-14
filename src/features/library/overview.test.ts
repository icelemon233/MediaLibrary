import { describe, it, expect } from "vitest";
import type { Asset } from "../../shared/types";
import {
  checkedOverview,
  emptyOverview,
  cyclePhoto,
  swipeStep,
  validProgress,
} from "./overview";

describe("home and local feedback", () => {
  it("wraps through media by ID and handles removal of the current cover", () => {
    const photos = ["a", "b", "c"].map((id) => ({ id }) as Asset);
    expect(cyclePhoto(photos, null, -1)).toBe("c");
    expect(cyclePhoto(photos, "c", 1)).toBe("a");
    expect(cyclePhoto(photos, "missing", 1)).toBe("b");
    expect(cyclePhoto([], null, 1)).toBeNull();
  });
  it("distinguishes a click from a deliberate swipe on either window size", () => {
    expect(swipeStep(8, 330)).toBe(0);
    expect(swipeStep(-76, 420)).toBe(1);
    expect(swipeStep(100, 560)).toBe(-1);
  });
  it("never reports spurious determinate progress or a broken cover", () => {
    for (const [n, total] of [
      [0, 0],
      [1, 0],
      [-1, 2],
      [4, 3],
      [NaN, 1],
      [1, Infinity],
    ])
      expect(validProgress(n, total)).toBe(false);
    expect(validProgress(3, 4)).toBe(true);
    expect(checkedOverview(emptyOverview)).toEqual(emptyOverview);
    expect(() => checkedOverview({ ...emptyOverview, total: -2 })).toThrow();
    expect(() =>
      checkedOverview({
        ...emptyOverview,
        recent: [{ id: "incomplete" } as Asset],
      }),
    ).toThrow();
  });
});
