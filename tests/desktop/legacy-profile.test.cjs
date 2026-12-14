const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { migrateLegacyProfile } = require("../../desktop/legacy-profile.cjs");

test("first Electron startup copies quiescent legacy storage while preserving its source", async () => {
  const runtime = path.resolve(__dirname, "../../.runtime");
  await fs.mkdir(runtime, { recursive: true });
  const root = await fs.mkdtemp(path.join(runtime, "legacy-profile-test-"));
  const source = path.join(
    root,
    "WebView2/EBWebView/Default/Local Storage/leveldb",
  );
  const browser = path.join(root, "Electron/Browser");
  await fs.mkdir(source, { recursive: true });
  const fixture = {
    CURRENT: Buffer.from("MANIFEST-000001\n"),
    "MANIFEST-000001": Buffer.from("synthetic manifest"),
    "000003.log": Buffer.from([0, 1, 2, 3, 4]),
  };
  for (const [name, bytes] of Object.entries(fixture))
    await fs.writeFile(path.join(source, name), bytes);
  await fs.writeFile(path.join(source, "LOCK"), "transient lock");
  await fs.writeFile(path.join(source, "LOG"), "transient diagnostics");
  const migrated = await migrateLegacyProfile(root, browser);
  assert.equal(migrated.status, "copied");
  assert.equal(migrated.files.length, 3);
  for (const [name, bytes] of Object.entries(fixture)) {
    assert.deepEqual(await fs.readFile(path.join(source, name)), bytes);
    assert.deepEqual(
      await fs.readFile(path.join(browser, "Local Storage/leveldb", name)),
      bytes,
    );
  }
  assert.equal(
    await fs.stat(path.join(browser, "Local Storage/leveldb/LOCK")).then(
      () => true,
      () => false,
    ),
    false,
  );
  await fs.writeFile(
    path.join(browser, "Local Storage/leveldb/000003.log"),
    "new preferences",
  );
  assert.equal(
    (await migrateLegacyProfile(root, browser)).status,
    "existing-electron-storage",
  );
  assert.equal(
    await fs.readFile(
      path.join(browser, "Local Storage/leveldb/000003.log"),
      "utf8",
    ),
    "new preferences",
  );
});
