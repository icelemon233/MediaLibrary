import type { Asset, HomeOverview } from "../../shared/types";

export type Page =
  | "home"
  | "library"
  | "events"
  | "photos"
  | "videos"
  | "albums"
  | "favorites"
  | "screenshots"
  | "downloads"
  | "organize"
  | "trash"
  | "settings"
  | "review";

export const emptyOverview: HomeOverview = {
  total: 0,
  videos: 0,
  favorites: 0,
  screenshots: 0,
  downloads: 0,
  review: 0,
  albums: 0,
  events: 0,
  recent: [],
};

export function checkedOverview(data: HomeOverview): HomeOverview {
  if (
    !data ||
    !Array.isArray(data.recent) ||
    data.recent.length > 24 ||
    (
      [
        "total",
        "videos",
        "favorites",
        "screenshots",
        "downloads",
        "review",
        "albums",
        "events",
      ] as const
    ).some((k) => !Number.isSafeInteger(data[k]) || data[k] < 0) ||
    data.recent.some(
      (item) =>
        !item?.id ||
        !item.coverId ||
        !Array.isArray(item.files) ||
        !item.files.some((f) => f.id === item.coverId),
    )
  ) {
    throw new Error("图库概览暂时不可用，请刷新重试。");
  }
  return data;
}

export function cyclePhoto(recent: Asset[], id: string | null, step: number) {
  const index = Math.max(
    0,
    recent.findIndex((a) => a.id === id),
  );
  return recent.length
    ? recent[(index + step + recent.length) % recent.length].id
    : null;
}

export function swipeStep(delta: number, width: number) {
  const threshold = Math.max(24, Math.min(64, width * 0.14));
  return Math.abs(delta) < threshold ? 0 : delta < 0 ? 1 : -1;
}

export function validProgress(done: number, total: number) {
  return (
    Number.isFinite(done) &&
    Number.isFinite(total) &&
    done >= 0 &&
    total > 0 &&
    done <= total
  );
}
