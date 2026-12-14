const path = require("node:path");
const { createHash } = require("node:crypto");

const APP_ORIGIN = "https://app.medialibrary.local";
const MEDIA_ORIGIN = "https://media.medialibrary.local";
const CORE_COMMANDS = new Set([
  "state",
  "settings.save",
  "catalog.query",
  "catalog.home",
  "albums.cards",
  "events.targets",
  "catalog.events",
  "catalog.scan",
  "catalog.errors",
  "asset.edit",
  "asset.link",
  "asset.detach",
  "albums.list",
  "albums.save",
  "albums.delete",
  "plan.create",
  "plans.list",
  "plan.get",
  "plan.items",
  "plan.selectRange",
  "plan.prepare",
  "plan.save",
  "plan.split",
  "plan.keepDuplicate",
  "plan.detach",
  "plan.move",
  "plan.date",
  "plan.execute",
  "plan.undo",
  "trash.restore",
  "trash.purge",
  "jobs.cancel",
  "jobs.list",
  "media.compatible",
]);
const HOST_COMMANDS = new Set([
  "folder.pick",
  "catalog.backup",
  "catalog.restore",
  "file.reveal",
  "file.open",
  "window.exit",
]);

function createIdentity(instance) {
  if (instance === null)
    return {
      appId: "local.cinna.medialibrary",
      title: "MediaLibrary",
      trayText: "MediaLibrary",
    };
  if (typeof instance !== "string" || !instance.trim())
    throw new Error("验收实例名称不能为空。");
  const hash = createHash("sha256").update(instance).digest("hex");
  const prefix = "MediaLibrary · UI 验证 · ";
  const available = 63 - prefix.length;
  const label =
    instance.length <= available
      ? instance
      : instance.slice(0, available - 9) + "…" + hash.slice(0, 8);
  return {
    appId: "local.cinna.medialibrary.qa." + hash.slice(0, 16),
    title: prefix + instance,
    trayText: prefix + label,
  };
}

function trustedFrame(event, window, origin) {
  if (
    !window ||
    window.isDestroyed() ||
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame
  )
    throw new Error("此页面无法访问本机功能。");
  const url = new URL(event.senderFrame.url);
  if (url.origin !== origin) throw new Error("此页面无法访问本机功能。");
}

function validateCall(command, parameters) {
  if (
    typeof command !== "string" ||
    (!CORE_COMMANDS.has(command) && !HOST_COMMANDS.has(command))
  )
    throw new Error("不支持的操作。");
  if (
    !parameters ||
    typeof parameters !== "object" ||
    Array.isArray(parameters)
  )
    throw new Error("参数格式无效。");
  if (Buffer.byteLength(JSON.stringify(parameters), "utf8") > 8 * 1024 * 1024)
    throw new Error("请求过大。");
}

function fileId(value) {
  if (typeof value !== "string" || !/^[a-f\d]{32}$/i.test(value))
    throw new Error("无效媒体标识。");
  return value;
}

function parseRange(value, length) {
  if (value === null || value === undefined)
    return { start: 0, end: length - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || length <= 0) return null;
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, length - suffix);
    end = length - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), length - 1) : length - 1;
  }
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start > end ||
    start >= length
  )
    return null;
  return { start, end, partial: true };
}

function within(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
}

module.exports = {
  APP_ORIGIN,
  MEDIA_ORIGIN,
  CORE_COMMANDS,
  HOST_COMMANDS,
  createIdentity,
  trustedFrame,
  validateCall,
  fileId,
  parseRange,
  within,
};
