import { describe, expect, it } from "vitest";
import type { Asset, CatalogPage } from "../../shared/types";
import {
  captureGalleryAnchor,
  galleryQueryKey,
  rangeRequest,
  mergeGalleryRange,
  galleryScrollPosition,
  layoutGallery,
  loadGalleryRange,
} from "./gallery-state";

function assets(count: number, prefix = "asset", month = "2026-10"): Asset[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    coverId: `${prefix}-${index}`,
    name: `${prefix}-${index}.jpg`,
    capturedAt: `${month}-01T12:00:00`,
    camera: "DemoCamera",
    event: "Synthetic",
    collection: "library",
    kind: "photo",
    width: 1200,
    height: 800,
    favorite: false,
    tags: [],
    needsReview: false,
    missing: false,
    files: [],
  }));
}

function page(items: Asset[], total = items.length): CatalogPage {
  return { items, total, events: [], cameras: [], formats: [], bytes: 0 };
}

function catalog(items: Asset[]) {
  const offsets: number[] = [];
  return {
    offsets,
    fetch: async (offset: number) => {
      offsets.push(offset);
      return page(items.slice(offset, offset + 150), items.length);
    },
  };
}

describe("gallery layout and query identity", () => {
  it("keeps row identity when only the available width changes", () => {
    const items = assets(13);
    const wide = layoutGallery(items, 1096);
    const narrow = layoutGallery(items, 1087);
    expect(wide.columns).toBe(5);
    expect(narrow.columns).toBe(5);
    expect(wide.items.map((row) => row.key)).toEqual(
      narrow.items.map((row) => row.key),
    );
    expect(narrow.height).toBeCloseTo(667.234, 3);
    expect(wide.height).toBeCloseTo(671.392, 3);
  });

  it("keeps separate semantic keys for months and undated assets", () => {
    const items = [
      ...assets(2, "november", "2026-11"),
      ...assets(2),
      { ...assets(1, "undated")[0], capturedAt: null },
    ];
    const rows = layoutGallery(items, 747).items;
    expect(rows.filter((row) => row.label).map((row) => row.key)).toEqual([
      "month-2026-11",
      "month-2026-10",
      "month-日期待确认",
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it("treats equivalent filters as the same query and real changes separately", () => {
    const original = galleryQueryKey({ collection: "library", limit: 150 });
    expect(
      galleryQueryKey({ search: "", limit: 150, collection: "library" }),
    ).toBe(original);
    for (const change of [
      { search: "photo" },
      { collection: "screenshots" },
      { favorites: true },
      { from: "2026-10-02" },
      { albumId: "album" },
    ])
      expect(
        galleryQueryKey({ collection: "library", limit: 150, ...change }),
      ).not.toBe(original);
  });
});

describe("gallery reading position", () => {
  it("preserves the reproduced lower-page position after a favorite update", () => {
    const original = assets(13);
    const rows = layoutGallery(original, 747).items;
    const anchor = captureGalleryAnchor(rows, 458.5, 467);
    const updated = original.map((asset, index) => ({
      ...asset,
      favorite: index === 6,
    }));
    expect(
      galleryScrollPosition(anchor, layoutGallery(updated, 747).items, 1000),
    ).toBe(458.5);
  });

  it("uses a surviving neighbor when the first visible asset is filtered out", () => {
    const original = assets(13);
    const anchor = captureGalleryAnchor(
      layoutGallery(original, 747).items,
      458.5,
      467,
    );
    const removed = anchor.ids[anchor.index];
    const remaining = original.filter((asset) => asset.id !== removed);
    const rows = layoutGallery(remaining, 747).items;
    const neighbor = anchor.ids[anchor.index + 1];
    const top = rows.find((row) =>
      row.assets?.some((asset) => asset.id === neighbor),
    )!.top;
    expect(galleryScrollPosition(anchor, rows, 1000)).toBeCloseTo(
      top + anchor.offset,
    );
  });

  it("keeps the asset offset after items are inserted before the loaded range", () => {
    const original = assets(600);
    const rows = layoutGallery(original, 747).items;
    const first = rows.find((row) =>
      row.assets?.some((asset) => asset.id === "asset-375"),
    )!;
    const anchor = captureGalleryAnchor(rows, first.top + 37.25, 467);
    const updated = layoutGallery(
      [...assets(300, "new", "2026-11"), ...original],
      747,
    ).items;
    const top = updated.find((row) =>
      row.assets?.some((asset) => asset.id === "asset-375"),
    )!.top;
    expect(galleryScrollPosition(anchor, updated, 100000)).toBeCloseTo(
      top + 37.25,
    );
  });

  it("clamps to the new content boundary when the old range disappears", () => {
    const anchor = captureGalleryAnchor(
      layoutGallery(assets(13), 747).items,
      458.5,
      467,
    );
    expect(galleryScrollPosition(anchor, [], 0)).toBe(0);
    expect(
      galleryScrollPosition(
        anchor,
        layoutGallery(assets(1, "new"), 747).items,
        100,
      ),
    ).toBe(100);
  });

  it("preserves the raw position for a view without timeline asset rows", () => {
    const anchor = captureGalleryAnchor([], 212.5, 467);
    expect(galleryScrollPosition(anchor, [], 500)).toBe(212.5);
  });
});

describe("gallery refresh paging", () => {
  it("reloads every loaded page without truncating to the first 150 items", async () => {
    const source = catalog(assets(900));
    const result = await loadGalleryRange(source.fetch, 450, () => true);
    expect(source.offsets).toEqual([0, 150, 300]);
    expect(result?.items).toHaveLength(450);
    expect(result?.items.at(-1)?.id).toBe("asset-449");
    expect(result?.nextOffset).toBe(450);
  });

  it("continues appending from the raw server offset", async () => {
    const source = catalog(assets(900));
    const result = await loadGalleryRange(
      source.fetch,
      150,
      () => true,
      undefined,
      450,
    );
    expect(source.offsets).toEqual([450]);
    expect(result?.items[0].id).toBe("asset-450");
    expect(result?.nextOffset).toBe(600);
  });

  it("advances the offset past duplicate records instead of fetching them again", async () => {
    const first = assets(150);
    const result = await loadGalleryRange(
      async () => page(first, 300),
      300,
      () => true,
    );
    expect(result?.items).toHaveLength(150);
    expect(result?.nextOffset).toBe(300);
  });

  it("fetches additional pages when new items push the visible anchor back", async () => {
    const original = assets(600);
    const rows = layoutGallery(original, 747).items;
    const first = rows.find((row) =>
      row.assets?.some((asset) => asset.id === "asset-375"),
    )!;
    const anchor = captureGalleryAnchor(rows, first.top + 10, 467);
    const source = catalog([...assets(300, "new", "2026-11"), ...original]);
    const result = await loadGalleryRange(
      source.fetch,
      450,
      () => true,
      () => anchor,
    );
    expect(source.offsets).toEqual([0, 150, 300, 450, 600]);
    expect(result?.items.some((asset) => asset.id === "asset-375")).toBe(true);
  });

  it("accepts a visible neighbor instead of requiring a removed anchor", async () => {
    const original = assets(600);
    const rows = layoutGallery(original, 747).items;
    const first = rows.find((row) =>
      row.assets?.some((asset) => asset.id === "asset-375"),
    )!;
    const anchor = captureGalleryAnchor(rows, first.top + 10, 467);
    const source = catalog(
      original.filter((asset) => asset.id !== "asset-375"),
    );
    const result = await loadGalleryRange(
      source.fetch,
      450,
      () => true,
      () => anchor,
    );
    expect(source.offsets).toEqual([0, 150, 300]);
    expect(result?.items.some((asset) => asset.id === "asset-376")).toBe(true);
  });

  it("uses the current anchor if the user scrolls while refresh is pending", async () => {
    const original = assets(600);
    const rows = layoutGallery(original, 747).items;
    let anchor = captureGalleryAnchor(rows, 0, 467);
    const source = catalog(original);
    const result = await loadGalleryRange(
      async (offset) => {
        if (offset === 150) {
          const row = rows.find((item) =>
            item.assets?.some((asset) => asset.id === "asset-450"),
          )!;
          anchor = captureGalleryAnchor(rows, row.top + 10, 467);
        }
        return source.fetch(offset);
      },
      300,
      () => true,
      () => anchor,
    );
    expect(source.offsets).toEqual([0, 150, 300, 450]);
    expect(result?.items).toHaveLength(600);
  });

  it("abandons an old generation without returning a partial replacement", async () => {
    let current = true;
    const source = catalog(assets(900));
    const result = await loadGalleryRange(
      async (offset) => {
        if (offset === 150) current = false;
        return source.fetch(offset);
      },
      450,
      () => current,
    );
    expect(result).toBeUndefined();
    expect(source.offsets).toEqual([0, 150]);
  });

  it("finishes when the result becomes shorter or empty", async () => {
    const short = catalog(assets(13));
    expect(
      (await loadGalleryRange(short.fetch, 450, () => true))?.items,
    ).toHaveLength(13);
    const empty = catalog([]);
    expect(
      (await loadGalleryRange(empty.fetch, 450, () => true))?.items,
    ).toHaveLength(0);
    expect(short.offsets).toEqual([0]);
    expect(empty.offsets).toEqual([0]);
  });

  it("reports a failed batch without returning the batches already fetched", async () => {
    const source = catalog(assets(600));
    await expect(
      loadGalleryRange(
        async (offset) => {
          if (offset === 150) throw new Error("catalog unavailable");
          return source.fetch(offset);
        },
        450,
        () => true,
      ),
    ).rejects.toThrow("catalog unavailable");
  });
});

describe("reverse and forward paging", () => {
  it("reaches both ends without downloading intervening pages", () => {
    expect(rangeRequest("last", 405, 0, 150, 150)).toEqual({
      offset: 255,
      count: 150,
    });
    expect(rangeRequest("first", 405, 255, 405, 150)).toEqual({
      offset: 0,
      count: 150,
    });
    expect(rangeRequest("prepend", 405, 255, 405, 150)).toEqual({
      offset: 105,
      count: 150,
    });
    expect(rangeRequest("prepend", 405, 105, 405, 300)).toEqual({
      offset: 0,
      count: 105,
    });
    expect(rangeRequest("prepend", 405, 0, 150, 150)).toBeNull();
    expect(rangeRequest("append", 405, 255, 405, 150)).toBeNull();
    expect(rangeRequest("refresh", 405, 105, 405, 300)).toEqual({
      offset: 105,
      count: 300,
    });
    expect(rangeRequest("last", 35, 0, 35, 35)).toEqual({
      offset: 0,
      count: 150,
    });
  });
  it("prepending and appending overlapping pages do not duplicate media", () => {
    const list = assets(405);
    const earlier = mergeGalleryRange(
      list.slice(255),
      list.slice(105, 260),
      "prepend",
    );
    const full = mergeGalleryRange(earlier, list.slice(0, 106), "prepend");
    expect(full).toEqual(list);
    expect(
      mergeGalleryRange(list.slice(0, 150), list.slice(147), "append"),
    ).toEqual(list);
    expect(mergeGalleryRange(list, [], "reset")).toEqual([]);
  });
  it("retains the visible group under a change of thumbnail density", () => {
    const list = assets(405);
    const compact = layoutGallery(list, 950, 150);
    const roomy = layoutGallery(list, 950, 270);
    const anchor = captureGalleryAnchor(compact.items, 2400, 640);
    const offset = galleryScrollPosition(
      anchor,
      roomy.items,
      roomy.height - 640,
    );
    const now = captureGalleryAnchor(roomy.items, offset, 640);
    expect(now.visibleIds).toContain(anchor.visibleIds[0]);
    expect(roomy.columns).toBeLessThan(compact.columns);
  });
});
