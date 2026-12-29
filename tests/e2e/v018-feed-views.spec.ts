import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });

const line = (text: string, x: number, y: number) =>
  `BT /F1 11 Tf ${x} ${y} Td (${text}) Tj ET`;

async function openPaper(page: Page, request: APIRequestContext, title: string, pdf: Buffer) {
  const response = await request.post("/api/papers/import", {
    multipart: {
      title,
      file: { name: "field-notes.pdf", mimeType: "application/pdf", buffer: pdf },
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const { paper } = await response.json();
  const active = page.locator('[data-active-slide="true"]');
  return {
    id: paper.id as string,
    active,
    async visit() {
      await page.goto("/triage?source=library");
      await expect(active).toHaveAttribute("data-paper-id", "lib:" + paper.id);
    },
    async remove() {
      await page.goto("about:blank");
      await request.delete("/api/papers/" + paper.id);
    },
  };
}

const table = [
  line("Table 1: Durations of field visits", 115, 650),
  "110 635 m 495 635 l S",
  line("Visit", 140, 610), line("North", 280, 610), line("South", 410, 610),
  "110 605 m 495 605 l S",
  line("Early", 140, 580), line("17", 280, 580), line("8", 410, 580),
  line("Late", 140, 560), line("12", 280, 560), line("4", 410, 560),
  "110 550 m 495 550 l S",
].join("\n");

for (const sample of [
  {
    title: "An interview protocol",
    drawing: [line("Details of participant selection appear in", 100, 642),
      line("Figure 8. The survey covered several sites.", 100, 629)].join("\n"),
    view: null,
  },
  {
    title: "A field calibration",
    drawing: [line("x = a + b", 260, 520), line("where a denotes a reading and b is an offset.", 120, 495)].join("\n"),
    view: "formula", preview: "公式预览", jump: "进入公式视角", clip: "此式存手边",
  },
  {
    title: "Durations of field visits", drawing: table,
    view: "experiment", preview: "实验表预览", jump: "进入实验视角", clip: "此表存手边",
  },
] as const) {
  test(`local PDF with ${sample.view ?? "text"} only shows accurate previews and empty perspectives`, async ({
    page, request,
  }) => {
    const pdf = buildFixturePdf([
      sample.title + ". We describe the instruments used during the initial field visits.",
    ], undefined, { 1: sample.drawing });
    const { active, id, visit, remove } = await openPaper(page, request, sample.title, pdf);
    try {
      await visit();
      const preview = active.locator("[data-overview-visual-preview]");
      if (sample.view) {
        await expect(preview).toContainText(sample.preview);
        await expect(preview).not.toContainText("进入模型视角");
        await expect(preview.getByRole("button", { name: sample.jump })).toHaveCount(2);
        await preview.getByText(sample.jump).click();
        await expect(active).toHaveAttribute("data-active-perspective", sample.view);
        await expect(active.getByRole("button", { name: sample.clip, exact: true })).toBeVisible();
        await page.setViewportSize({ width: 1440, height: 620 });
        const roomAfterPanel = await active.locator("[data-card-body]").evaluate((body) => {
          body.scrollTop = body.scrollHeight;
          const panel = body.querySelector("[data-perspective-panel]")!;
          return body.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
        });
        expect(roomAfterPanel).toBeGreaterThanOrEqual(16);
        await page.setViewportSize({ width: 1440, height: 900 });
      } else {
        await expect(active.locator('[data-material-badge="pdf_no_structure"]')).toBeVisible();
        await expect(preview).toHaveCount(0);
      }
      for (const view of ["formula", "experiment", "model"]) {
        if (view === sample.view) continue;
        await active.locator(`[data-perspective-tab="${view}"]`).click();
        const notice = active.locator('[data-local-pdf-notice="checked"]');
        await expect(notice).toContainText("已检查本地 PDF");
        await expect(notice).toContainText("手动框选");
        await expect(active).not.toContainText(/仅有?摘要/);
      }
      await active.getByRole("button", { name: "打开阅读器核对" }).click();
      await expect(page).toHaveURL((url) => url.pathname === "/reader/" + id);
    } finally {
      await remove();
    }
  });
}

test("dragging a source figure does not activate its link and desktop actions distinguish clip from paper", async ({
  page, request,
}) => {
  const diagram = (n: number) => [
    "q 0.91 0.96 0.99 rg 0.2 0.4 0.55 RG 1.5 w 95 450 415 215 re B",
    "0.95 0.99 0.93 rg 125 480 140 145 re B 330 480 140 145 re B Q",
    line("Interviews", 165, 550), line("Site notes", 372, 550),
    line(`Figure ${n}: Field records for site ${n}.`, 95, 430),
  ].join("\n");
  const pdf = buildFixturePdf([
    "We present a framework for organizing records from field visits.",
    "The second site uses the same design. ERA5 and era5 are alternate labels.",
  ], undefined, { 1: diagram(1), 2: diagram(2) });
  const { active, id, visit, remove } = await openPaper(page, request, "Community field records", pdf);
  try {
    await visit();
    await expect(active.locator("[data-overview-visual-preview]")).toContainText("模型图预览");
    await active.getByText("进入模型视角", { exact: true }).click();
    const deck = active.locator("[data-horizontal-deck]");
    await expect(deck).toHaveAttribute("data-deck-total", "2");
    await expect(active).not.toContainText(/解读与推演|模型结构与核心机制/);
    await expect(active.getByRole("button", { name: "中英对照" })).toHaveCount(0);
    await expect(active.getByRole("button", { name: "此图存手边" })).toHaveCount(1);
    await expect(active.getByRole("button", { name: "放到手边", exact: true })).toHaveCount(1);
    await active.locator('[data-perspective-tab="experiment"]').click();
    await expect(active.getByText(/^era5$/i)).toHaveCount(1);

    await page.locator('[data-locale-option="en-US"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
    for (const [selector, label] of [
      ["[data-triage-pause-learning]", "Pause"],
      ["[data-triage-manage-interests]", "Interests"],
    ] as const) {
      const text = page.locator(selector + " span");
      await expect(text).toHaveText(label);
      await expect(text).toBeInViewport();
      expect((await text.boundingBox())!.width).toBeGreaterThan(20);
    }
    await active.locator('[data-perspective-tab="model"]').click();
    await expect(active.getByRole("button", { name: "Add paper to desk" })).toBeVisible();
    await expect(deck.getByRole("button", { name: "Clip to desk" })).toBeVisible();
    const promptFits = await page.getByPlaceholder("Search papers", { exact: true }).evaluate((input) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = getComputedStyle(input).font;
      return ctx.measureText(input.getAttribute("placeholder")!).width <= input.clientWidth;
    });
    expect(promptFits).toBe(true);
    if (process.env.CAPTURE_FIX_SHOTS) {
      await page.screenshot({ path: join(process.env.CAPTURE_FIX_SHOTS, "triage-en-1440.png") });
    }
    await page.locator('[data-locale-option="system"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-locale", "zh-CN");
    await active.locator('[data-perspective-tab="model"]').click();
    await deck.locator("[data-deck-next]").click();
    await expect(deck).toHaveAttribute("data-deck-index", "1");
    const image = deck.locator("[data-region-jump-image] img");
    await expect(image).toBeVisible();
    const bounds = (await image.boundingBox())!;
    expect(bounds.height).toBeGreaterThan(140);
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height - 10;
    // Observe the real browser click after dispatch, so an asynchronous route
    // transition cannot make the URL assertion pass before navigation starts.
    const drag = await page.evaluateHandle(() => {
      const probe = { click: null as MouseEvent | null };
      window.addEventListener("click", (e) => { probe.click = e; }, { capture: true, once: true });
      return probe;
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 40, y - 120);
    await page.mouse.up();
    expect(await drag.evaluate(({ click }) => click?.defaultPrevented)).toBe(true);
    await expect(page).toHaveURL((url) => url.pathname === "/triage");
    await expect(deck).toHaveAttribute("data-deck-index", "1");
    // A fresh press with 5px of hand movement must still activate the link.
    await page.mouse.down();
    await page.mouse.move(x - 37, y - 116);
    await page.mouse.up();
    await expect(page).toHaveURL((url) =>
      url.pathname === "/reader/" + id && url.searchParams.get("page") === "2",
    );
  } finally {
    await remove();
  }
});
