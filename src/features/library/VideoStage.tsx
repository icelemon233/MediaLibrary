import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { api, mediaUrl, mediaVersion, subscribe } from "../../shared/bridge";
import { Button } from "../../shared/ui";
import type { Job, MediaFile, State } from "../../shared/types";

export function VideoStage({ file }: { file: MediaFile }) {
  const [useProxy, setUseProxy] = useState(false);
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const media = useRef<HTMLVideoElement>(null);
  const attempt = useRef<string | null>(null);
  const alive = useRef(true);
  const version = mediaVersion(file);
  const src =
    mediaUrl("video", file.id, version) + (useProxy ? "&proxy=1" : "");
  const resolve = (job: Job | null) => {
    if (
      !job ||
      attempt.current !== job.id ||
      job.status === "running" ||
      !alive.current
    )
      return;
    attempt.current = null;
    setPending(false);
    setCancelId(null);
    if (job.status === "complete") {
      setUseProxy(true);
      setFailure("");
    } else setFailure(job.error || "兼容预览已暂停。");
  };
  useEffect(() => {
    alive.current = true;
    const off = subscribe((msg) => {
      if (msg.type === "job") resolve(msg.data as Job);
    });
    const pause = () => {
      if (document.hidden) media.current?.pause();
    };
    document.addEventListener("visibilitychange", pause);
    return () => {
      alive.current = false;
      off();
      document.removeEventListener("visibilitychange", pause);
    };
  }, []);
  const prepare = async () => {
    if (attempt.current !== null) return;
    attempt.current = "request";
    setPending(true);
    try {
      const id = await api<string>("media.compatible", { fileId: file.id });
      if (!alive.current) return;
      attempt.current = id;
      setCancelId(id);
      // A cached proxy can finish before the RPC acknowledgement.
      const state = await api<State>("state");
      if (state.job?.id === id) resolve(state.job);
      else if (attempt.current === id)
        resolve(
          (await api<Job[]>("jobs.list")).find((j) => j.id === id) ?? {
            id,
            kind: "video",
            status: "failed",
            phase: "",
            completed: 0,
            total: 0,
            error: "无法确认预览状态，请重试。",
          },
        );
    } catch (error) {
      if (!alive.current || attempt.current === null) return;
      setPending(false);
      setCancelId(null);
      attempt.current = null;
      setFailure((error as Error).message);
    }
  };
  return (
    <div className="video-box">
      <video
        ref={media}
        key={src}
        controls
        autoPlay={useProxy && !document.hidden && document.hasFocus()}
        src={src}
        poster={mediaUrl("thumb", file.id, version)}
        onError={() =>
          setFailure(useProxy ? "兼容预览无法播放。" : "当前视频需要兼容预览。")
        }
        onLoadedMetadata={(e) => {
          if (!e.currentTarget.videoWidth) setFailure("当前视频需要兼容预览。");
        }}
      />
      {failure && (
        <div className="media-fallback">
          <p role="status">{pending ? "正在生成兼容预览…" : failure}</p>
          {pending ? (
            <Button
              disabled={!cancelId}
              onClick={() =>
                cancelId &&
                api("jobs.cancel", { id: cancelId }).catch((e) =>
                  setFailure(e.message),
                )
              }
            >
              暂停
            </Button>
          ) : (
            !useProxy && (
              <Button icon={<Play />} onClick={prepare}>
                生成并播放兼容预览
              </Button>
            )
          )}
          <Button
            onClick={() =>
              api("file.open", { id: file.id }).catch((e) =>
                setFailure(e.message),
              )
            }
          >
            用外部播放器打开
          </Button>
        </div>
      )}
    </div>
  );
}
