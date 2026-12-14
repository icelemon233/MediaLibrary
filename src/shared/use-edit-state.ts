import { useLayoutEffect, useRef } from "react";
import { uiEdits } from "./edit-state";
import type { EditorState } from "./edit-state";

export function useEditState(read: () => EditorState) {
  const current = useRef(read);
  current.current = read;
  useLayoutEffect(() => uiEdits.register(() => current.current()), []);
}

export function useEditReadiness(ready: boolean) {
  useLayoutEffect(() => {
    uiEdits.setReady(ready);
    const start = () => uiEdits.setComposing(true);
    const end = () => uiEdits.setComposing(false);
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    return () => {
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
      uiEdits.setComposing(false);
      uiEdits.setReady(false);
    };
  }, [ready]);
}
