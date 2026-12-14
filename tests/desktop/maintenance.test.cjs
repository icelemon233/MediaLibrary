const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  UiStateBroker,
  observeMaintenance,
  performExit,
} = require("../../desktop/maintenance.cjs");

const clean = {
  ready: true,
  unsaved: false,
  recoverable: false,
  pending: false,
  locked: true,
};
function scenario(state = clean) {
  const calls = {
    closed: 0,
    resumed: 0,
    discarded: 0,
    disabled: 0,
    blocked: [],
  };
  const ui = { read: async () => state, resume: () => calls.resumed++ };
  return {
    calls,
    options: {
      ui,
      hasPendingOperations: () => false,
      interactive: false,
      confirmDiscard: async () => {
        calls.discarded++;
        return true;
      },
      confirmWork: async () => true,
      disableInput: () => calls.disabled++,
      shutdown: async () => {
        calls.closed++;
      },
      blocked: (reason) => calls.blocked.push(reason),
    },
  };
}

test("maintenance inspect and exit preserve in-memory settings instead of closing the worker", async () => {
  const current = { ...clean, unsaved: true, locked: false };
  const status = await observeMaintenance(
    async () => ({ job: null }),
    async () => current,
    () => false,
  );
  assert.equal(status.unsaved, true);
  assert.equal(status.healthy, true);
  const { options, calls } = scenario(current);
  assert.equal(await performExit(options), false);
  assert.deepEqual(calls, {
    closed: 0,
    resumed: 1,
    discarded: 0,
    disabled: 0,
    blocked: ["unsaved"],
  });
});

test("a successful save or a verified durable draft permits the normal close path", async () => {
  for (const state of [clean, { ...clean, recoverable: true }]) {
    const { options, calls } = scenario(state);
    assert.equal(await performExit(options), true);
    assert.equal(calls.closed, 1);
    assert.equal(calls.discarded, 0);
    assert.equal(calls.resumed, 0);
  }
});

test("a new edit after inspection is rechecked when exit locks the UI", async () => {
  let state = clean;
  assert.equal(
    (
      await observeMaintenance(
        async () => ({ job: null }),
        async () => state,
        () => false,
      )
    ).unsaved,
    false,
  );
  state = { ...clean, unsaved: true, locked: false };
  const { options, calls } = scenario(state);
  assert.equal(await performExit(options), false);
  assert.equal(calls.closed, 0);
});

test("pending saves and native picker operations prevent maintenance close", async () => {
  for (const pendingUi of [true, false]) {
    const { options, calls } = scenario({
      ...clean,
      pending: pendingUi,
      locked: !pendingUi,
    });
    options.hasPendingOperations = () => !pendingUi;
    assert.equal(await performExit(options), false);
    assert.equal(calls.closed, 0);
    assert.deepEqual(calls.blocked, ["pending"]);
    const observed = await observeMaintenance(
      async () => ({ job: null }),
      async () => ({ ...clean, pending: pendingUi }),
      () => !pendingUi,
    );
    assert.equal(observed.busy, true);
  }
});

test("unknown renderer state blocks automatic exit and an explicit cancelled discard keeps the UI usable", async () => {
  const { options, calls } = scenario();
  options.ui.read = async () => {
    throw new Error("renderer unavailable");
  };
  assert.equal(await performExit(options), false);
  assert.equal(calls.closed, 0);
  const observed = await observeMaintenance(
    async () => ({ job: null }),
    options.ui.read,
    () => false,
  );
  assert.equal(observed.healthy, false);
  assert.equal(observed.unsaved, true);
  options.interactive = true;
  options.confirmDiscard = async () => false;
  assert.equal(await performExit(options), false);
  assert.equal(calls.closed, 0);
  assert.equal(calls.resumed, 2);
});

test("an explicit discard can close an unavailable renderer and shutdown failures release the editor lock for retry", async () => {
  const first = scenario();
  first.options.interactive = true;
  first.options.ui.read = async () => {
    throw new Error("renderer stopped");
  };
  assert.equal(await performExit(first.options), true);
  assert.equal(first.calls.discarded, 1);
  assert.equal(first.calls.disabled, 1);
  const retry = scenario();
  retry.options.shutdown = async () => {
    throw new Error("shutdown incomplete");
  };
  await assert.rejects(performExit(retry.options), /shutdown incomplete/);
  assert.equal(retry.calls.resumed, 1);
  retry.options.shutdown = async () => retry.calls.closed++;
  assert.equal(await performExit(retry.options), true);
});

test("fresh UI replies are correlated by request ID and reject unsolicited or malformed snapshots", async () => {
  const messages = [];
  const broker = new UiStateBroker((message) => messages.push(message), 1000);
  const waiting = broker.read({ lock: true });
  const id = messages[0].data.id;
  assert.equal(broker.accept({ id: "unknown", state: clean }), false);
  assert.equal(
    broker.accept({ id, state: { ...clean, pending: "no" } }),
    false,
  );
  assert.equal(
    broker.accept({ id, state: { ...clean, unsaved: true } }),
    false,
  );
  assert.equal(broker.accept({ id, state: clean }), true);
  assert.deepEqual(await waiting, clean);
  assert.equal(broker.accept({ id, state: clean }), false);
  broker.resume();
  assert.equal(messages.at(-1).type, "maintenance-resume");
});

test("a missing renderer times out without accepting a stale clean acknowledgement", async () => {
  let request;
  const broker = new UiStateBroker((message) => {
    request = message;
  }, 10);
  await assert.rejects(broker.read({ lock: true }), /状态确认超时/);
  assert.equal(broker.accept({ id: request.data.id, state: clean }), false);
});
