import { chromium, expect } from "@playwright/test";
import sharp from "sharp";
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
  for (let n = 0; n < 200; n++) {
    const state = await rpc("state");
    if (state.job?.status === "failed") throw new Error(state.job.error);
    if (state.job?.status !== "running") {
      await page.waitForTimeout(150);
      return;
    }
    await page.waitForTimeout(250);
  }
  throw new Error("Job timeout");
}
await rpc("plan.create", { mode: "migrate" });
await idle();
let plan = await rpc("plan.get", { id: (await rpc("plans.list"))[0].id });
await rpc("plan.prepare", {
  id: plan.id,
  groups: plan.groups.map((g) => ({
    ...g,
    category: "event",
    name: "测试事件",
    confirmed: true,
  })),
});
await idle();
plan = await rpc("plan.get", { id: plan.id });
await rpc("plan.execute", {
  id: plan.id,
  revision: plan.revision,
  confirmed: true,
});
await idle();
const targets = await rpc("events.targets");
const target = targets.find((t) => t.name === "测试事件");
expect(target).toBeTruthy();
const incoming = path.resolve(
  ".runtime/video-fixture/Source/20261004_120000_DemoCamera_001.jpg",
);
await sharp({
  create: { width: 640, height: 480, channels: 3, background: "#a8dff1" },
})
  .jpeg()
  .toFile(incoming);
await rpc("plan.create", { mode: "import", source: path.dirname(incoming) });
await idle();
plan = await rpc("plan.get", { id: (await rpc("plans.list"))[0].id });
await page.reload();
await page.getByRole("button", { name: "整理", exact: true }).click();
await page.getByRole("button", { name: "整理记录", exact: true }).click();
await page.locator(".plan-history>button").first().click();
await page.getByRole("button", { name: "归档类别" }).click();
await page.getByRole("option", { name: "事件", exact: true }).click();
await page.getByRole("button", { name: "并入已有事件" }).click();
await page.getByRole("option", { name: target.folder, exact: true }).click();
await page.getByRole("checkbox", { name: "确认这个分组" }).check();
await page.getByRole("button", { name: "生成预览", exact: true }).click();
await idle();
const preview = await rpc("plan.get", { id: plan.id });
expect(preview.actions.move).toBe(3);
expect(preview.actions.copy).toBe(1);
expect(preview.actions.skip).toBe(3);
await page.screenshot({
  path: ".runtime/screenshots/event-extension.png",
  scale: "css",
});
await page.getByRole("button", { name: "执行归档", exact: true }).click();
await page
  .getByRole("dialog")
  .getByRole("button", { name: "执行归档", exact: true })
  .click();
await idle();
const final = await rpc("events.targets");
expect(final.find((t) => t.folder === "2026-10-03~10-04_测试事件")?.count).toBe(
  4,
);
await fs.writeFile(
  ".runtime/event-flow-result.json",
  JSON.stringify(
    {
      passed: true,
      actions: preview.actions,
      folder: final.find((t) => t.name === "测试事件")?.folder,
    },
    null,
    2,
  ),
);
console.log(
  "PASS existing event selection, range extension, copies, duplicate skips and library relocation.",
);
await browser.close();
