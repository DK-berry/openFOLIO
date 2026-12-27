import { expect, type Locator, type Page } from "@playwright/test";
import type { DeskEntry, DeskSnapshot } from "../../src/shared/desk";
import type { DeskBoardStateV1 as Board } from "../../src/shared/desk-board-v1";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { test } from "./next-library";

const title = "Estuary observations at two stations";
const caption = "退潮时两处测站的水位曲线";
const plot = [
  "q 1 w 58 683 m 58 557 l 455 557 l S",
  "3 w 0.1 0.3 0.8 RG 60 680 m 156 632 l 254 619 l 355 585 l 450 580 l S",
  "0.1 0.6 0.3 RG 60 662 m 156 649 l 254 593 l 355 582 l 450 568 l S Q\n",
].join("\n");

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const api = (page: Page, path: string, method: string) =>
  page.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === method);

async function importPaper(page: Page, origin: string, name = title) {
  const pdf = buildFixturePdf([name, "Figure 1. Water level during ebb tide.", "Sampling intervals."],
    undefined, { 2: plot });
  const response = await page.request.post(origin + "/api/papers/import", {
    multipart: {
      title: name,
      authors: "Coastal Survey Group",
      file: { name: "stations.pdf", mimeType: "application/pdf", buffer: pdf },
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).paper.id as string;
}

async function monitor(page: Page, origin: string) {
  const head = await page.request.head(origin + "/api/collections");
  const session = head.headers()["x-library-session"];
  expect(session).toBeTruthy();
  const errors: string[] = [];
  page.on("request", (req) => {
    const { pathname } = new URL(req.url());
    const image = pathname.endsWith("/image");
    if (!image && !/^\/api\/(gallery|desk)(\/|$)/.test(pathname)) return;
    if (req.headers()["x-library-session"] !== session) errors.push("Unbound " + pathname);
    if (page.url().endsWith("/present") && !image && !req.headers()["x-folio-audience"])
      errors.push("Private request during presentation " + pathname);
  });
  page.on("response", (res) => {
    if ([401, 403].includes(res.status())) errors.push(new URL(res.url()).pathname);
  });
  return { headers: { "X-Library-Session": session, Origin: origin }, errors };
}

async function decoded(image: Locator) {
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100);
}

async function crop(page: Page, paperId: string, number: number) {
  const field = page.getByLabel("当前页码");
  const sheet = page.locator(`[data-pdf-page="${number}"]`);
  await expect(field).toBeEnabled();
  if (await field.inputValue() !== String(number)) {
    await field.fill(String(number));
    await field.press("Enter");
    // The field changes before smooth navigation finishes. Wait for the
    // reader's arrival cue so the crop starts on the intended, settled page.
    await expect(sheet.locator('[data-rect-pulse="page"]')).toBeAttached();
  }
  await expect(sheet.getByText(number === 2 ? /Water level/ : /Estuary observations/).first()).toBeAttached();
  await button(page, "框选截图").click();
  const canvas = sheet.locator("canvas").first();
  await expect(canvas).toBeInViewport({ ratio: 0.4 });
  await expect(field).toHaveValue(String(number));
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.06, box.y + box.height * 0.06);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.78, box.y + box.height * (number === 2 ? 0.32 : 0.15), { steps: 12 });
  await page.mouse.up();
  await expect(button(page, "仅保存剪藏")).toBeVisible();
  const saved = api(page, "/api/papers/" + paperId + "/highlights/area", "POST");
  await button(page, "仅保存剪藏").click();
  const response = await saved;
  expect(response.status(), await response.text()).toBe(201);
  const item = await response.json();
  expect(item).toMatchObject({ page: number, kind: "area", paperId });
  await expect(button(page, "仅保存剪藏")).toHaveCount(0);
  return item.id as string;
}

const card = (page: Page, id: string) => page.locator(`[data-gallery-card="${id}"]`);
async function gallery(page: Page, origin: string) {
  await page.goto(origin + "/library");
  const views = page.getByRole("group", { name: "文献显示方式" });
  await expect(views.getByRole("button")).toHaveCount(3);
  for (const name of ["列表视图", "卡片视图", "图鉴视图"])
    await expect(views.getByRole("button", { name })).toBeVisible();
  await page.locator("[data-library-gallery-tab]").click();
  await expect(page.locator("[data-gallery-masonry]")).toBeVisible();
}

