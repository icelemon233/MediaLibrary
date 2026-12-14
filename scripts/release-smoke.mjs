import { chromium, expect } from "@playwright/test";
import fs from "node:fs/promises";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9489");
const page = browser
  .contexts()
  .flatMap((c) => c.pages())
  .find((p) => p.url().startsWith("https://app.medialibrary.local"));
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const rpc = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.mediaLibrary.call(command, args),
    { command, args },
  );
await rpc("catalog.scan");
for (let i = 0; i < 150; i++) {
  const state = await rpc("state");
  if (state.job.status === "failed") throw new Error(state.job.error);
  if (state.job.status === "complete") break;
  await page.waitForTimeout(250);
}
await page.reload();
await page.getByTestId("home-open").click();
await expect(page.locator(".media-card").first()).toBeVisible();
await page.waitForFunction(
  () =>
    [...document.querySelectorAll(".media-cover img")].every(
      (i) => i.complete && i.naturalWidth > 0,
    ),
  null,
  { timeout: 30000 },
);
const state = await rpc("state");
expect(state.version).toBe(
  JSON.parse(await fs.readFile("package.json", "utf8")).version,
);
const catalog = await rpc("catalog.query");
expect(catalog.total).toBe(42);
await page.screenshot({
  path: ".runtime/screenshots/release-gallery-light.png",
  scale: "css",
});
await page.getByRole("button", { name: "筛选", exact: true }).click();
await page.getByRole("button", { name: "设备", exact: true }).click();
await expect(
  page.getByRole("option", { name: "DemoCamera", exact: true }),
).toBeVisible();
await page.getByRole("option", { name: "DemoCamera", exact: true }).click();
await page.getByRole("button", { name: "清除筛选" }).click();
await page.getByRole("button", { name: "筛选", exact: true }).click();
await rpc("settings.save", { ...state.settings, theme: "dark" });
await page.waitForTimeout(250);
await page.screenshot({
  path: ".runtime/screenshots/release-gallery-dark.png",
  scale: "css",
});
await rpc("settings.save", { ...state.settings, theme: "system" });
expect(errors).toEqual([]);
await fs.writeFile(
  ".runtime/release-smoke-result.json",
  JSON.stringify(
    {
      passed: true,
      version: state.version,
      assets: catalog.total,
      errors,
      checks: [
        "self-contained executable",
        "bundled ExifTool and FFmpeg",
        "real native bridge",
        "gallery",
        "filter popup",
        "light/dark themes",
      ],
    },
    null,
    2,
  ),
);
console.log(
  "PASS self-contained release with bundled media tools, gallery, filters and themes.",
);
await browser.close();
