const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");

const exists = async (filename) => {
  try {
    await fs.access(filename);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function migrateLegacyProfile(dataRoot, browserRoot) {
  const destination = path.join(browserRoot, "Local Storage/leveldb");
  const marker = path.join(browserRoot, "legacy-webview-migration.json");
  if (await exists(destination)) return { status: "existing-electron-storage" };
  if (await exists(marker)) return { status: "previous-migration" };
  const candidates = [
    "WebView2/EBWebView/Default/Local Storage/leveldb",
    "WebView2/Default/Local Storage/leveldb",
  ];
  let source;
  let sourceRelative;
  for (const relative of candidates) {
    const candidate = path.join(dataRoot, relative);
    if (await exists(candidate)) {
      source = candidate;
      sourceRelative = relative;
      break;
    }
  }
  if (!source) return { status: "no-legacy-storage" };
  let cursor = source;
  while (cursor !== path.resolve(dataRoot)) {
    if ((await fs.lstat(cursor)).isSymbolicLink())
      throw new Error("旧界面偏好目录包含链接，原偏好已保留。");
    cursor = path.dirname(cursor);
  }
  const entries = await fs.readdir(source, { withFileTypes: true });
  const files = entries.filter((entry) =>
    /^(CURRENT|MANIFEST-\d+|OPTIONS-\d+|\d+\.(ldb|log|sst))$/.test(entry.name),
  );
  if (!files.length) return { status: "empty-legacy-storage" };
  if (!files.some((entry) => entry.name === "CURRENT"))
    throw new Error("旧界面偏好索引不完整，原偏好已保留。");
  const stage = path.join(
    browserRoot,
    "Local Storage",
    "leveldb.migration-" + randomUUID(),
  );
  await fs.mkdir(stage, { recursive: true });
  const copied = [];
  for (const entry of files) {
    if (!entry.isFile() || entry.isSymbolicLink())
      throw new Error("旧界面偏好文件不合法，原偏好已保留。");
    const bytes = await fs.readFile(path.join(source, entry.name));
    const target = path.join(stage, entry.name);
    await fs.writeFile(target, bytes, { flag: "wx" });
    const sha256 = digest(bytes);
    if (digest(await fs.readFile(target)) !== sha256)
      throw new Error("旧界面偏好复制校验失败。");
    copied.push({ name: entry.name, bytes: bytes.length, sha256 });
  }
  for (const entry of copied)
    if (
      digest(await fs.readFile(path.join(source, entry.name))) !== entry.sha256
    )
      throw new Error("旧界面偏好仍在变化，请关闭旧界面后重试。");
  await fs.rename(stage, destination);
  const record = {
    migrationVersion: 1,
    status: "copied",
    sourceRelative,
    completedAt: new Date().toISOString(),
    files: copied,
  };
  await fs.writeFile(marker, JSON.stringify(record, null, 2), { flag: "wx" });
  return record;
}

module.exports = { migrateLegacyProfile };
