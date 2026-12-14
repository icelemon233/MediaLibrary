import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  Info,
  Maximize,
  Minimize,
  ChevronRight,
  Star,
  FolderOpen,
  ExternalLink,
  X,
  ZoomIn,
  ZoomOut,
  Image as ImageIcon,
} from "lucide-react";
import { api, mediaUrl, mediaVersion } from "../../shared/bridge";
import { clearCommittedDraft, storedDraftState } from "../../shared/edit-state";
import { useEditState } from "../../shared/use-edit-state";
import { Button, Input, ErrorNotice } from "../../shared/ui";
import type { Asset, MediaFile } from "../../shared/types";
import { VideoStage } from "./VideoStage";
import { bytes } from "../../shared/types";
export function Viewer({
  asset,
  onClose,
  onChanged,
  onNavigate,
  canPrevious = true,
  canNext = true,
  position,
  total,
}: {
  asset: Asset;
  onClose: () => void;
  onChanged: () => void;
  onNavigate: (step: number) => void;
  canPrevious?: boolean;
  canNext?: boolean;
  position?: number;
  total?: number;
}) {
  const [fileId, setFileId] = useState(asset.coverId),
    [zoom, setZoom] = useState(1),
    [error, setError] = useState<string | null>(null),
    [tags, setTags] = useState(asset.tags.join(", ")),
    [savingTags, setSavingTags] = useState(0),
    [savedTagText, setSavedTagText] = useState(asset.tags.join(", ")),
    [tagCleanupFailed, setTagCleanupFailed] = useState(false);
  const [details, setDetails] = useState(true);
  const [photoFailed, setPhotoFailed] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const dragging = useRef<{
    id: number;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const activeJob = useRef(new Set<string>());
  const currentAsset = useRef(asset.id);
  currentAsset.current = asset.id;
  const currentTagText = useRef(tags);
  currentTagText.current = tags;
  useEditState(() => {
    const state = storedDraftState(
      tags !== savedTagText,
      localStorage,
      `tag-draft-${asset.id}`,
      tags,
      savingTags > 0,
    );
    return { ...state, unsaved: state.unsaved || tagCleanupFailed };
  });
  const file = asset.files.find((f) => f.id === fileId) || asset.files[0];
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  useEffect(() => {
    setError(null);
    setPhotoFailed(false);
    setFileId(asset.coverId);
    setZoom(1);
    setSavedTagText(asset.tags.join(", "));
    setTagCleanupFailed(false);
    try {
      setTags(
        localStorage.getItem(`tag-draft-${asset.id}`) ?? asset.tags.join(", "),
      );
    } catch {
      setTags(asset.tags.join(", "));
      setError("标签草稿暂时无法读取，请保存当前修改后退出。");
    }
  }, [asset.id, asset.coverId]);
  useEffect(() => {
    const saved = document.activeElement as HTMLElement | null;
    const CloseWatcherConstructor = (
      window as Window & {
        CloseWatcher?: new () => EventTarget & { destroy(): void };
      }
    ).CloseWatcher;
    const closeWatcher =
      typeof CloseWatcherConstructor === "function"
        ? new CloseWatcherConstructor()
        : null;
    closeWatcher?.addEventListener("close", onClose);
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        const elements = [
          ...document.querySelectorAll<HTMLElement>(
            ".viewer button:not(:disabled), .viewer input, .viewer video[controls]",
          ),
        ].filter((element) => element.getClientRects().length > 0);
        const first = elements[0],
          last = elements.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        }
        if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
      if (
        !closeWatcher &&
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.fullscreenElement
      ) {
        e.preventDefault();
        onClose();
        return;
      }
      if (
        e.isComposing ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.defaultPrevented
      )
        return;
      if (
        (e.target as HTMLElement).closest(
          "input,textarea,video,[contenteditable=true]",
        )
      )
        return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        navigateRef.current(-1);
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        navigateRef.current(1);
      }
    };
    window.addEventListener("keydown", handler);
    document.getElementById("viewer-close")?.focus();
    return () => {
      window.removeEventListener("keydown", handler);
      closeWatcher?.removeEventListener("close", onClose);
      closeWatcher?.destroy();
      // The grid restores the last viewed photo, which can be pages away from the opener.
      saved?.focus({ preventScroll: true });
    };
  }, [onClose]);
  const act = async (command: string, args: unknown) => {
    const key = command + ":" + asset.id;
    if (activeJob.current.has(key)) return;
    activeJob.current.add(key);
    try {
      setError(null);
      await api(command, args);
      if (command.startsWith("asset.")) onChanged();
    } catch (e) {
      if (currentAsset.current === asset.id) setError((e as Error).message);
    } finally {
      activeJob.current.delete(key);
    }
  };
  const select = (f: MediaFile) => {
    setFileId(f.id);
    setError(null);
    setPhotoFailed(false);
    setZoom(1);
  };
  const saveTags = async () => {
    if (tags === savedTagText && !tagCleanupFailed) return;
    const id = asset.id;
    const submitted = tags;
    setSavingTags((count) => count + 1);
    try {
      setError(null);
      await api("asset.edit", {
        id,
        tags: tags
          .split(/[,，]/)
          .map((tag) => tag.trim())
          .filter(Boolean),
      });
      if (currentAsset.current === id) {
        setSavedTagText(submitted);
        if (currentTagText.current === submitted) {
          const safe = clearCommittedDraft(
            localStorage,
            `tag-draft-${id}`,
            submitted,
          );
          setTagCleanupFailed(!safe);
          if (!safe) {
            setError("标签已保存，旧草稿暂未清理。再次离开输入框可重试。");
          }
        }
      }
      onChanged();
    } catch (error) {
      if (currentAsset.current === id) setError((error as Error).message);
    } finally {
      setSavingTags((count) => count - 1);
    }
  };
  const canZoom =
    file.kind !== "video" && file.kind !== "attachment" && !photoFailed;
  const zoomBy = (n: number) =>
    setZoom((z) => Math.max(0.25, Math.min(4, z + n)));
  useEffect(() => {
    dragging.current = null;
    const el = area.current;
    if (el) {
      el.scrollLeft = Math.max(0, (el.scrollWidth - el.clientWidth) / 2);
      el.scrollTop = Math.max(0, (el.scrollHeight - el.clientHeight) / 2);
    }
  }, [file.id, zoom, details]);
  return (
    <div
      className="viewer"
      data-details={details}
      role="dialog"
      aria-modal="true"
      aria-label="照片查看器"
    >
      <div className="viewer-top">
        <span className="truncate" title={file.name}>
          {file.name}
        </span>
        {position && total ? (
          <small>
            {position.toLocaleString()} / {total.toLocaleString()}
          </small>
        ) : null}
        <div className="actions">
          {canZoom && (
            <>
              <Button
                disabled={zoom <= 0.25}
                aria-label="缩小"
                icon={<ZoomOut />}
                onClick={() => setZoom((z) => Math.max(0.25, z - 0.25))}
              />
              <button
                className="image-scale"
                title="适应窗口"
                onClick={() => setZoom(1)}
              >
                {Math.round(zoom * 100)}%
              </button>
              <Button
                aria-label="放大"
                disabled={zoom >= 4}
                icon={<ZoomIn />}
                onClick={() => setZoom((z) => Math.min(4, z + 0.25))}
              />
              <Button
                aria-label="适应窗口"
                title="适应窗口"
                icon={zoom > 1 ? <Minimize /> : <Maximize />}
                onClick={() => setZoom(1)}
              />
            </>
          )}
          <Button
            aria-label="显示照片信息"
            title="照片信息"
            aria-pressed={details}
            icon={<Info />}
            onClick={() => setDetails((v) => !v)}
          />
          <Button
            aria-label="关闭查看器"
            id="viewer-close"
            icon={<X />}
            onClick={onClose}
          />
        </div>
      </div>
      <div className="viewer-body">
        <div className="viewer-media">
          <button
            className="viewer-arrow left"
            title="上一张"
            aria-label="上一张"
            disabled={!canPrevious}
            onClick={() => onNavigate(-1)}
          >
            <ChevronLeft />
          </button>
          <div
            ref={area}
            className={"viewer-image-area" + (zoom > 1 ? " zoomed" : "")}
            onWheel={(e) => {
              if (canZoom && !e.ctrlKey && e.deltaY)
                zoomBy(e.deltaY < 0 ? 0.25 : -0.25);
            }}
            onDoubleClick={() => {
              if (canZoom) setZoom((z) => (z === 1 ? 2 : 1));
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary || !canZoom || zoom <= 1)
                return;
              const el = e.currentTarget;
              dragging.current = {
                id: e.pointerId,
                x: e.clientX,
                y: e.clientY,
                left: el.scrollLeft,
                top: el.scrollTop,
              };
              el.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const p = dragging.current;
              if (!p || p.id !== e.pointerId) return;
              e.currentTarget.scrollLeft = p.left - (e.clientX - p.x);
              e.currentTarget.scrollTop = p.top - (e.clientY - p.y);
            }}
            onPointerCancel={() => {
              dragging.current = null;
            }}
            onLostPointerCapture={() => {
              dragging.current = null;
            }}
            onPointerUp={() => {
              dragging.current = null;
            }}
          >
            {file.kind === "video" ? (
              <VideoStage key={file.id + mediaVersion(file)} file={file} />
            ) : file.kind === "attachment" ? (
              <div className="media-fallback">
                <ImageIcon size={40} />
                <p>附属文件</p>
                <Button onClick={() => act("file.reveal", { id: file.id })}>
                  在资源管理器中显示
                </Button>
              </div>
            ) : photoFailed ? (
              <div className="media-fallback">
                <ImageIcon />
                <p>预览读取失败</p>
                <Button onClick={() => setPhotoFailed(false)}>重试</Button>
              </div>
            ) : (
              <img
                className="viewer-photo"
                draggable={false}
                key={file.id}
                src={mediaUrl("preview", file.id, mediaVersion(file))}
                alt={file.name}
                style={{ transform: `scale(${zoom})` }}
                onError={() => setPhotoFailed(true)}
              />
            )}
          </div>
          <button
            className="viewer-arrow right"
            title="下一张"
            aria-label="下一张"
            disabled={!canNext}
            onClick={() => onNavigate(1)}
          >
            <ChevronRight />
          </button>
        </div>
        <aside className="viewer-details" hidden={!details}>
          <ErrorNotice message={error} onClose={() => setError(null)} />
          <div className="actions">
            <Button
              variant={asset.favorite ? "primary" : "secondary"}
              icon={<Star fill={asset.favorite ? "currentColor" : "none"} />}
              onClick={() =>
                act("asset.edit", { id: asset.id, favorite: !asset.favorite })
              }
            >
              收藏
            </Button>
            <Button
              aria-label="在资源管理器中显示"
              icon={<FolderOpen />}
              onClick={() => act("file.reveal", { id: file.id })}
            />
            <Button
              aria-label="使用外部应用打开"
              icon={<ExternalLink />}
              onClick={() => act("file.open", { id: file.id })}
            />
          </div>
          <dl>
            <dt>拍摄时间</dt>
            <dd>{file.capturedAt?.replace("T", " ") || "待确认"}</dd>
            <dt>日期来源</dt>
            <dd>
              {{
                metadata: "文件元数据",
                filename: "文件名",
                "user-date": "手动确认",
                unknown: "未知",
              }[file.dateSource] || file.dateSource}
            </dd>
            <dt>设备</dt>
            <dd>{file.camera}</dd>
            <dt>事件</dt>
            <dd>{asset.event || "日常"}</dd>
            <dt>尺寸</dt>
            <dd>
              {file.width && file.height
                ? `${file.width} × ${file.height}`
                : "—"}
            </dd>
            <dt>文件大小</dt>
            <dd>{bytes(file.size)}</dd>
          </dl>
          {file.needsReview && (
            <p className="warning-text">{file.reviewReason}</p>
          )}
          <label className="field">
            <span>标签</span>
            <Input
              value={tags}
              aria-label="照片标签"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing)
                  e.currentTarget.blur();
              }}
              placeholder="用逗号分隔"
              onChange={(e) => {
                currentTagText.current = e.target.value;
                setTags(e.target.value);
                try {
                  localStorage.setItem(`tag-draft-${asset.id}`, e.target.value);
                  setTagCleanupFailed(false);
                } catch {
                  setError("标签草稿暂存失败，离开输入框可重试保存。");
                }
              }}
              onBlur={() => {
                void saveTags();
              }}
            />
          </label>
          {asset.files.length > 1 && (
            <div className="versions">
              {asset.files.map((f) => (
                <div
                  key={f.id}
                  className={f.id === file.id ? "version active" : "version"}
                >
                  <button onClick={() => select(f)}>
                    <span>{f.extension.toUpperCase().slice(1)}</span>
                    <span className="truncate">
                      {f.role === "edited"
                        ? "成品"
                        : f.role === "companion"
                          ? "伴随文件"
                          : f.kind === "raw"
                            ? "RAW 原片"
                            : f.kind === "video"
                              ? "视频"
                              : "照片"}
                    </span>
                    {f.id === asset.coverId && <Star size={13} />}
                  </button>
                  {f.id === file.id && (
                    <div className="version-actions">
                      {f.id !== asset.coverId && (
                        <button
                          onClick={() =>
                            act("asset.edit", { id: asset.id, coverId: f.id })
                          }
                        >
                          设为展示版本
                        </button>
                      )}
                      {asset.files.length > 1 && (
                        <button
                          onClick={() => act("asset.detach", { fileId: f.id })}
                        >
                          解除关联
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="file-path" title={file.path}>
            {file.path}
          </div>
        </aside>
      </div>
    </div>
  );
}
