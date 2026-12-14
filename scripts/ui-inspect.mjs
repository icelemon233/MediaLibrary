import { chromium } from "@playwright/test";
import fs from "node:fs/promises";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9488");
const pages = browser.contexts().flatMap((c) => c.pages());
const page = pages.find((p) =>
  p.url().startsWith("https://app.medialibrary.local"),
);
if (!page) throw new Error("Missing application page");
page.on("pageerror", (e) => console.log("PAGE ERROR", e.message));
page.on("console", (m) => {
  if (m.type() === "error") console.log("CONSOLE", m.text());
});
await page.reload();
await page.waitForTimeout(1200);
console.log(
  JSON.stringify({
    url: page.url(),
    text: (await page.locator("body").innerText()).slice(0, 6000),
    size: await page.evaluate(() => ({
      w: innerWidth,
      h: innerHeight,
      hidden: document.hidden,
    })),
  }),
);
await fs.mkdir(".runtime/screenshots", { recursive: true });
await page.screenshot({ path: ".runtime/screenshots/first-window.png" });
await browser.close();
