export interface MediaFile {
  id: string;
  assetId: string;
  path: string;
  originalPath: string;
  name: string;
  extension: string;
  size: number;
  modifiedTicks: number;
  contentVersion?: string;
  hash: string | null;
  kind: string;
  role: string;
  capturedAt: string | null;
  dateSource: string;
  camera: string;
  contentId: string | null;
  width: number;
  height: number;
  duration: number;
  collection: string;
  event: string;
  needsReview: boolean;
  reviewReason: string | null;
  missing: boolean;
  trashed: boolean;
  favorite: boolean;
  tags: string[];
}
export interface Asset {
  id: string;
  coverId: string;
  name: string;
  capturedAt: string | null;
  camera: string;
  event: string;
  collection: string;
  kind: string;
  width: number;
  height: number;
  favorite: boolean;
  tags: string[];
  needsReview: boolean;
  missing: boolean;
  files: MediaFile[];
}
export interface HomeOverview {
  total: number;
  videos: number;
  favorites: number;
  screenshots: number;
  downloads: number;
  review: number;
  albums: number;
  events: number;
  recent: Asset[];
}
export interface AlbumCard {
  album: Album;
  count: number;
  covers: string[];
}
export interface CatalogPage {
  items: Asset[];
  total: number;
  events: string[];
  cameras: string[];
  formats: string[];
  bytes: number;
}
export interface Query {
  search?: string;
  collection?: string;
  view?: string;
  event?: string;
  camera?: string;
  kind?: string;
  format?: string;
  from?: string;
  to?: string;
  albumId?: string;
  favorites?: boolean;
  offset?: number;
  limit?: number;
}
export interface Album {
  id: string;
  name: string;
  assetIds: string[];
}
export interface Settings {
  library: string;
  theme: "system" | "light" | "dark";
  closeToTray: boolean;
  sidebarPinned: boolean;
}
export interface Job {
  id: string;
  kind: string;
  status: string;
  phase: string;
  completed: number;
  total: number;
  error?: string;
  unit?: string;
}
export interface State {
  settings: Settings;
  version: string;
  readOnly: boolean;
  available: boolean;
  count: number;
  job: Job | null;
  metadataAvailable: boolean;
}
export interface PlanGroup {
  id: string;
  name: string;
  category: "event" | "daily" | "screenshots" | "downloads";
  start: string;
  end: string;
  confirmed: boolean;
  existingFolder?: string | null;
  fileIds: string[];
}
export interface PlanItem {
  file: MediaFile;
  destination: string | null;
  action: string;
  duplicateOf: string | null;
  reason: string | null;
  preserveName: boolean;
}
export interface EventTarget {
  folder: string;
  name: string;
  start: string;
  end: string;
  count: number;
}
export interface Plan {
  id: string;
  mode: string;
  source: string;
  library: string;
  createdAt: string;
  status: string;
  revision: number;
  count: number;
  bytes: number;
  actions: Record<string, number>;
  groups: PlanGroup[] | null;
  errors: string[] | null;
}
export interface EventSummary {
  name: string;
  count: number;
  coverId: string;
  start: string | null;
  end: string | null;
}
export const bytes = (n: number) =>
  n >= 1073741824
    ? `${(n / 1073741824).toFixed(1)} GiB`
    : n >= 1048576
      ? `${(n / 1048576).toFixed(1)} MiB`
      : `${Math.round(n / 1024)} KiB`;
export const date = (s: string | null) => (s ? s.slice(0, 10) : "日期待确认");
export const eventName = (s: string) =>
  s.replace(/^\d{4}-\d{2}-\d{2}(?:~[^_]+)?_/, "");