async function sendClip(page: Page, paperId: string, clipId: string) {
  const saved = api(page, "/api/desk", "PATCH");
  await page.locator("[data-lightbox-put-desk]").click();
  const response = await saved;
  expect(response.request().postDataJSON()).toEqual({
    revision: expect.any(Number), change: { action: "add", source: { paperId, clipId } },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const data: DeskSnapshot = await response.json();
  const entry = data.items.find((item) => item.clipId === clipId)!;
  expect(entry).toMatchObject({ paperId, clipId, page: 2, captionZh: caption });
  expect(entry.imageUrl).toContain(`/highlights/${clipId}/image?key=`);
  await expect(page.locator("[data-lightbox-put-desk]")).toBeDisabled();
  return entry;
}

test("crop a real PDF, filter and search the gallery, lock and copy the image, then return to its page", async ({
  page, library: { origin },
}) => {
  const { headers, errors } = await monitor(page, origin);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const paper = await importPaper(page, origin);
  await page.goto(origin + "/reader/" + paper);
  const chart = await crop(page, paper, 2);
  const other = await crop(page, paper, 1);
  // Observe native registrations, leaving the real observer and callbacks in place.
  await page.addInitScript(() => {
    const original = IntersectionObserver.prototype.observe;
    const observers = new Set<IntersectionObserver>();
    const images = new Set<Element>();
    IntersectionObserver.prototype.observe = function (target) {
      if (target.matches("[data-gallery-card] img")) {
        observers.add(this);
        images.add(target);
      }
      return original.call(this, target);
    };
    Reflect.set(window, "clipObservations", () => [observers.size, images.size]);
  });
  await gallery(page, origin);
  await expect(page.locator("[data-gallery-card]")).toHaveCount(2);
  await decoded(card(page, chart).locator("img"));
  await decoded(card(page, other).locator("img"));
  expect(await page.evaluate(() => Reflect.get(window, "clipObservations")())).toEqual([1, 2]);
  await card(page, chart).click();
  const lightbox = page.locator("[data-figure-lightbox]");
  await decoded(lightbox.locator("img"));
  const generated = api(page, "/api/gallery/clips/" + chart + "/caption", "POST");
  await page.locator("[data-lightbox-regen-caption]").click();
  expect(await (await generated).json()).toMatchObject({ offlineFallback: true, clip: { page: 2 } });
  await page.locator("[data-lightbox-edit-caption]").click();
  await page.getByLabel("编辑一句话图注").fill(caption);
  await page.getByLabel("编辑图鉴关键词").fill("沿岸站点，水文");
  const edited = api(page, "/api/gallery/clips/" + chart, "PATCH");
  await page.locator("[data-lightbox-save-caption]").click();
  expect(await (await edited).json()).toMatchObject({ clip: { captionStatus: "manual", captionZh: caption } });
  await expect(lightbox).toContainText("已手动锁定");
  await expect(page.locator("[data-lightbox-regen-caption]")).toBeDisabled();
  const regen = await page.request.post(origin + "/api/gallery/clips/" + chart + "/caption", { headers });
  expect(await regen.json()).toMatchObject({ skippedManual: true, clip: { captionStatus: "manual", captionZh: caption } });
  await page.locator('[data-lightbox-type="chart"]').click();
  await expect(page.locator('[data-lightbox-type="chart"]')).toHaveAttribute("aria-pressed", "true");
  await button(page, "关闭灯箱").click();
  const batch = api(page, "/api/gallery/clips/caption-batch", "POST");
  await page.locator("[data-gallery-batch-caption]").click();
  expect(await (await batch).json()).toMatchObject({ skippedManual: 1, updated: 1, offlineFallback: true });
  await expect(page.locator("[data-gallery-batch-caption]")).toHaveCount(0);
  await page.locator('[data-gallery-pill="chart"]').click();
  await expect(card(page, other)).toHaveCount(0);
  await expect(card(page, chart)).toBeVisible();
  await page.locator('[data-gallery-pill="all"]').click();
  await expect(card(page, other)).toBeVisible();
  const search = page.getByLabel("按印象搜索图鉴");
  await search.fill("沿岸站点");
  await expect(card(page, other)).toHaveCount(0);
  await expect(card(page, chart)).toContainText(caption);
  await search.fill("无匹配材料");
  await expect(card(page, chart)).toHaveCount(0);
  await search.fill("水位曲线");
  await card(page, chart).click();
  await decoded(lightbox.locator("img"));
  const copy = page.waitForResponse((r) =>
    r.url().includes("/highlights/" + chart + "/image") && r.request().resourceType() === "fetch");
  await page.locator("[data-lightbox-copy-image]").click();
  expect((await copy).ok()).toBe(true);
  await expect(lightbox).toContainText("已复制高清图至剪贴板");
  expect(await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType("image/png"));
    return bitmap.width;
  })).toBe(await lightbox.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth));
  await sendClip(page, paper, chart);
  await page.locator("[data-lightbox-jump-pdf]").click();
  await expect(page).toHaveURL(origin + "/reader/" + paper + "?page=2");
  await expect(page.getByLabel("当前页码")).toHaveValue("2");
  await expect(page.locator('[data-pdf-page="2"]').getByText(/Water level/).first()).toBeInViewport();
  expect(errors).toEqual([]);
});

