import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

async function center(target: Locator) {
  return target.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const hit = document.elementFromPoint(x, y);
    const button = hit?.closest("button");
    return { x, y, matches: el.contains(hit), label: button?.ariaLabel || button?.textContent };
  });
}

async function tap(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  const point = await center(target);
  // Exercise the physical location, even if another action intercepted it.
  expect.soft(point.matches, JSON.stringify(point)).toBe(true);
  await page.touchscreen.tap(point.x, point.y);
}

for (const [locale, width, motion] of [
  ["en-US", 375, "reduce"],
  ["zh-CN", 375, "no-preference"],
  ["en-US", 820, "no-preference"],
] as const) {
  test.describe(locale + " " + width, () => {
    test.use({ locale, hasTouch: true, viewport: { width, height: width === 375 ? 750 : 580 }, reducedMotion: motion });

    test("task controls take priority over a live swipe undo", async ({ page, request }) => {
      const en = locale === "en-US";
      const ids: string[] = [];
      const papers = new Set<string>();
      const active = page.locator("[data-active-slide=true][data-paper-id]");
      const pending = page.getByRole("button", { name: en ? "Inbox" : "待看", exact: true });
      const undo = page.locator(".toast-region button", { hasText: en ? "Undo" : "撤销" });
      const trigger = page.locator("[data-tasks-watch-btn]");
      const panel = page.locator("[data-tasks-watch-popover]");
      const close = panel.getByRole("button", { name: en ? "Close tasks" : "关闭清单浮层" });
      const changes: string[] = [];
      page.on("request", (req) => {
        if (req.method() === "POST" && req.url().endsWith("/triage")) changes.push(req.postDataJSON().action);
      });
      async function capture(name: string) {
        if (process.env.CAPTURE_FIX_SHOTS) await page.screenshot({
          path: join(process.env.CAPTURE_FIX_SHOTS, [locale, width, name].join("-") + ".png"),
        });
      }
      async function save(id: string) {
        await expect(active).toHaveAttribute("data-paper-id", id);
        const saved = page.waitForResponse((r) => r.url().endsWith("/api/radar/" + id + "/triage"));
        await active.getByRole("button", { name: en ? "Save" : "先收藏", exact: true }).tap();
        await page.getByRole("button", { name: en ? "★★ Important" : "★★ 重点参考", exact: true }).tap();
        papers.add((await (await saved).json()).paper.id);
      }
      try {
        for (const title of ["Observation of Gravitational Waves", "An Image is Worth 16x16 Words"]) {
          const result = await request.post("/api/radar", { data: {
            title, authors: [], uniqueKey: "title:" + crypto.randomUUID(),
            externalUrl: "https://example.org/" + crypto.randomUUID(), aiScore: 95 + ids.length,
          } });
          expect(result.status()).toBe(201);
          ids.push((await result.json()).id);
        }
        await page.goto("/triage");
        await expect(page.locator("[data-feed-counter=true]")).toHaveText("1 / 2");
        await save(ids[1]);
        if (width === 820) {
          await page.locator("button.agent-toggle").tap();
          await expect(page.locator("[data-steward-panel]")).toBeVisible();
          await expect(undo).toBeHidden();
          await page.setViewportSize({ width: 1440, height: 900 });
          await expect(page.locator(".scrim")).toBeHidden();
          await expect(undo).toBeVisible();
          expect(await center(undo)).toMatchObject({ matches: true });
          await page.keyboard.press("Escape");
          await expect(page.locator(".inspector")).toBeHidden();
          await page.setViewportSize({ width: 820, height: 580 });
        }
        await tap(page, undo);
        await expect(active).toHaveAttribute("data-paper-id", ids[1]);
        await page.getByRole("button", { name: en ? "Next paper" : "下一篇" }).tap();
        await save(ids[0]);
        await save(ids[1]);
        const done = page.locator("[data-completion-slide=true][data-active-slide=true]");
        await expect(done).toBeVisible();
        await expect(pending).toContainText("0");
        await expect(undo).toBeVisible();
        const before = [...changes];
        await capture("complete");
        await tap(page, trigger);
        await expect(panel.locator("[data-task-add-form]")).toBeVisible();
        await capture("tasks");
        for (const tab of await panel.locator("[data-tasks-tab]").all())
          expect.soft(await center(tab)).toMatchObject({ matches: true });
        await undo.focus();
        await expect.soft(undo).not.toBeFocused({ timeout: 300 });
        await tap(page, close);
        await expect(panel).toBeHidden();
        await capture("closed");
        await expect(pending).toHaveAttribute("aria-pressed", "true");
        await expect(pending).toContainText("0");
        expect(changes).toEqual(before);
        await expect(done).toBeVisible();
        await expect(undo).toBeVisible();
        expect(await center(undo)).toMatchObject({ matches: true });
        await trigger.press("Enter");
        const watch = panel.locator('[data-tasks-tab="watch"]');
        await expect(panel.locator('[data-tasks-tab="tasks"]')).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(watch).toBeFocused();
        await tap(page, watch);
        await expect(watch).toHaveAttribute("aria-pressed", "true");
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();
        await tap(page, undo);
        await expect(pending).toContainText("1");
        await expect(active).toHaveAttribute("data-paper-id", ids[1]);
      } finally {
        for (const id of papers) await request.delete("/api/papers/" + id);
        for (const id of ids) await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
      }
    });
  });
}
