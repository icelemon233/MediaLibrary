export type Message = {
  type?: string;
  data?: unknown;
};
export type WindowAction = "state" | "minimize" | "maximize" | "close";
export interface WindowState {
  maximized: boolean;
  nativeTheme: "light" | "dark";
}
declare global {
  interface Window {
    mediaLibrary?: {
      call: (command: string, parameters: unknown) => Promise<unknown>;
      window: (action: WindowAction) => Promise<WindowState>;
      subscribe: (listener: (message: Message) => void) => () => void;
      reportUiState: (response: {
        id: string;
        state: UiEditState & { locked: boolean };
      }) => Promise<boolean>;
    };
  }
}
const subscribers = new Set<(message: Message) => void>();
let releaseUiLock: (() => void) | undefined;
let uiLockId: string | undefined;
function lockUi(id: string) {
  if (releaseUiLock) return uiLockId === id;
  const root = document.getElementById("root");
  if (!root) return false;
  const previousPointerEvents = root.style.pointerEvents;
  const input = document.activeElement;
  const textInput =
    input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement
      ? input
      : null;
  const previousReadOnly = textInput?.readOnly;
  if (textInput) textInput.readOnly = true;
  const block = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const events = [
    "beforeinput",
    "keydown",
    "pointerdown",
    "click",
    "paste",
    "cut",
    "drop",
    "submit",
  ];
  for (const name of events) document.addEventListener(name, block, true);
  root.style.pointerEvents = "none";
  uiLockId = id;
  releaseUiLock = () => {
    for (const name of events) document.removeEventListener(name, block, true);
    root.style.pointerEvents = previousPointerEvents;
    if (textInput) textInput.readOnly = previousReadOnly!;
    releaseUiLock = undefined;
    uiLockId = undefined;
  };
  return true;
}
window.mediaLibrary?.subscribe((message) => {
  if (message.type === "maintenance-resume") releaseUiLock?.();
  if (message.type === "maintenance-check") {
    const request = message.data as {
      id: string;
      lock: boolean;
      discard: boolean;
    };
    const snapshot = uiEdits.snapshot();
    const locked =
      !!request.lock &&
      snapshot.ready &&
      !snapshot.pending &&
      (!snapshot.unsaved || request.discard) &&
      lockUi(request.id);
    void window.mediaLibrary
      ?.reportUiState({ id: request.id, state: { ...snapshot, locked } })
      .then((accepted) => {
        if (!accepted && uiLockId === request.id) releaseUiLock?.();
      })
      .catch(() => {
        if (uiLockId === request.id) releaseUiLock?.();
      });
    return;
  }
  for (const subscriber of subscribers) subscriber(message);
});
export async function api<T = unknown>(
  command: string,
  parameters: unknown = {},
): Promise<T> {
  if (!window.mediaLibrary)
    throw new Error("请通过 MediaLibrary 桌面应用打开此界面。");
  return (await window.mediaLibrary.call(command, parameters)) as T;
}
export async function windowAction(action: WindowAction): Promise<WindowState> {
  if (!window.mediaLibrary)
    throw new Error("请通过 MediaLibrary 桌面应用打开此界面。");
  return window.mediaLibrary.window(action);
}
export function subscribe(fn: (message: Message) => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
export const mediaVersion = (
  file:
    | {
        path: string;
        modifiedTicks: number;
        size: number;
        contentVersion?: string;
      }
    | undefined,
) =>
  file ? (file.contentVersion ?? `${file.size}:${file.modifiedTicks}`) : "";
export const mediaUrl = (
  kind: "thumb" | "preview" | "video",
  id: string,
  version: string | number = "",
) => {
  return `https://media.medialibrary.local/${kind}/${encodeURIComponent(id)}?v=${encodeURIComponent(String(version))}`;
};
import { uiEdits } from "./edit-state";
import type { UiEditState } from "./edit-state";
