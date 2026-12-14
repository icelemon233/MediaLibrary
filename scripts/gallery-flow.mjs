import { chromium, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9488", {
  noDefaults: true,
});
try {
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((candidate) =>
      candidate.url().startsWith("https://app.medialibrary.local/"),
    );
  if (!page) throw new Error("Missing synthetic gallery application");
  const navigation = page.locator(".sidebar nav");
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const rpc = (command, args = {}) =>
    page.evaluate(
      ({ command, args }) => window.mediaLibrary.call(command, args),
      { command, args },
    );
  const root = path.resolve(".runtime/ui-gallery-fixture");
  const source = path.join(root, "Source");
  const state = await rpc("state");
  expect(state.readOnly).toBe(false);
  expect(path.resolve(state.settings.library).toLowerCase()).toBe(
    path.join(root, "Library").toLowerCase(),
  );
  expect(state.version).toBe(
    JSON.parse(await fs.readFile("package.json", "utf8")).version,
  );
  expect((await rpc("catalog.query")).total).toBe(0);
  expect((await fs.readdir(source)).length).toBe(451);

  async function idle() {
    for (let attempt = 0; attempt < 600; attempt++) {
      const current = await rpc("state");
      if (current.job?.status === "failed") throw new Error(current.job.error);
      if (current.job?.status !== "running") return;
      await page.waitForTimeout(400);
    }
    throw new Error("Synthetic gallery job timed out");
  }

  async function prepare() {
    await rpc("plan.create", { mode: "import", source });
    await idle();
    const summary = (await rpc("plans.list"))[0];
    const plan = await rpc("plan.get", { id: summary.id });
    await rpc("plan.prepare", {
      id: plan.id,
      groups: plan.groups.map((group) => ({
        ...group,
        confirmed: !!group.start && group.start !== "0001-01-01",
      })),
    });
    await idle();
    await page.getByRole("button", { name: "整理记录", exact: true }).click();
    const planButton = page.locator(
      `.plan-history button[data-plan-id="${plan.id}"]`,
    );
    await expect(planButton).toContainText("预览已生成");
    await planButton.click();
    await expect(
      page.getByRole("dialog", { name: "整理记录" }),
    ).not.toBeVisible();
    await expect(page.locator(".plan-workspace")).toHaveAttribute(
      "data-plan-id",
      plan.id,
    );
    return rpc("plan.get", { id: plan.id });
  }

  await page.getByTestId("nav-organize").click();
  const preview = await prepare();
  expect(preview.actions).toEqual({ copy: 450, skip: 1 });
  await page.getByRole("button", { name: "执行归档", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "确认归档" });
  await expect(dialog).toContainText("文件会复制并校验，来源文件保留。");
  await dialog.getByRole("button", { name: "执行归档", exact: true }).click();
  await idle();
  const first = await rpc("catalog.query", { limit: 300 });
  const second = await rpc("catalog.query", { offset: 300, limit: 300 });
  const assets = [...first.items, ...second.items];
  expect(first.total).toBe(450);
  expect(assets).toHaveLength(450);
  const viewport = page.locator(".gallery-scroll");
  const grid = page.locator(".virtual-grid");
  const card = (name) =>
    page.locator(".media-card").filter({
      has: page.getByRole("button", { name, exact: true }),
    });

  async function loadAll() {
    for (let attempt = 0; attempt < 8; attempt++) {
      await viewport.hover();
      await page.mouse.wheel(0, 100000);
      await page.waitForTimeout(400);
      await expect(page.locator(".load-more")).toHaveCount(0);
      if (await card(assets.at(-1).name).isVisible()) return;
    }
    throw new Error("Gallery did not retain and render all three loaded pages");
  }

  async function readingPosition() {
    return viewport.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const first = [...element.querySelectorAll(".media-card")].find(
        (candidate) => {
          const rect = candidate.getBoundingClientRect();
          return rect.bottom > bounds.top && rect.top < bounds.bottom;
        },
      );
      const image = first?.querySelector(".media-cover");
      return {
        scrollTop: element.scrollTop,
        clientWidth: element.clientWidth,
        gridHeight: element
          .querySelector(".virtual-grid")
          ?.getBoundingClientRect().height,
        anchor: image?.getAttribute("aria-label"),
        anchorOffset: first?.getBoundingClientRect().top - bounds.top,
      };
    });
  }

  async function observe(label, before) {
    const samples = [];
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      const sample = await readingPosition();
      expect(Math.abs(sample.scrollTop - before.scrollTop)).toBeLessThan(1);
      expect(sample.clientWidth).toBe(before.clientWidth);
      expect(Math.abs(sample.gridHeight - before.gridHeight)).toBeLessThan(1);
      samples.push(sample);
      await page.waitForTimeout(100);
    }
    return { label, before, samples };
  }

  await navigation.getByRole("button", { name: "图库", exact: true }).click();
  await expect(grid).toBeVisible();
  const opener = card(assets[146].name).locator(".media-cover");
  await viewport.focus();
  for (let step = 0; step < 120 && !(await opener.count()); step++) {
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(130);
  }
  await opener.click();
  const position = page.locator(".viewer-top small");
  await expect(position).toHaveText("147 / 450");
  for (let current = 148; current <= 156; current++) {
    await page.keyboard.press("ArrowRight");
    await expect(position).toHaveText(current + " / 450");
  }
  await page.keyboard.press("Escape");
  const returned = card(assets[155].name).locator(".media-cover");
  await expect(returned).toBeFocused();
  await expect(returned).toBeInViewport({ ratio: 0.99 });
  await loadAll();
  const selected = assets.at(-1);
  await card(selected.name)
    .getByRole("button", { name: "选择 " + selected.name, exact: true })
    .click();
  const target = assets.at(-2);
  const favoriteButton = card(target.name).getByRole("button", {
    name: "收藏",
    exact: true,
  });
  await favoriteButton.scrollIntoViewIfNeeded();
  // Fractional display scaling can round a fully visible edge down by a subpixel.
  await expect(favoriteButton).toBeInViewport({ ratio: 0.999 });
  await page.waitForTimeout(250);
  const beforeFavorite = await readingPosition();
  expect(beforeFavorite.scrollTop).toBeGreaterThan(1000);
  await favoriteButton.click();
  await expect(
    card(target.name).getByRole("button", { name: "取消收藏", exact: true }),
  ).toBeVisible();
  await expect(card(selected.name)).toHaveClass(/selected/);
  const favoriteTrace = await observe("three-page-favorite", beforeFavorite);

  for (const asset of assets)
    await rpc("asset.edit", { id: asset.id, favorite: true });
  await navigation.getByRole("button", { name: "收藏", exact: true }).click();
  await expect(page.locator(".gallery-status")).toContainText("450 组");
  await loadAll();
  await card(selected.name)
    .getByRole("button", { name: "选择 " + selected.name, exact: true })
    .click();
  const removalName = (await readingPosition()).anchor;
  const removalButton = card(removalName).getByRole("button", {
    name: "取消收藏",
    exact: true,
  });
  await removalButton.scrollIntoViewIfNeeded();
  await expect(removalButton).toBeInViewport({ ratio: 0.999 });
  await page.waitForTimeout(250);
  const beforeRemoval = await readingPosition();
  expect(beforeRemoval.anchor).toBe(removalName);
  await removalButton.click();
  await expect(page.locator(".gallery-status")).toContainText("449 组");
  await expect(card(beforeRemoval.anchor)).toHaveCount(0);
  await expect(card(selected.name)).toHaveClass(/selected/);
  const removalTrace = await observe("removed-visible-anchor", beforeRemoval);

  await card(selected.name)
    .getByRole("button", { name: "取消收藏", exact: true })
    .click();
  await expect(page.locator(".gallery-status")).toContainText("448 组");
  await expect(page.locator(".selection-bar")).toHaveCount(0);
  const remaining = (await readingPosition()).anchor;
  await card(remaining)
    .getByRole("button", { name: "选择 " + remaining, exact: true })
    .click();
  await expect(page.locator(".selection-bar")).toContainText("已选 1 组");

  await page.getByRole("textbox", { name: "搜索图库" }).fill(assets[0].name);
  await expect(page.locator(".gallery-status")).toHaveText("1 组");
  await expect(page.locator(".selection-bar")).toHaveCount(0);
  expect((await readingPosition()).scrollTop).toBe(0);

  await navigation.getByRole("button", { name: "整理", exact: true }).click();
  const duplicate = await prepare();
  expect(duplicate.actions).toEqual({ skip: 451 });
  await page.getByRole("button", { name: "执行归档", exact: true }).click();
  await expect(dialog).not.toContainText("文件会复制并校验，来源文件保留。");
  await expect(dialog).toContainText("跳过重复");
  await dialog.getByRole("button", { name: "返回预览", exact: true }).click();
  expect((await fs.readdir(source)).length).toBe(451);
  await expect(page.locator(".error-notice")).toHaveCount(0);
  expect(errors).toEqual([]);
  const result = {
    passed: true,
    assets: assets.length,
    favoriteTrace,
    removalTrace,
    queryReset: true,
    removedSelectionCleared: true,
    copyDescription: { positiveCopy: true, zeroCopyOmitted: true },
    errors,
  };
  await fs.writeFile(
    ".runtime/gallery-flow-result.json",
    JSON.stringify(result, null, 2),
  );
  console.log(
    "PASS three-page gallery refresh, selection, anchor removal and query reset",
  );
} finally {
  await browser.close();
}
