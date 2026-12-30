import { expect, test } from "@playwright/test";
import { join } from "node:path";

for (const locale of ["zh-CN", "en-US"]) {
  test.describe(locale, () => {
    test.use({ locale, viewport: { width: 820, height: 580 } });
    test("Patrol reports runtime suspension separately from the saved switch", async ({ page, request }) => {
      const zh = locale === "zh-CN";
      const path = "/api/patrol/status";
      const initial = await (await request.get(path)).json();
      const inactive = zh ? "本次运行已停用调度" : "Scheduling disabled for this session";
      const next = zh ? "下次 " : "Next ";
      const card = page.locator("[data-patrol-card]");
      const toggle = card.getByRole("switch");
      // The production test server has FOLIO_ENABLE_SCHEDULES=0.
      await page.goto("/venues");
      await expect(toggle).toHaveAttribute("aria-checked", String(initial.enabled));
      if (process.env.CAPTURE_FIX_SHOTS)
        await page.screenshot({ path: join(process.env.CAPTURE_FIX_SHOTS, "patrol-" + locale + ".png") });
      try {
        const change = async () => {
          const updated = page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === "PUT");
          await toggle.click();
          const result = await updated;
          expect(result.ok()).toBeTruthy();
          expect(result.headers()["x-openfolio-scheduling"]).toBe("disabled");
        };
        if (!initial.enabled) await change();
        await expect(card).toContainText(inactive);
        await expect(card).not.toContainText(next);
        await expect(toggle).toHaveAttribute("aria-checked", "true");
        await change();
        await expect(toggle).toHaveAttribute("aria-checked", "false");
        await expect(card).not.toContainText(next);
        await change();
        await expect(toggle).toHaveAttribute("aria-checked", "true");
        await expect(card).toContainText(inactive);
        await expect(page.getByText(zh ? "后台定时自动巡检已开启" : "Scheduled patrol enabled")).toHaveCount(0);
        await page.reload();
        await expect(card).toContainText(inactive);
        await expect(card).not.toContainText(next);
        const persisted = await request.get(path);
        expect(persisted.headers()["x-openfolio-scheduling"]).toBe("disabled");
        expect(await persisted.json()).toMatchObject({ enabled: true, times: initial.times });
        // A running (or older) server has no suspension header.
        await page.route("**" + path, (route) => route.fulfill({ json: {
          ...initial, enabled: true, nextPatrolAt: "2026-12-30T12:00:00.000Z",
        } }));
        await page.reload();
        await expect(card).toContainText(zh ? "自动巡检已开启" : "Active");
        await expect(card).toContainText(next);
        await expect(card).not.toContainText(inactive);
      } finally {
        const current = await (await request.get(path)).json();
        if (current.enabled !== initial.enabled)
          expect((await request.put(path, { data: { enabled: initial.enabled } })).ok()).toBeTruthy();
      }
    });
  });
}
