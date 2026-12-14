import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Search,
  Star,
  Play,
  Layers,
  Check,
  FolderPlus,
  Link2,
  RefreshCw,
  SlidersHorizontal,
  Images,
  CalendarDays,
  FolderInput,
  Grid2X2,
  Grid3X3,
  X,
} from "lucide-react";
import { api, mediaUrl, mediaVersion } from "../../shared/bridge";
import { useEditState } from "../../shared/use-edit-state";
import {
  Button,
  Input,
  Select,
  Modal,
  Field,
  Empty,
  ErrorNotice,
} from "../../shared/ui";
import { Viewer } from "./Viewer";
import type {
  Album,
  CatalogPage,
  EventSummary,
  Query,
} from "../../shared/types";
import { eventName } from "../../shared/types";
import {
  captureGalleryAnchor,
  galleryQueryKey,
  galleryScrollPosition,
  layoutGallery,
  loadGalleryRange,
  rangeRequest,
  mergeGalleryRange,
  type RangeMode,
} from "./gallery-state";
import type { GalleryAnchor } from "./gallery-state";
export function Gallery({
  collection = "library",
  favorites = false,
  initialView = "timeline",
  title,
  busy: taskBusy = false,
  onImport,
  albumId,
  revision,
  onChanged,
  onError,
}: {
  collection?: string;
  favorites?: boolean;
  initialView?: "timeline" | "events";
  title?: string;
  busy?: boolean;
  onImport?: () => void;
  albumId?: string;
  revision: number;
  onChanged: () => void;
  onError: (e: unknown) => void;
}) {
  const [page, setPage] = useState<CatalogPage>({
      items: [],
      total: 0,
      events: [],
      cameras: [],
      formats: [],
      bytes: 0,
    }),
    [loaded, setLoaded] = useState(false),
    [loading, setLoading] = useState(false),
    [view, setView] = useState<"timeline" | "events">(initialView),
    [density, setDensity] = useState(() => {
      try {
        const n = Number(localStorage.getItem("media.grid.size"));
        return [150, 180, 210, 240, 270].includes(n) ? n : 210;
      } catch {
        return 210;
      }
    }),
    [eventsLoading, setEventsLoading] = useState(false),
    [events, setEvents] = useState<EventSummary[]>([]),
    [search, setSearch] = useState(""),
    [debounced, setDebounced] = useState(""),
    [filters, setFilters] = useState<Query>({}),
    [showFilters, setShowFilters] = useState(false),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [viewer, setViewer] = useState<string | null>(null),
    [albumOpen, setAlbumOpen] = useState(false),
    [albums, setAlbums] = useState<Album[]>([]),
    [albumName, setAlbumName] = useState(""),
    [error, setError] = useState<string | null>(null);
  useEditState(() => ({
    unsaved: albumOpen && albumName.length > 0,
    recoverable: false,
    pending: false,
  }));
  const nextPhoto = useRef<{ id: string; step: number } | null>(null);
  const [first, setFirst] = useState(0);
  const firstIndex = useRef(0);
  const jump = useRef<"first" | "last" | null>(null);
  const lastViewer = useRef<string | null>(null);
  const returning = useRef<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null),
    generation = useRef(0),
    busy = useRef(false),
    activeQuery = useRef<string | null>(null),
    pageQuery = useRef<string | null>(null),
    nextOffset = useRef(0),
    pendingAnchor = useRef<{
      query: string;
      generation: number;
      anchor: GalleryAnchor;
    } | null>(null);
  const [dimensions, setDimensions] = useState({
    width: 1000,
    height: 650,
    scroll: 0,
  });
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 250);
    return () => clearTimeout(t);
  }, [search]);
  const query = useMemo(
    () => ({
      ...filters,
      search: debounced,
      collection,
      favorites,
      albumId,
      limit: 150,
    }),
    [filters, debounced, collection, favorites, albumId],
  );
  const queryKey = galleryQueryKey(query);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth,
        height = element.clientHeight,
        scroll = element.scrollTop;
      setDimensions((old) =>
        old.width === width && old.height === height && old.scroll === scroll
          ? old
          : { width, height, scroll },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const rows = useMemo(
    () => layoutGallery(page.items, dimensions.width, density),
    [page.items, dimensions.width, density],
  );
  const columns = rows.columns;
  const latestRows = useRef(rows);
  useLayoutEffect(() => {
    latestRows.current = rows;
    const pending = pendingAnchor.current;
    pendingAnchor.current = null;
    const element = viewport.current;
    if (jump.current && element) {
      element.scrollTop = jump.current === "last" ? element.scrollHeight : 0;
      jump.current = null;
      const scroll = element.scrollTop;
      setDimensions((old) =>
        old.scroll === scroll ? old : { ...old, scroll },
      );
      return;
    }
    if (
      !pending ||
      !element ||
      pending.query !== queryKey ||
      pending.generation !== generation.current
    )
      return;
    element.scrollTop = galleryScrollPosition(
      pending.anchor,
      element.querySelector(".virtual-grid") ? rows.items : [],
      element.scrollHeight - element.clientHeight,
    );
    const scroll = element.scrollTop;
    setDimensions((old) => (old.scroll === scroll ? old : { ...old, scroll }));
  }, [rows, queryKey]);
  const readAnchor = useCallback(() => {
    const element = viewport.current;
    return element
      ? captureGalleryAnchor(
          element.querySelector(".virtual-grid")
            ? latestRows.current.items
            : [],
          element.scrollTop,
          element.clientHeight,
        )
      : null;
  }, []);
  const load = useCallback(
    async (mode: RangeMode) => {
      const extend = mode === "append" || mode === "prepend";
      if (extend && (busy.current || pageQuery.current !== queryKey)) return;
      const request = rangeRequest(
        mode,
        page.total,
        firstIndex.current,
        nextOffset.current,
        page.items.length,
      );
      if (!request) return;
      const version = extend ? generation.current : ++generation.current;
      const isCurrent = () =>
        version === generation.current && activeQuery.current === queryKey;
      const fetchPage = (offset: number) =>
        api<CatalogPage>("catalog.query", {
          ...query,
          offset,
          limit: mode === "prepend" ? request.count : 150,
        });
      busy.current = true;
      setLoading(true);
      try {
        const keepAnchor = mode === "refresh" || mode === "prepend";
        let begin = request.offset;
        let result = await loadGalleryRange(
          fetchPage,
          request.count,
          isCurrent,
          mode === "refresh" ? readAnchor : undefined,
          begin,
        );
        if (!result || !isCurrent()) return;
        if (!extend && begin > 0 && !result.items.length) {
          begin = Math.max(0, result.total - 150);
          result = await loadGalleryRange(
            fetchPage,
            150,
            isCurrent,
            undefined,
            begin,
          );
          if (!result || !isCurrent()) return;
        }
        const { nextOffset: offset, ...data } = result;
        if (mode !== "prepend") nextOffset.current = offset;
        if (mode !== "append") {
          firstIndex.current = begin;
          setFirst(begin);
        }
        if (keepAnchor) {
          const anchor = readAnchor();
          pendingAnchor.current = anchor
            ? { query: queryKey, generation: version, anchor }
            : null;
        } else if (mode === "first" || mode === "last") jump.current = mode;
        pageQuery.current = queryKey;
        if (mode === "refresh" && begin === 0 && offset >= data.total) {
          const valid = new Set(data.items.map((a) => a.id));
          setSelected((ids) => new Set([...ids].filter((id) => valid.has(id))));
        }
        setPage((old) => ({
          ...data,
          items: mergeGalleryRange(old.items, data.items, mode),
        }));
        setLoaded(true);
        setError(null);
      } catch (e) {
        if (isCurrent()) {
          nextPhoto.current = null;
          if (mode === "reset")
            setPage((old) => ({ ...old, total: 0, items: [] }));
          setError((e as Error).message);
          setLoaded(true);
        }
      } finally {
        if (isCurrent()) {
          busy.current = false;
          setLoading(false);
        }
      }
    },
    [query, queryKey, page.items.length, page.total, readAnchor],
  );
  useLayoutEffect(() => {
    const changed = activeQuery.current !== queryKey;
    activeQuery.current = queryKey;
    pendingAnchor.current = null;
    if (changed) {
      nextOffset.current = firstIndex.current = 0;
      setFirst(0);
      jump.current = null;
      setSelected(new Set());
      nextPhoto.current = null;
      setViewer(null);
      setError(null);
      setLoaded(false);
      if (viewport.current) viewport.current.scrollTop = 0;
      setDimensions((old) => (old.scroll === 0 ? old : { ...old, scroll: 0 }));
    }
    if (view === "timeline")
      void load(
        changed || pageQuery.current !== queryKey ? "reset" : "refresh",
      );
    return () => {
      generation.current++;
    };
  }, [queryKey, revision, view]);
  useEffect(() => {
    if (view !== "events") return;
    let live = true;
    setEventsLoading(true);
    setError(null);
    api<EventSummary[]>("catalog.events", { ...query, event: undefined })
      .then((list) => {
        if (live) setEvents(list);
      })
      .catch((e) => {
        if (live) {
          setEvents([]);
          setError(e.message);
        }
      })
      .finally(() => {
        if (live) setEventsLoading(false);
      });
    return () => {
      live = false;
    };
  }, [view, queryKey, revision]);
  const handleView = (where: "events" | "timeline") => {
    if (where === view) return;
    setFilters((old) => ({ ...old, event: undefined }));
    setSelected(new Set());
    if (viewport.current) viewport.current.scrollTop = 0;
    setView(where);
  };
  const zoomGrid = (size: number) => {
    if (size === density || view !== "timeline") return;
    const anchor = readAnchor();
    if (anchor)
      pendingAnchor.current = {
        query: queryKey,
        generation: generation.current,
        anchor,
      };
    setDensity(size);
    try {
      localStorage.setItem("media.grid.size", String(size));
    } catch {}
  };
  const visibleFilters = Object.entries(filters).some(
    ([key, val]) => key !== "event" && val,
  );
  const clear = () => {
    setFilters({});
    setSearch("");
    setDebounced("");
  };
  const visibleRows = rows.items.filter(
    (row) =>
      row.top + row.height > dimensions.scroll - 500 &&
      row.top < dimensions.scroll + dimensions.height + 600,
  );
  const scroll = () => {
    if (view !== "timeline") return;
    const el = viewport.current!;
    const position = el.scrollTop;
    setDimensions((old) =>
      old.scroll === position ? old : { ...old, scroll: position },
    );
    if (
      position > 0 &&
      el.scrollTop + el.clientHeight > el.scrollHeight - 900 &&
      page.items.length < page.total &&
      !busy.current
    )
      void load("append");
    else if (position < 550 && firstIndex.current > 0 && !busy.current)
      void load("prepend");
  };
  const edge = (where: "first" | "last") => {
    const el = viewport.current;
    if (!el || !loaded || view !== "timeline") return;
    if (
      (where === "first" && firstIndex.current > 0) ||
      (where === "last" && nextOffset.current < page.total)
    ) {
      void load(where);
    } else el.scrollTop = where === "first" ? 0 : el.scrollHeight;
  };
  useEffect(() => {
    const element = viewport.current;
    if (
      view === "timeline" &&
      !error &&
      loaded &&
      !loading &&
      element &&
      page.items.length < page.total &&
      nextOffset.current < page.total &&
      (rows.height < dimensions.height + 100 ||
        element.scrollTop + element.clientHeight > element.scrollHeight - 900)
    )
      void load("append");
  }, [
    loaded,
    loading,
    rows.height,
    dimensions.height,
    page.total,
    view,
    error,
  ]);
  const select = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const currentAsset = page.items.find((a) => a.id === viewer);
  lastViewer.current = viewer;
  const closeViewer = useCallback(() => {
    nextPhoto.current = null;
    returning.current = lastViewer.current;
    setViewer(null);
  }, []);
  useLayoutEffect(() => {
    if (viewer || !returning.current) return;
    const id = returning.current;
    returning.current = null;
    const el = viewport.current;
    const row = latestRows.current.items.find((row) =>
      row.assets?.some((item) => item.id === id),
    );
    if (!el || !row) return;
    const top = row.top + (parseFloat(getComputedStyle(el).paddingTop) || 0);
    if (
      top < el.scrollTop ||
      top + row.height > el.scrollTop + el.clientHeight
    ) {
      el.scrollTop = Math.max(0, top - (el.clientHeight - row.height) / 2);
      setDimensions((prev) => ({ ...prev, scroll: el.scrollTop }));
    }
    const frame = requestAnimationFrame(() =>
      el
        .querySelector<HTMLElement>(
          '[data-asset="' + CSS.escape(id) + '"] .media-cover',
        )
        ?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [viewer]);
  const activeIndex = page.items.findIndex((a) => a.id === viewer);
  const navigate = (step: number) => {
    const next = page.items[activeIndex + step];
    nextPhoto.current = null;
    if (next) setViewer(next.id);
    else if (
      viewer &&
      (step > 0 ? nextOffset.current < page.total : first > 0)
    ) {
      nextPhoto.current = { id: viewer, step };
      if (!busy.current) void load(step > 0 ? "append" : "prepend");
    }
  };
  useEffect(() => {
    if (!viewer) return;
    if (activeIndex < 0) {
      // Removing the current favorite or changing its tags can remove it from this query.
      if (!loading && !error && pageQuery.current === queryKey) {
        nextPhoto.current = null;
        setViewer(null);
        viewport.current?.focus({ preventScroll: true });
      }
      return;
    }
    const requested = nextPhoto.current;
    if (requested?.id === viewer && page.items[activeIndex + requested.step]) {
      nextPhoto.current = null;
      setViewer(page.items[activeIndex + requested.step].id);
      return;
    }
    if (busy.current || error || loading) return;
    if (activeIndex >= page.items.length - 4 && nextOffset.current < page.total)
      void load("append");
    else if (activeIndex < 3 && first > 0) void load("prepend");
  }, [
    viewer,
    page.items,
    page.total,
    activeIndex,
    error,
    loading,
    first,
    queryKey,
  ]);
  const submittingAlbum = useRef(false);
  const addAlbum = async (album?: Album) => {
    if (submittingAlbum.current) return;
    if (!album && !albumName.trim()) {
      setError("请输入相册名称");
      return;
    }
    submittingAlbum.current = true;
    try {
      await api(
        "albums.save",
        album
          ? { ...album, assetIds: [...album.assetIds, ...selected] }
          : { id: "", name: albumName.trim(), assetIds: [...selected] },
      );
      setAlbumOpen(false);
      setAlbumName("");
      setSelected(new Set());
      onChanged();
    } catch (e) {
      onError(e);
    } finally {
      submittingAlbum.current = false;
    }
  };
  const selectionActions =
    selected.size > 0 ? (
      <div className="selection-bar">
        <span>已选 {selected.size} 组</span>
        <Button
          icon={<FolderPlus />}
          onClick={() => {
            api<Album[]>("albums.list").then(setAlbums).catch(onError);
            setAlbumOpen(true);
          }}
        >
          加入相册
        </Button>
        {albumId && (
          <Button
            onClick={async () => {
              try {
                const album = (await api<Album[]>("albums.list")).find(
                  (a) => a.id === albumId,
                );
                if (album)
                  await api("albums.save", {
                    ...album,
                    assetIds: album.assetIds.filter((id) => !selected.has(id)),
                  });
                setSelected(new Set());
                onChanged();
              } catch (e) {
                onError(e);
              }
            }}
          >
            移出相册
          </Button>
        )}
        {selected.size > 1 && (
          <Button
            icon={<Link2 />}
            onClick={async () => {
              try {
                const ids = [...selected];
                await api("asset.link", { target: ids[0], ids: ids.slice(1) });
                setSelected(new Set());
                onChanged();
              } catch (e) {
                onError(e);
              }
            }}
          >
            关联版本
          </Button>
        )}
        <Button onClick={() => setSelected(new Set())}>取消选择</Button>
      </div>
    ) : null;
  return (
    <section className="gallery feature-page">
      <div className="toolbar gallery-tools">
        {title && title !== "图库" && title !== "事件" && <h1>{title}</h1>}
        <div className="view-tabs" role="tablist" aria-label="浏览方式">
          <button
            role="tab"
            aria-selected={view === "timeline"}
            onClick={() => handleView("timeline")}
          >
            <CalendarDays />
            时间线
          </button>
          <button
            role="tab"
            aria-selected={view === "events"}
            onClick={() => handleView("events")}
          >
            <Images />
            事件
          </button>
        </div>
        <div className="toolbar-search">
          <Input
            aria-label="搜索图库"
            placeholder="照片、事件、标签"
            prefix={<Search size={16} />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button
          aria-label="筛选"
          title="筛选"
          aria-expanded={showFilters}
          className={visibleFilters ? "has-filters" : ""}
          icon={<SlidersHorizontal />}
          onClick={() => setShowFilters((s) => !s)}
        />
        <Button
          aria-label="刷新索引"
          title="刷新索引"
          disabled={taskBusy}
          icon={<RefreshCw />}
          onClick={() => api("catalog.scan").catch(onError)}
        />
        {onImport && title === "图库" && (
          <Button
            icon={<FolderInput />}
            variant="primary"
            disabled={taskBusy}
            onClick={onImport}
          >
            导入
          </Button>
        )}
      </div>
      {visibleFilters && !showFilters && (
        <div className="filter-summary">
          <span>
            {[
              filters.camera,
              filters.format?.toUpperCase(),
              filters.from,
              filters.to,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <button
            type="button"
            onClick={() => setFilters(({ event }) => ({ event }))}
          >
            <X size={15} />
            清除筛选
          </button>
        </div>
      )}
      {showFilters && (
        <div className="filter-bar">
          <Select
            aria-label="设备"
            placeholder="所有设备"
            allowClear
            value={filters.camera || ""}
            options={page.cameras.map((c) => ({ value: c, label: c }))}
            onChange={(v) =>
              setFilters((f) => ({ ...f, camera: v ? String(v) : undefined }))
            }
          />
          <Select
            aria-label="格式"
            placeholder="所有格式"
            allowClear
            value={filters.format || ""}
            options={page.formats.map((c) => ({
              value: c,
              label: c.toUpperCase().slice(1),
            }))}
            onChange={(v) =>
              setFilters((f) => ({ ...f, format: v ? String(v) : undefined }))
            }
          />
          <div
            className="filter-date-range"
            role="group"
            aria-label="拍摄日期范围"
          >
            <Input
              type="date"
              aria-label="开始日期"
              value={filters.from || ""}
              onChange={(e) =>
                setFilters((f) => ({ ...f, from: e.target.value }))
              }
            />
            <span>至</span>
            <Input
              type="date"
              aria-label="结束日期"
              value={filters.to || ""}
              onChange={(e) =>
                setFilters((f) => ({ ...f, to: e.target.value }))
              }
            />
          </div>
          <Button onClick={clear}>清除筛选</Button>
        </div>
      )}
      {filters.event && (
        <div className="event-breadcrumb">
          <button
            onClick={() => {
              setFilters((f) => ({ ...f, event: undefined }));
              setView("events");
            }}
          >
            所有事件
          </button>
          <span>/</span>
          <span>{eventName(filters.event)}</span>
        </div>
      )}
      <ErrorNotice message={error} onClose={() => setError(null)} />
      {selectionActions}
      <div
        className="gallery-scroll"
        ref={viewport}
        onScroll={scroll}
        onKeyDown={(e) => {
          if (
            view === "timeline" &&
            (e.key === "Home" || e.key === "End") &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            edge(e.key === "Home" ? "first" : "last");
          }
        }}
        tabIndex={0}
      >
        {view === "events" ? (
          <div className="event-grid">
            {eventsLoading ? (
              <Empty>正在读取事件…</Empty>
            ) : (
              events.map((event) => (
                <button
                  className="event-card"
                  key={event.name}
                  onClick={() => {
                    setFilters((f) => ({ ...f, event: event.name }));
                    setView("timeline");
                  }}
                >
                  <img
                    loading="lazy"
                    src={mediaUrl("thumb", event.coverId)}
                    alt=""
                  />
                  <div>
                    <strong>{eventName(event.name)}</strong>
                    <span>{event.count.toLocaleString()} 组</span>
                  </div>
                  <p>
                    {event.start?.slice(0, 10)}
                    {event.end !== event.start
                      ? " — " + event.end?.slice(0, 10)
                      : ""}
                  </p>
                </button>
              ))
            )}
            {!eventsLoading && !error && events.length === 0 && (
              <Empty>
                <CalendarDays size={38} />
                {debounced || visibleFilters ? (
                  <>
                    <p>没有符合条件的事件</p>
                    <Button onClick={clear}>清除筛选</Button>
                  </>
                ) : (
                  <p>还没有已命名的事件</p>
                )}
              </Empty>
            )}
          </div>
        ) : (
          <>
            {!loaded ? (
              <div className="skeleton-grid">
                {Array.from({ length: 12 }, (_, i) => (
                  <div key={i} />
                ))}
              </div>
            ) : page.total === 0 ? (
              <Empty>
                <Images size={42} />
                <p>
                  {debounced || visibleFilters || filters.event
                    ? "没有符合条件的照片"
                    : favorites
                      ? "还没有收藏"
                      : title === "待确认"
                        ? "没有需要确认的照片"
                        : "这里还没有照片"}
                </p>
                {debounced || visibleFilters || filters.event ? (
                  <Button onClick={clear}>清除筛选</Button>
                ) : (
                  (collection === "library" || collection === "all") &&
                  !favorites &&
                  !albumId && (
                    <Button
                      disabled={taskBusy}
                      onClick={() => api("catalog.scan").catch(onError)}
                    >
                      扫描图库
                    </Button>
                  )
                )}
              </Empty>
            ) : (
              <div className="virtual-grid" style={{ height: rows.height }}>
                {visibleRows.map((row) =>
                  row.label ? (
                    <div
                      key={row.key}
                      className="month-heading"
                      style={{ top: row.top }}
                    >
                      {row.label}
                    </div>
                  ) : (
                    <div
                      key={row.key}
                      className="media-row"
                      style={{
                        top: row.top,
                        height: row.height,
                        gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
                      }}
                    >
                      {row.assets!.map((asset) => (
                        <div
                          className={
                            "media-card" +
                            (selected.has(asset.id) ? " selected" : "")
                          }
                          key={asset.id}
                          data-asset={asset.id}
                        >
                          <button
                            className="media-cover"
                            onClick={(event) =>
                              selected.size || event.ctrlKey || event.metaKey
                                ? select(asset.id)
                                : setViewer(asset.id)
                            }

                            aria-label={asset.name}
                          >
                            <img
                              src={mediaUrl(
                                "thumb",
                                asset.coverId,
                                mediaVersion(
                                  asset.files.find(
                                    (f) => f.id === asset.coverId,
                                  ),
                                ),
                              )}
                              alt=""
                              loading="eager"
                              decoding="async"
                              onLoad={(e) => {
                                e.currentTarget.style.opacity = "1";
                                e.currentTarget.parentElement?.classList.remove(
                                  "unavailable",
                                );
                              }}
                              onError={(e) => {
                                e.currentTarget.style.opacity = "0";
                                e.currentTarget.parentElement?.classList.add(
                                  "unavailable",
                                );
                              }}
                            />
                            {asset.kind === "video" && (
                              <span className="media-mark">
                                <Play size={13} />
                              </span>
                            )}
                            {asset.files.length > 1 && (
                              <span className="stack-count">
                                <Layers size={12} />
                                {asset.files.length}
                              </span>
                            )}
                            {asset.needsReview && (
                              <span className="review-dot" title="待确认" />
                            )}
                          </button>
                          <button
                            className="select-photo"
                            aria-label={"选择 " + asset.name}
                            aria-pressed={selected.has(asset.id)}
                            onClick={() => select(asset.id)}
                          >
                            {selected.has(asset.id) && <Check size={13} />}
                          </button>
                          <div className="media-caption">
                            <span className="truncate">
                              {asset.capturedAt
                                ?.slice(5, 16)
                                .replace("T", " ") || asset.name}
                            </span>
                            <button
                              aria-pressed={asset.favorite}
                              title={asset.favorite ? "取消收藏" : "收藏"}
                              aria-label={asset.favorite ? "取消收藏" : "收藏"}
                              onClick={() =>
                                api("asset.edit", {
                                  id: asset.id,
                                  favorite: !asset.favorite,
                                })
                                  .then(() => {
                                    if (favorites && asset.favorite)
                                      setSelected((old) => {
                                        if (!old.has(asset.id)) return old;
                                        const next = new Set(old);
                                        next.delete(asset.id);
                                        return next;
                                      });
                                    onChanged();
                                  })
                                  .catch(onError)
                              }
                            >
                              <Star
                                size={15}
                                fill={asset.favorite ? "currentColor" : "none"}
                              />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ),
                )}
              </div>
            )}
            {loading && loaded && (
              <div className="load-more" role="status">
                加载中…
              </div>
            )}
          </>
        )}
      </div>
      <div className="gallery-status">
        <span>
          {view === "events"
            ? eventsLoading
              ? "读取中"
              : events.length.toLocaleString() + " 个事件"
            : loaded
              ? page.total.toLocaleString() + " 组"
              : "读取中"}
        </span>
        {view === "timeline" && page.total > 0 && (
          <label className="density">
            <Grid3X3 size={16} />
            <input
              type="range"
              min={150}
              max={270}
              step={30}
              aria-label="缩略图大小"
              value={density}
              onChange={(e) => zoomGrid(Number(e.target.value))}
            />
            <Grid2X2 size={16} />
          </label>
        )}
      </div>
      {currentAsset && (
        <Viewer
          asset={currentAsset}
          onClose={closeViewer}
          onChanged={onChanged}
          onNavigate={navigate}
          canPrevious={first + activeIndex > 0}
          canNext={first + activeIndex < page.total - 1}
          position={first + activeIndex + 1}
          total={page.total}
        />
      )}
      <Modal
        title="加入相册"
        open={albumOpen}
        onCancel={() => setAlbumOpen(false)}
        footer={<Button onClick={() => setAlbumOpen(false)}>关闭</Button>}
      >
        <div className="album-choices">
          {albums.map((a) => (
            <button key={a.id} onClick={() => addAlbum(a)}>
              {a.name}
              <span>{a.assetIds.length}</span>
            </button>
          ))}
        </div>
        <Field label="新建相册">
          <div className="actions">
            <Input
              value={albumName}
              onChange={(e) => setAlbumName(e.target.value)}
              placeholder="相册名称"
            />
            <Button
              variant="primary"
              disabled={!albumName.trim()}
              onClick={() => addAlbum()}
            >
              创建并加入
            </Button>
          </div>
        </Field>
      </Modal>
    </section>
  );
}
