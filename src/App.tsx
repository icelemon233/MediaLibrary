import { useCallback, useEffect, useRef, useState } from "react";
import {
  Images,
  FolderHeart,
  Star,
  Monitor,
  Clapperboard,
  Download,
  FolderInput,
  Trash2,
  Pin,
  PinOff,
  AlertCircle,
  Pause,
  CheckCircle2,
  X,
  ScanSearch,
} from "lucide-react";
import { ConfigProvider, Button, ErrorNotice, Modal } from "./shared/ui";
import { api, subscribe } from "./shared/bridge";
import { WindowFrame } from "./shared/WindowFrame";
import { useEditReadiness, useEditState } from "./shared/use-edit-state";
import { uiEdits } from "./shared/edit-state";
import type { Job, Settings, State } from "./shared/types";
import { bytes } from "./shared/types";
import { Gallery } from "./features/library/Gallery";
import { Albums } from "./features/library/Albums";
import { Home } from "./features/library/Home";
import { validProgress, type Page } from "./features/library/overview";
import { Organize } from "./features/organize/Organize";
import { Trash } from "./features/library/Trash";
import { SettingsPage } from "./features/settings/SettingsPage";
import { LibraryBoundary } from "./shared/LibraryBoundary";
import "./styles.css";
import "./controls.css";
import "./cinna/hub.css";
import "./cinna/library.css";
import "./cinna/photo.css";
import "./cinna/pages.css";

const navigation = [
  { id: "library", label: "图库", icon: Images },
  { id: "albums", label: "相册", icon: FolderHeart },
  { id: "favorites", label: "收藏", icon: Star },
  { id: "videos", label: "视频", icon: Clapperboard },
  { id: "screenshots", label: "截图", icon: Monitor },
  { id: "downloads", label: "下载图片", icon: Download },
  { id: "review", label: "待确认", icon: ScanSearch },
  { id: "organize", label: "整理", icon: FolderInput },
  { id: "trash", label: "回收站", icon: Trash2 },
] as const;
const titles: Record<Page, string> = {
  home: "首页",
  settings: "设置",
  library: "图库",
  photos: "照片",
  videos: "视频",
  events: "事件",
  albums: "相册",
  favorites: "收藏",
  screenshots: "截图",
  downloads: "下载图片",
  organize: "整理",
  trash: "回收站",
  review: "待确认",
};

function theme(next: Settings["theme"]) {
  try {
    localStorage.setItem("theme", next);
  } catch {
    /* window theme is still available */
  }
  document.documentElement.dataset.theme =
    next === "system"
      ? matchMedia("(prefers-color-scheme:dark)").matches
        ? "dark"
        : "light"
      : next;
}

function TaskStatus({
  job,
  onError,
}: {
  job: Job;
  onError: (e: unknown) => void;
}) {
  const [closed, setClosed] = useState("");
  const [pausing, setPausing] = useState(false);
  const busy = job.status === "running";
  const known = validProgress(job.completed, job.total);
  const format =
    job.unit === "bytes" ? bytes : (n: number) => n.toLocaleString();
  const error = job.status === "failed";
  const status = job.id + job.status;
  useEffect(() => {
    if (busy || error || job.status !== "complete") return;
    const t = setTimeout(() => setClosed(status), 2850);
    return () => clearTimeout(t);
  }, [status, busy, error, job.status]);
  if (closed === status) return null;
  return (
    <div className={"job-bar " + job.status} role="status">
      <span className="job-icon">
        {error ? (
          <AlertCircle />
        ) : job.status === "complete" ? (
          <CheckCircle2 />
        ) : (
          <FolderInput />
        )}
      </span>
      <div className="job-info">
        <span title={job.error || job.phase}>
          {pausing && busy ? "正在暂停" : job.error || job.phase}
        </span>
        {known && (
          <span>
            {format(job.completed)} / {format(job.total)}
          </span>
        )}
      </div>
      {busy && (
        <progress
          aria-label={job.phase}
          max={known ? job.total : undefined}
          value={known ? job.completed : undefined}
        />
      )}
      <Button
        disabled={busy && pausing}
        aria-label={busy ? "暂停任务" : "关闭任务提示"}
        icon={busy ? <Pause /> : <X />}
        onClick={async () => {
          if (!busy) {
            setClosed(status);
            return;
          }
          if (pausing) return;
          setPausing(true);
          try {
            await api("jobs.cancel", { id: job.id });
          } catch (e) {
            setPausing(false);
            onError(e);
          }
        }}
      />
    </div>
  );
}

