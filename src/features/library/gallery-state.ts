import type { Asset, CatalogPage, Query } from "../../shared/types";

export interface GalleryRow {
  key: string;
  top: number;
  height: number;
  label?: string;
  assets?: Asset[];
}

export interface GalleryAnchor {
  ids: string[];
  visibleIds: string[];
  index: number;
  offset: number;
  scrollTop: number;
}

export function galleryQueryKey(query: Query) {
  return JSON.stringify(
    Object.entries(query)
      .filter(([, value]) => value !== undefined && value !== "")
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

export function layoutGallery(assets: Asset[], width: number, target = 210) {
  const columns = Math.max(
    2,
    Math.floor((width - 32) / Math.max(150, Math.min(270, target))),
  );
  const cell = (width - 32 - 12 * (columns - 1)) / columns;
  const rowHeight = cell * 0.77 + 42;
  const items: GalleryRow[] = [];
  let top = 0;
  let month = "";
  let row: Asset[] = [];
  const flush = () => {
    if (row.length) {
      items.push({
        key: "assets-" + row[0].id,
        top,
        height: rowHeight,
        assets: row,
      });
      top += rowHeight + 12;
      row = [];
    }
  };
  for (const asset of assets) {
    const nextMonth = asset.capturedAt?.slice(0, 7) || "日期待确认";
    if (nextMonth !== month) {
      flush();
      month = nextMonth;
      items.push({
        key: "month-" + month,
        top,
        height: 40,
        label: month.replace("-", "年") + (month.includes("-") ? "月" : ""),
      });
      top += 40;
    }
    row.push(asset);
    if (row.length === columns) flush();
  }
  flush();
  return { items, height: top, columns };
}

export function captureGalleryAnchor(
  rows: GalleryRow[],
  scrollTop: number,
  viewportHeight: number,
): GalleryAnchor {
  const assetRows = rows.filter((row) => row.assets?.length);
  const first =
    assetRows.find((row) => row.top + row.height > scrollTop) ??
    assetRows.at(-1);
  const ids = assetRows.flatMap((row) => row.assets!.map((asset) => asset.id));
  return {
    ids,
    visibleIds: assetRows
      .filter(
        (row) =>
          row.top + row.height > scrollTop &&
          row.top < scrollTop + viewportHeight,
      )
      .flatMap((row) => row.assets!.map((asset) => asset.id)),
    index: first ? ids.indexOf(first.assets![0].id) : -1,
    offset: first ? scrollTop - first.top : 0,
    scrollTop,
  };
}

export function galleryScrollPosition(
  anchor: GalleryAnchor,
  rows: GalleryRow[],
  maximum: number,
) {
  const positions = new Map(
    rows.flatMap((row) =>
      (row.assets ?? []).map((asset) => [asset.id, row.top] as const),
    ),
  );
  const clamp = (position: number) =>
    Math.min(Math.max(0, maximum), Math.max(0, position));
  for (let distance = 0; distance < anchor.ids.length; distance++) {
    for (const index of [anchor.index + distance, anchor.index - distance]) {
      const top = positions.get(anchor.ids[index]);
      if (top !== undefined) return clamp(top + anchor.offset);
    }
  }
  return clamp(anchor.scrollTop);
}

export async function loadGalleryRange(
  fetchPage: (offset: number) => Promise<CatalogPage>,
  minimumCount: number,
  isCurrent: () => boolean,
  getAnchor?: () => GalleryAnchor | null,
  startOffset = 0,
): Promise<(CatalogPage & { nextOffset: number }) | undefined> {
  const items: Asset[] = [];
  const ids = new Set<string>();
  let offset = startOffset;
  while (true) {
    const data = await fetchPage(offset);
    if (!isCurrent()) return;
    for (const asset of data.items) {
      if (!ids.has(asset.id)) {
        ids.add(asset.id);
        items.push(asset);
      }
    }
    offset += data.items.length;
    const anchor = getAnchor?.();
    const anchorCovered =
      !anchor?.visibleIds.length || anchor.visibleIds.some((id) => ids.has(id));
    if (
      !data.items.length ||
      offset >= data.total ||
      (items.length >= minimumCount && anchorCovered)
    )
      return { ...data, items, nextOffset: offset };
  }
}

export type RangeMode =
  "reset" | "refresh" | "append" | "prepend" | "first" | "last";
export function rangeRequest(
  mode: RangeMode,
  total: number,
  start: number,
  end: number,
  count: number,
) {
  if (mode === "append")
    return end < total ? { offset: end, count: 150 } : null;
  if (mode === "prepend")
    return start > 0
      ? { offset: Math.max(0, start - 150), count: Math.min(150, start) }
      : null;
  if (mode === "last") return { offset: Math.max(0, total - 150), count: 150 };
  if (mode === "refresh") return { offset: start, count: Math.max(150, count) };
  return { offset: 0, count: 150 };
}
export function mergeGalleryRange(
  current: Asset[],
  incoming: Asset[],
  mode: RangeMode,
) {
  if (mode !== "append" && mode !== "prepend") return incoming;
  const ids = new Set(current.map((a) => a.id));
  const added = incoming.filter((a) => !ids.has(a.id));
  return mode === "append" ? [...current, ...added] : [...added, ...current];
}
