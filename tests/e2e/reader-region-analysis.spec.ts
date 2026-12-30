import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test.describe("inline MathML on a narrow screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

  test("accented steps fit vertically and long expressions still pan", async ({ page, request }) => {
    const pdf = buildFixturePdf(["Measures"], undefined, { 1: "BT /F1 10 Tf 260 500 Td (y = w + b) Tj ET" });
    const imported = await request.post("/api/papers/import", {
      multipart: {
        title: "Inline math " + randomUUID(),
        file: { name: "inline.pdf", mimeType: "application/pdf", buffer: pdf },
      },
    });
    expect(imported.ok()).toBe(true);
    const { paper } = await imported.json();
    const expression = "(s_x,m_i) \\xrightarrow[\\text{block } i]{\\widehat{g}_{\\phi}^{(i)}} \\hat{s}_{y,i}";
    const reason = "Compare f_θ̄.";
    const steps = [
      { expression, reason },
      { expression: expression + "+s_i".repeat(30), reason: "" },
    ];
    await page.route("**/api/reader/regions/interpret", (route) =>
      route.fulfill({
        json: route.request().method() === "GET"
          ? { recipient: { id: "a".repeat(64), label: "Fixture", image: "verified", text: "verified" } }
          : { insight: { mode: "image", intuition: reason, steps, symbols: [] } },
      }),
    );
    try {
      await page.goto("/reader/" + paper.id);
      await page.locator("[data-region-open]").tap();
      const dialog = page.locator("dialog[data-region-reader][open]");
      const vision = dialog.locator('[data-analysis="image"]');
      await vision.tap();
      await expect(vision).toContainText("确认发送原图");
      await vision.tap();
      const math = dialog.locator("[data-analysis-step] span:has(> math)");
      await expect(math).toHaveCount(3);
      const accent = math.nth(1).locator("msub mover");
      await expect(accent).toHaveAttribute("aria-label", "θ̄");
      await expect(accent).toHaveText("θ¯");
      const bar = (await accent.locator("mo").boundingBox())!;
      const wrapper = (await math.nth(1).boundingBox())!;
      expect(bar.y).toBeGreaterThanOrEqual(wrapper.y);
      expect(bar.y + bar.height).toBeLessThanOrEqual(wrapper.y + wrapper.height);
      const ranges = await math.evaluateAll((elements) => elements.map((el) => {
        el.scrollTop = el.scrollHeight;
        el.scrollLeft = el.scrollWidth;
        return { x: el.scrollLeft, y: el.scrollTop };
      }));
      expect(ranges.map((range) => range.y)).toEqual([0, 0, 0]);
      expect(ranges.slice(0, 2).map((range) => range.x)).toEqual([0, 0]);
      expect(ranges[2].x).toBeGreaterThan(0);
      const raw = dialog.locator("details").filter({ hasText: "查看或复制推演原文" });
      await raw.locator("summary").tap();
      expect(await raw.locator("pre").first().textContent()).toBe(expression + "\n" + reason);
    } finally {
      await request.delete("/api/papers/import?id=" + paper.id);
    }
  });
});

test("checks capabilities first, binds consent to one mode and discards late results", async ({
  page,
  request,
}) => {
  test.setTimeout(75000);
  const pdf = buildFixturePdf(["Two measurements"], undefined, {
    1: "BT /F1 10 Tf 260 500 Td (y = w + b) Tj ET\nBT /F1 10 Tf 260 460 Td (x = a + b) Tj ET",
  });
  const imported = await request.post("/api/papers/import", {
    multipart: {
      title: "Two measurements " + randomUUID(),
      file: { name: "measurement.pdf", mimeType: "application/pdf", buffer: pdf },
    },
  });
  expect(imported.ok()).toBe(true);
  const { paper } = await imported.json();
  let image = "unknown",
    late = false,
    expired = false;
  const posts: { mode: string; image?: string; consent: boolean }[] = [];
  const pending = Promise.withResolvers<void>();
  // Browser contract test only. No provider or settings are touched.
  await page.route("**/api/reader/regions/interpret", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: {
          recipient: { id: "a".repeat(64), label: "Fixture", text: expired ? "unknown" : "verified", image, reason: expired ? "expired" : undefined },
        },
      });
    const body = route.request().postDataJSON();
    posts.push(body);
    if (!late) return route.fulfill({ json: { unavailable: true, reason: "timeout" } });
    await pending.promise;
    await route
      .fulfill({
        json: { insight: { mode: body.mode, intuition: "Late interpretation", steps: [], symbols: [] } },
      })
      .catch(() => {});
  });
  try {
    await page.goto("/reader/" + paper.id);
    await page.locator("[data-region-open]").click();
    const dialog = page.locator("dialog[data-region-reader][open]");
    const vision = dialog.locator('[data-analysis="image"]'),
      text = dialog.locator('[data-analysis="text"]');
    await vision.click();
    await expect(dialog.locator('[data-analysis-error="unverified"]')).toBeVisible();
    expired = true;
    await vision.click();
    await expect(dialog.locator('[data-analysis-error="probeExpired"]')).toContainText("AI 工具");
    expect(posts).toEqual([]);
    expired = false;
    await text.click();
    await expect(text).toContainText("确认仅发文字");
    expect(posts).toEqual([]);
    await text.click();
    await expect(dialog.locator('[data-analysis-error="timeout"]')).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ mode: "text", consent: true });
    expect(posts[0]).not.toHaveProperty("image");
    image = "verified";
    late = true;
    await vision.click();
    await expect(vision).toContainText("确认发送原图");
    expect(posts).toHaveLength(1);
    await vision.click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1].image).toMatch(/^iVBORw0KGgo/);
    await dialog.locator("[data-region-tab=formula]").last().click();
    await expect(dialog.locator('[data-symbol="x"]')).toBeVisible();
    pending.resolve();
    await expect(dialog.getByText("Late interpretation")).toHaveCount(0);
    await dialog.locator("[data-region-close]").click();
  } finally {
    pending.resolve();
    await request.delete("/api/papers/import?id=" + paper.id);
  }
});