export default function App() {
  const [state, setState] = useState<State | null>(null);
  const [page, setPage] = useState<Page>("home");
  const [revision, setRevision] = useState(0);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState(false);
  const [leaving, setLeaving] = useState<Page | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const submit = useRef(false);
  const request = useRef(0);
  const jobRevision = useRef(0);
  const settingsRevision = useRef(0);
  const region = useRef<HTMLElement>(null);
  const initial = useRef(true);
  const focusReturn = useRef<string | null>(null);
  const changed = useCallback(() => setRevision((n) => n + 1), []);
  const onError = useCallback(
    (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    [],
  );
  useEditReadiness(state !== null);
  useEditState(() => ({
    pending: submitting,
    unsaved: false,
    recoverable: false,
  }));
  const updateSettings = useCallback((s: Settings) => {
    settingsRevision.current++;
    setState((old) => (old ? { ...old, settings: s } : old));
    theme(s.theme);
  }, []);
  const refresh = useCallback(async () => {
    const id = ++request.current;
    const beforeJob = jobRevision.current,
      beforeSettings = settingsRevision.current;
    try {
      const value = await api<State>("state");
      if (id !== request.current) return;
      setState((old) =>
        old && settingsRevision.current !== beforeSettings
          ? { ...value, settings: old.settings }
          : value,
      );
      if (beforeJob === jobRevision.current) setJob(value.job);
      if (beforeSettings === settingsRevision.current)
        theme(value.settings.theme);
    } catch (e) {
      if (id === request.current) onError(e);
    }
  }, [onError]);
  useEffect(() => {
    const off = subscribe((message) => {
      if (message.type === "job") {
        jobRevision.current++;
        const latest = message.data as Job;
        setJob(latest);
      }
      if (message.type === "changed") {
        changed();
        void refresh();
      }
      if (message.type === "settings") updateSettings(message.data as Settings);
      if (message.type === "error") onError(message.data);
    });
    void refresh();
    return () => {
      off();
      request.current++;
    };
  }, [refresh, changed, updateSettings, onError]);
  useEffect(() => {
    const match = matchMedia("(prefers-color-scheme:dark)");
    const update = () => {
      if (state) theme(state.settings.theme);
    };
    match.addEventListener("change", update);
    return () => match.removeEventListener("change", update);
  }, [state?.settings.theme]);
  useEffect(() => {
    const root = document.documentElement;
    const setInputMode = (mode: "keyboard" | "pointer") => {
      if (root.dataset.inputMode !== mode) root.dataset.inputMode = mode;
    };
    const keyboard = (event: KeyboardEvent) => {
      if (!event.altKey && !event.ctrlKey && !event.metaKey)
        setInputMode("keyboard");
    };
    const pointer = () => setInputMode("pointer");
    setInputMode("pointer");
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("pointerdown", pointer, true);
      delete root.dataset.inputMode;
    };
  }, []);

  const home = page === "home";
  const busy = job?.status === "running" || submitting;
  const pinned = state?.settings.sidebarPinned !== false;
  const move = useCallback((where: Page) => {
    setError(null);
    setHover(false);
    setPage(where);
  }, []);
  const go = useCallback(
    (where: Page) => {
      if (page === where) return;
      const edits = uiEdits.snapshot();
      if (edits.pending || submit.current) {
        onError("请等待当前操作结束");
        return;
      }
      if (page === "home")
        focusReturn.current =
          document.activeElement?.getAttribute("data-testid") ?? null;
      if (edits.unsaved && edits.ready) {
        setLeaving(where);
        return;
      }
      move(where);
    },
    [page, move, onError],
  );
  useEffect(() => {
    if (initial.current) {
      initial.current = false;
      return;
    }
    const element =
      home && focusReturn.current
        ? region.current?.querySelector<HTMLElement>(
            '[data-testid="' + CSS.escape(focusReturn.current) + '"]',
          )
        : null;
    (element || region.current)?.focus({ preventScroll: true });
  }, [page, home]);
  useEffect(() => {
    const back = (event: KeyboardEvent) => {
      if (
        home ||
        event.defaultPrevented ||
        event.isComposing ||
        leaving ||
        document.querySelector('[role="dialog"],[aria-expanded="true"],.viewer')
      )
        return;
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        go("home");
      }
    };
    window.addEventListener("keydown", back);
    return () => window.removeEventListener("keydown", back);
  }, [home, go, leaving]);
  const run = async (action: () => Promise<void>) => {
    if (submit.current) return;
    submit.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      onError(e);
    } finally {
      submit.current = false;
      setSubmitting(false);
    }
  };
  const scan = () =>
    run(async () => {
      await api("catalog.scan");
    });
  const choose = () =>
    run(async () => {
      if (!state) return;
      const path = await api<string | null>("folder.pick");
      if (!path) return;
      const settings = await api<Settings>("settings.save", {
        ...state.settings,
        library: path,
      });
      updateSettings(settings);
      await refresh();
      changed();
    });
  const importSource = () =>
    run(async () => {
      const source = await api<string | null>("folder.pick");
      if (!source) return;
      await api("plan.create", { source, mode: "import" });

      move("organize");
      await refresh();
    });
  const pin = () =>
    run(async () => {
      if (state)
        updateSettings(
          await api<Settings>("settings.save", {
            ...state.settings,
            sidebarPinned: !pinned,
          }),
        );
    });
  const feature = () => {
    if (!state)
      return (
        <div className="connecting">
          {error ? (
            <>
              <p>无法连接本地图库服务</p>
              <Button
                disabled={retrying}
                onClick={async () => {
                  setRetrying(true);
                  setError(null);
                  await refresh();
                  setRetrying(false);
                }}
              >
                重试
              </Button>
            </>
          ) : (
            <p>正在打开图库…</p>
          )}
        </div>
      );
    if (page === "settings")
      return (
        <SettingsPage
          settings={state.settings}
          readOnly={state.readOnly}
          available={state.available}
          busy={busy}
          onSaved={updateSettings}
          onError={onError}
        />
      );
    if (home || !state.available)
      return (
        <Home
          state={state}
          revision={revision}
          busy={busy}
          go={go}
          choose={choose}
          scan={scan}
          importSource={importSource}
          changed={changed}
          onError={onError}
        />
      );
    if (page === "organize")
      return (
        <Organize
          awaitingImport={job?.kind === "plan" && job.status === "running"}
          revision={revision}
          busy={busy}
          readOnly={state.readOnly}
          onError={onError}
        />
      );
    if (page === "albums")
      return (
        <Albums revision={revision} onChanged={changed} onError={onError} />
      );
    if (page === "trash")
      return (
        <Trash
          revision={revision}
          busy={busy}
          readOnly={state.readOnly}
          onError={onError}
        />
      );
    return (
      <Gallery
        key={page}
        collection={
          page === "favorites" || page === "library" || page === "events"
            ? "all"
            : page
        }
        initialView={page === "events" ? "events" : "timeline"}
        title={titles[page]}
        favorites={page === "favorites"}
        busy={busy}
        onImport={state.readOnly ? undefined : importSource}
        revision={revision}
        onChanged={changed}
        onError={onError}
      />
    );
  };
  return (
    <ConfigProvider>
      <div
        className={
          "cn-suite app-shell" +
          (home ? " home-shell" : "") +
          (!pinned && !home ? " unpinned" : "")
        }
        data-ui
      >
        <WindowFrame
          onError={onError}
          onBack={!home ? () => go("home") : undefined}
          onSettings={
            state && page !== "settings" ? () => go("settings") : undefined
          }
        />
        {!home && (
          <aside
            className={"sidebar" + (hover ? " hovered" : "")}
            aria-label="主导航"
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
          >
            <nav>
              {navigation.map((n) => (
                <button
                  type="button"
                  key={n.id}
                  onClick={() => go(n.id)}
                  aria-current={
                    page === n.id ||
                    ((page === "events" || page === "photos") &&
                      n.id === "library")
                      ? "page"
                      : undefined
                  }
                  className={
                    "nav-item" +
                    (page === n.id ||
                    ((page === "events" || page === "photos") &&
                      n.id === "library")
                      ? " active"
                      : "")
                  }
                  aria-label={n.label}
                  disabled={!state?.available}
                  title={n.label}
                  data-nav={n.id}
                >
                  <n.icon />
                  <span>{n.label}</span>
                </button>
              ))}
            </nav>
            <div className="sidebar-bottom">
              <button
                type="button"
                className="nav-item pin-toggle"
                disabled={submitting}
                onClick={pin}
                title={pinned ? "收起侧栏" : "固定侧栏"}
                aria-label={pinned ? "收起侧栏" : "固定侧栏"}
              >
                {pinned ? <PinOff /> : <Pin />}
                <span>{pinned ? "收起侧栏" : "固定侧栏"}</span>
              </button>
            </div>
          </aside>
        )}
        <main
          className="app-main"
          aria-label={titles[page]}
          tabIndex={-1}
          ref={region}
        >
          <ErrorNotice message={error} onClose={() => setError(null)} />
          {state?.readOnly && (
            <div className="readonly-banner">只读验收 · 原文件不会被修改</div>
          )}
          <LibraryBoundary key={(state?.settings.library ?? "") + page}>
            {feature()}
          </LibraryBoundary>
          {job && <TaskStatus key={job.id} job={job} onError={onError} />}
        </main>
        <Modal
          open={!!leaving}
          title="放弃未保存的修改？"
          okText="放弃修改"
          cancelText="继续编辑"
          onCancel={() => setLeaving(null)}
          onOk={() => {
            if (leaving) move(leaving);
            setLeaving(null);
          }}
        >
          离开后，未保存的输入将会丢失。
        </Modal>
      </div>
    </ConfigProvider>
  );
}