const node = (page: Page, id: string) => page.locator(`[data-board-node="${id}"]`);
const saved = (page: Page) => expect(page.locator('[data-board-save-state="saved"]')).toBeVisible();
const boardPath = "/api/desk/board";
const organizePath = boardPath + "/organize";
const organize = (page: Page, action: string) => page.locator(`[data-board-action="${action}"]`).click();

async function openBoard(page: Page, entry: DeskEntry) {
  await button(page, "手边").click();
  await page.locator('[data-desk-mode-btn="board"]').click();
  await expect(page.locator("[data-board-node]")).toHaveCount(3);
  const clip = node(page, entry.id);
  await decoded(clip.locator("[data-board-clip-card] img"));
  await expect(clip).toContainText(caption);
  await expect(page.locator("[data-board-clip-card]")).toHaveCount(1);
}

async function moveCard(page: Page, item: Locator) {
  await item.hover();
  const box = (await item.boundingBox())!;
  const x = box.x + box.width * 0.55, y = box.y + box.height * 0.07;
  const put = api(page, boardPath, "PUT");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 82, { steps: 12 });
  await page.mouse.up();
  return put;
}

async function checkLayout(page: Page, board: Board) {
  await expect(page.locator('[data-animating="true"]')).toHaveCount(0);
  const rects = await page.locator("[data-board-node]").evaluateAll((cards) =>
    cards.map((card) => {
      const { left, top, right, bottom } = card.getBoundingClientRect();
      return { left, top, right, bottom, id: card.getAttribute("data-board-node") };
    }),
  );
  expect(rects).toHaveLength(board.nodes.length);
  for (const [i, item] of rects.entries()) {
    for (const prior of rects.slice(0, i)) {
      expect(prior.right <= item.left || prior.left >= item.right ||
        prior.bottom <= item.top || prior.top >= item.bottom).toBe(true);
    }
    const groupId = board.nodes.find((n) => n.id === item.id)?.groupId;
    if (!groupId) continue;
    const frame = (await page.locator(`[data-board-group="${groupId}"]`).boundingBox())!;
    expect(item.left).toBeGreaterThan(frame.x);
    expect(item.top).toBeGreaterThan(frame.y + 20);
    expect(item.right).toBeLessThan(frame.x + frame.width);
    expect(item.bottom).toBeLessThan(frame.y + frame.height);
  }
}

