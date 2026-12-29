import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { annotationToken } from "@/shared/pdf-access";
import { waitForSelectionToolbar } from "./reader-selection";

test("inspect PDF measurements and an equation without leaving the reading position", async ({
  page,
  request,
}) => {
  test.setTimeout(75000);
  const at = (text: string, x: number, y: number) =>
    "BT /F1 10 Tf " + x + " " + y + " Td (" + text + ") Tj ET";
  const pdf = buildFixturePdf(["Measurements and units", "Conclusions"], undefined, {
    1: [
      at("Table 1: Measurements", 150, 650),
      "120 635 m 485 635 l S",
      at("Condition", 140, 610),
      at("Time", 280, 610),
      at("Rate", 405, 610),
      "120 605 m 485 605 l S",
      at("Group A", 140, 580),
      at("12", 280, 580),
      at("2.4", 405, 580),
      at("Group B", 140, 560),
      at("-", 280, 560),
      at("3.1", 405, 560),
      "120 551 m 485 551 l S",
      at("y = w + b", 260, 500),
    ].join("\n"),
  });
  const res = await request.post("/api/papers/import", {
    multipart: {
      title: "Measurements " + randomUUID(),
      file: { name: "example.pdf", mimeType: "application/pdf", buffer: pdf },
    },
  });
  expect(res.ok()).toBe(true);
  const { paper } = await res.json();
  const url = "/reader/" + paper.id;
  const dialog = page.locator("[data-region-reader][open]");
  const open = page.locator("[data-region-open]");
  const close = dialog.locator("[data-region-close]");
  try {
    await page.addInitScript(() => {
      const signals: unknown[] = [];
      window.addEventListener("folio:interest-signal", (e) => signals.push((e as CustomEvent).detail));
      Object.assign(window, { regionSignals: signals });
    });
    const signals = () =>
      page.evaluate(() => (window as Window & { regionSignals?: unknown[] }).regionSignals);
    await page.goto(url);
    await expect(open).toBeEnabled();
    const top = () => page.locator("[data-pdf-pane]").evaluate((el) => el.scrollTop);
    const before = await top();
    await open.click();
    await expect(dialog.locator('[data-cell="1-1"]')).toHaveText("-");
    expect(await signals()).toEqual([]);
    await dialog.getByRole("button", { name: "放大", exact: true }).click();
    const zoom = await signals();
    expect(zoom).toMatchObject([
      {
        anchorId: expect.any(String),
        occurredAt: expect.any(Number),
        page: 1,
        kind: "table",
        attachment: annotationToken(paper),
        signalKind: "figure_zoom",
        sourceSurface: "reader",
      },
    ]);
    expect(JSON.stringify(zoom)).not.toContain("Measurements");
    await dialog.getByRole("button", { name: "适应", exact: true }).click();
    await dialog.locator('[data-chart="line"]').click();
    await expect(dialog.locator("[data-chart-row] circle")).toHaveCount(1);
    await dialog.getByLabel("比较指标").selectOption("2");
    await expect(dialog.locator("[data-chart-row] circle")).toHaveCount(2);
    await dialog.locator('[data-chart-row="1"]').click();
    await expect(dialog.getByLabel("本次修正")).toHaveValue("3.1");
    await dialog.getByLabel("本次修正").fill("3.10");
    await dialog.getByRole("button", { name: "临时修正" }).click();
    await dialog.getByRole("button", { name: /撤销修正/ }).click();
    await expect(dialog.locator('[data-cell="1-2"]')).toHaveText("3.1");
    await dialog.locator('[data-region-tab="formula"]').click();
    await dialog.locator('[data-symbol="w"]').click();
    await expect(dialog.locator('[data-symbol="w"]')).toHaveAttribute("aria-pressed", "true");
    await dialog.getByText("修正符号", { exact: true }).click();
    await dialog.getByLabel("图中符号").fill("W");
    await dialog.getByRole("button", { name: "临时修正" }).click();
    await expect(dialog.locator('[data-symbol="w"]')).toHaveText("W *");
    await dialog.getByRole("button", { name: "撤销修正" }).click();
    await expect(dialog.locator('[data-symbol="w"]')).toHaveText("w");
    const stored = page.waitForResponse(
      (r) => r.url().endsWith("/highlights/area") && r.request().method() === "POST",
    );
    await dialog.locator("[data-region-save]").click();
    expect((await stored).status()).toBe(201);
    await expect(dialog.locator("[data-region-save]")).toHaveText("已存图鉴");
    await close.click();
    expect(await top()).toBe(before);
    await page.getByRole("button", { name: "框选截图" }).click();
    const box = (await page.locator('[data-pdf-page="1"] canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.33);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.4, { steps: 5 });
    await page.mouse.up();
    await waitForSelectionToolbar(page);
    expect((await signals())?.at(-1)).toMatchObject({
      signalKind: "passage_select",
      kind: "area",
      page: 1,
    });
    await page.locator("[data-crop-inspect]").click();
    await expect(dialog.locator('[data-symbol="w"]')).toBeVisible();
    await close.click();
    const attachment = annotationToken(paper)!;
    await page.goto(
      url +
        "?inspect=formula&page=1&attachment=" +
        encodeURIComponent(attachment) +
        "&temporarySessionId=preview",
    );
    await expect(dialog.locator('[data-symbol="w"]')).toBeVisible();
    await close.click();
    await open.click();
    await dialog.getByRole("button", { name: "放大", exact: true }).click();
    expect(await signals()).toEqual([]);
    await close.click();
    await page.goto(url + "?inspect=figure&page=1&attachment=" + encodeURIComponent(attachment + "-stale"));
    await expect(page.getByText(/附件已换版或无法核对/)).toBeVisible();
    await expect(dialog).toHaveCount(0);
  } finally {
    await request.delete("/api/papers/import?id=" + paper.id);
  }
});
