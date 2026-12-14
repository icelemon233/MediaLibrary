import { describe, expect, it } from "vitest";
import {
  EditRegistry,
  clearCommittedDraft,
  reconcileSettings,
  settingsChanged,
  storedDraftState,
} from "./edit-state";
import type { Settings } from "./types";

const saved: Settings = {
  library: "C:\\Fixture\\Library",
  theme: "system",
  closeToTray: true,
  sidebarPinned: true,
};

describe("current editor state", () => {
  it("keeps current in-memory settings separate from saved settings and unrelated pin updates", () => {
    const draft = { ...saved, theme: "dark" as const, closeToTray: false };
    const registry = new EditRegistry();
    registry.setReady(true);
    let current = draft;
    const unregister = registry.register(() => ({
      unsaved: settingsChanged(current, saved),
      recoverable: false,
      pending: false,
    }));
    expect(registry.snapshot().unsaved).toBe(true);
    const pinned = { ...saved, sidebarPinned: false };
    expect(reconcileSettings(saved, pinned, draft)).toEqual({
      ...draft,
      sidebarPinned: false,
    });
    current = { ...saved, theme: "dark", closeToTray: false };
    const committed = { ...current };
    expect(settingsChanged(current, committed)).toBe(false);
    unregister();
    expect(registry.snapshot().unsaved).toBe(false);
  });

  it("allows only an exact persisted tag draft to count as recoverable", () => {
    let stored: string | null = "旧草稿";
    const storage = { getItem: () => stored };
    expect(storedDraftState(true, storage, "tag-draft-id", "新草稿")).toEqual({
      unsaved: true,
      recoverable: false,
      pending: false,
    });
    stored = "新草稿";
    expect(storedDraftState(true, storage, "tag-draft-id", "新草稿")).toEqual({
      unsaved: false,
      recoverable: true,
      pending: false,
    });
    const denied = {
      getItem: (): string => {
        throw new Error("storage denied");
      },
    };
    expect(
      storedDraftState(true, denied, "tag-draft-id", "新草稿").unsaved,
    ).toBe(true);
    expect(
      storedDraftState(false, denied, "tag-draft-id", "新草稿").unsaved,
    ).toBe(false);
  });

  it("does not reuse persisted groups from another plan revision or an earlier edit", () => {
    const groups = [{ id: "group", name: "用户修改" }];
    let persisted = JSON.stringify({ revision: 2, groups });
    const storage = { getItem: () => persisted };
    const current = JSON.stringify({ revision: 3, groups });
    expect(
      storedDraftState(true, storage, "plan-draft-id", current).unsaved,
    ).toBe(true);
    persisted = current;
    expect(
      storedDraftState(true, storage, "plan-draft-id", current).recoverable,
    ).toBe(true);
    groups[0].name = "再次输入";
    expect(
      storedDraftState(
        true,
        storage,
        "plan-draft-id",
        JSON.stringify({ revision: 3, groups }),
      ).unsaved,
    ).toBe(true);
  });
  it("a committed value remains safe when only redundant draft cleanup fails", () => {
    const removeItem = () => {
      throw new Error("cleanup denied");
    };
    expect(
      clearCommittedDraft(
        { removeItem, getItem: () => "saved value" },
        "tag-draft",
        "saved value",
      ),
    ).toBe(true);
    expect(
      clearCommittedDraft(
        { removeItem, getItem: () => null },
        "tag-draft",
        "saved value",
      ),
    ).toBe(true);
    expect(
      clearCommittedDraft(
        { removeItem, getItem: () => "older conflicting value" },
        "tag-draft",
        "saved value",
      ),
    ).toBe(false);
  });

  it("reports pending saves and IME composition while preserving recovery information", () => {
    const registry = new EditRegistry();
    registry.setReady(true);
    let saving = true;
    registry.register(() => ({
      unsaved: false,
      recoverable: true,
      pending: saving,
    }));
    expect(registry.snapshot()).toEqual({
      ready: true,
      unsaved: false,
      recoverable: true,
      pending: true,
    });
    saving = false;
    registry.setComposing(true);
    expect(registry.snapshot().pending).toBe(true);
    registry.setComposing(false);
    expect(registry.snapshot().pending).toBe(false);
  });

  it("treats an unavailable editor or unmounted UI as unknown", () => {
    const registry = new EditRegistry();
    expect(registry.snapshot()).toMatchObject({ ready: false, unsaved: true });
    registry.setReady(true);
    registry.register(() => {
      throw new Error("editor unavailable");
    });
    expect(registry.snapshot()).toMatchObject({ ready: false, unsaved: true });
  });
});
