import { join } from "node:path";
import { expect, test } from "@playwright/test";

for (const locale of ["en-US", "zh-CN"]) {
  test.describe(locale, () => {
    test.use({ locale, hasTouch: true });
    test("assistant header actions fit without scrolling when discussing a long title", async ({ page, request }) => {
      const en = locale === "en-US";
      const title = en
        ? "A long-term study of measurement uncertainty across multiple observational datasets and experimental settings"
        : "多种观测资料与实验环境下测量不确定性的长期比较研究及其在跨学科文献检索与分析中的应用";
      const added = await request.post("/api/radar", { data: {
        title, uniqueKey: "title:" + crypto.randomUUID(), authors: [], aiScore: 99,
        externalUrl: "https://example.org/" + crypto.randomUUID(),
      } });
      expect(added.status()).toBe(201);
      const { id } = await added.json();
      try {
        await page.addInitScript(() => localStorage.setItem("folio-theme", "system"));
        const card = page.locator("[data-active-slide=true][data-paper-id]");
        const panel = page.locator("[data-steward-panel]");
        const header = panel.locator(":scope > header");
        const close = header.getByRole("button", { name: en ? "Close assistant" : "关闭助手" });
        const help = header.getByRole("button", { name: en ? "Capabilities" : "能做什么" });
        for (const width of [375, 390, 820, 1440]) {
          await page.setViewportSize({ width, height: width === 820 ? 580 : 750 });
          const colorScheme = width === 390 || width === 820 ? "dark" : "light";
          await page.emulateMedia({ colorScheme });
          await page.goto("/triage");
          await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
          await expect(card).toHaveAttribute("data-paper-id", id);
          const more = card.locator("[data-compact-more-actions]");
          if (await more.isVisible()) await more.tap();
          await card.getByRole("button", { name: en ? "Ask paper" : "问这篇", exact: true }).tap();
          await expect(panel.locator("[data-focused-paper-id]")).toContainText(title);
          await expect(close).toBeVisible();
          await expect(help).toBeEnabled();
          if (width === 1440) {
            const resizer = page.locator(".inspector .resizer");
            for (let step = 0; step < 7; step++) await resizer.press("ArrowLeft");
            await expect(resizer).toHaveAttribute("aria-valuenow", "450");
          }
          expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
          expect(await header.locator("strong").evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(40);
          if (process.env.CAPTURE_FIX_SHOTS) await page.screenshot({
            path: join(process.env.CAPTURE_FIX_SHOTS, locale + "-" + width + ".png"), animations: "disabled",
          });
          const controls = await header.evaluate((bar) => {
            const bounds = bar.getBoundingClientRect();
            return [...bar.querySelectorAll("button")].map((button) => {
              const rect = button.getBoundingClientRect();
              const x = rect.left + rect.width / 2;
              const y = rect.top + rect.height / 2;
              const fits = rect.left >= Math.max(0, bounds.left) && rect.right <= Math.min(innerWidth, bounds.right);
              return { label: button.ariaLabel, x, y, fits, hit: button.contains(document.elementFromPoint(x, y)) };
            });
          });
          expect(controls).toHaveLength(5);
          expect(controls.filter(({ fits, hit }) => !fits || !hit), String(width)).toEqual([]);
          for (const action of ["artifacts", "memory"]) {
            const button = header.locator("[data-steward-" + action + "-btn]");
            await button.tap();
            await expect(button).toHaveAttribute("aria-expanded", "true");
          }
          await help.tap();
          await expect(panel.locator("[data-focused-paper-id]")).toBeVisible();
          const last = controls[controls.length - 1];
          await page.touchscreen.tap(last.x, last.y);
          await expect(panel).toBeHidden();
          await expect(card).toHaveAttribute("data-paper-id", id);
        }
      } finally {
        await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
      }
    });
  });
}
