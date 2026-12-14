import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "../..");
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const oldPayload = argument("--old-payload");
const newPayload = argument("--new-payload");
if (!oldPayload || !newPayload)
  throw new Error(
    "Pass --old-payload and --new-payload with the verified application payloads",
  );
const fixture = path.join(root, ".runtime", "legacy-browser-" + randomUUID());
const data = path.join(fixture, "AppData");
const library = path.join(fixture, "Library");
for (const directory of [data, library])
  await fs.mkdir(directory, { recursive: true });
const item = path.join(library, "20261201_083000_Migration_001.jpg");
await sharp({
  create: {
    width: 144,
    height: 90,
    channels: 3,
    background: { r: 18, g: 112, b: 196 },
  },
})
  .jpeg()
  .toFile(item);
const original = await fs.readFile(item);
const instance = "MediaLibrary.QA.Legacy." + randomUUID();
const common = [
  "--qa",
  "--instance",
  instance,
  "--data-dir",
  data,
  "--library",
  library,
];
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function checkDesktop() {
  if (!process.env.UI_CHECK_GRANT_FILE) return;
  const grant = JSON.parse(
    await fs.readFile(process.env.UI_CHECK_GRANT_FILE, "utf8"),
  );
  const lease = await import(
    pathToFileURL(process.env.UI_CHECK_LEASE_MODULE).href
  );
  await lease.check(grant);
}
async function port() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const selected = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return selected;
}
async function launch(payload, legacy = false) {
  await checkDesktop();
  const debug = await port();
  const executable = path.join(path.resolve(payload), "MediaLibrary.exe");
  const child = spawn(
    executable,
    [...common, legacy ? "--debug-port" : "--qa-debug-port", String(debug)],
    {
      cwd: payload,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: environment,
    },
  );
  let output = "";
  child.stdout.on("data", (bytes) => {
    output += bytes.toString();
  });
  child.stderr.on("data", (bytes) => {
    output += bytes.toString();
  });
  let browser;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (child.exitCode !== null)
      throw new Error(
        "Application exited before legacy preference verification with code " +
          child.exitCode +
          ": " +
          output,
      );
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + debug, {
        noDefaults: true,
        timeout: 1000,
      });
      break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!browser)
    throw new Error("Application did not expose its isolated QA interface");
  let page;
  for (let attempt = 0; attempt < 100; attempt++) {
    page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) =>
        candidate.url().startsWith("https://app.medialibrary.local/"),
      );
    if (page) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!page) throw new Error("Missing application page");
  await checkDesktop();
  await page.waitForFunction(
    () => !!window.mediaLibrary || !!window.chrome?.webview,
  );
  return { child, browser, page, executable, payload };
}
async function close(application, legacy = false) {
  if (!application) return;
  if (application.child.exitCode !== null) {
    application.exitCode = application.child.exitCode;
    if (!legacy && application.exitCode !== 0)
      throw new Error(
        "Application shutdown failed with code " + application.exitCode,
      );
    return;
  }
  await checkDesktop();
  const requester = spawn(
    application.executable,
    [...common, "--request-exit"],
    {
      cwd: application.payload,
      windowsHide: true,
      stdio: "ignore",
      env: environment,
    },
  );
  await new Promise((resolve, reject) => {
    requester.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error("Normal exit request failed")),
    );
    requester.once("error", reject);
  });
  await new Promise((resolve, reject) => {
    if (application.child.exitCode !== null) {
      application.exitCode = application.child.exitCode;
      if (application.exitCode === 0 || legacy) return resolve();
      return reject(
        new Error(
          "Application shutdown failed with code " + application.exitCode,
        ),
      );
    }
    const timer = setTimeout(
      () =>
        reject(new Error("Application is still completing normal shutdown")),
      60_000,
    );
    application.child.once("exit", (code) => {
      clearTimeout(timer);
      application.exitCode = code;
      if (code === 0 || legacy) resolve();
      else reject(new Error("Application shutdown failed with code " + code));
    });
  });
  await application.browser.close().catch(() => {});
}
const expected = {
  "tag-draft-fixture": "保留的标签草稿",
  "plan-draft-fixture": JSON.stringify({
    revision: 3,
    groups: [{ id: "fixture-group", name: "保留的分组" }],
  }),
};
let oldApplication;
let newApplication;
try {
  oldApplication = await launch(oldPayload, true);
  await checkDesktop();
  const legacyAsset = await oldApplication.page.evaluate(async () => {
    const call = (command, args = {}) =>
      new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const receive = (event) => {
          if (event.data.id !== id) return;
          window.chrome.webview.removeEventListener("message", receive);
          if (event.data.error) reject(new Error(event.data.error));
          else resolve(event.data.result);
        };
        window.chrome.webview.addEventListener("message", receive);
        window.chrome.webview.postMessage({ id, command, args });
      });
    const state = await call("state");
    await call("settings.save", {
      ...state.settings,
      theme: "dark",
      sidebarPinned: false,
    });
    await call("catalog.scan");
    for (let n = 0; n < 180; n++) {
      const job = (await call("state")).job;
      if (job?.status === "complete") break;
      if (job?.status === "failed") throw Error(job.error);
      await new Promise((r) => setTimeout(r, 150));
    }
    const listing = await call("catalog.query", { collection: "all" });
    if (listing.total !== 1) throw new Error("Synthetic legacy scan failed");
    const photo = listing.items[0];
    await call("asset.edit", {
      id: photo.id,
      favorite: true,
      tags: ["旧标签"],
    });
    await call("albums.save", { id: "", name: "旧相册", assetIds: [photo.id] });
    return { id: photo.id, cover: photo.coverId };
  });
  await checkDesktop();
  await oldApplication.page.evaluate((values) => {
    for (const [key, value] of Object.entries(values))
      localStorage.setItem(key, value);
  }, expected);
  await close(oldApplication, true);
  console.log("Legacy requested-shutdown exit code " + oldApplication.exitCode);
  const source = path.join(
    data,
    "WebView2/EBWebView/Default/Local Storage/leveldb",
  );
  const sourceHashes = {};
  for (const name of await fs.readdir(source))
    if (/^(CURRENT|MANIFEST-\d+|OPTIONS-\d+|\d+\.(ldb|log|sst))$/.test(name))
      sourceHashes[name] = hash(await fs.readFile(path.join(source, name)));
  newApplication = await launch(newPayload);
  await checkDesktop();
  const observed = await newApplication.page.evaluate(async (keys) => {
    const state = await window.mediaLibrary.call("state", {});
    return {
      state,
      values: Object.fromEntries(
        keys.map((key) => [key, localStorage.getItem(key)]),
      ),
    };
  }, Object.keys(expected));
  assert.deepEqual(observed.values, expected);
  assert.equal(observed.state.settings.theme, "dark");
  assert.equal(observed.state.settings.sidebarPinned, false);
  assert.equal(path.resolve(observed.state.settings.library), library);
  for (const [name, sha256] of Object.entries(sourceHashes))
    assert.equal(hash(await fs.readFile(path.join(source, name))), sha256);
  const marker = JSON.parse(
    await fs.readFile(
      path.join(data, "Electron/Browser/legacy-webview-migration.json"),
      "utf8",
    ),
  );
  assert.equal(marker.status, "copied");
  const newer = await newApplication.page.evaluate(async (id) => {
    const call = (name, p = {}) => window.mediaLibrary.call(name, p);
    const home = await call("catalog.home");
    const albums = await call("albums.cards");
    if (
      home.recent[0]?.id !== id ||
      home.favorites !== 1 ||
      albums[0]?.album.name !== "旧相册" ||
      home.recent[0]?.tags[0] !== "旧标签"
    )
      throw Error("Media did not survive the update");
    await call("asset.edit", { id, tags: ["旧标签", "新版写入"] });
    return home.recent[0].coverId;
  }, legacyAsset.id);
  assert.equal(newer, legacyAsset.cover);
  await close(newApplication);
  // Open only the disposable fixture with the legacy executable once more.
  // Its reader must accept the updated catalog without reverting user data.
  oldApplication = await launch(oldPayload, true);
  const recheck = await oldApplication.page.evaluate(async () => {
    const call = (command, args = {}) =>
      new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const onMessage = (event) => {
          if (event.data.id !== id) return;
          window.chrome.webview.removeEventListener("message", onMessage);
          if (event.data.error) reject(new Error(event.data.error));
          else resolve(event.data.result);
        };
        window.chrome.webview.addEventListener("message", onMessage);
        window.chrome.webview.postMessage({ id, command, args });
      });
    const page = await call("catalog.query", {
      collection: "all",
      favorites: true,
    });
    const albums = await call("albums.list");
    return {
      item: page.items[0]?.id,
      cover: page.items[0]?.coverId,
      tags: page.items[0]?.tags,
      album: albums[0]?.assetIds[0],
    };
  });
  assert.deepEqual(recheck, {
    item: legacyAsset.id,
    cover: legacyAsset.cover,
    tags: ["旧标签", "新版写入"],
    album: legacyAsset.id,
  });
  await close(oldApplication, true);
  assert.deepEqual(await fs.readFile(item), original);
  const result = {
    product: "MediaLibrary",
    verifiedAt: new Date().toISOString(),
    oldPayload,
    newPayload,
    fixture,
    settingsPreserved: true,
    catalogRoundtrip: true,
    verifiedOriginalBytes: true,
    planAndTagDraftsPreserved: true,
    sourceHashesPreserved: true,
    legacyRequestedShutdownExitCode: oldApplication.exitCode,
    legacyNormalShutdownPassed: oldApplication.exitCode === 0,
    newNormalShutdownPassed: newApplication.exitCode === 0,
    migration: marker,
  };
  const record = path.resolve(
    argument("--record") || path.join(fixture, "verification.json"),
  );
  await fs.mkdir(path.dirname(record), { recursive: true });
  await fs.writeFile(record, JSON.stringify(result, null, 2) + "\n");
  console.log(
    "PASS actual WebView2 to Electron preference and draft migration",
  );
  console.log(record);
} finally {
  await close(oldApplication, true);
  await close(newApplication);
}
