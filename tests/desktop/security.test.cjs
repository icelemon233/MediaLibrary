const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  APP_ORIGIN,
  createIdentity,
  trustedFrame,
  validateCall,
  parseRange,
  fileId,
  within,
} = require("../../desktop/security.cjs");

test("stable production identity and isolated QA identities survive the host migration", () => {
  assert.deepEqual(createIdentity(null), {
    appId: "local.cinna.medialibrary",
    title: "MediaLibrary",
    trayText: "MediaLibrary",
  });
  assert.deepEqual(
    createIdentity("MediaLibrary.QA.A"),
    createIdentity("MediaLibrary.QA.A"),
  );
  assert.notEqual(
    createIdentity("MediaLibrary.QA.A").appId,
    createIdentity("MediaLibrary.QA.B").appId,
  );
  assert.ok(
    createIdentity("MediaLibrary.QA." + "x".repeat(150)).trayText.length <= 63,
  );
  assert.throws(() => createIdentity(" "));
});

test("only the current main frame can call desktop operations", () => {
  const mainFrame = { url: APP_ORIGIN + "/index.html" };
  const contents = { mainFrame };
  const window = { webContents: contents, isDestroyed: () => false };
  assert.doesNotThrow(() =>
    trustedFrame(
      { sender: contents, senderFrame: mainFrame },
      window,
      APP_ORIGIN,
    ),
  );
  assert.throws(() =>
    trustedFrame(
      { sender: contents, senderFrame: { url: mainFrame.url } },
      window,
      APP_ORIGIN,
    ),
  );
  mainFrame.url = "https://untrusted.example/";
  assert.throws(() =>
    trustedFrame(
      { sender: contents, senderFrame: mainFrame },
      window,
      APP_ORIGIN,
    ),
  );
  assert.throws(() =>
    trustedFrame({ sender: {}, senderFrame: mainFrame }, window, APP_ORIGIN),
  );
});

test("renderer commands exclude raw paths, worker internals and arbitrary execution", () => {
  for (const command of [
    "catalog.query",
    "plan.execute",
    "folder.pick",
    "catalog.backup",
    "file.open",
  ])
    assert.doesNotThrow(() => validateCall(command, {}));
  for (const command of [
    "resource.resolve",
    "source.approve",
    "backup.restore",
    "file.resolve",
    "shutdown",
    "exec",
    "readFile",
  ])
    assert.throws(() => validateCall(command, {}));
  assert.throws(() => validateCall("state", []));
  assert.throws(() =>
    validateCall("state", { text: "x".repeat(8 * 1024 * 1024) }),
  );
  assert.throws(() => fileId("../catalog.db"));
  assert.equal(fileId("a".repeat(32)), "a".repeat(32));
});

test("video byte ranges cover suffixes, bounded reads, HEAD metadata and malformed requests", () => {
  assert.deepEqual(parseRange(null, 100), {
    start: 0,
    end: 99,
    partial: false,
  });
  assert.deepEqual(parseRange("bytes=10-19", 100), {
    start: 10,
    end: 19,
    partial: true,
  });
  assert.deepEqual(parseRange("bytes=90-", 100), {
    start: 90,
    end: 99,
    partial: true,
  });
  assert.deepEqual(parseRange("bytes=-12", 100), {
    start: 88,
    end: 99,
    partial: true,
  });
  assert.deepEqual(parseRange("bytes=90-500", 100), {
    start: 90,
    end: 99,
    partial: true,
  });
  for (const range of [
    "bytes=100-",
    "bytes=-0",
    "bytes=20-10",
    "bytes=0-1,3-4",
    "bytes=9999999999999999999999-",
    "other=0-1",
  ])
    assert.equal(parseRange(range, 100), null);
});

test("path ownership uses directory boundaries", () => {
  assert.equal(within("C:/Fixtures/Web", "C:/Fixtures/Web/index.html"), true);
  assert.equal(
    within("C:/Fixtures/Web", "C:/Fixtures/Web-other/index.html"),
    false,
  );
  assert.equal(
    within("C:/Fixtures/Web", "C:/Fixtures/Web/../catalog.db"),
    false,
  );
});
