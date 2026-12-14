import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..");
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const fixture = path.resolve(
  argument("--fixture-dir") || path.join(root, ".runtime/ui-fixture"),
);
const relative = path.relative(path.join(root, ".runtime"), fixture);
if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
  throw new Error(
    "QA fixtures must remain inside this project runtime directory",
  );
const instance =
  argument("--instance") ||
  "MediaLibrary.QA." +
    createHash("sha256").update(fixture).digest("hex").slice(0, 16);
const port = argument("--debug-port") || "9488";
if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
  throw new Error("Invalid QA debug port");
for (const name of ["Library", "Source", "AppData"])
  await fs.mkdir(path.join(fixture, name), { recursive: true });
const payload = argument("--payload") && path.resolve(argument("--payload"));
const executable = payload
  ? path.join(payload, "MediaLibrary.exe")
  : require("electron");
const args = [
  ...(payload ? [] : [root]),
  "--qa",
  "--instance",
  instance,
  "--library",
  path.join(fixture, "Library"),
  "--data-dir",
  path.join(fixture, "AppData"),
  "--source",
  path.join(fixture, "Source"),
  "--qa-debug-port",
  port,
];
if (!payload) args.push("--tools", path.join(root, ".deps/tools"));
if (process.argv.includes("--read-only")) args.push("--read-only");
const environment = { ...process.env };
for (const name of Object.keys(environment))
  if (name.toUpperCase() === "ELECTRON_RUN_AS_NODE") delete environment[name];
const child = spawn(executable, args, {
  cwd: payload || root,
  windowsHide: true,
  stdio: "ignore",
  env: environment,
});
child.once("error", (error) => {
  throw error;
});
for (let attempt = 0; attempt < 150; attempt++) {
  if (child.exitCode !== null)
    throw new Error("QA application exited with code " + child.exitCode);
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/json/list");
    const targets = await response.json();
    if (
      targets.some((target) =>
        target.url.startsWith("https://app.medialibrary.local/"),
      )
    ) {
      console.log(
        JSON.stringify({
          pid: child.pid,
          executable,
          args,
          fixture,
          library: path.join(fixture, "Library"),
          data: path.join(fixture, "AppData"),
          instance,
          port: Number(port),
        }),
      );
      child.unref();
      process.exit(0);
    }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 200));
}
throw new Error(
  "QA application did not expose its isolated debugging interface",
);
