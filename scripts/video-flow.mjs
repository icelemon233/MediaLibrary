import { chromium, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9488");
const page = browser
  .contexts()
  .flatMap((c) => c.pages())
  .find((p) => p.url().startsWith("https://app.medialibrary.local"));
const rpc = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.mediaLibrary.call(command, args),
    { command, args },
  );
async function idle() {
  for (let n = 0; n < 150; n++) {
    const s = await rpc("state");
    if (s.job?.status === "failed") throw new Error(s.job.error);
    if (s.job?.status !== "running") return;
    await page.waitForTimeout(300);
  }
  throw new Error("Video job timed out");
}
await rpc("plan.create", {
  mode: "import",
  source: path.resolve(".runtime/video-fixture/Source"),
});
await idle();
const list = await rpc("plans.list");
const plan = await rpc("plan.get", { id: list[0].id });
await rpc("plan.prepare", {
  id: plan.id,
  groups: plan.groups.map((g) => ({ ...g, confirmed: true })),
});
await idle();
const prepared = await rpc("plan.get", { id: plan.id });
await rpc("plan.execute", {
  id: plan.id,
  revision: prepared.revision,
  confirmed: true,
});
await idle();
await page.reload();
await page.getByTestId("home-open").click();
await expect(page.locator(".media-cover").first()).toBeVisible();
const catalog = await rpc("catalog.query", { kind: "video" });
expect(catalog.total).toBe(3);
const checks = [];
for (const asset of catalog.items) {
  const file = asset.files[0];
  await page.getByRole("button", { name: asset.name, exact: true }).click();
  const video = page.locator("video");
  await expect(video).toBeVisible();
  const play = async () => {
    try {
      await video.evaluate(async (v) => {
        v.muted = true;
        await v.play();
      });
      await page.waitForFunction(
        () => {
          const v = document.querySelector("video");
          return (
            v &&
            v.currentTime > 0.2 &&
            v.videoWidth > 0 &&
            v.getVideoPlaybackQuality().totalVideoFrames > 0
          );
        },
        null,
        { timeout: 10000 },
      );
      return true;
    } catch {
      return false;
    }
  };
  const direct = await play();
  let compatible = false;
  if (!direct) {
    await page
      .getByRole("button", { name: "生成并播放兼容预览", exact: true })
      .click();
    await idle();
    await expect(page.locator("video")).toHaveAttribute("src", /proxy=1/);
    compatible = await play();
  }
  expect(direct || compatible).toBe(true);
  checks.push({
    name: file.name,
    direct,
    compatible,
    width: await video.evaluate((v) => v.videoWidth),
    height: await video.evaluate((v) => v.videoHeight),
  });
  await page.getByRole("button", { name: "关闭查看器" }).click();
}
await fs.writeFile(
  ".runtime/video-flow-result.json",
  JSON.stringify(
    {
      passed: true,
      checks,
      audio: "muted decoding; audible output not tested",
    },
    null,
    2,
  ),
);
console.log(JSON.stringify(checks));
await browser.close();
