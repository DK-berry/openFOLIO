import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { annotationToken } from "../../src/shared/pdf-access";

const HAN_RE = /\p{Script=Han}/u;

// Minimal valid 2x2 PNG (blue square) for seeding a real figure clip in Gallery.
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";

function allowedSelfNamesStripped(text: string): string {
  // Strip intentional language self-names and the built-in user direction preset from data/presets/directions.seed.json
  return text
    .replaceAll("评估题名与摘要是否提供可复现性或独立复核的明确证据。", "")
    .replaceAll("可复现研究", "")
    .replaceAll("可复现性", "")
    .replaceAll("简体中文", "");
}

async function assertNoUnintendedHan(page: Page, routeLabel: string) {
  const offenders = await page.evaluate(() => {
    const han = /\p{Script=Han}/u;
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") continue;
      if (parent.closest("[hidden], [aria-hidden='true']")) continue;
      if (
        parent.closest(
          '[lang="zh-CN"], [data-locale-option="zh-CN"], [data-settings-locale-option="zh-CN"]',
        )
      ) {
        continue;
      }
      // External news articles and serendipity papers may carry original-language content;
      // UI chrome, headers, filters, source lists, and controls outside those content cards are strictly checked.
      if (parent.closest('[data-news-card="true"], [data-serendipity-card="true"]')) {
        continue;
      }
      const style = window.getComputedStyle(parent);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const raw = (node.textContent ?? "").trim();
      if (!raw) continue;
      const cleaned = raw.replaceAll("简体中文", "");
      if (han.test(cleaned)) {
        found.push(`${tag}.${parent.className || ""}: ${cleaned.slice(0, 100)}`);
      }
    }
    return found.slice(0, 20);
  });

  const filtered = offenders.filter((line) =>
    HAN_RE.test(allowedSelfNamesStripped(line)),
  );
  expect(
    filtered,
    `Unexpected Han characters in en-US on ${routeLabel}:\n${filtered.join("\n")}`,
  ).toEqual([]);
}

async function seedEnglishPaperWithPdfAndClip(request: APIRequestContext) {
  const title = "Structured Attention Mechanisms for Scientific Literature";
  const doi = "10.1000/bilingual-e2e-paper";
  const imported = await request.post("/api/papers/import", {
    data: {
      title,
      doi,
      lookupRemote: false,
    },
  });
  expect(imported.status()).toBe(201);
  const { paper } = (await imported.json()) as { paper: { id: string } };

  const pdfBuffer = buildFixturePdf([
    `${title}. DOI: ${doi}. This study evaluates structured attention across large document collections.`,
    "Method Overview. Figure 1 shows the multi-stage routing encoder and evidence aggregation block.",
    "Experimental Results. Our method achieves consistent gains across three public benchmarks.",
  ]);

  const uploaded = await request.post(`/api/papers/${paper.id}/download`, {
    multipart: {
      file: {
        name: "bilingual-e2e.pdf",
        mimeType: "application/pdf",
        buffer: pdfBuffer,
      },
    },
  });
  expect(uploaded.ok()).toBeTruthy();

  const clipRes = await request.post(`/api/papers/${paper.id}/highlights/area`, {
    multipart: {
      attachment: annotationToken((await uploaded.json()).paper)!,
      image: {
        name: "figure-1.png",
        mimeType: "image/png",
        buffer: Buffer.from(SAMPLE_PNG_BASE64, "base64"),
      },
      page: "2",
      rects: JSON.stringify([{ x: 0.1, y: 0.15, width: 0.5, height: 0.25 }]),
      color: "#93C5FD",
      annotation: "Figure 1 architecture overview",
      label: "Figure 1",
    },
  });
  expect(clipRes.ok()).toBeTruthy();
  const clip = (await clipRes.json()) as { id: string };

  return { paperId: paper.id, clipId: clip.id, title };
}

