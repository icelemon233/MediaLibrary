const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createResourceHandler } = require("../../desktop/resources.cjs");
const { APP_ORIGIN, MEDIA_ORIGIN } = require("../../desktop/security.cjs");

test("resource routes bind media IDs to the current worker and stream exact ranges", async () => {
  const runtime = path.resolve(__dirname, "../../.runtime");
  await fs.mkdir(runtime, { recursive: true });
  const root = await fs.mkdtemp(path.join(runtime, "resource-test-"));
  const web = path.join(root, "web");
  await fs.mkdir(web);
  await fs.writeFile(path.join(web, "index.html"), "<h1>fixture</h1>");
  const media = path.join(root, "fixture.mp4");
  const content = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  await fs.writeFile(media, content);
  const metadata = await fs.stat(media, { bigint: true });
  const id = "a".repeat(32);
  const calls = [];
  const handler = createResourceHandler({
    webRoot: web,
    client: {
      call: async (method, params) => {
        calls.push({ method, params });
        return {
          path: media,
          mime: "video/mp4",
          length: content.length,
          modifiedTicks: String(metadata.mtimeNs / 100n + 621355968000000000n),
          id: params.id,
          kind: params.kind,
        };
      },
    },
  });
  const request = (range, method = "GET") =>
    new Request(`${MEDIA_ORIGIN}/video/${id}?v=1`, {
      method,
      headers: { origin: APP_ORIGIN, ...(range ? { range } : {}) },
    });
  const partial = await handler(request("bytes=10-19"));
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), "bytes 10-19/256");
  assert.deepEqual(
    Buffer.from(await partial.arrayBuffer()),
    content.subarray(10, 20),
  );
  const suffix = await handler(request("bytes=-8"));
  assert.deepEqual(
    Buffer.from(await suffix.arrayBuffer()),
    content.subarray(248),
  );
  const head = await handler(request("bytes=0-9", "HEAD"));
  assert.equal(head.status, 206);
  assert.equal(head.headers.get("content-length"), "10");
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await handler(request("bytes=256-"))).status, 416);
  assert.equal(
    (
      await handler(
        new Request(`${MEDIA_ORIGIN}/video/${id}`, {
          headers: { origin: "https://untrusted.example" },
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handler(
        new Request(`${MEDIA_ORIGIN}/video/../../catalog.db`, {
          headers: { origin: APP_ORIGIN },
        }),
      )
    ).status,
    404,
  );
  assert.equal(
    (await handler(new Request(`${APP_ORIGIN}/index.html`))).status,
    200,
  );
  assert.equal(
    (await handler(new Request(`${APP_ORIGIN}/%5c..%5cfixture.mp4`))).status,
    403,
  );
  assert.equal(
    calls.every(
      (call) => call.method === "resource.resolve" && !("path" in call.params),
    ),
    true,
  );
  await fs.writeFile(media, Buffer.concat([content, Buffer.from([1])]));
  assert.equal((await handler(request())).status, 404);
});
