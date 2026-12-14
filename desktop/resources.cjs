const fs = require("node:fs/promises");
const path = require("node:path");
const { Readable } = require("node:stream");
const {
  APP_ORIGIN,
  MEDIA_ORIGIN,
  fileId,
  parseRange,
  within,
} = require("./security.cjs");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

async function assertPlainFile(filename) {
  let cursor = path.resolve(filename);
  const root = path.parse(cursor).root;
  while (cursor !== root) {
    if ((await fs.lstat(cursor)).isSymbolicLink())
      throw new Error("不读取链接资源。");
    cursor = path.dirname(cursor);
  }
}

function unavailable(status = 404) {
  return new Response("Media unavailable", {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function streamFile(
  request,
  descriptor,
  origin,
  cache = "private, max-age=3600",
) {
  await assertPlainFile(descriptor.path);
  const handle = await fs.open(descriptor.path, "r");
  let owned = true;
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error("资源大小无效。");
    const length = Number(stat.size);
    const ticks = stat.mtimeNs / 100n + 621355968000000000n;
    if (
      (descriptor.length !== undefined && descriptor.length !== length) ||
      (descriptor.modifiedTicks !== undefined &&
        BigInt(descriptor.modifiedTicks) !== ticks)
    )
      throw new Error("资源已变化。");
    const range = parseRange(request.headers.get("range"), length);
    const headers = {
      "Content-Type": descriptor.mime,
      "Accept-Ranges": "bytes",
      "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": origin,
      Vary: "Origin",
    };
    if (!range)
      return new Response(null, {
        status: 416,
        headers: { ...headers, "Content-Range": `bytes */${length}` },
      });
    headers["Content-Length"] = String(
      Math.max(0, range.end - range.start + 1),
    );
    if (range.partial)
      headers["Content-Range"] = `bytes ${range.start}-${range.end}/${length}`;
    if (request.method === "HEAD" || length === 0)
      return new Response(null, { status: range.partial ? 206 : 200, headers });
    const stream = handle.createReadStream({
      start: range.start,
      end: range.end,
      autoClose: true,
    });
    const aborted = () => stream.destroy();
    request.signal?.addEventListener("abort", aborted, { once: true });
    stream.once("close", () =>
      request.signal?.removeEventListener("abort", aborted),
    );
    owned = false;
    return new Response(Readable.toWeb(stream), {
      status: range.partial ? 206 : 200,
      headers,
    });
  } finally {
    if (owned) await handle.close();
  }
}

function createResourceHandler({ client, webRoot, uiOrigin = APP_ORIGIN }) {
  return async (request) => {
    try {
      if (
        !["GET", "HEAD"].includes(request.method) ||
        request.url.length > 2048
      )
        return unavailable(405);
      const url = new URL(request.url);
      if (url.username || url.password || url.port) return unavailable(403);
      if (url.origin === APP_ORIGIN) {
        const decoded = decodeURIComponent(url.pathname);
        if (decoded.includes("\\") || decoded.includes("\0"))
          return unavailable(403);
        const filename = path.resolve(
          webRoot,
          "." + (decoded === "/" ? "/index.html" : decoded),
        );
        if (!within(webRoot, filename)) return unavailable(403);
        return await streamFile(
          request,
          {
            path: filename,
            mime:
              MIME[path.extname(filename).toLowerCase()] ||
              "application/octet-stream",
          },
          uiOrigin,
          "no-cache",
        );
      }
      if (url.origin !== MEDIA_ORIGIN) return unavailable(403);
      const initiator =
        request.headers.get("origin") ||
        request.headers.get("referer") ||
        request.referrer;
      if (!initiator || new URL(initiator).origin !== uiOrigin)
        return unavailable(403);
      const parts = url.pathname.split("/").filter(Boolean);
      if (
        parts.length !== 2 ||
        !["thumb", "preview", "video"].includes(parts[0])
      )
        return unavailable(404);
      const id = fileId(decodeURIComponent(parts[1]));
      for (const key of url.searchParams.keys())
        if (!["v", "proxy"].includes(key)) return unavailable(400);
      if (
        url.searchParams.has("proxy") &&
        (parts[0] !== "video" || url.searchParams.get("proxy") !== "1")
      )
        return unavailable(400);
      const descriptor = await client.call("resource.resolve", {
        kind: parts[0],
        id,
        proxy: url.searchParams.get("proxy") === "1",
      });
      if (descriptor.id !== id || descriptor.kind !== parts[0])
        return unavailable(403);
      return await streamFile(request, descriptor, uiOrigin);
    } catch {
      return unavailable();
    }
  };
}

module.exports = { createResourceHandler, streamFile, assertPlainFile };
