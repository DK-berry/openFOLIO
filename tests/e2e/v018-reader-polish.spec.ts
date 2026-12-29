import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { annotationToken } from "@/shared/pdf-access";
import { buildFixturePdf } from "../fixtures/reader-pdf";

async function capture(page: Page, name: string) {
  const dir = process.env.CAPTURE_INTEGRATION_SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
}

async function importMeasurements(request: APIRequestContext) {
  const at = (text: string, x: number, y: number) =>
    `BT /F1 10 Tf ${x} ${y} Td (${text}) Tj ET`;
  const row = (items: string[], y: number) =>
    items.map((item, i) => at(item, 51 + i * 70, y)).join("\n");
  const id = randomUUID();
  const pdf = buildFixturePdf(
    ["Calibration", "w is the measured input for each batch.", "Measurements " + id],
    undefined,
    {
      1: at("y = w + b", 260, 500),
      3: [
        at("Table 1: Observed measurements", 51, 650),
        row(["Batch", "Time", "Rate", "Count", "Start", "End", "Mean", "Range"], 610),
        ...Array.from({ length: 10 }, (_, i) =>
          row(["Batch " + (i + 1), ...Array.from({ length: 7 }, (_, j) => String(10 + i + j))], 580 - i * 20),
        ),
      ].join("\n"),
    },
  );
  const response = await request.post("/api/papers/import", {
    multipart: {
      title: "Calibration " + id,
      file: { name: "measurements.pdf", mimeType: "application/pdf", buffer: pdf },
    },
  });
  expect(response.ok()).toBe(true);
  const { paper } = await response.json();
  const token = annotationToken(paper);
  expect(token).toBeTruthy();
  return {
    id: paper.id,
    token,
    url: "/reader/" + paper.id,
    remove: () => request.delete("/api/papers/import?id=" + paper.id),
  };
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("an explicit symbol revisit records once and cross-page provenance keeps the return bar visible", async ({
  page, request,
}) => {
  const paper = await importMeasurements(request);
  try {
    const url = paper.url + "?inspect=formula&page=1&attachment=" + encodeURIComponent(paper.token!);
    const dialog = page.locator("[data-region-reader][open]");
    const symbol = dialog.locator('[data-symbol="w"]');
    const events: unknown[] = [];
    await page.exposeFunction("noteRevisit", (payload: unknown) => events.push(payload));
    await page.addInitScript(() => {
      window.addEventListener("folio:interest-signal", (event) => {
        const detail = (event as CustomEvent).detail;
        if (detail.signalKind === "formula_revisit") {
          void (window as Window & { noteRevisit?: (value: unknown) => void }).noteRevisit?.(detail);
        }
      });
    });
    await page.goto(url + "&temporarySessionId=" + randomUUID());
    await symbol.click();
    await symbol.click();
    await page.goto(url);
    await symbol.click();
    await dialog.locator('[data-symbol="b"]').click();
    expect(events).toEqual([]);
    const recorded = page.waitForResponse((r) =>
      r.url().endsWith("/api/profile/interests/signals") &&
      r.request().method() === "POST" &&
      r.request().postDataJSON().signalKind === "formula_revisit",
    );
    await symbol.click();
    expect(await (await recorded).json()).toMatchObject({ ok: true, recorded: true });
    expect(events).toEqual([expect.objectContaining({
      paperId: paper.id, attachment: paper.token, page: 1, kind: "formula",
      sourceSurface: "reader", revisitCount: 2, anchorId: expect.any(String),
    })]);
    await dialog.getByRole("button", { name: /原文 · p\.2/ }).first().click();
    const toast = page.locator("[data-toast-top-layer] .toast");
    const preview = page.locator("[data-reader-preview]");
    await expect(toast).toHaveText("已定位到第 2 页");
    await expect(preview).toContainText("返回阅读 · 第 1 页");
    const message = (await toast.boundingBox())!;
    expect(message.y + message.height).toBeLessThan((await preview.boundingBox())!.y);
    await capture(page, "reader-source-return");
    await preview.getByRole("button").click();
    await expect(symbol).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[data-current-page]")).toHaveAttribute("data-current-page", "1");
  } finally {
    await paper.remove();
  }
});

test("wide tables and all ten chart rows scroll within their own panes", async ({ page, request }) => {
  const paper = await importMeasurements(request);
  try {
    await page.goto(paper.url + "?inspect=table&page=3&rect=0.05,0.17,0.9,0.38&attachment=" +
      encodeURIComponent(paper.token!));
    const dialog = page.locator("[data-region-reader][open]");
    await expect(dialog.locator("tbody tr[data-picked=true]")).toHaveCount(10);
    await dialog.locator('[data-chart="bar"]').click();
    await expect(dialog.locator("[data-chart-row]")).toHaveCount(10);
    for (const kind of ["table", "chart"]) {
      const view = dialog.locator(`[data-comparison-scroll="${kind}"]`);
      await expect(dialog.locator(`[data-scroll-hint="${kind}"]`)).toContainText("横向滚动");
      await expect(view).toHaveAttribute("tabindex", "0");
      await view.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        el.scrollTop = el.scrollHeight;
      });
      const last = view.locator(kind === "chart" ? '[data-chart-row="9"]' : '[data-cell="9-7"]');
      await expect(last).toContainText(kind === "chart" ? "Batch 10" : "25");
      const box = (await last.boundingBox())!;
      const pane = (await view.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(pane.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
      expect(await view.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      expect(await view.evaluate((el) => {
        const section = el.closest("section")!;
        return section.scrollWidth - section.clientWidth;
      })).toBeLessThanOrEqual(1);
    }
    await capture(page, "reader-ten-row-chart");
    await dialog.getByRole("button", { name: "清空选择" }).click();
    await expect(dialog.locator('[data-scroll-hint="chart"]')).toHaveCount(0);
  } finally {
    await paper.remove();
  }
});

test("mobile page jumps leave room for the page number and removed papers lead to the library", async ({
  page, request,
}) => {
  const paper = await importMeasurements(request);
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(paper.url + "?page=2");
    await expect(page.locator("[data-toast-top-layer] .toast")).toHaveText("已定位到第 2 页");
    const badge = page.locator('[data-pdf-page-badge="2"]');
    await expect(badge).toBeInViewport({ ratio: 1 });
    const pane = (await page.locator("[data-pdf-pane]").boundingBox())!;
    expect((await badge.boundingBox())!.y).toBeGreaterThan(pane.y);
    await capture(page, "reader-mobile-badge");
  } finally {
    expect((await paper.remove()).ok()).toBe(true);
  }
  await page.goto(paper.url);
  await expect(page.getByRole("alert").filter({ hasText: "该论文已移除或不存在" })).toBeVisible();
  await capture(page, "reader-removed");
  await page.getByRole("link", { name: "返回我的文献" }).click();
  await expect(page).toHaveURL(/\/library(?:\?|$)/);
});

test("a research tab link aligns interests on load and on subsequent hash navigation", async ({ page }) => {
  const target = page.locator("[data-settings-interests]");
  const aligned = async () => {
    await expect(target).toBeInViewport();
    await expect.poll(() => target.evaluate((el) =>
      Math.abs(el.getBoundingClientRect().top - el.closest("[data-settings-scroll]")!.getBoundingClientRect().top - 18),
    )).toBeLessThan(4);
  };
  await page.goto("/settings?tab=research#interests");
  await aligned();
  await capture(page, "settings-interests-anchor");
  await page.evaluate(() => { location.hash = "profile"; });
  await expect(page.locator("#profile")).toBeInViewport();
  await page.evaluate(() => { location.hash = "interests"; });
  await aligned();
});
