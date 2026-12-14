import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { existsSync } from "node:fs";
import { createServer } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const watchRoot = root.replaceAll("\\", "/");
const generatedWatchPaths = [
  ".runtime/**",
  ".packaging/**",
  ".deps/**",
  "native/**/bin/**",
  "native/**/obj/**",
  "native/**/publish/**",
].map((relative) => `${watchRoot}/${relative}`);
if (!existsSync(path.join(root, "node_modules/electron/dist/electron.exe"))) {
  const install = spawnSync(
    process.execPath,
    [path.join(root, "node_modules/electron/install.js")],
    { cwd: root, stdio: "inherit", windowsHide: true },
  );
  if (install.status !== 0) process.exit(install.status || 1);
}
const build = spawnSync(
  "pwsh",
  ["-NoProfile", "-File", path.join(root, "scripts/build-native.ps1")],
  { cwd: root, stdio: "inherit", windowsHide: true },
);
if (build.status !== 0) process.exit(build.status || 1);
const frame = spawnSync(
  process.execPath,
  [path.join(root, "scripts/build-window-frame.mjs")],
  {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env,
      ZIG: process.env.ZIG || process.env.CINNA_ZIG || "zig",
    },
  },
);
if (frame.status !== 0) process.exit(frame.status || 1);
const electronExecutable = require("electron");
const vite = await createServer({
  root,
  server: {
    host: "127.0.0.1",
    port: 5178,
    strictPort: true,
    watch: { ignored: generatedWatchPaths },
  },
});
let address;
try {
  await vite.listen();
  address = vite.httpServer?.address();
  if (!address || typeof address === "string")
    throw new Error("The renderer server did not bind a local port.");
} catch (error) {
  await vite.close();
  throw error;
}
const argumentsList = process.argv.slice(2);
let electron;
try {
  electron = spawn(electronExecutable, [root, ...argumentsList], {
    cwd: root,
    stdio: "inherit",
    windowsHide: false,
    env: {
      ...process.env,
      CINNA_DEV_SERVER_URL: `http://127.0.0.1:${address.port}/`,
    },
  });
} catch (error) {
  await vite.close();
  throw error;
}
electron.once("error", async (error) => {
  console.error(error);
  await vite.close();
  process.exitCode = 1;
});
electron.once("exit", async (code) => {
  await vite.close();
  process.exitCode = code ?? 1;
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    const request = spawn(
      electronExecutable,
      [root, "--request-exit", ...argumentsList],
      { cwd: root, stdio: "ignore", windowsHide: true },
    );
    request.once("exit", () => {});
  });