test("compares repeated labels at separate locations and keeps the raw transcription available", async ({
  page,
  request,
}) => {
  test.setTimeout(75000);
  const pdf = buildFixturePdf(["Two coefficients"], undefined, {
    1: "BT /F1 10 Tf 260 500 Td (y = K + K) Tj ET",
  });
  const imported = await request.post("/api/papers/import", {
    multipart: {
      title: "Coefficients " + randomUUID(),
      file: { name: "coefficients.pdf", mimeType: "application/pdf", buffer: pdf },
    },
  });
  expect(imported.ok()).toBe(true);
  const { paper } = await imported.json();
  const reading = "y = K + K";
  const arrow = "\\alpha_{ij}^k \\xrightarrow[k=1]{f_{\\bar{\\theta}}^j} s_x";
  await page.route("**/api/reader/regions/interpret", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: { recipient: { id: "a".repeat(64), label: "agy", image: "verified", text: "verified" } },
      });
    const { rect: r } = route.request().postDataJSON();
    const symbols = [0.43, 0.8].map((x, i) => ({
      label: "K",
      rect: {
        x: r.x + x * r.width,
        y: r.y + 0.25 * r.height,
        width: r.width * 0.1,
        height: r.height * 0.5,
      },
      dimension: "",
      meaning: i ? "Second coefficient" : "First coefficient",
      purpose: "",
    }));
    return route.fulfill({
      json: {
        insight: {
          mode: "image",
          intuition: "Example $K$".repeat(18),
          reading,
          symbols,
          steps: [{ expression: "\\frac{1}{K}", reason: arrow }],
        },
      },
    });
  });
  try {
    await page.goto("/reader/" + paper.id);
    await page.locator("[data-region-open]").click();
    const d = page.locator("dialog[data-region-reader][open]");
    const vision = d.locator('[data-analysis="image"]');
    await vision.click();
    await expect(d.getByText(/Google Antigravity/)).toBeVisible();
    await vision.click();
    await expect(d.locator("[data-reading] math")).toBeVisible();
    await expect(d.locator("details pre").first()).toHaveText(reading);
    const step = d.locator("[data-analysis-step]");
    await expect(step.locator("munderover > mo")).toHaveText("⟶");
    await expect(step).not.toContainText("\\xrightarrow");
    const raw = d.locator("details").filter({ hasText: "查看或复制推演原文" });
    await raw.locator("summary").click();
    await expect(raw.locator("pre")).toBeVisible();
    expect(await raw.locator("pre").textContent()).toBe("\\frac{1}{K}\n" + arrow);
    await raw.locator("summary").click();
    await d.getByRole("button", { name: /已对照原图/ }).click();
    const ks = d.locator('[data-symbol="K"]');
    await expect(ks).toHaveCount(2);
    await expect(d.locator("section h3 mfrac")).toBeVisible();
    const mark = d.locator('[data-zoom] button[aria-pressed="true"]');
    await ks.first().click();
    await expect(mark).toBeInViewport();
    const x = (await mark.boundingBox())!.x;
    await ks.last().click();
    await expect(mark).toBeInViewport();
    expect((await mark.boundingBox())!.x).toBeGreaterThan(x);
    await expect(ks.last()).not.toContainText("2/2");
    await expect(ks.last()).toContainText("第 2 处");
    await expect(ks.last()).toHaveAccessibleName(/K.*第 2 处/);
    await expect(mark).toHaveAccessibleName(/K.*第 2 处/);
    await ks.first().focus();
    await page.keyboard.press("Enter");
    await expect(ks.first()).toHaveAttribute("aria-pressed", "true");
    await expect(mark).toHaveAccessibleName(/K.*第 1 处/);
    expect((await mark.boundingBox())!.x).toBeCloseTo(x, 0);
    await d.getByRole("button", { name: "恢复本机识别" }).click();
    await expect(d.locator('[data-symbol="y"]')).toBeVisible();
  } finally {
    await request.delete("/api/papers/import?id=" + paper.id);
  }
});
