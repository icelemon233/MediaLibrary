import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { randomUUID, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import sharp from "sharp";

const require = createRequire(import.meta.url);
const { NativeClient } = require("../../desktop/native-client.cjs");
const { createResourceHandler } = require("../../desktop/resources.cjs");
const { APP_ORIGIN, MEDIA_ORIGIN } = require("../../desktop/security.cjs");
const project = path.resolve(import.meta.dirname, "../..");
const payloadIndex = process.argv.indexOf("--payload");
const payload =
  payloadIndex >= 0 ? path.resolve(process.argv[payloadIndex + 1]) : null;
const executable = payload
  ? path.join(payload, "resources/native/MediaLibrary.Native.exe")
  : path.join(
      project,
      "native/MediaLibrary.Native/publish/MediaLibrary.Native.exe",
    );
const tools = payload
  ? path.join(payload, "resources/tools")
  : path.join(project, ".deps/tools");
const root = path.join(project, ".runtime", "worker-" + randomUUID());
const library = path.join(root, "Library");
const source = path.join(root, "Source");
const data = path.join(root, "AppData");
for (const directory of [library, source, data])
  await fs.mkdir(directory, { recursive: true });
const checks = [];
const check = (name) => {
  checks.push(name);
  console.log("PASS " + name);
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const originals = new Map();
for (let index = 0; index < 3; index++) {
  const filename = `20261001_09${index}000_Fixture_001.jpg`;
  const bytes = await sharp({
    create: {
      width: 160,
      height: 120,
      channels: 3,
      background: { r: index * 60, g: 100, b: 180 },
    },
  })
    .jpeg()
    .toBuffer();
  await fs.writeFile(path.join(source, filename), bytes);
  originals.set(filename, hash(bytes));
}
const video = path.join(source, "20261001_100000_Fixture_001.mp4");
const generated = spawnSync(
  path.join(tools, "ffmpeg.exe"),
  [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=160x120:rate=12",
    "-t",
    "1",
    "-c:v",
    "libx264",
    "-threads",
    "1",
    "-pix_fmt",
    "yuv420p",
    video,
  ],
  { windowsHide: true, encoding: "utf8" },
);
assert.equal(generated.status, 0, generated.stderr);
originals.set(path.basename(video), hash(await fs.readFile(video)));
const instance = "MediaLibrary.QA." + randomUUID();
const args = [
  "--qa",
  "--instance",
  instance,
  "--data-dir",
  data,
  "--library",
  library,
  "--source",
  source,
  "--tools",
  tools,
];
let client;
async function idle() {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const state = await client.call("state");
    if (state.job?.status === "failed") throw new Error(state.job.error);
    if (state.job?.status !== "running") return state;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Fixture job timed out");
}
try {
  client = new NativeClient(executable, args);
  const ready = await client.ready;
  assert.equal(ready.available, true);
  assert.equal(path.resolve(ready.settings.library), library);
  const metadata = JSON.parse(
    await fs.readFile(path.join(project, "package.json"), "utf8"),
  );
  assert.equal(ready.version, metadata.version);
  check(
    "isolated worker starts with the existing settings and schema contract",
  );
  await assert.rejects(client.call("readFile", { path: video }), /不支持/);
  await assert.rejects(
    client.call("resource.resolve", { kind: "video", id: "../catalog.db" }),
    /标识/,
  );
  check("worker rejects arbitrary commands and resource identities");
  await client.call("plan.create", { mode: "import", source });
  await idle();
  const plan = (await client.call("plans.list"))[0];
  const detail = await client.call("plan.get", { id: plan.id });
  const groups = detail.groups.map((group) => ({ ...group, confirmed: true }));
  await client.call("plan.prepare", { id: plan.id, groups });
  await idle();
  const prepared = await client.call("plan.get", { id: plan.id });
  assert.equal(prepared.status, "ready");
  await assert.rejects(
    client.call("plan.execute", {
      id: plan.id,
      revision: prepared.revision,
      confirmed: false,
    }),
    /确认/,
  );
  await client.call("plan.execute", {
    id: plan.id,
    revision: prepared.revision,
    confirmed: true,
  });
  await idle();
  const query = await client.call("catalog.query", {
    collection: "library",
    limit: 120,
  });
  const files = query.items.flatMap((asset) => asset.files);
  assert.equal(files.length, 4);
  for (const [filename, expected] of originals)
    assert.equal(
      hash(await fs.readFile(path.join(source, filename))),
      expected,
    );
  check(
    "import preview, confirmed execution, indexed assets and source preservation work across RPC",
  );
  const photo = files.find((file) => file.kind === "photo");
  const movie = files.find((file) => file.kind === "video");
  assert.ok(photo && movie);
  const handler = createResourceHandler({
    client,
    webRoot: path.join(project, "dist"),
  });
  const request = (kind, id, headers = {}, query = "") =>
    new Request(`${MEDIA_ORIGIN}/${kind}/${id}?v=1${query}`, {
      headers: { origin: APP_ORIGIN, ...headers },
    });
  const preview = await handler(request("preview", photo.id));
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "image/jpeg");
  assert.ok((await preview.arrayBuffer()).byteLength > 50);
  const response = await handler(
    request("video", movie.id, { range: "bytes=0-15" }),
  );
  assert.equal(response.status, 206);
  assert.deepEqual(
    Buffer.from(await response.arrayBuffer()),
    (await fs.readFile(movie.path)).subarray(0, 16),
  );
  const suffix = await handler(
    request("video", movie.id, { range: "bytes=-16" }),
  );
  assert.deepEqual(
    Buffer.from(await suffix.arrayBuffer()),
    (await fs.readFile(movie.path)).subarray(-16),
  );
  check(
    "generated photo previews and exact video byte ranges use bounded media IDs",
  );
  await client.call("media.compatible", { fileId: movie.id });
  await idle();
  const compatible = await handler(
    request("video", movie.id, { range: "bytes=0-15" }, "&proxy=1"),
  );
  assert.equal(compatible.status, 206);
  await compatible.arrayBuffer();
  check(
    "compatible video generation and proxy playback preserve the media identity",
  );
  await client.call("asset.edit", {
    id: photo.assetId,
    favorite: true,
    tags: ["fixture"],
  });
  const album = await client.call("albums.save", {
    id: "",
    name: "隔离相册",
    assetIds: [photo.assetId],
  });
  const backup = path.join(root, "catalog-backup.db");
  await client.call("backup.export", { path: backup });
  await client.call("asset.edit", { id: photo.assetId, favorite: false });
  await client.call("backup.restore", { path: backup });
  assert.equal(
    (
      await client.call("catalog.query", {
        collection: "library",
        favorites: true,
      })
    ).total,
    1,
  );
  assert.equal((await client.call("albums.list"))[0].id, album.id);
  check(
    "backup restore retains asset IDs, tags, favorites, albums and catalog schema",
  );
  await client.call("catalog.scan");
  await client.call("jobs.cancel");
  const cancelled = await idle();
  assert.ok(["complete", "cancelled"].includes(cancelled.job.status));
  await client.close();
  client = new NativeClient(executable, args);
  await client.ready;
  assert.equal(
    (
      await client.call("catalog.query", {
        collection: "library",
        favorites: true,
      })
    ).total,
    1,
  );
  await client.call("catalog.scan");
  await client.close();
  check(
    "cancellation, normal shutdown and process restart retain durable state",
  );
  const record = {
    product: "MediaLibrary",
    version: metadata.version,
    worker: executable,
    payload,
    fixture: root,
    createdAt: new Date().toISOString(),
    checks,
    workerSha256: hash(await fs.readFile(executable)),
    sourcesPreserved: true,
  };
  const recordIndex = process.argv.indexOf("--record");
  const recordFile =
    recordIndex >= 0
      ? path.resolve(process.argv[recordIndex + 1])
      : path.join(root, "verification.json");
  await fs.mkdir(path.dirname(recordFile), { recursive: true });
  await fs.writeFile(recordFile, JSON.stringify(record, null, 2) + "\n");
  console.log("Worker verification record " + recordFile);
} finally {
  if (client) await client.close();
}
