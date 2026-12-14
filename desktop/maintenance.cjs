const { randomUUID } = require("node:crypto");

const unavailableUi = () => ({
  ready: false,
  unsaved: true,
  recoverable: false,
  pending: false,
  locked: false,
});

class UiStateBroker {
  constructor(send, timeout = 1800) {
    this.send = send;
    this.timeout = timeout;
    this.pending = new Map();
  }
  read({ lock = false, discard = false } = {}) {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("界面状态确认超时，请回到应用检查当前修改。"));
      }, this.timeout);
      this.pending.set(id, { resolve, reject, timer, lock, discard });
      try {
        this.send({ type: "maintenance-check", data: { id, lock, discard } });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  accept(response) {
    if (!response || typeof response.id !== "string" || !response.state)
      return false;
    if (
      response.id.length > 100 ||
      Buffer.byteLength(JSON.stringify(response), "utf8") > 4096
    )
      return false;
    const request = this.pending.get(response.id);
    if (!request) return false;
    const state = response.state;
    if (
      ["ready", "unsaved", "recoverable", "pending", "locked"].some(
        (name) => typeof state[name] !== "boolean",
      )
    )
      return false;
    if (
      state.locked &&
      (!request.lock ||
        !state.ready ||
        state.pending ||
        (state.unsaved && !request.discard))
    )
      return false;
    clearTimeout(request.timer);
    this.pending.delete(response.id);
    request.resolve({
      ready: state.ready,
      unsaved: state.unsaved,
      recoverable: state.recoverable,
      pending: state.pending,
      locked: state.locked,
    });
    return true;
  }
  resume() {
    this.send({ type: "maintenance-resume" });
  }
}

async function observeMaintenance(readWorker, readUi, hasPendingOperations) {
  const [worker, renderer] = await Promise.allSettled([readWorker(), readUi()]);
  const ui = renderer.status === "fulfilled" ? renderer.value : unavailableUi();
  return {
    busy:
      hasPendingOperations() ||
      ui.pending ||
      (worker.status === "fulfilled" && worker.value.job?.status === "running"),
    unsaved: !ui.ready || ui.unsaved,
    recoverableDrafts: ui.recoverable,
    uiReady: ui.ready,
    healthy: worker.status === "fulfilled" && ui.ready,
  };
}

async function performExit({
  ui,
  hasPendingOperations,
  interactive,
  confirmDiscard,
  confirmWork,
  disableInput,
  shutdown,
  blocked,
}) {
  let completed = false;
  try {
    let state = await ui.read({ lock: true }).catch(unavailableUi);
    if (state.pending || hasPendingOperations()) {
      blocked("pending");
      return false;
    }
    if (!state.ready || state.unsaved) {
      if (!interactive) {
        blocked(state.ready ? "unsaved" : "unknown");
        return false;
      }
      if (!(await confirmDiscard(state))) return false;
      state = await ui.read({ lock: true, discard: true }).catch(unavailableUi);
      if (state.pending || hasPendingOperations()) {
        blocked("pending");
        return false;
      }
      if (!state.locked) disableInput();
    } else if (!state.locked) {
      blocked("unknown");
      return false;
    }
    if (!(await confirmWork())) return false;
    await shutdown();
    completed = true;
    return true;
  } finally {
    if (!completed) ui.resume();
  }
}

module.exports = { UiStateBroker, observeMaintenance, performExit };
