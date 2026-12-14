import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const builderRequire = createRequire(
  require.resolve("electron-builder/package.json"),
);
const libraryRequire = createRequire(
  builderRequire.resolve("app-builder-lib/package.json"),
);
const asar = libraryRequire("@electron/asar");
const payloadIndex = process.argv.indexOf("--payload");
if (payloadIndex < 0)
  throw new Error("Pass --payload with the complete Electron application");
const payload = path.resolve(process.argv[payloadIndex + 1]);
const info = JSON.parse(
  await fs.readFile(path.join(root, "package.json"), "utf8"),
);
const archive = path.join(payload, "resources/app.asar");
const packaged = JSON.parse(
  asar.extractFile(archive, "package.json").toString("utf8"),
);
assert.equal(packaged.version, info.version);
assert.equal(packaged.build, undefined);
assert.equal(packaged.main, "desktop/main.cjs");
for (const file of [
  "desktop/main.cjs",
  "desktop/preload.cjs",
  "desktop/resources.cjs",
  "desktop/native-client.cjs",
  "desktop/security.cjs",
  "desktop/legacy-profile.cjs",
  "desktop/maintenance.cjs",
  "desktop/cinna-icon-theme.cjs",
  "desktop/app-dark.ico",
  "assets/icon.ico",
  "assets/icon.png",
  "desktop/window-shell.json",
  "desktop/tray-menu.cjs",
])
  assert.deepEqual(
    asar.extractFile(archive, file),
    await fs.readFile(path.join(root, file)),
    `Stale package source ${file}`,
  );
for (const file of [
  "MediaLibrary.exe",
  "resources/native/MediaLibrary.Native.exe",
  "resources/tools/ffmpeg.exe",
  "resources/tools/exiftool/exiftool.exe",
  "THIRD_PARTY_NOTICES.txt",
  "resources/app.asar.unpacked/desktop/win32/window-frame.node",
])
  assert.ok(
    (await fs.stat(path.join(payload, file))).size > 0,
    `Missing payload file ${file}`,
  );
const names = asar
  .listPackage(archive)
  .map((f) => f.replaceAll("\\", "/").replace(/^\//, ""));
for (const entry of names) {
  assert.ok(
    !/^(?:\.runtime|\.packaging|\.git|tests)\/|(?:\.db|source-day\.png|source-night\.png|cinna-media-source\.png)$/i.test(
      entry,
    ),
    "Unexpected private file in packaged app",
  );
}
for (const relative of await fs.readdir(path.join(root, "dist"), {
  recursive: true,
})) {
  const source = path.join(root, "dist", relative);
  if ((await fs.stat(source)).isFile())
    assert.deepEqual(
      asar.extractFile(archive, path.join("dist", relative)),
      await fs.readFile(source),
      "Stale renderer artifact " + relative,
    );
}
const check = spawnSync(
  process.execPath,
  [path.join(root, "tests/integration/worker.mjs"), "--payload", payload],
  { cwd: root, stdio: "inherit", windowsHide: true },
);
assert.equal(check.status, 0, "Final packaged worker regression failed");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const record = {
  product: "MediaLibrary",
  version: info.version,
  payload,
  checkedAt: new Date().toISOString(),
  executableSha256: hash(
    await fs.readFile(path.join(payload, "MediaLibrary.exe")),
  ),
  asarSha256: hash(await fs.readFile(archive)),
  workerSha256: hash(
    await fs.readFile(
      path.join(payload, "resources/native/MediaLibrary.Native.exe"),
    ),
  ),
  desktopSourcesMatch: true,
  nativeRegression: true,
};
const recordIndex = process.argv.indexOf("--record");
if (recordIndex >= 0)
  await fs.writeFile(
    path.resolve(process.argv[recordIndex + 1]),
    JSON.stringify(record, null, 2) + "\n",
  );
console.log("Verified packaged MediaLibrary " + info.version);
