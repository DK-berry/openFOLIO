import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { buildFixturePdf } from "../fixtures/reader-pdf";

async function paper(request: APIRequestContext) {
  const pdf = buildFixturePdf(["Synthetic sample"], undefined, {
    1: "BT /F1 10 Tf 260 500 Td (y = K + K) Tj ET\nBT /F1 10 Tf 260 460 Td (x = a + b) Tj ET",
  });
  const imported = await request.post("/api/papers/import", {
    multipart: {
      title: "Reader check " + randomUUID(),
      file: { name: "test.pdf", mimeType: "application/pdf", buffer: pdf },
    },
  });
  expect(imported.ok()).toBe(true);
  return (await imported.json()).paper.id as string;
}

const endpoint = { channel: "codex", model: "test-model", effort: "high" };
const initial = {
  id: "a".repeat(64), target: "b".repeat(64), endpoint, label: "codex · test-model",
  ...endpoint, text: "unknown", image: "unknown", request: "untested",
};
const passed = {
  ...initial, id: "c".repeat(64), text: "verified", image: "verified",
  request: "succeeded", checkedAt: "2026-01-01T00:00:00.000Z",
};
async function open(page: Page, id: string) {
  await page.goto("/reader/" + id);
  await page.locator("[data-region-open]").click();
  const dialog = page.locator("dialog[data-region-reader][open]");
  await expect(dialog.locator("[data-symbol=y]")).toBeVisible();
  return dialog;
}

for (const locale of ["zh-CN", "en-US"]) test.describe(locale, () => {
  test.use({ locale, viewport: { width: 375, height: 750 } });
  test("tests the previewed tool once in place, keeps the result and asks separately before sending", async ({ page, request }) => {
    test.setTimeout(75000);
    const en = locale === "en-US";
    const id = await paper(request);
    let who: typeof initial & { reason?: string } = initial;
    const samples: unknown[] = [];
    const sends: { recipient: string; image?: string; mode: string; rect: object }[] = [];
    const release = Promise.withResolvers<void>();
    await page.route("**/api/reader/regions/interpret", async (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: { recipient: who } });
      const body = route.request().postDataJSON();
      sends.push(body);
      return route.fulfill({ json: { insight: { mode: body.mode, intuition: "Existing interpretation", steps: [], symbols: [] } } });
    });
    await page.route("**/api/models/capabilities", async (route) => {
      samples.push(route.request().postDataJSON());
      await release.promise;
      who = passed;
      return route.fulfill({ json: passed });
    });
    try {
      const d = await open(page, id);
      const testButton = d.locator("[data-reader-probe]"), vision = d.locator("[data-analysis=image]");
      expect(samples).toHaveLength(0);
      await expect(testButton).toHaveCount(0);
      await d.getByRole("button", { name: en ? "Zoom" : "放大", exact: true }).click();
      const crop = d.locator("[data-zoom=true]");
      const left = await crop.evaluate((el) => { el.scrollLeft = 70; return el.scrollLeft; });
      expect(left).toBeGreaterThan(0);
      await vision.click();
      const panel = d.locator("[data-analysis-error]");
      await expect(testButton).toHaveText(en ? "Test text and image reading" : "测试读文字和图片");
      await expect(panel).toContainText("OpenAI Codex · test-model");
      await expect(panel).toContainText(en ? "High effort" : "深度");
      await expect(panel).toContainText(en ? "random code" : "随机短码");
      await expect(panel).toContainText(en ? "may use quota" : "可能消耗额度");
      await expect(panel).toContainText(en ? "Images untested" : "图片未实测");
      await testButton.scrollIntoViewIfNeeded();
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
      expect(samples).toHaveLength(0);
      await testButton.evaluate((el) => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
      await expect(d.locator("[data-cancel-probe]")).toBeVisible();
      await expect.poll(() => samples.length).toBe(1);
      expect(samples).toEqual([{ ...endpoint, reader: initial.id }]);
      release.resolve();
      await expect(d.locator("[data-reader-tested]")).toBeVisible();
      await expect(vision).toHaveText(en ? "Send crop" : "确认发送原图");
      expect(sends).toHaveLength(0);
      expect(await crop.evaluate((el) => el.scrollLeft)).toBe(left);
      await vision.click();
      await expect(d.getByText("Existing interpretation", { exact: false })).toBeVisible();
      expect(sends).toHaveLength(1);
      expect(sends[0]).toMatchObject({ recipient: passed.id, mode: "image", image: expect.stringMatching(/^iVBOR/) });
      who = { ...initial, reason: "expired" };
      await vision.click();
      await expect(panel).toContainText(en ? "expired" : "已过期");
      await testButton.click();
      await expect(d.locator("[data-reader-tested]")).toBeVisible();
      await expect(d.getByText("Existing interpretation", { exact: false })).toBeVisible();
      await d.locator("[data-region-close]").click();
      await page.reload();
      await page.locator("[data-region-open]").click();
      await vision.click();
      await expect(vision).toHaveText(en ? "Send crop" : "确认发送原图");
      await expect(testButton).toHaveCount(0);
      expect(samples).toHaveLength(2);
      expect(sends).toHaveLength(1);
    } finally {
      release.resolve();
      await request.delete("/api/papers/import?id=" + id);
    }
  });
});

