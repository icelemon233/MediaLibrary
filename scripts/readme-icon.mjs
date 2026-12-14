import fs from "node:fs/promises";
import crypto from "node:crypto";

const icon = await fs.readFile("assets/icon.png");
const manifest = JSON.parse(
  await fs.readFile("assets/brand-manifest.json", "utf8"),
);
const expected = manifest.derivatives?.find(
  (entry) => entry.path === "assets/readme-icon.png",
);
const actual = crypto.createHash("sha256").update(icon).digest("hex");
if (actual !== expected?.sha256)
  throw new Error("README icon differs from the Windows identity export.");
await fs.writeFile("assets/readme-icon.png", icon);
