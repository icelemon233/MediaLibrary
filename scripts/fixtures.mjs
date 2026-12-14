import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { createHash } from "node:crypto";
const gallery = process.argv.includes("--gallery");
const defaultRoot = path.resolve(
  import.meta.dirname,
  gallery ? "../.runtime/ui-gallery-fixture" : "../.runtime/ui-fixture",
);
const outputIndex = process.argv.indexOf("--output-dir");
const root =
  outputIndex >= 0 ? path.resolve(process.argv[outputIndex + 1]) : defaultRoot;
const runtimeRoot = path.resolve(import.meta.dirname, "../.runtime");
const relative = path.relative(runtimeRoot, root);
if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
  throw new Error(
    "Fixture output must remain in this project's runtime directory",
  );
if (outputIndex >= 0) {
  const existing = await fs
    .readdir(path.join(root, "Source"))
    .catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
  if (existing.length) throw new Error("Choose a new fixture output directory");
}
const count = gallery ? 450 : 42;
for (const folder of ["Source", "Library", "AppData"])
  await fs.mkdir(path.join(root, folder), { recursive: true });
const unique = new Set();
for (let i = 0; i < count; i++) {
  const hue = (i * 31) % 360,
    w = i % 5 === 0 ? 800 : 1200,
    h = i % 5 === 0 ? 1100 : 800;
  // Keep the sun within the portrait crop when the palette cycles after 360 photos.
  const sunX = gallery ? 400 + (i % 51) * 8 : 150 + i * 17;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="hsl(${hue},38%,70%)"/><stop offset="1" stop-color="hsl(${(hue + 32) % 360},62%,94%)"/></linearGradient></defs><rect width="1200" height="800" fill="url(#sky)"/><circle cx="${sunX}" cy="${150 + (i % 4) * 30}" r="60" fill="#fff8d4"/><path d="M0 560 L310 ${280 + (i % 3) * 70} L620 570 L900 ${200 + (i % 6) * 32} L1200 540 L1200 800 L0 800Z" fill="hsl(${(hue + 45) % 360},24%,44%)"/><path d="M0 690 Q260 510 560 660 T1200 620 L1200 800 L0 800Z" fill="hsl(${(hue + 60) % 360},30%,27%)"/><path d="M0 730 Q400 650 750 740 T1200 720 L1200 800 L0 800Z" fill="#a8dff155"/></svg>`;
  const date = new Date(Date.UTC(2026, 9, 1 + Math.floor(i / 21)))
    .toISOString()
    .slice(0, 10)
    .replaceAll("-", "");
  const name = `${date}_${String(9 + Math.floor((i % 21) / 6)).padStart(2, "0")}${String((i % 6) * 10).padStart(2, "0")}00_DemoCamera_001.jpg`;
  const bytes = await sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (unique.has(digest))
    throw new Error("Unexpected duplicate fixture " + name);
  unique.add(digest);
  await fs.writeFile(path.join(root, "Source", name), bytes);
}
await fs.copyFile(
  path.join(root, "Source", "20261001_090000_DemoCamera_001.jpg"),
  // The multi-page import needs a dated duplicate. The smaller fixture
  // also checks that an undated duplicate is skipped without confirming a date.
  path.join(
    root,
    "Source",
    gallery ? "20261001_090000_DemoCamera_002.jpg" : "duplicate.jpg",
  ),
);
console.log(root);