test.describe("v0.14.0 bilingual UI end-to-end across all routes", () => {
  test.setTimeout(180_000);

  test("covers all 10 routes in zh-CN and en-US with zero stray Han, bidirectional settings/sidebar sync, and zero errors", async ({
    page,
    context,
    request,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const authErrors: string[] = [];

    await context.addInitScript(() => {
      localStorage.setItem("openfolio:onboarding-dismissed", "1");
      if (!localStorage.getItem("folio-theme")) {
        localStorage.setItem("folio-theme", "light");
      }
    });

    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (entry) => {
      if (entry.type() === "error") consoleErrors.push(entry.text());
    });
    page.on("response", (res) => {
      if (res.status() === 401 || res.status() === 403) {
        authErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    const { paperId } = await seedEnglishPaperWithPdfAndClip(request);

    try {
      // 1. Start in Settings and test bidirectional sync between Settings Language Card & Sidebar switcher
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/settings");
      await expect(
        page.locator('[data-settings-language-card="true"]'),
      ).toBeVisible();

      // Switch to English via Settings Language Card
      await page.locator('[data-settings-locale-option="en-US"]').click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
      await expect(
        page.locator('[data-settings-locale-option="en-US"]'),
      ).toHaveAttribute("aria-checked", "true");
      await expect(
        page.locator('[data-locale-option="en-US"]'),
      ).toHaveAttribute("aria-pressed", "true");

      // Persist across full reload
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
      await expect(
        page.locator('[data-settings-locale-option="en-US"]'),
      ).toHaveAttribute("aria-checked", "true");
      await assertNoUnintendedHan(page, "/settings (en-US)");

      // Switch back to Chinese via Sidebar switcher and verify Settings card syncs
      await page.locator('[data-locale-option="zh-CN"]').click();
      await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
      await expect(page.locator("html")).toHaveAttribute("data-locale", "zh-CN");
      await expect(
        page.locator('[data-settings-locale-option="zh-CN"]'),
      ).toHaveAttribute("aria-checked", "true");

      // Visit core routes in zh-CN
      for (const route of [
        "/triage",
        "/library",
        "/reading-plans",
        "/pulse",
        "/scholars",
        "/venues",
        "/directions",
        "/backfill",
        `/reader/${paperId}`,
        "/present",
      ]) {
        await page.goto(route, { waitUntil: "domcontentloaded" });
        await expect(page.locator("html")).toHaveAttribute("data-locale", "zh-CN");
      }

      // 2. Switch back to English via Settings Language Card and verify all 10 routes have zero unintended Han
      await page.goto("/settings", { waitUntil: "networkidle" });
      await page.locator('[data-settings-locale-option="en-US"]').click();
      await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
      await assertNoUnintendedHan(page, "/settings");

      const workspaceRoutes = [
        "/triage",
        "/reading-plans",
        "/pulse",
        "/scholars",
        "/venues",
        "/directions",
        "/backfill",
      ];
      for (const route of workspaceRoutes) {
        await page.goto(route, {
          waitUntil: route === "/pulse" ? "domcontentloaded" : "networkidle",
        });
        if (route === "/pulse") {
          await page.waitForTimeout(800);
        }
        await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
        await assertNoUnintendedHan(page, route);
      }

      // 3. /library: List, Cards, AND Gallery + Lightbox in en-US
      await page.goto("/library", { waitUntil: "networkidle" });
      await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
      await assertNoUnintendedHan(page, "/library (list)");

      // Switch to Gallery tab and open Lightbox
      const galleryTab = page.locator('[data-library-gallery-tab="true"]');
      await expect(galleryTab).toBeVisible();
      await galleryTab.click();
      const firstCard = page.locator("[data-gallery-card]").first();
      await expect(firstCard).toBeVisible({ timeout: 10_000 });
      await assertNoUnintendedHan(page, "/library (gallery)");

      // Open Figure Lightbox, edit English caption (verifies captionEn save), and check zero stray Han
      await firstCard.click();
      await expect(
        page.locator('[data-lightbox-jump-pdf="true"]'),
      ).toBeVisible();
      await assertNoUnintendedHan(page, "/library (gallery lightbox)");
      await page.locator('[data-lightbox-edit-caption="true"]').click();
      await page
        .getByLabel("Edit one-line caption")
        .fill("Multi-stage routing encoder and evidence aggregation block.");
      await page.locator('[data-lightbox-save-caption="true"]').click();
      await expect(
        page
          .locator('[data-figure-lightbox="true"]')
          .getByText("Multi-stage routing encoder and evidence aggregation block."),
      ).toBeVisible({ timeout: 10_000 });
      await page.getByRole("button", { name: "Close lightbox" }).click();

      // 4. /reader/[id] in en-US
      await page.goto(`/reader/${paperId}`, { waitUntil: "networkidle" });
      await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
      await expect(page.locator('[data-pdf-pane="true"]')).toBeVisible();
      await assertNoUnintendedHan(page, `/reader/${paperId}`);

      // 5. /present in en-US
      await page.goto("/present", { waitUntil: "networkidle" });
      await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");
      await assertNoUnintendedHan(page, "/present");

      // 6. Optional visual screenshot capture when FOLIO_SCREENSHOT_DIR is set
      const shotDir = process.env.FOLIO_SCREENSHOT_DIR;
      if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        const modes = [
          { tag: "1440-light", width: 1440, height: 900, theme: "light" },
          { tag: "1180-dark", width: 1180, height: 760, theme: "dark" },
        ] as const;

        for (const mode of modes) {
          await page.setViewportSize({ width: mode.width, height: mode.height });
          await page.goto("/settings", { waitUntil: "networkidle" });
          await page
            .getByRole("button", {
              name: mode.theme === "dark" ? "Dark" : "Light",
              exact: true,
            })
            .click();
          await expect(page.locator("html")).toHaveAttribute(
            "data-theme",
            mode.theme,
          );

          const targets: Array<[string, string]> = [
            ["triage", "/triage"],
            ["pulse", "/pulse"],
            ["scholars", "/scholars"],
            ["venues", "/venues"],
            ["directions", "/directions"],
            ["backfill", "/backfill"],
            ["settings", "/settings"],
            ["reader", `/reader/${paperId}`],
          ];

          for (const [name, route] of targets) {
            await page.goto(route, {
              waitUntil: route === "/pulse" ? "domcontentloaded" : "networkidle",
            });
            await page.waitForTimeout(route === "/pulse" ? 900 : 350);
            await page.screenshot({
              path: join(shotDir, `${mode.tag}-${name}.png`),
              fullPage: false,
              animations: "disabled",
            });
          }

          // Library List + Cards + Gallery + Lightbox + Desk screenshots
          await page.goto("/library", { waitUntil: "networkidle" });
          await page.getByRole("button", { name: "List view" }).click();
          await page.waitForTimeout(300);
          await page.screenshot({
            path: join(shotDir, `${mode.tag}-library.png`),
            fullPage: false,
            animations: "disabled",
          });
          await page.getByRole("button", { name: "Card view" }).click();
          await page.waitForTimeout(300);
          await page.screenshot({
            path: join(shotDir, `${mode.tag}-library-cards.png`),
            fullPage: false,
            animations: "disabled",
          });
          await page.locator('[data-library-gallery-tab="true"]').click();
          await expect(page.locator("[data-gallery-card]").first()).toBeVisible({
            timeout: 10_000,
          });
          await page.waitForTimeout(300);
          await page.screenshot({
            path: join(shotDir, `${mode.tag}-gallery.png`),
            fullPage: false,
            animations: "disabled",
          });
          await page.locator("[data-gallery-card]").first().click();
          await expect(
            page.locator('[data-lightbox-jump-pdf="true"]'),
          ).toBeVisible({ timeout: 10_000 });
          await page.waitForTimeout(300);
          await page.screenshot({
            path: join(shotDir, `${mode.tag}-lightbox.png`),
            fullPage: false,
            animations: "disabled",
          });
          await page.getByRole("button", { name: "Close lightbox" }).click();

          // Desk panel open screenshot
          const deskBtn = page.getByRole("button", { name: "Desk" }).first();
          if (await deskBtn.isVisible()) {
            await deskBtn.click();
            await page.waitForTimeout(600);
            await page.screenshot({
              path: join(shotDir, `${mode.tag}-desk.png`),
              fullPage: false,
              animations: "disabled",
            });
          }
        }
      }

      // Reset preference back to system so cookie is cleared cleanly
      await page.goto("/settings", { waitUntil: "networkidle" });
      await page.locator('[data-settings-locale-option="system"]').click();
      await expect(
        page.locator('[data-settings-locale-option="system"]'),
      ).toHaveAttribute("aria-checked", "true");
    } finally {
      await request.delete(`/api/papers/import?id=${paperId}`);
    }

    expect(pageErrors, `pageerrors: ${pageErrors.join("; ")}`).toEqual([]);
    expect(consoleErrors, `console errors: ${consoleErrors.join("; ")}`).toEqual([]);
    expect(authErrors, `401/403 responses: ${authErrors.join("; ")}`).toEqual([]);
  });
});
