import type { Settings } from "./types";

export interface EditorState {
  unsaved: boolean;
  recoverable: boolean;
  pending: boolean;
}
export interface UiEditState extends EditorState {
  ready: boolean;
}

export class EditRegistry {
  private readers = new Set<() => EditorState>();
  private ready = false;
  private composing = false;

  register(read: () => EditorState) {
    this.readers.add(read);
    return () => {
      this.readers.delete(read);
    };
  }
  setReady(ready: boolean) {
    this.ready = ready;
  }
  setComposing(composing: boolean) {
    this.composing = composing;
  }
  snapshot(): UiEditState {
    const state = {
      ready: this.ready,
      unsaved: !this.ready,
      recoverable: false,
      pending: this.composing,
    };
    for (const read of this.readers) {
      try {
        const editor = read();
        state.unsaved ||= editor.unsaved;
        state.recoverable ||= editor.recoverable;
        state.pending ||= editor.pending;
      } catch {
        state.ready = false;
        state.unsaved = true;
      }
    }
    return state;
  }
}

export const uiEdits = new EditRegistry();

export function storedDraftState(
  dirty: boolean,
  storage: Pick<Storage, "getItem">,
  key: string,
  value: string,
  pending = false,
): EditorState {
  let recoverable = false;
  if (dirty) {
    try {
      recoverable = storage.getItem(key) === value;
    } catch {}
  }
  return { unsaved: dirty && !recoverable, recoverable, pending };
}

export function clearCommittedDraft(
  storage: Pick<Storage, "getItem" | "removeItem">,
  key: string,
  committed: string,
): boolean {
  try {
    storage.removeItem(key);
    return true;
  } catch {
    try {
      const remaining = storage.getItem(key);
      return remaining === null || remaining === committed;
    } catch {
      return false;
    }
  }
}

const settingsFields = [
  "library",
  "theme",
  "closeToTray",
  "sidebarPinned",
] as const;
export const settingsChanged = (draft: Settings, saved: Settings) =>
  settingsFields.some((field) => draft[field] !== saved[field]);

export function reconcileSettings(
  previous: Settings,
  saved: Settings,
  draft: Settings,
): Settings {
  return {
    library: draft.library === previous.library ? saved.library : draft.library,
    theme: draft.theme === previous.theme ? saved.theme : draft.theme,
    closeToTray:
      draft.closeToTray === previous.closeToTray
        ? saved.closeToTray
        : draft.closeToTray,
    sidebarPinned:
      draft.sidebarPinned === previous.sidebarPinned
        ? saved.sidebarPinned
        : draft.sidebarPinned,
  };
}
