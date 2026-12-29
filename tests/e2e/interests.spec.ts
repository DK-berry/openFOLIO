import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { sql } from "drizzle-orm";
import { expect, test, type Page } from "@playwright/test";
import { openRepository } from "@/server/db";
import { venues } from "@/server/db/schema";
import { directionInput } from "@/shared";
import publicCorpus from "../unit/fixtures/interest-replay-public.json";

const SHOTS_DIR = process.env.CAPTURE_INTEREST_SHOTS_DIR?.trim() || "";

async function maybeShot(page: Page, name: string) {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({
    path: join(SHOTS_DIR, name),
    fullPage: false,
  });
}

test("Track D E2E: /triage explainable reasons, cross-route folio:interest-signal, /settings control center, pause/undo, dark mode & bilingual zh-CN/en-US", async ({
  page,
}) => {
  const dbPath = process.env.FOLIO_DB_PATH;
  test.skip(!dbPath, "Requires isolated FOLIO_DB_PATH from Playwright config");

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  // Seed isolated E2E DB with real frozen public cross-discipline papers
  const repo = openRepository(dbPath!);
  const todayIso = new Date(Date.now() - 5 * 60_000).toISOString();
  const todayDay = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  try {
    const dir = repo.addDirection(
      directionInput.parse({
        name: "Sequence & Scientific Modeling",
        slug: `track-d-e2e-${Date.now()}`,
        keywords: ["state space", "diffusion", "neural operator", "causal"],
      }),
    );

    const uniqueVenues = [...new Set(publicCorpus.map((p) => p.venue))];
    for (const abbr of uniqueVenues) {
      const vid = `e2e-v-${abbr.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      repo.db
        .insert(venues)
        .values({
          id: vid,
          abbr,
          fullName: abbr,
          kind: abbr === "arXiv" || abbr === "bioRxiv" ? "preprint" : "conference",
          rankSystem: "other",
          rankValue: null,
          connectorType: "openalex",
          connectorConfig: {},
          enabled: true,
          managedBy: "user",
        })
        .onConflictDoNothing()
        .run();
    }

    repo.db.transaction(() => {
      for (const row of publicCorpus) {
        const vid = `e2e-v-${row.venue.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
        repo.db.run(sql`
          INSERT OR REPLACE INTO radar_items (
            id, unique_key, title, authors_json, abstract, published_at, doi,
            external_url, citation_count, venue_id, venue_full_name, ai_score,
            matched_direction_ids_json, triage_status, fetched_at
          ) VALUES (
            ${row.id},
            ${row.doi ? `doi:${row.doi}` : `title:${row.id}`},
            ${row.title},
            ${JSON.stringify(row.authors)},
            ${row.abstract},
            ${row.publishedAt},
            ${row.doi},
            ${row.openAlexId},
            ${row.citationCount},
            ${vid},
            ${row.venue},
            ${row.baseScore},
            ${JSON.stringify([dir.id])},
            'new',
            ${todayIso}
          )
        `);
        repo.db.run(sql`
          INSERT OR REPLACE INTO radar_entries (
            id, radar_item_id, stream, day, publication_date, score, recommend_reason,
            direction_ids_json, scholar_ids_json, classic, created_at, updated_at
          ) VALUES (
            ${`e2e-latest-${row.id}`},
            ${row.id},
            'latest',
            ${todayDay},
            ${row.publishedAt},
            ${row.baseScore},
            'Public corpus',
            ${JSON.stringify([dir.id])},
            '[]',
            0,
            ${todayIso},
            ${todayIso}
          )
        `);
      }
    });
  } finally {
    repo.close();
  }

  // 1. Open /triage (zh-CN light) -> cold-start baseline explanation visible
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto("/triage");
  const bar = page.locator('[data-triage-interest-bar="true"]');
  await expect(bar).toBeVisible({ timeout: 15_000 });
  const card = page.locator('[data-active-slide="true"]');
  await expect(bar.locator("[data-interest-explain-toggle], [data-triage-reason-toggle]")).toHaveCount(0);
  await expect(page.locator("[data-interest-explain-toggle]")).toHaveCount(1);
  await expect(card.locator("[data-interest-explain-toggle]")).toBeVisible();
  await expect(card).toContainText("冷启动保底");
  await maybeShot(page, "01-triage-cold-start-zh-light.png");

  // 2. Open lightweight multi-facet reason picker on active paper -> select Model + Experiment
  await card.locator('[data-triage-reason-toggle="true"]').click();
  const picker = page.locator('[data-interest-reason-picker="true"]');
  await expect(picker).toBeVisible();
  await picker.locator('[data-interest-facet-option="model"]').click();
  await picker.locator('[data-interest-facet-option="experiment"]').click();
  await picker.locator('[data-interest-concept-input="true"]').fill("state-space model");
  await maybeShot(page, "02-triage-reason-picker-zh.png");
  await picker.locator('[data-interest-reason-save="true"]').click();

  // Picker closes & button reflects active saved reasons
  await expect(picker).toHaveCount(0);
  await expect(card.locator('[data-triage-reason-toggle="true"]')).toContainText("已标原因");

  // 3. Expand explanation panel -> shows real evidence, source provenance & 1-click correction controls
  await card.locator('[data-interest-explain-toggle="true"]').click();
  const panel = page.locator('[data-interest-explain-panel="true"]');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("推荐解释");
  await maybeShot(page, "03-triage-explanation-panel-zh.png");

  // 4. Verify single global folio:interest-signal listener works on /directions too (cross-route!)
  //    AND temporarySessionId writes 0 rows!
  await page.goto("/directions");
  await expect(page.locator('[data-directions-interest-banner="true"]')).toBeVisible();

  const crossRouteResult = await page.evaluate(async () => {
    const session = document.documentElement.dataset.librarySession!;
    const before = await (
      await fetch("/api/profile/interests", { headers: { "X-Library-Session": session } })
    ).json();

    // Dispatch temporary exploration event (MUST NOT persist!)
    window.dispatchEvent(
      new CustomEvent("folio:interest-signal", {
        detail: {
          signalKind: "figure_zoom",
          radarItemId: "pub-02-ssm-bio",
          kind: "figure",
          page: 2,
          anchorId: "e2e-temp-fig",
          sourceSurface: "parallel_reread",
          temporarySessionId: "e2e-temp-session-1",
        },
      }),
    );

    // Dispatch normal cross-route weak event (MUST persist strictly once!)
    window.dispatchEvent(
      new CustomEvent("folio:interest-signal", {
        detail: {
          signalKind: "formula_revisit",
          radarItemId: "pub-10-fno-physics",
          kind: "formula",
          page: 4,
          anchorId: "e2e-eq-4",
          revisitCount: 2,
          hintText: "Fourier neural operator variational objective",
          sourceSurface: "reader",
        },
      }),
    );

    await new Promise((r) => setTimeout(r, 700));
    const after = await (
      await fetch("/api/profile/interests", { headers: { "X-Library-Session": session } })
    ).json();
    return {
      beforeSignals: before.summary.totalSignals,
      afterSignals: after.summary.totalSignals,
      afterWeak: after.summary.weakSignals,
    };
  });
  expect(crossRouteResult.afterSignals).toBe(crossRouteResult.beforeSignals + 1);
  expect(crossRouteResult.afterWeak).toBe(1);

  // 5. Navigate to /settings?tab=research#interests -> verify Interest Control Center
  await page.locator('[data-directions-interest-banner="true"] a').click();
  const center = page.locator('[data-settings-interests="true"]');
  await expect(center).toBeVisible({ timeout: 10_000 });
  await expect(center.locator('[data-interest-entry-list="true"]')).toBeVisible();

  // Open provenance details on the first entry
  await center.locator('[data-interest-sources-toggle]').first().click();
  await maybeShot(page, "04-settings-interests-zh-light.png");

  // Filter weak only vs explicit only
  await center.locator('[data-interest-strength-filter="weak"]').click();
  await expect(center.locator('[data-interest-entry]')).toHaveCount(1);
  await center.locator('[data-interest-strength-filter="all"]').click();

  // Add manual pinned preference via click-based composer
  await center.locator('[data-interest-add-toggle="true"]').click();
  await center.locator('[data-interest-manual-concept="true"]').fill("conformal prediction");
  await center.locator('[data-interest-manual-submit="true"]').click();
  await expect(center).toContainText("贝叶斯与不确定性量化");

  // Mute one entry, then remove & Undo within 6s
  const firstMute = center.locator('[data-interest-mute-btn]').first();
  await firstMute.click();
  await expect(center.locator('[data-interest-entry][data-muted="true"]').first()).toBeVisible();

  const countBeforeRemove = await center.locator('[data-interest-entry]').count();
  await center.locator('[data-interest-remove-btn]').first().click();
  await expect(center.locator('[data-interest-undo-btn="true"]')).toBeVisible();
  await expect(center.locator('[data-interest-entry]')).toHaveCount(countBeforeRemove - 1);
  await center.locator('[data-interest-undo-btn="true"]').click();
  await expect(center.locator('[data-interest-entry]')).toHaveCount(countBeforeRemove);

  // Toggle Pause Learning on -> verify status strip updates
  const pauseSwitch = center.locator('[data-interest-pause-switch="true"]');
  await pauseSwitch.click();
  await expect(pauseSwitch).toHaveAttribute("aria-checked", "true");
  await expect(center).toContainText("兴趣学习已暂停");

  // Dark mode visual check via real sidebar theme toggle (wait for 160ms button transition)
  await page.getByRole("button", { name: "深色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await center.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await maybeShot(page, "05-settings-interests-zh-dark.png");

  // Resume learning & return to light mode before switching to English
  await pauseSwitch.click();
  await expect(pauseSwitch).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: "浅色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.waitForTimeout(250);

  // 6. Switch UI locale to English (en-US) via real /settings language control
  await page.locator('[data-settings-tab="appearance"]').click();
  await page.locator('[data-settings-locale-option="en-US"]').click();
  await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US", {
    timeout: 10_000,
  });

  // Verify English /settings?tab=research#interests has ZERO untranslated Chinese!
  await page.locator('[data-settings-tab="research"]').click();
  await expect(center).toBeVisible();
  await center.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(center).toContainText("Explainable Interests");
  const centerTextEn = await center.innerText();
  expect(centerTextEn).not.toMatch(/\p{Script=Han}/u);
  await page.waitForTimeout(250);
  await maybeShot(page, "06-settings-interests-en-light.png");

  // Verify English /triage bar, zero <kbd> tags, and live cross-discipline curation elevation
  await page.goto("/triage");
  await expect(bar).toBeVisible();
  await expect(card.locator('[data-interest-explain-toggle="true"]')).toBeVisible();
  const barTextEn = (await bar.innerText()) + (await card.innerText());
  expect(barTextEn).toContain("Interests");
  expect(barTextEn).not.toMatch(/\p{Script=Han}/u);
  await expect(page.locator("kbd")).toHaveCount(0);
  await maybeShot(page, "07-triage-en-light.png");

  // Capture settled dark-mode /triage via real sidebar Dark button with expanded explanation panel
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await card.locator('[data-interest-explain-toggle="true"]').click();
  await expect(page.locator('[data-interest-explain-panel="true"]')).toBeVisible();
  await page.waitForTimeout(300);
  await maybeShot(page, "08-triage-en-dark.png");

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
