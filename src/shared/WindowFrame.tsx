import { Settings } from "lucide-react";
import { BackHome } from "../cinna/Hub";
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { subscribe, windowAction } from "./bridge";
import type { WindowAction } from "./bridge";
import contract from "../../desktop/window-shell.json";

export function WindowFrame({
  onError,
  onBack,
  onSettings,
}: {
  onError: (error: unknown) => void;
  onBack?: () => void;
  onSettings?: () => void;
}) {
  const [maximized, setMaximized] = useState(false);
  const [caption, setCaption] = useState({ hovered: 0, pressed: 0 });
  useEffect(() => {
    windowAction("state")
      .then((state) => setMaximized(state.maximized))
      .catch(onError);
    return subscribe((message) => {
      if (message.type === "window-state")
        setMaximized((message.data as { maximized: boolean }).maximized);
      if (message.type === "caption")
        setCaption(message.data as typeof caption);
    });
  }, [onError]);
  const controls = [
    { id: 8, action: "minimize", label: "最小化" },
    { id: 9, action: "maximize", label: maximized ? "还原" : "最大化" },
    { id: 20, action: "close", label: "关闭" },
  ] as const;
  const action = (kind: WindowAction) => {
    void windowAction(kind).catch(onError);
  };
  const title = contract.titlebar;
  return (
    <header
      className="titlebar"
      style={
        {
          "--caption-width": `${title.captionButtonWidth}px`,
          "--caption-glyph": `${title.captionGlyphSize}px`,
        } as CSSProperties
      }
    >
      {onBack && <BackHome onClick={onBack} />}
      <img
        className="title-image"
        src="/title.png"
        alt=""
        width={title.iconSize}
        height={title.iconSize}
      />
      <img
        className="title-night"
        src="/title-dark.png"
        width={title.iconSize}
        height={title.iconSize}
        alt=""
      />
      <span>MediaLibrary</span>
      <div className="frame-controls">
        {onSettings && (
          <button
            className="cn-plain"
            type="button"
            data-testid="nav-settings"
            onClick={onSettings}
          >
            <Settings />
            设置
          </button>
        )}
      </div>
      <div className="caption-buttons">
        {controls.map((control) => (
          <button
            key={control.action}
            type="button"
            tabIndex={-1}
            aria-label={control.label}
            title={control.label}
            className={`${control.action}${caption.hovered === control.id ? " hovered" : ""}${caption.pressed === control.id && caption.hovered === control.id ? " pressed" : ""}`}
            onClick={() => action(control.action)}
          >
            <svg
              viewBox="0 0 10 10"
              fill="none"
              stroke="currentColor"
              strokeWidth={title.captionGlyphStroke}
              aria-hidden="true"
            >
              {control.action === "minimize" && <path d="M0 5.5H10" />}
              {control.action === "maximize" &&
                (maximized ? (
                  <>
                    <path d="M2.5 2.5V0.5H9.5V7.5H7.5" />
                    <rect x="0.5" y="2.5" width="7" height="7" />
                  </>
                ) : (
                  <rect x="0.5" y="0.5" width="9" height="9" />
                ))}
              {control.action === "close" && (
                <path d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5" />
              )}
            </svg>
          </button>
        ))}
      </div>
    </header>
  );
}