test("spatial desk reconciles conflicts, persists links and presents the offline outline in board order", async ({
  page, library: { origin },
}) => {
  const { headers, errors } = await monitor(page, origin);
  const paper = await importPaper(page, origin);
  const second = await importPaper(page, origin, "Rainfall and catchment area");
  await page.goto(origin + "/reader/" + paper);
  const chart = await crop(page, paper, 2);
  const patch = await page.request.patch(origin + "/api/gallery/clips/" + chart, {
    headers, data: { captionZh: caption, clipType: "chart" },
  });
  expect(patch.ok()).toBe(true);
  await gallery(page, origin);
  await card(page, chart).click();
  const clip = await sendClip(page, paper, chart);
  await button(page, "关闭灯箱").click();
  const deskUrl = origin + "/api/desk";
  const entries = async (): Promise<DeskSnapshot> =>
    (await page.request.get(deskUrl, { headers })).json();
  for (const paperId of [second, paper]) {
    const revision = (await entries()).revision;
    const add = await page.request.patch(deskUrl, {
      headers, data: { revision, change: { action: "add", source: { paperId } } },
    });
    expect(add.ok(), await add.text()).toBe(true);
  }
  const plain = (await entries()).items.find((entry) => entry.paperId === paper && !entry.clipId)!;
  const board = async (): Promise<Board> =>
    (await (await page.request.get(origin + boardPath, { headers })).json()).board;
  await openBoard(page, clip);
  const source = node(page, clip.id);
  const target = node(page, plain.id);
  await expect(target).toContainText(title);
  await expect(target.locator("img")).toHaveCount(0);
  const start = (await board()).nodes.find((n) => n.id === clip.id)!;
  expect((await moveCard(page, source)).ok()).toBe(true);
  await saved(page);
  const moved = (await board()).nodes.find((n) => n.id === clip.id)!;
  expect(moved.y).toBeGreaterThan(start.y + 40);
  await source.getByLabel("选择卡片", { exact: true }).click();
  await page.locator("[data-board-add-group]").click();
  const group = page.locator("[data-board-group]");
  await group.getByTitle("点击重命名分区").click();
  await group.getByLabel("分区名称").fill("测站记录");
  await group.getByLabel("分区名称").press("Enter");
  await expect(group).toContainText("测站记录");
  await saved(page);
  await source.hover();
  await source.getByLabel("右侧连线锚点").click();
  await target.hover();
  await target.getByLabel("左侧连线锚点").click();
  await page.getByLabel("连线关系标签").fill("测量依据");
  await page.locator("[data-edge-popover]").getByText("确定").click();
  await saved(page);
  await page.reload();
  await openBoard(page, clip);
  await expect(group).toContainText("测站记录");
  await expect(page.locator("[data-board-edge]")).toHaveCount(1);
  const restored = await board();
  expect(restored.nodes.find((n) => n.id === clip.id)).toMatchObject({
    x: moved.x, y: moved.y, groupId: restored.groups[0].id,
  });
  expect(restored.edges).toMatchObject([{ fromNodeId: clip.id, toNodeId: plain.id, label: "测量依据" }]);

  // A second writer advances the actual SQLite revision before each UI mutation.
  async function renameElsewhere(name: string) {
    const { revision, mode, viewport, nodes, groups, edges } = await board();
    const put = await page.request.put(origin + boardPath, {
      headers, data: { expectedRevision: revision, mode, viewport, nodes, edges,
        groups: groups.map((g) => ({ ...g, title: name })) },
    });
    expect(put.ok(), await put.text()).toBe(true);
  }
  await renameElsewhere("外部修订一");
  expect((await moveCard(page, source)).status()).toBe(409);
  await expect(group).toContainText("外部修订一");
  await expect(page.locator('[data-board-save-state="conflict"]')).toBeVisible();
  await renameElsewhere("外部修订二");
  const stale = api(page, organizePath, "POST");
  await organize(page, "auto_cluster");
  expect((await stale).status()).toBe(409);
  await expect(group).toContainText("外部修订二");
  const clustered = api(page, organizePath, "POST");
  await organize(page, "auto_cluster");
  const result = await (await clustered).json();
  expect(result).toMatchObject({ action: "auto_cluster", offlineFallback: true });
  expect(result.createdGroupCount).toBeGreaterThanOrEqual(2);
  await saved(page);
  await checkLayout(page, await board());
  await source.getByLabel("选择卡片", { exact: true }).click();
  const outlined = api(page, organizePath, "POST");
  await organize(page, "draft_outline");
  const response = await outlined;
  const draft = await response.json();
  expect(draft).toMatchObject({
    action: "draft_outline", offlineFallback: true,
    createdSynthesisNode: { kind: "synthesis_card", citations: [{ paperId: paper, page: 2 }] },
  });
  expect(draft.createdSynthesisNode.markdown).toContain(caption);
  await saved(page);
  const beforeRetry = await board();
  const replay = await page.request.post(origin + organizePath, { headers, data: response.request().postDataJSON() });
  expect(await replay.json()).toMatchObject({
    board: { revision: beforeRetry.revision }, createdSynthesisNode: { id: draft.createdSynthesisNode.id },
  });
  await checkLayout(page, beforeRetry);
  const outline = node(page, draft.createdSynthesisNode.id);
  await outline.getByTitle("点击原地编辑提纲").click();
  await outline.getByLabel("提纲标题").fill("测站水位简报");
  await outline.getByText("保存", { exact: true }).click();
  await saved(page);
  const final = await board();
  expect(final.presentationOrder).toHaveLength(4);
  expect(final.presentationOrder).not.toEqual((await entries()).items.map((i) => i.id).concat(draft.createdSynthesisNode.id));
  const projectedImage = api(page, new URL(clip.imageUrl!, origin).pathname, "GET");
  await organize(page, "start_presentation");
  await expect(page).toHaveURL(origin + "/present");
  const slide = page.locator("[data-present-kind]");
  for (const [index, id] of final.presentationOrder.entries()) {
    if (index) await button(page, "下一份").click();
    await expect(slide).toHaveAttribute("data-present-id", id);
    if (id === clip.id) {
      await expect(slide).toHaveAttribute("data-present-kind", "figure_clip");
      await decoded(slide.locator("img"));
      expect((await projectedImage).url()).toBe(origin + clip.imageUrl);
      await expect(slide.locator("img")).toHaveAttribute("src", /^blob:/);
      await expect(slide).toContainText(caption);
    } else if (id === draft.createdSynthesisNode.id) {
      await expect(slide).toHaveAttribute("data-present-kind", "synthesis_card");
      await expect(slide).toContainText("测站水位简报");
      await expect(slide).toContainText(title + " · 第 2 页");
    } else {
      await expect(slide).toHaveAttribute("data-present-kind", "desk_item");
      await expect(slide.locator("img")).toHaveCount(0);
    }
  }
  await expect(button(page, "下一份")).toBeDisabled();
  expect(errors).toEqual([]);
});
