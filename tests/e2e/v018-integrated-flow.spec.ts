import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { annotationToken } from "@/shared/pdf-access";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { waitForSelectionToolbar } from "./reader-selection";

const title = "Gated Fusion for Field Measurements";
const clue = "Two sensor streams are combined through gated fusion.";
const companion = "Parallel Sensors and Gated Fusion";
const at = (text: string, x: number, y: number) =>
  `BT /F1 10 Tf ${x} ${y} Td (${text}) Tj ET`;

function diagram(n: number, caption: string) {
  return [
    "q 0.90 0.95 1 rg 0.18 0.36 0.61 RG 1.2 w 125 595 95 48 re B",
    "0.91 0.97 0.92 rg 0.15 0.45 0.35 RG 290 595 90 48 re B",
    "0.96 0.93 1 rg 0.46 0.31 0.68 RG 445 595 75 48 re B",
    "0.14 0.19 0.29 RG 0.14 0.19 0.29 rg",
    "220 619 m 284 619 l S 290 619 m 283 623 l 283 615 l h f",
    "380 619 m 439 619 l S 445 619 m 438 623 l 438 615 l h f Q",
    at(n === 4 ? "Inputs" : "Sensors", 151, 616), at(n === 1 ? "Alignment" : "Gated fusion", 307, 616),
    at("Output", 466, 616), at(`Figure ${n}: ${caption}`, 121, 570),
  ].join("\n");
}

function measurements() {
  return buildFixturePdf(
    [title, "Sensor integration", "Measurements and units"],
    undefined,
    {
      1: diagram(1, "Observation streams are aligned by their acquisition times."),
      2: diagram(2, clue),
      3: [
        at("Table 1: Measurements for each sensor group", 125, 650),
        "120 635 m 485 635 l S",
        at("Condition", 140, 610), at("Time", 280, 610), at("Rate", 405, 610),
        "120 605 m 485 605 l S",
        at("Group A", 140, 580), at("12", 280, 580), at("2.4", 405, 580),
        at("Group B", 140, 560), at("-", 280, 560), at("3.1", 405, 560),
        "120 551 m 485 551 l S",
        at("y = w + b", 260, 500),
        at("where w denotes the measured signal and b is the offset.", 120, 475),
      ].join("\n"),
    },
  );
}

async function shot(page: Page, name: string) {
  const dir = process.env.CAPTURE_INTEGRATION_SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await expect(page.locator("[data-toast-top-layer] .toast")).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.querySelectorAll<HTMLImageElement>(
      '[data-active-slide="true"] img',
    ), (image) => image.decode()));
    await Promise.all(document.getAnimations().filter((a) =>
      a.effect?.getComputedTiming().iterations === 1,
    ).map((a) => a.finished.catch(() => undefined)));
  });
  await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
}

