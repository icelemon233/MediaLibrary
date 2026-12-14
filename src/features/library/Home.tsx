import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import {
  Album,
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  FolderInput,
  FolderOpen,
  GalleryHorizontalEnd,
  ImageOff,
  Images,
  RefreshCw,
  Star,
  Trash2,
  ListChecks,
  Play,
} from "lucide-react";
import { Hub, HubLink } from "../../cinna/Hub";
import { feedback } from "../../cinna/feedback";
import { api, mediaUrl, mediaVersion } from "../../shared/bridge";
import {
  date,
  eventName,
  type Asset,
  type HomeOverview,
  type State,
} from "../../shared/types";
import {
  checkedOverview,
  cyclePhoto,
  emptyOverview,
  swipeStep,
  type Page,
} from "./overview";
import { Viewer } from "./Viewer";

function Print({ asset, front }: { asset: Asset; front: boolean }) {
  const file = asset.files.find((f) => f.id === asset.coverId);
  const src = mediaUrl(
    front && asset.kind !== "video" ? "preview" : "thumb",
    asset.coverId,
    mediaVersion(file),
  );
  const [failed, setFailed] = useState("");
  const event = eventName(asset.event).trim();
  const title =
    event ||
    (asset.camera && asset.camera !== "Unknown"
      ? asset.camera
      : asset.collection === "screenshots"
        ? "截图"
        : asset.collection === "downloads"
          ? "下载图片"
          : asset.kind === "video"
            ? "视频"
            : "照片");
  return (
    <span className="print-frame">
      <span className="print-shot">
        {failed === src ? (
          <span className="print-lost">
            <ImageOff />
            <span>预览不可用</span>
          </span>
        ) : (
          <img
            key={src}
            src={src}
            onError={() => setFailed(src)}
            draggable={false}
            decoding="async"
            alt=""
          />
        )}
        {asset.kind === "video" && (
          <Play className="print-video" fill="currentColor" size={27} />
        )}
      </span>
      <span className="print-caption">
        <b>{title}</b>
        <span>{date(asset.capturedAt)}</span>
      </span>
    </span>
  );
}

function Prints({
  recent,
  chosen,
  onTurn,
  onOpen,
  onFavorite,
}: {
  recent: Asset[];
  chosen: Asset;
  onTurn: (n: number) => void;
  onOpen: () => void;
  onFavorite: () => void;
}) {
  const index = recent.indexOf(chosen);
  const grip = useRef<{ id: number; start: number; width: number } | null>(
    null,
  );
  const skip = useRef(false);
  const [direction, setDirection] = useState(0);
  const [offset, setOffset] = useState<number | null>(null);
  const more = recent.length > 1;
  const turn = (step: number) => {
    if (!more) return;
    setDirection(step);
    feedback("card");
    onTurn(step);
  };
  const cancel = () => {
    if (!grip.current) return;
    skip.current = true;
    grip.current = null;
    setOffset(null);
  };
  useEffect(() => {
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, []);
  function up(e: PointerEvent<HTMLButtonElement>) {
    const g = grip.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.start,
      step = swipeStep(dx, g.width);
    skip.current = Math.abs(dx) > 6;
    grip.current = null;
    setOffset(null);
    if (step) turn(step);
  }
  return (
    <div className="print-stage" aria-label="最近照片" role="region">
      <div className="print-pile" data-direction={direction}>
        {recent.length > 2 && (
          <span className="print-back rear" aria-hidden="true">
            <Print asset={recent[(index + 2) % recent.length]} front={false} />
          </span>
        )}
        {more && (
          <span className="print-back middle" aria-hidden="true">
            <Print asset={recent[(index + 1) % recent.length]} front={false} />
          </span>
        )}
        <button
          type="button"
          className="top-print"
          data-testid="open-print"
          data-grip={offset !== null}
          aria-label={"查看 " + chosen.name}
          title={chosen.name}
          style={
            offset === null
              ? undefined
              : {
                  transform:
                    "translateX(" +
                    offset +
                    "px) rotate(" +
                    (offset * 0.038 - 3) +
                    "deg)",
                }
          }
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              turn(e.key === "ArrowRight" ? 1 : -1);
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return;
            skip.current = false;
            if (!more) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            grip.current = {
              id: e.pointerId,
              start: e.clientX,
              width: e.currentTarget.clientWidth,
            };
            setOffset(0);
          }}
          onPointerMove={(e) => {
            const g = grip.current;
            if (g?.id === e.pointerId)
              setOffset(
                Math.min(85, Math.max(-85, (e.clientX - g.start) * 0.71)),
              );
          }}
          onPointerUp={up}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onClick={(e) => {
            if (e.detail && skip.current) return;
            feedback("shutter");
            onOpen();
          }}
        >
          <span className="print-present" key={chosen.id}>
            <Print asset={chosen} front />
          </span>
        </button>
      </div>
      <div className="print-controls">
        {more && (
          <button
            type="button"
            title="上一张"
            aria-label="上一张"
            onClick={() => turn(-1)}
          >
            <ChevronLeft />
          </button>
        )}
        <button
          type="button"
          title={chosen.favorite ? "取消收藏" : "收藏"}
          aria-label={chosen.favorite ? "取消收藏" : "收藏"}
          aria-pressed={chosen.favorite}
          className="print-star"
          onClick={onFavorite}
        >
          <Star fill={chosen.favorite ? "currentColor" : "none"} />
        </button>
        {more && (
          <button
            type="button"
            title="下一张"
            aria-label="下一张"
            onClick={() => turn(1)}
          >
            <ChevronRight />
          </button>
        )}
      </div>
    </div>
  );
}

