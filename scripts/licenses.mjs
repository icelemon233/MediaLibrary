import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const root = path.resolve(import.meta.dirname, "..");
const output = path.join(root, ".packaging/licenses");
await fs.mkdir(output, { recursive: true });
const files = [];
async function copy(source, destination) {
  const target = path.join(output, destination);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
  files.push({
    path: destination.replaceAll("\\", "/"),
    sha256: createHash("sha256")
      .update(await fs.readFile(source))
      .digest("hex"),
  });
}
for (const name of [
  "react",
  "react-dom",
  "lucide-react",
  "@cinna-design/react",
]) {
  const filename = name.replace("@", "").replaceAll("/", "-") + ".txt";
  await copy(path.join(root, "node_modules", name, "LICENSE"), filename);
}
await copy(
  path.join(root, ".deps/tools/exiftool/exiftool_files/LICENSE"),
  "ExifTool-GPL-3.0.txt",
);
for (const item of await fs.readdir(path.join(root, ".deps/licenses"), {
  withFileTypes: true,
}))
  if (item.isFile())
    await copy(path.join(root, ".deps/licenses", item.name), item.name);
const assets = JSON.parse(
  await fs.readFile(
    path.join(root, "native/MediaLibrary.Native/obj/project.assets.json"),
    "utf8",
  ),
);
const packageFolders = Object.keys(assets.packageFolders);
const runtime = Object.values(assets.project.frameworks)
  .flatMap((framework) => framework.downloadDependencies || [])
  .find(
    (entry) =>
      entry.name.toLowerCase() === "microsoft.netcore.app.runtime.win-x64",
  );
if (!runtime) throw new Error("The worker runtime package was not restored");
const version = runtime.version.match(/\d+\.\d+\.\d+/)?.[0];
const runtimePath = path.join(
  packageFolders[0],
  runtime.name.toLowerCase(),
  version,
);
await copy(path.join(runtimePath, "LICENSE.TXT"), "dotnet/LICENSE.txt");
await copy(
  path.join(runtimePath, "THIRD-PARTY-NOTICES.TXT"),
  "dotnet/THIRD-PARTY-NOTICES.txt",
);
for (const [identity, library] of Object.entries(assets.libraries)) {
  if (library.type !== "package") continue;
  const directory = path.join(packageFolders[0], library.path);
  for (const item of await fs.readdir(directory, { withFileTypes: true })) {
    if (
      item.isFile() &&
      (/^(license|licence|copying|notice|third.*notice)/i.test(item.name) ||
        item.name.endsWith(".nuspec"))
    )
      await copy(
        path.join(directory, item.name),
        "nuget/" + identity.replaceAll("/", "-") + "/" + item.name,
      );
  }
}
await fs.writeFile(
  path.join(output, "manifest.json"),
  JSON.stringify({ runtime: runtime.name, version, files }, null, 2) + "\n",
);
console.log("Collected application, runtime and media-tool licenses");