test("keeps text separate, opens settings in place and rejects stale, failed and late probes", async ({ page, request }) => {
  test.setTimeout(90000);
  const id = await paper(request);
  const other = await paper(request);
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  let who: typeof initial & { reason?: string } = {
    ...initial, reason: "credentials", label: "openai_api · test-model",
    endpoint: { ...endpoint, channel: "openai_api" },
  };
  let samples = 0, sends = 0;
  const started: string[] = [], stopped: string[] = [];
  await page.route("**/api/reader/regions/interpret", (route) => {
    if (route.request().method() !== "GET") sends++;
    return route.fulfill({ json: { recipient: who } });
  });
  await page.route("**/api/models/ollama/tags", (route) => route.fulfill({ json: { reachable: false, models: [] } }));
  await page.route("**/api/models/capabilities*", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { deep: initial, fast: initial } });
    const check = route.request().headers()["x-capability-check"];
    if (route.request().method() === "DELETE") {
      expect(route.request().postData()).toBeNull();
      stopped.push(check);
      return route.fulfill({ json: { ok: true } });
    }
    expect(check).toBeTruthy();
    started.push(check);
    const n = ++samples;
    if (n === 1) return route.fulfill({ status: 500, json: { error: "private" } });
    if (n === 2) who = { ...passed, text: "unknown", image: "unknown", reason: "timeout" };
    if (n === 3) who = { ...passed, image: "unsupported", reason: "imageUnsupported" };
    if (n === 4) who = { ...passed, target: "d".repeat(64) };
    if (n <= 4) return route.fulfill({ json: who });
    await gates[n - 5].promise;
    await route.fulfill({ json: passed }).catch(() => {});
  });
  try {
    const d = await open(page, id);
    const probe = d.locator("[data-reader-probe]"), vision = d.locator("[data-analysis=image]");
    await vision.click();
    await expect(probe).toHaveCount(0);
    await d.locator("[data-reader-configure]").click();
    const settings = page.locator("dialog[data-reader-settings][open]");
    await expect(settings.locator("[data-model-provider-card=openai] input[type=password]")).toBeVisible();
    await expect(settings.locator("[data-model-routing-card]")).toBeVisible();
    who = initial;
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(d.locator("[data-symbol=y]")).toBeVisible();
    await probe.click();
    await expect(d.locator("[data-analysis-error=probeError]")).toBeVisible();
    await expect(d).not.toContainText("private");
    await d.locator("[data-review-tool]").click();
    await probe.click();
    await expect(d.locator("[data-probe-reason=timeout]")).toContainText("超时");
    await probe.click();
    await expect(d.locator("[data-probe-reason=imageUnsupported]")).toContainText("拒绝");
    await expect(probe).toHaveCount(0);
    await expect(vision).toContainText("视觉解读");
    await d.locator("[data-analysis=text]").click();
    await expect(d.locator("[data-analysis=text]")).toContainText("确认仅发文字");
    who = initial;
    await vision.click();
    await probe.click();
    await expect(d.locator("[data-analysis-error=changed]")).toContainText("已变更");
    await expect(vision).toContainText("视觉解读");
    who = initial;
    await d.locator("[data-review-tool]").click();
    await probe.click();
    await expect.poll(() => samples).toBe(5);
    await d.locator("[data-cancel-probe]").click();
    await expect.poll(() => stopped).toEqual([started[4]]);
    gates[0].resolve();
    await expect(d.locator("[data-analysis-error=cancelled]")).toBeVisible();
    await vision.click();
    await probe.click();
    await expect.poll(() => samples).toBe(6);
    await d.locator("[data-region-tab=formula]").last().click();
    await expect.poll(() => stopped).toEqual(started.slice(4));
    gates[1].resolve();
    await expect(d.locator("[data-symbol=x]")).toBeVisible();
    await expect(d.locator("[data-analysis-error]")).toHaveCount(0);
    await vision.click();
    await probe.click();
    await expect.poll(() => samples).toBe(7);
    await open(page, other);
    gates[2].resolve();
    await expect(d.locator("[data-reader-tested], [data-analysis-error], [data-cancel-probe]")).toHaveCount(0);
    await expect(vision).toContainText("视觉解读");
    expect(samples).toBe(7);
    expect(new Set(started).size).toBe(7);
    expect(sends).toBe(0);
  } finally {
    for (const gate of gates) gate.resolve();
    for (const key of [id, other]) await request.delete("/api/papers/import?id=" + key);
  }
});
