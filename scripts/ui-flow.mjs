import { chromium, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9488", {
  noDefaults: true,
});
const page = browser
  .contexts()
  .flatMap((c) => c.pages())
  .find((p) => p.url().startsWith("https://app.medialibrary.local"));
if (!page) throw new Error("Missing application page");
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const rpc = (command, args = {}) =>
  page.evaluate(
    ({ command, args }) => window.mediaLibrary.call(command, args),
    { command, args },
  );
async function idle() {
  for (let n = 0; n < 150; n++) {
    const s = await rpc("state");
    if (s.job?.status === "failed") throw new Error(s.job.error);
    if (s.job?.status !== "running") {
      await page.waitForTimeout(300);
      return s;
    }
    await page.waitForTimeout(400);
  }
  throw new Error("Job timeout");
}
const source = path.resolve(".runtime/ui-fixture/Source");
const expectedLibrary = path.resolve(".runtime/ui-fixture/Library");
const initialState = await rpc("state");
expect(initialState.readOnly).toBe(false);
expect(path.resolve(initialState.settings.library).toLowerCase()).toBe(
  expectedLibrary.toLowerCase(),
);
const packageInfo = JSON.parse(await fs.readFile("package.json", "utf8"));
expect(initialState.version).toBe(packageInfo.version);
await page.reload();
await page.getByRole("button", { name: "整理", exact: true }).click();
await rpc("plan.create", { mode: "import", source });
await idle();
const plan = (await rpc("plans.list"))[0];
const detail = await rpc("plan.get", { id: plan.id });
const groups = detail.groups.map((g) => ({
  ...g,
  confirmed: !!g.start && g.start !== "0001-01-01",
}));
await rpc("plan.prepare", { id: plan.id, groups });
await idle();
const preview = await rpc("plan.get", { id: plan.id });
expect(groups.filter((g) => !g.confirmed)).toHaveLength(1);
expect(preview.actions).toEqual({ copy: 42, skip: 1 });
console.log("PREVIEW", JSON.stringify(preview.actions));
await page.getByRole("button", { name: "执行归档", exact: true }).click();
await expect(page.getByRole("dialog")).toBeVisible();
await fs.mkdir(".runtime/screenshots", { recursive: true });
await page.screenshot({ path: ".runtime/screenshots/import-preview.png" });
await page
  .getByRole("dialog")
  .getByRole("button", { name: "执行归档", exact: true })
  .click();
await idle();
await page.getByRole("button", { name: "图库", exact: true }).click();
await expect(page.locator(".media-card").first()).toBeVisible();
await page.waitForFunction(
  () =>
    [...document.querySelectorAll(".media-cover img")]
      .slice(0, 8)
      .every((i) => i.complete && i.naturalWidth > 0),
  { timeout: 30000 },
);
await page.screenshot({ path: ".runtime/screenshots/gallery-light.png" });
const catalog = await rpc("catalog.query", { collection: "library" });
console.log("CATALOG", catalog.total);
expect(catalog.total).toBe(42);
const id = catalog.items[0].id;
await rpc("asset.edit", { id, favorite: true, tags: ["测试标签"] });
await rpc("albums.save", { id: "", name: "测试相册", assetIds: [id] });
const favorites = await rpc("catalog.query", { favorites: true });
expect(favorites.total).toBe(1);
await page.locator(".media-cover").first().click();
await expect(page.getByRole("dialog", { name: "照片查看器" })).toBeVisible();
await page.screenshot({ path: ".runtime/screenshots/viewer.png" });
await page.getByRole("button", { name: "关闭查看器" }).click();
const state = await rpc("state");
await rpc("settings.save", { ...state.settings, theme: "dark" });
await page.waitForTimeout(300);
await page.screenshot({ path: ".runtime/screenshots/gallery-dark.png" });
await rpc("settings.save", { ...state.settings, theme: "system" });
expect((await fs.readdir(source)).length).toBe(43);
await page.getByRole("button", { name: "整理", exact: true }).click();
await expect(page.locator(".plan-items tbody tr").first()).toBeVisible();
await page.evaluate(() => {
  window.__planTransitionErrors = [];
  window.__recordPlanTransitionError = window.mediaLibrary.subscribe(
    (message) => {
      if (message.type === "error")
        window.__planTransitionErrors.push(message.data);
    },
  );
});
let planTransition;
try {
  // Reuse the synthetic Source fixture to create a different plan and group IDs.
  const previousPlans = await rpc("plans.list");
  const previousIds = new Set(previousPlans.map((candidate) => candidate.id));
  await rpc("plan.create", { mode: "import", source });
  await idle();
  const summaries = await rpc("plans.list");
  const nextPlan = summaries.find(
    (candidate) => !previousIds.has(candidate.id),
  );
  expect(nextPlan).toBeDefined();
  const nextDetail = await rpc("plan.get", { id: nextPlan.id });
  expect(nextDetail.groups[0].id).not.toBe(detail.groups[0].id);
  const history = page.locator(".plan-history > button");
  for (const nextId of [nextPlan.id, plan.id, nextPlan.id]) {
    const index = summaries.findIndex((candidate) => candidate.id === nextId);
    await page.getByRole("button", { name: "整理记录", exact: true }).click();
    await expect(history).toHaveCount(summaries.length);
    await history.nth(index).click();
    await expect(page.locator(".plan-workspace")).toHaveAttribute(
      "data-plan-id",
      nextId,
    );
  }
  await expect(page.locator(".plan-items tbody tr")).toHaveCount(
    nextDetail.groups[0].fileIds.length,
  );
  await expect(page.locator(".error-notice")).toHaveCount(0);
  const removedGroupId = nextDetail.groups[0].id;
  await rpc("plan.split", {
    id: nextPlan.id,
    fileIds: nextDetail.groups[0].fileIds,
  });
  const regrouped = await rpc("plan.get", { id: nextPlan.id });
  expect(regrouped.groups.some((group) => group.id === removedGroupId)).toBe(
    false,
  );
  // A global refresh must load the new group snapshot before querying its rows.
  await rpc("catalog.scan");
  await idle();
  await expect(page.locator(".plan-items tbody tr")).toHaveCount(
    regrouped.groups[0].fileIds.length,
  );
  await expect(page.locator(".error-notice")).toHaveCount(0);
  await page.waitForTimeout(300);
  const bridgeErrors = await page.evaluate(() => window.__planTransitionErrors);
  expect(bridgeErrors).toEqual([]);
  planTransition = {
    originalPlanId: plan.id,
    originalGroupId: detail.groups[0].id,
    nextPlanId: nextPlan.id,
    nextGroupId: nextDetail.groups[0].id,
    removedGroupId,
    refreshedGroupId: regrouped.groups[0].id,
    expectedRows: regrouped.groups[0].fileIds.length,
    bridgeErrors,
  };
  console.log("PLAN TRANSITION", JSON.stringify(planTransition));
} finally {
  await page.evaluate(() => {
    window.__recordPlanTransitionError();
    delete window.__recordPlanTransitionError;
    delete window.__planTransitionErrors;
  });
}
expect(errors).toEqual([]);
await fs.writeFile(
  ".runtime/ui-flow-result.json",
  JSON.stringify(
    {
      passed: true,
      assets: catalog.total,
      actions: preview.actions,
      planTransition,
      errors,
    },
    null,
    2,
  ),
);
console.log(
  "PASS: preview, copy, thumbnails, favorite, album, viewer, themes, source preservation.",
);
await browser.close();