test("an unclipped PDF links the second figure, local exploration, desk and correctable ranking", async ({
  page, request,
}) => {
  test.setTimeout(120_000);
  const root = process.env.FOLIO_E2E_ROOT!;
  const path = process.env.FOLIO_DB_PATH!;
  expect(path.startsWith(root + "/")).toBe(true);
  const db = new Database(path, { fileMustExist: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const uid = randomUUID();
  const arxivId = "2501." + String(10000 + Math.floor(Math.random() * 89999));
  const radarIds: string[] = [];
  const papers: string[] = [];
  const count = (kind: string) => db.prepare(
    "SELECT coalesce(sum(event_count),0) FROM interest_signals WHERE signal_kind=? AND deleted_at IS NULL",
  ).pluck().get(kind) as number;
  const signals = () => db.prepare("SELECT * FROM interest_signals ORDER BY id").all();
  const deskWrite = () => page.waitForResponse((r) =>
    r.url().endsWith("/api/desk") && r.request().method() === "PATCH" &&
    r.request().postDataJSON().change.action === "add",
  );
  const active = page.locator('[data-active-slide="true"]');
  const tab = (kind: string) => active.locator(`[data-perspective-tab="${kind}"]`);
  const deck = active.locator("[data-horizontal-deck]");
  const bodyFits = async () => {
    const body = active.locator("[data-card-body]");
    expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  };
  const inspect = page.locator("[data-region-reader][open]");
  const explore = page.locator("[data-discover-dialog][open]");
  const closeExplore = async () => {
    await expect(explore).toHaveCount(1);
    await explore.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(explore).toHaveCount(0);
  };
  const venue = await (await request.post("/api/venues", { data: {
    abbr: "Field", fullName: "Field Studies", kind: "conference", rankSystem: "other",
    connectorType: "openalex",
  } })).json();
  async function radar(name: string, aiScore: number, abstract: string, arxivId?: string) {
    const res = await request.post("/api/radar", { data: {
      venueId: venue.id, title: name, authors: ["Research Group"], publishedAt: "2026-01-01",
      uniqueKey: arxivId ? "arxiv:" + arxivId : "title:" + uid + aiScore,
      aiScore, abstract, arxivId, externalUrl: "https://example.org/study/" + aiScore,
    } });
    expect(res.ok(), await res.text()).toBeTruthy();
    const { id } = await res.json();
    radarIds.push(id);
    return id as string;
  }
  async function upload(name: string, buffer: Buffer, arxivId?: string) {
    const res = await request.post("/api/papers/import", { multipart: {
      title: name, ...(arxivId && { arxivId }),
      file: { name: "observations.pdf", mimeType: "application/pdf", buffer },
    } });
    expect(res.ok(), await res.text()).toBeTruthy();
    const { paper } = await res.json();
    papers.push(paper.id);
    return paper;
  }

  try {
    const right = await upload(companion, buildFixturePdf(
      ["Study design.", "Field measurements.", "Independent observations"],
      undefined, { 3: diagram(4, clue) },
    ));
    const first = await radar(title, 99, clue + " We compare two measurement conditions.", arxivId);
    const control = await radar("Observations of Seasonal Variation", 89,
      "A longitudinal survey of seasonal changes in field measurements.");
    const related = await radar("Estimating Unobserved Dynamics", 85,
      "We use a selective state-space model to recover dynamics from irregular observations.");
    const paper = await upload(title, measurements(), arxivId);
    const token = annotationToken(paper);
    expect(token).toBeTruthy();
    expect(db.prepare("SELECT count(*) FROM highlights WHERE paper_id=?").pluck().get(paper.id)).toBe(0);
    const region = page.waitForResponse((r) => r.url().endsWith("/api/reader/regions") &&
      r.request().postDataJSON().page === 2 && r.request().postDataJSON().paperId === paper.id);
    await page.goto("/triage");
    await expect(active).toHaveAttribute("data-paper-id", first);
    const res = await region;
    expect(res.ok()).toBe(true);
    expect(res.request().headers()["x-library-session"]).toBeTruthy();
    const body = await res.json();
    expect(body).toMatchObject({ attachment: token, paperId: paper.id, page: 2 });
    const figure = body.regions.find((r: { kind: string }) => r.kind === "figure");
    expect(figure.caption).toContain("Figure 2");
    await expect(active.locator('[data-lens-count="model"]')).toHaveText("2");
    await expect(active.locator("[data-interest-explain-toggle]")).toHaveCount(1);
    await expect(page.locator("[data-triage-reason-toggle]")).toHaveCount(1);
    await expect(page.locator('[data-swipe-slide="1"]')).toHaveAttribute("data-paper-id", control);
    for (const kind of ["overview", "inspiration"]) {
      await tab(kind).click();
      await active.locator(`[data-${kind}-explore]`).click();
      await expect(explore.locator("button[aria-pressed]")).toHaveCount(4);
      await closeExplore();
      await expect(active).toHaveAttribute("data-active-perspective", kind);
    }
    await tab("model").click();
    await deck.hover();
    await page.mouse.wheel(110, 0);
    await expect(deck).toHaveAttribute("data-deck-page", "2");
    await expect(deck).toHaveAttribute("data-region-source", "reader-regions");
    await expect(deck).toContainText(figure.caption);
    await deck.locator("[data-region-explore-btn]").click();
    await expect(explore.locator("button[aria-pressed]")).toHaveCount(4);
    await closeExplore();
    await expect(active).toHaveAttribute("data-paper-id", first);
    await expect(active).toHaveAttribute("data-active-perspective", "model");
    await expect(deck).toHaveAttribute("data-deck-index", "1");
    const add = deskWrite();
    const prior = count("desk_collect");
    await deck.getByRole("button", { name: "此图存手边", exact: true }).click();
    const added = await add;
    expect(added.ok()).toBe(true);
    expect((await added.json()).items).toContainEqual(expect.objectContaining({
      paperId: paper.id, anchor: expect.objectContaining({
        page: 2, selection: expect.objectContaining({ rects: [figure.rect] }),
      }),
    }));
    expect(count("desk_collect")).toBe(prior + 1);
    await deck.locator("[data-region-jump-btn]").click();
    await expect(inspect.locator('[data-region-kind="figure"]')).toContainText("Figure 2");
    const url = new URL(page.url());
    expect(url.pathname).toBe("/reader/" + paper.id);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      page: "2", inspect: "figure", attachment: token,
      rect: ["x", "y", "width", "height"].map((k) => figure.rect[k].toFixed(4)).join(","),
    });
    await expect(inspect.locator("[data-node]")).toHaveCount(3);
    await expect(inspect.locator('[data-node="Output"]')).toBeVisible();
    const node = inspect.locator("[data-node]").nth(1);
    await node.click({ timeout: 6000 });
    await expect(node).toHaveAttribute("aria-pressed", "true");
    await shot(page, "reader-figure");
    const before = signals();
    const pane = page.locator("[data-pdf-pane]");
    const scroll = await pane.evaluate((el) => el.scrollTop);
    await inspect.getByRole("button", { name: "继续探索", exact: true }).click();
    const hit = explore.locator("[data-discover-hit]").filter({ hasText: companion }).first();
    await expect(hit).toBeVisible({ timeout: 15000 });
    await expect(hit.locator("[data-located=true] canvas")).toBeVisible();
    await shot(page, "reader-explore");
    const session = await explore.getAttribute("data-temporary-session");
    expect(session).toBeTruthy();
    const check = page.waitForResponse((r) => r.url().endsWith("/api/reader/regions") &&
      r.request().headers()["x-folio-temporary-session"] === session);
    await hit.getByRole("button", { name: "并排看原页" }).click();
    expect((await check).ok()).toBeTruthy();
    await expect(explore.locator("[data-located=true]:visible canvas")).toHaveCount(2, { timeout: 15000 });
    await shot(page, "reader-parallel");
    await explore.getByRole("button", { name: "返回", exact: true }).click();
    const temporaryAdd = deskWrite();
    await hit.locator("[data-discover-aside]").click();
    const temporary = await temporaryAdd;
    expect(temporary.ok()).toBe(true);
    expect(temporary.request().headers()["x-folio-temporary-session"]).toBe(session);
    expect(db.prepare("SELECT id FROM desk_entries WHERE paper_id=? AND removed=0").get(right.id)).toBeTruthy();
    await closeExplore();
    await expect(node).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(scroll);
    expect(signals()).toEqual(before);
    await inspect.locator("[data-region-close]").click();
    await page.goBack();
    await expect(active).toHaveAttribute("data-paper-id", first);
    await expect(active).toHaveAttribute("data-active-perspective", "model");
    await expect(deck).toHaveAttribute("data-deck-index", "1");
    expect(new URL(page.url()).searchParams.get("source")).toBe("radar");

    await page.goto("/reader/" + paper.id + "?page=1&temporarySessionId=reading-preview");
    await page.locator('[data-desk-trigger="bar"]').click();
    const savePaper = deskWrite();
    await page.getByRole("button", { name: "放到手边 · 本篇" }).click();
    const preview = await savePaper;
    expect(preview.ok()).toBeTruthy();
    expect(preview.request().headers()["x-folio-temporary-session"]).toBe("reading-preview");
    expect(signals()).toEqual(before);

    await page.goto("/triage");
    await expect(active.locator('[data-lens-count="model"]')).toHaveText("2");
    await active.locator("[data-triage-reason-toggle]").click();
    const picker = active.locator("[data-interest-reason-picker]");
    const reasons = count("save_reason");
    await picker.locator("[data-interest-concept-input]").fill("state-space model");
    await shot(page, "triage-reason");
    await picker.locator("[data-interest-reason-save]").click();
    await expect(picker).toHaveCount(0);
    expect(count("save_reason")).toBe(reasons + 1);
    expect(db.prepare(
      "SELECT DISTINCT concept_key FROM interest_signals WHERE signal_kind='save_reason' AND radar_item_id=?",
    ).pluck().all(first)).toEqual(["state-space-sequence"]);
    await expect(page.locator('[data-swipe-slide="1"]')).toHaveAttribute("data-paper-id", related);
    await tab("model").click();
    const zooms = count("figure_zoom");
    await deck.locator("[data-region-zoom-btn]").click();
    await expect.poll(() => count("figure_zoom")).toBe(zooms + 1);
    await deck.locator("[data-region-zoom-btn]").click();
    await page.getByRole("button", { name: "下一篇" }).click();
    await expect(active).toHaveAttribute("data-paper-id", related);
    await active.locator("[data-interest-explain-toggle]").click();
    await expect(active.locator("[data-interest-explain-panel]")).toContainText(title);
    await bodyFits();
    await shot(page, "triage-explanation");
    await active.locator("[data-explain-mute]").first().click();
    await expect(page.locator('[data-swipe-slide="1"]')).toHaveAttribute("data-paper-id", control);

    const pause = page.locator("[data-triage-pause-learning]");
    await pause.click();
    await expect(pause).toHaveAttribute("data-paused", "true");
    await page.goto("/settings?tab=research#interests");
    const center = page.locator("[data-settings-interests]");
    await expect(center.locator("[data-interest-pause-switch]")).toHaveAttribute("aria-checked", "true");
    await center.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await shot(page, "settings-interests");
    const entries = center.locator("[data-interest-entry]");
    const total = await entries.count();
    await center.locator("[data-interest-remove-btn]").first().click();
    await expect(entries).toHaveCount(total - 1);
    await center.locator("[data-interest-undo-btn]").click({ timeout: 6000 });
    await expect(entries).toHaveCount(total);
    await center.locator("[data-interest-pause-switch]").click();
    await expect(center.locator("[data-interest-pause-switch]")).toHaveAttribute("aria-checked", "false");

    for (const action of ["save", "dismiss"]) {
      const kind = action === "save" ? "save_paper" : "dismiss_paper";
      const previous = count(kind);
      await page.goto("/triage");
      await expect(active).toHaveAttribute("data-paper-id", first);
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(active).toHaveAttribute("data-paper-id", control);
      const actionName = action === "save" ? "先收藏" : "不感兴趣";
      await active.getByRole("button", { name: actionName, exact: true }).click();
      if (action === "save") {
        await page.getByRole("button", { name: "★★ 重点参考", exact: true }).click();
      }
      const undo = page.getByRole("button", { name: "撤销", exact: true });
      await expect(undo).toBeVisible();
      expect(count(kind)).toBe(previous + 1);
      await undo.click();
      await expect(page.getByText("已撤销", { exact: true })).toBeVisible();
      expect(count(kind)).toBe(previous);
    }

    await page.goto("/triage");
    for (const kind of ["experiment", "formula"]) {
      await tab(kind).click();
      await expect(deck).toHaveAttribute("data-region-source", "reader-regions");
      await deck.locator("[data-region-explore-btn]").click();
      await closeExplore();
      await deck.locator("[data-region-jump-btn]").click();
      if (kind === "experiment") {
        await inspect.locator('[data-chart="line"]').click();
        await inspect.getByLabel("比较指标").selectOption("2");
        await expect(inspect.locator("[data-chart-row] circle")).toHaveCount(2);
        await shot(page, "reader-table");
      } else {
        const w = inspect.locator('[data-symbol="w"]');
        await w.click();
        await shot(page, "reader-formula");
        await inspect.getByRole("button", { name: "探索符号" }).click();
        await closeExplore();
        await expect(w).toHaveAttribute("aria-pressed", "true");
      }
      await page.goto("/triage");
    }
    await page.goto("/library");
    await page.locator("[data-discover-open]").first().click();
    await explore.getByRole("searchbox").fill("gated fusion");
    await explore.getByRole("searchbox").press("Enter");
    await expect(explore).toContainText(companion);
    await expect(explore.locator('[data-discover-hit="figure"] [data-located=true] canvas')).toHaveCount(2);
    await shot(page, "library-recall");
    await closeExplore();

    await page.goto("/reader/" + paper.id + "?page=1");
    const pdf = page.locator('[data-pdf-page="1"]');
    const line = pdf.locator('[class*="textLayer"] span').filter({ hasText: title }).first();
    const box = (await line.boundingBox())!;
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    const exploreSelection = async () => {
      await waitForSelectionToolbar(page);
      await page.locator("[data-selection-popover]").getByRole("button", { name: "探索" }).click();
      await closeExplore();
    };
    await exploreSelection();
    await page.getByRole("button", { name: "框选截图" }).click();
    const canvas = (await pdf.locator("canvas").boundingBox())!;
    await page.mouse.move(canvas.x + canvas.width * 0.19, canvas.y + canvas.height * 0.18);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.width * 0.85, canvas.y + canvas.height * 0.29, { steps: 6 });
    await page.mouse.up();
    await exploreSelection();
    if (process.env.CAPTURE_INTEGRATION_SHOTS_DIR) {
      await page.goto("/triage");
      await expect(active).toHaveAttribute("data-paper-id", first);
      for (const [width, height, lang, theme] of [
        [1440, 900, "zh-CN", "light"], [1180, 760, "zh-CN", "light"],
        [390, 844, "zh-CN", "light"], [1440, 900, "zh-CN", "dark"],
        [1440, 900, "en-US", "dark"], [1440, 900, "en-US", "light"],
      ] as const) {
        await page.setViewportSize({ width, height });
        if (width === 1440) {
          await page.locator(`[data-locale-option="${lang}"]`).click();
          await expect(page.locator("html")).toHaveAttribute("data-locale", lang);
          const label = lang === "zh-CN" ? (theme === "dark" ? "深色" : "浅色")
            : (theme === "dark" ? "Dark" : "Light");
          await page.getByRole("button", { name: label, exact: true }).click();
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        }
        await expect(active.locator('[data-lens-count="model"]')).toHaveText("2");
        await expect(active.locator("[data-interest-explain-toggle]")).toBeVisible();
        for (const perspective of ["overview", "model", "experiment", "formula", "inspiration"]) {
          await tab(perspective).click();
          await expect(active).toHaveAttribute("data-active-perspective", perspective);
          if (perspective === "model" && await deck.getAttribute("data-deck-index") === "0")
            await deck.locator("[data-deck-next]").click();
          if (perspective === "model") await expect(deck).toHaveAttribute("data-deck-index", "1");
          await active.locator("[data-card-body]").evaluate((el) => el.scrollTop = 0);
          await bodyFits();
          if (lang === "en-US") expect(await active.innerText()).not.toMatch(/\p{Script=Han}/u);
          await shot(page, `triage-${width}-${lang}-${theme}-${perspective}`);
        }
      }
      await page.locator('[data-locale-option="system"]').click();
    }
    expect(errors).toEqual([]);
    await expect(page.locator("kbd")).toHaveCount(0);
  } finally {
    for (const id of papers) await request.delete("/api/papers/" + id);
    for (const id of radarIds) db.prepare("DELETE FROM radar_items WHERE id=?").run(id);
    if (venue.id) await request.delete("/api/venues/" + venue.id);
    db.close();
  }
});

