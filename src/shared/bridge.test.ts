import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
type Message = {
  type?: string;
  data?: unknown;
};
describe("desktop bridge", () => {
  let receive: (message: Message) => void;
  let sent: {
    command: string;
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
  }[];
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    sent = [];
    vi.stubGlobal("window", {
      mediaLibrary: {
        call: (command: string) =>
          new Promise((resolve, reject) => {
            sent.push({ command, resolve, reject });
          }),
        subscribe: (listener: typeof receive) => {
          receive = listener;
          return () => {};
        },
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it("keeps parallel responses associated with their requests", async () => {
    const { api } = await import("./bridge");
    const first = api("catalog.query"),
      second = api("albums.list");
    sent[1].resolve(["album"]);
    sent[0].resolve({ total: 3 });
    await expect(first).resolves.toEqual({ total: 3 });
    await expect(second).resolves.toEqual(["album"]);
  });
  it("surfaces native errors instead of empty success", async () => {
    const { api } = await import("./bridge");
    const response = api("plan.execute");
    const assertion = expect(response).rejects.toThrow("来源已变化");
    sent[0].reject(new Error("来源已变化"));
    await assertion;
  });
  it("refuses production data access without a desktop connection", async () => {
    vi.stubGlobal("window", {});
    const { api } = await import("./bridge");
    await expect(api("catalog.query")).rejects.toThrow("桌面应用");
  });
  it("stops delivering notifications after unsubscribing", async () => {
    const { subscribe } = await import("./bridge");
    const callback = vi.fn();
    const unsubscribe = subscribe(callback);
    receive({ type: "changed" });
    unsubscribe();
    receive({ type: "changed" });
    expect(callback).toHaveBeenCalledTimes(1);
  });
  it("keeps full native timestamp identities in media cache URLs", async () => {
    const { mediaVersion, mediaUrl } = await import("./bridge");
    const file = {
      path: "fixture.jpg",
      size: 120,
      modifiedTicks: 638000000000000000,
    };
    const first = mediaVersion({
      ...file,
      contentVersion: "120:638000000000000001",
    });
    const second = mediaVersion({
      ...file,
      contentVersion: "120:638000000000000002",
    });
    expect(mediaUrl("thumb", "a".repeat(32), first)).not.toBe(
      mediaUrl("thumb", "a".repeat(32), second),
    );
  });
  it("reports live edits to maintenance and releases the input lock after a cancelled exit", async () => {
    class Input {
      readOnly = false;
    }
    const input = new Input();
    const root = { style: { pointerEvents: "auto" } };
    const listeners = new Map<string, (event: Event) => void>();
    vi.stubGlobal("HTMLInputElement", Input);
    vi.stubGlobal("HTMLTextAreaElement", class {});
    vi.stubGlobal("document", {
      activeElement: input,
      getElementById: () => root,
      addEventListener: (name: string, listener: (event: Event) => void) =>
        listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name),
    });
    const report = vi.fn(async (_response: unknown) => true);
    window.mediaLibrary!.reportUiState = report;
    const { uiEdits } = await import("./edit-state");
    uiEdits.setReady(true);
    let dirty = true;
    uiEdits.register(() => ({
      unsaved: dirty,
      recoverable: false,
      pending: false,
    }));
    await import("./bridge");
    receive({
      type: "maintenance-check",
      data: { id: "inspect-risk", lock: true, discard: false },
    });
    expect(report).toHaveBeenLastCalledWith({
      id: "inspect-risk",
      state: {
        ready: true,
        unsaved: true,
        recoverable: false,
        pending: false,
        locked: false,
      },
    });
    expect(input.readOnly).toBe(false);
    dirty = false;
    report.mockImplementationOnce(async () => false);
    receive({
      type: "maintenance-check",
      data: { id: "late-inspect", lock: false, discard: false },
    });
    receive({
      type: "maintenance-check",
      data: { id: "prepare-clean", lock: true, discard: false },
    });
    expect(report.mock.lastCall?.[0]).toMatchObject({
      id: "prepare-clean",
      state: { unsaved: false, locked: true },
    });
    expect(input.readOnly).toBe(true);
    expect(root.style.pointerEvents).toBe("none");
    await Promise.resolve();
    expect(root.style.pointerEvents).toBe("none");
    const event = {
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    };
    listeners.get("beforeinput")!(event as unknown as Event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    receive({ type: "maintenance-resume" });
    expect(input.readOnly).toBe(false);
    expect(root.style.pointerEvents).toBe("auto");
    expect(listeners.size).toBe(0);
  });
});
