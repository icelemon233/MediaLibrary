import { prepareIcons } from "./cinna-icons.mjs";
import fs from "node:fs";
import { createHash } from "node:crypto";
const inputs = process.argv.slice(2);
if (inputs.length !== 0 && inputs.length !== 2)
  throw new Error("Pass both 05 and 08 exports together");
prepareIcons(...inputs);
const spec = JSON.parse(fs.readFileSync("scripts/icon-set.json", "utf8"));
const files = [
  "assets/icon.ico",
  "assets/icon.png",
  "assets/tray.png",
  "desktop/app-dark.ico",
  "public/icon.png",
  "public/title.png",
  "public/icon-dark.png",
  "public/title-dark.png",
];
const derivatives = files.map((path) => ({
  path,
  sha256: createHash("sha256").update(fs.readFileSync(path)).digest("hex"),
}));
derivatives.push({
  path: "assets/readme-icon.png",
  sha256: spec.files["512.png"],
});
const manifest = {
  product: spec.app,
  origin: "CinnaAssets",
  version: spec.version,
  editions: [spec.edition, spec.dark.edition],
  derivatives,
};
fs.writeFileSync(
  "assets/brand-manifest.json",
  JSON.stringify(manifest, null, 2) + "\n",
);
console.log("Verified paired MediaLibrary icon frames");
