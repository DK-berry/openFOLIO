import { expect, test, type Locator } from "@playwright/test";

test("dragging the assistant by the message stream resizes without selecting or changing papers", async ({
  page, request,
}) => {
  const ids: string[] = [];
  try {
    for (const aiScore of [98, 99]) {
      const response = await request.post("/api/radar", { data: {
        title: "Reading notes " + aiScore, authors: [], aiScore,
        abstract: "Long abstract with selectable text. ".repeat(50),
        externalUrl: "https://example.org/" + crypto.randomUUID(), uniqueKey: "title:" + crypto.randomUUID(),
      } });
      expect(response.status()).toBe(201);
      ids.push((await response.json()).id);
    }
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.goto("/triage");
    const card = page.locator("[data-active-slide=true][data-paper-id]");
    await expect(card).toHaveAttribute("data-paper-id", ids[1]);
    await page.locator("button.agent-toggle").click();
    await expect(page.locator("[data-steward-panel]")).toBeVisible();
    const handle = page.locator(".inspector .resizer");
    await expect(handle).toHaveAttribute("aria-valuenow", "380");
    for (const [y, delta, width] of [[430, -70, 450], [75, 70, 380], [808, -70, 450]]) {
      const box = (await handle.boundingBox())!;
      const x = box.x + box.width / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + delta, y, { steps: 8 });
      await page.mouse.up();
      expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
      await expect(handle).toHaveAttribute("aria-valuenow", String(width));
      await expect(card).toHaveAttribute("data-paper-id", ids[1]);
    }
  } finally {
    for (const id of ids) await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
  }
});

async function checkToolbar(toolbar: Locator) {
  await expect.poll(() => toolbar.evaluate((bar) => {
    const bounds = bar.getBoundingClientRect();
    const controls = bar.querySelectorAll<HTMLElement>("h1, button, a, label.search");
    const issues: string[] = [];
    const boxes: DOMRect[] = [];
    for (const el of controls) {
      if (!el.checkVisibility()) continue;
      const box = el.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const overlaps = boxes.some((b) =>
        b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top,
      );
      if (box.left < bounds.left || box.right > bounds.right || !el.contains(hit) || overlaps)
        issues.push(el.ariaLabel || el.innerText || el.tagName);
      boxes.push(box);
    }
    const search = bar.querySelector<HTMLInputElement>('input[type="search"]')!;
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = getComputedStyle(search).font;
    if (ctx.measureText(search.placeholder).width > search.clientWidth)
      issues.push(search.placeholder);
    return issues;
  })).toEqual([]);
}

for (const locale of ["en-US", "zh-CN"]) {
  test.describe(locale, () => {
    test.use({ locale });
    test("review controls remain separate as the docked assistant resizes", async ({ page }) => {
      const bar = page.locator("header.toolbar");
      const assistant = bar.locator(".agent-toggle");
      const panel = page.locator("[data-steward-panel]");
      const tasks = page.locator("[data-tasks-watch-popover]");
      const filter = bar.locator(".popover-btn");
      const options = page.locator(".popover-panel");
      const resizer = page.locator(".inspector .resizer");
      for (const width of [1420, 1440]) {
        await page.setViewportSize({ width, height: 780 });
        await page.goto("/triage");
        await expect(bar.locator("[data-triage-pause-learning]")).toBeEnabled();
        for (const size of [380, 450]) {
          await assistant.click();
          await expect(panel).toBeVisible();
          const current = Number(await resizer.getAttribute("aria-valuenow"));
          for (let delta = 0; delta < Math.abs(size - current); delta += 10)
            await resizer.press(current < size ? "ArrowLeft" : "ArrowRight");
          await expect(resizer).toHaveAttribute("aria-valuenow", String(size));
          await checkToolbar(bar);
          await filter.click();
          await expect(options).toBeVisible();
          await expect(tasks).toBeHidden();
          await filter.click();
          await expect(options).toBeHidden();
          await bar.locator("[data-tasks-watch-btn]").click();
          await expect(tasks).toBeVisible();
          await tasks.getByRole("button", { name: locale === "en-US" ? "Close tasks" : "关闭清单浮层" }).click();
          await expect(tasks).toBeHidden();
          await expect(panel).toBeVisible();
          const search = bar.getByRole("searchbox");
          await search.click();
          await expect(search).toBeFocused();
          await assistant.click();
          await expect(panel).toBeHidden();
          await expect(options).toBeHidden();
        }
      }
    });
  });
}