test("empty regions fall back to PDF.js and a stale crop cannot reopen after A → B → A", async ({
  page, request,
}) => {
  const caption = "Figure 1: Observation window.";
  const buffer = buildFixturePdf(["Observation interval"], undefined, {
    1: ["q 0.88 0.94 1 rg 95 540 360 100 re f Q", at("Morning", 180, 590),
      at("Evening", 352, 590), at(caption, 95, 520)].join("\n"),
  });
  const imported = await request.post("/api/papers/import", { multipart: {
    title: "Observation interval",
    file: { name: "interval.pdf", mimeType: "application/pdf", buffer },
  } });
  expect(imported.ok(), await imported.text()).toBe(true);
  const { paper } = await imported.json();
  try {
    const regions = page.waitForResponse((r) =>
      r.url().endsWith("/api/reader/regions") && r.request().postDataJSON().paperId === paper.id,
    );
    await page.goto("/triage?source=library");
    const body = await (await regions).json();
    expect(body).toMatchObject({ attachment: annotationToken(paper), page: 1, regions: [] });
    const active = page.locator('[data-active-slide="true"]');
    await active.locator('[data-perspective-tab="model"]').click();
    const deck = active.locator("[data-horizontal-deck]");
    await expect(deck).toHaveAttribute("data-region-source", "pdf-discovery");
    await expect(deck).toContainText(caption);
    await expect(deck.locator("img")).toBeVisible();

    // Replace the attachment twice outside the open feed. The bytes and
    // digest are identical again, but the old crop belongs to generation 1.
    let current = paper;
    for (const data of [buildFixturePdf(["Different observations"]), buffer]) {
      const replaced = await request.post(`/api/papers/${paper.id}/download`, { multipart: {
        replacePdf: annotationToken(current)!,
        file: { name: "interval.pdf", mimeType: "application/pdf", buffer: data },
      } });
      expect(replaced.ok(), await replaced.text()).toBe(true);
      current = (await replaced.json()).paper;
    }
    expect(current.metadata.pdfSha256).toBe(paper.metadata.pdfSha256);
    expect(annotationToken(current)).not.toBe(annotationToken(paper));
    await deck.locator("[data-region-jump-btn]").click();
    await expect(page.getByText(/附件已换版或无法核对/)).toBeVisible();
    await expect(page.locator("[data-region-reader][open]")).toHaveCount(0);
  } finally {
    await request.delete("/api/papers/" + paper.id);
  }
});