function Camera({
  onPress,
  label,
  busy,
}: {
  onPress: () => void;
  label: string;
  busy: boolean;
}) {
  return (
    <button
      className="camera-art"
      type="button"
      data-testid="camera-action"
      title={label}
      aria-label={label}
      onClick={() => {
        feedback("shutter");
        onPress();
      }}
      disabled={busy}
    >
      <span className="camera-shutter" />
      <span className="camera-prism" />
      <span className="camera-body">
        <span className="camera-dot" />
        <span className="camera-flash" />
        <span className="camera-leather" />
        <span className="camera-stripe" />
        <span className="camera-lens">
          <span className="camera-ring">
            <span className="camera-glass">
              <i />
              <i />
            </span>
          </span>
        </span>
      </span>
    </button>
  );
}

export function Home({
  state,
  revision,
  busy,
  go,
  choose,
  scan,
  importSource,
  changed,
  onError,
}: {
  state: State;
  revision: number;
  busy: boolean;
  go: (p: Page) => void;
  choose: () => void;
  scan: () => void;
  importSource: () => void;
  changed: () => void;
  onError: (err: unknown) => void;
}) {
  const [overview, setOverview] = useState<HomeOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [active, setActive] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const editing = useRef(false);
  useEffect(() => {
    let valid = true;
    if (!state.available) {
      setOverview(null);
      return;
    }
    setFailed(false);
    api<HomeOverview>("catalog.home")
      .then(checkedOverview)
      .then((result) => {
        if (!valid) return;
        setOverview(result);
        if (!result.recent.length) setViewing(false);
      })
      .catch((err) => {
        if (valid) {
          setFailed(true);
          onError(err);
        }
      });
    return () => {
      valid = false;
    };
  }, [state.available, state.settings.library, revision, retry, onError]);
  const info = overview ?? emptyOverview;
  const chosen =
    info.recent.find((item) => item.id === active) ?? info.recent[0];
  const loading = state.available && !overview && !failed;
  const unavailable = !state.available;
  const hasMedia = info.total > 0;
  const show = unavailable
    ? state.settings.library
      ? "图库暂不可用"
      : "选择你的图库"
    : loading
      ? "正在读取图库"
      : failed
        ? "读取失败"
        : hasMedia
          ? "我的图库"
          : "图库中还没有照片";
  const turn = useCallback(
    (step: number) => setActive((id) => cyclePhoto(info.recent, id, step)),
    [info.recent],
  );
  const close = useCallback(() => setViewing(false), []);
  const favorite = async () => {
    if (editing.current || !chosen) return;
    editing.current = true;
    try {
      await api("asset.edit", { id: chosen.id, favorite: !chosen.favorite });
      changed();
    } catch (err) {
      onError(err);
    } finally {
      editing.current = false;
    }
  };
  const action = unavailable
    ? choose
    : failed
      ? () => setRetry((n) => n + 1)
      : hasMedia
        ? () => go("library")
        : scan;
  const label = unavailable
    ? "选择图库"
    : failed
      ? "重新读取"
      : hasMedia
        ? "浏览图库"
        : busy
          ? "正在扫描"
          : "扫描图库";
  const Primary = unavailable ? FolderOpen : hasMedia ? Images : RefreshCw;
  const cards = unavailable ? null : (
    <>
      <HubLink
        title="相册"
        testId="nav-albums"
        tone="violet"
        icon={<Album />}
        value={overview ? info.albums.toLocaleString() : "—"}
        unit="本"
        onClick={() => go("albums")}
      />
      <HubLink
        title="事件"
        testId="nav-events"
        tone="mint"
        icon={<CalendarDays />}
        value={overview ? info.events.toLocaleString() : "—"}
        unit="个"
        onClick={() => go("events")}
      />
      <HubLink
        title="收藏"
        testId="nav-favorites"
        icon={<Star />}
        value={overview ? info.favorites.toLocaleString() : "—"}
        unit="组"
        onClick={() => go("favorites")}
      />
    </>
  );
  return (
    <>
      <Hub
        label="图库首页"
        actions={cards}
        art={
          chosen ? (
            <Prints
              chosen={chosen}
              recent={info.recent}
              onTurn={turn}
              onOpen={() => setViewing(true)}
              onFavorite={() => void favorite()}
            />
          ) : (
            <Camera
              label={label}
              busy={
                loading ||
                (!hasMedia && busy) ||
                (unavailable && state.readOnly)
              }
              onPress={action}
            />
          )
        }
      >
        <h1 className={hasMedia ? "home-title" : "welcome-title"}>
          {hasMedia && <GalleryHorizontalEnd />}
          {show}
        </h1>
        {hasMedia && (
          <div
            className="cn-value"
            data-digits={info.total >= 1000000 ? "large" : undefined}
            data-testid="home-total"
          >
            {info.total.toLocaleString()}
            <small>
              {info.videos === 0
                ? "组照片"
                : info.videos === info.total
                  ? "组视频"
                  : "组"}
            </small>
          </div>
        )}
        {hasMedia ? (
          info.videos > 0 &&
          info.videos < info.total && (
            <div className="home-types">
              <button
                type="button"
                data-testid="show-photos"
                onClick={() => go("photos")}
              >
                <Images />
                {(info.total - info.videos).toLocaleString()} 组照片
              </button>
              <button
                type="button"
                data-testid="show-videos"
                onClick={() => go("videos")}
              >
                <Clapperboard />
                {info.videos.toLocaleString()} 组视频
              </button>
            </div>
          )
        ) : (
          <p className="home-hint">
            {unavailable
              ? state.settings.library
                ? "请确认磁盘已连接，或重新选择图库目录。"
                : "选择存放照片与视频的文件夹，原文件保留在原位。"
              : loading
                ? ""
                : failed
                  ? ""
                  : "扫描已有内容，或从其他文件夹导入。"}
          </p>
        )}
        <div className="home-actions">
          <button
            type="button"
            className="home-main"
            data-testid="home-open"
            onClick={action}
            disabled={
              loading || (!hasMedia && busy) || (unavailable && state.readOnly)
            }
          >
            <Primary />
            {label}
          </button>
          {!unavailable && (
            <button
              type="button"
              className="home-import"
              data-testid="home-import"
              disabled={busy || state.readOnly}
              onClick={importSource}
            >
              <FolderInput />
              导入照片
            </button>
          )}
        </div>
        {!unavailable && (
          <div className="home-shortcuts">
            <button
              type="button"
              className="cn-plain"
              data-testid="nav-organize"
              onClick={() => go("organize")}
            >
              <ListChecks />
              整理
            </button>
            <button
              type="button"
              className="cn-plain"
              data-testid="nav-trash"
              onClick={() => go("trash")}
            >
              <Trash2 />
              回收站
            </button>
            {info.review > 0 && (
              <button
                type="button"
                className="cn-plain"
                onClick={() => go("review")}
              >
                待确认 {info.review.toLocaleString()}
                <ArrowUpRight />
              </button>
            )}
          </div>
        )}
      </Hub>
      {viewing && chosen && (
        <Viewer
          asset={chosen}
          onClose={close}
          onNavigate={turn}
          onChanged={changed}
        />
      )}
    </>
  );
}
