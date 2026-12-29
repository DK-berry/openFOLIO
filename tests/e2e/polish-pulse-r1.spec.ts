import { basename, dirname } from "node:path";
import { tmpdir } from "node:os";
import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";

// Run against a dedicated Playwright server whose FOLIO_DB_PATH matches this
// temporary fixture database. The default in-memory server cannot share it.
const fixtureDb = process.env.PLAYWRIGHT_PULSE_DB;
test.skip(!fixtureDb, "Requires a dedicated server with PLAYWRIGHT_PULSE_DB");

const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const offsetDay = (offset: number) =>
  new Date(Date.parse(today) + offset * 86400_000).toISOString().slice(0, 10);
const yesterday = offsetDay(-1);
const older = offsetDay(-2);
const tomorrow = offsetDay(1);
const fact = "研究团队公开了可复核的实验数据和测试环境。";
const makeTime = (day: string) => day + "T01:00:00.000Z";
const cachedTime = new Date().toISOString();

test.beforeAll(() => {
  if (
    !fixtureDb ||
    ![tmpdir(), "/tmp", "/private/tmp"].some(
      (root) => dirname(dirname(fixtureDb)) === root.replace(/\/$/, ""),
    ) ||
    !basename(dirname(fixtureDb)).startsWith("folio-pulse-e2e.") ||
    basename(fixtureDb) !== "fixture.sqlite"
  ) {
    throw new Error(
      "Supply a fresh folio-pulse-e2e.* temporary folder with fixture.sqlite",
    );
  }

  const db = new Database(fixtureDb, { fileMustExist: true });
  try {
    db.transaction(() => {
      const insert = db.prepare(`
        INSERT OR REPLACE INTO news_items
          (id, day, category, headline_zh, summary_zh, commentary_zh,
           source_name, source_url, rank, created_at, first_seen_at, batch_slot, news_kind)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const add = (
        day: string,
        title: string,
        rank: number,
        summary: string | null = fact,
        commentary = "",
        keepNew = false,
      ) => {
        const id = `${day}-${rank}`;
        insert.run(
          id,
          day,
          rank % 2 === 0 ? "学术圈热议" : "模型与架构",
          title,
          summary,
          commentary,
          `测试来源 ${rank}`,
          `https://example.org/${id}`,
          rank,
          makeTime(day),
          keepNew
            ? cachedTime
            : new Date(Date.now() - 6 * 3600_000).toISOString(),
          "06:00",
          "community",
        );
      };
      add(
        today,
        "ICML 公布最佳论文名单",
        1,
        "本届会议公开了获奖论文与评审委员会的评选依据。",
        "最佳论文公开评选依据后，研究团队可以复核委员会如何看待实验复现。",
        true,
      );
      add(today, "DeepSeek 开放新款推理模型权重", 2);
      add(
        today,
        "NVIDIA 公布数据中心 GPU 测试",
        3,
        fact,
        "别急着为「GPU」鼓掌，通稿讲愿景，落地还要看成本、复现与真实留存。",
      );
      add(today, "研究团队开源多模态模型推理基准", 4);
      add(today, "Claude 开始测试跨语言语音接口", 5);
      add(
        today,
        "蔚来 ET5T 正式发布并公布售价",
        6,
        "官方称新车升级了 AI 芯片。",
      );
      add(today, "Mistral 新动态：AI 动态", 7, null);
      add(today, "OpenAI 公布测试版", 8, "终于推出实时 A");
      add(yesterday, "Gemini 开放研究员试用计划", 1);
      add(yesterday, "AI 圈 新动态：AI 动态", 2, null);
      add(older, "Qwen 发布多模态评测框架", 1);
      add(tomorrow, "Anthropic 公布新一轮模型评测", 1);

      for (const day of [today, yesterday]) {
        db.prepare(
          "INSERT OR REPLACE INTO v3_cache (key, value_json, expires_at) VALUES (?, ?, ?)",
        ).run(
          "news:" + day,
          JSON.stringify({
            sourcesChecked: ["量子位", "顶会雷达"],
            failedSources: ["顶会雷达"],
            generatedAt: makeTime(day),
          }),
          "2099-01-01T00:00:00.000Z",
        );
      }
    })();
  } finally {
    db.close();
  }
});

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

const cards = (page: Page) => page.locator("[data-news-card]");
const warning = (page: Page) => page.getByText("部分快报源暂未响应（1 个）");
const dayButton = (page: Page, day: string) =>
  page.locator(`button[data-archive-day="${day}"]`);

for (const [width, height] of [
  [1440, 900],
  [1024, 768],
]) {
  test(`renders daily breakthrough card above academic news cleanly at ${width}×${height}`, async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width, height });
    await page.goto("/pulse");

    const serendipity = page.locator('[data-serendipity-card="true"]');
    const masthead = page.locator('[data-news-masthead="true"]');
    const newsList = page.locator('[data-news-list="true"]');

    await expect(serendipity).toBeVisible();
    await expect(serendipity).toContainText("今日破茧一文");
    await expect(serendipity.locator("[data-originality-type]")).toHaveText(/原创机制|实证发现|理论突破/);
    await expect(serendipity).toContainText("核心原创机制");
    await expect(serendipity).toContainText("给你的研究启发");
    await expect(serendipity.locator("p")).toHaveText([/。$/, /。$/]);
    await expect(
      page.getByRole("heading", { name: "今日学术与前沿热点" }),
    ).toBeVisible();
    await expect(cards(page)).toHaveCount(5);

    // Verify DOM order: serendipity precedes masthead and news list
    const domOrder = await page.evaluate(() => {
      const ser = document.querySelector('[data-serendipity-card="true"]');
      const head = document.querySelector('[data-news-masthead="true"]');
      const list = document.querySelector('[data-news-list="true"]');
      if (!ser || !head || !list) return null;
      return {
        beforeMasthead: Boolean(
          ser.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
        beforeList: Boolean(
          ser.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      };
    });
    expect(domOrder).toEqual({ beforeMasthead: true, beforeList: true });

    // Verify visual vertical order: serendipity sits cleanly above academic news
    const paper = await serendipity.boundingBox();
    const headBox = await masthead.boundingBox();
    const listBox = await newsList.boundingBox();
    const firstCard = await cards(page).first().boundingBox();
    expect(paper).not.toBeNull();
    expect(headBox).not.toBeNull();
    expect(listBox).not.toBeNull();
    expect(firstCard).not.toBeNull();
    expect(paper!.y).toBeLessThan(headBox!.y);
    expect(paper!.y + paper!.height).toBeLessThanOrEqual(headBox!.y);
    expect(paper!.y).toBeLessThan(listBox!.y);
    expect(paper!.y + paper!.height).toBeLessThanOrEqual(firstCard!.y);

    // Keep serendipity compact so the news masthead and first card remain above the fold
    await expect(serendipity).toBeInViewport({ ratio: 1 });
    await expect(masthead).toBeInViewport({ ratio: 1 });
    await expect(cards(page).first()).toBeInViewport({ ratio: 1 });

    // Quality guards: zero car ads, placeholders, fragments, or templated commentary
    await expect(page.getByText(/蔚来|新动态|推出实时 A|别急着为/)).toHaveCount(
      0,
    );
    await expect(page.locator("[data-news-commentary]")).toHaveCount(1);
    await expect(page.locator("kbd")).toHaveCount(0);
    await expect(dayButton(page, today)).toHaveText("今天5");

    // Zero keyboard shortcuts: J/K/S/X must trigger zero navigation, scroll, or mutation
    const beforeKeys = await page.evaluate(() => ({
      url: window.location.href,
      scrollTop: document.querySelector("[class*='scroll']")?.scrollTop ?? 0,
      saved:
        document
          .querySelector('[data-serendipity-save-btn="true"]')
          ?.getAttribute("data-saved") ?? "",
    }));
    for (const key of ["j", "k", "s", "x", "J", "K", "S", "X"]) {
      await page.keyboard.press(key);
    }
    const afterKeys = await page.evaluate(() => ({
      url: window.location.href,
      scrollTop: document.querySelector("[class*='scroll']")?.scrollTop ?? 0,
      saved:
        document
          .querySelector('[data-serendipity-save-btn="true"]')
          ?.getAttribute("data-saved") ?? "",
    }));
    expect(afterKeys).toEqual(beforeKeys);
    await expect(cards(page)).toHaveCount(5);

    await warning(page).click();
    await expect(page.getByText("顶会雷达", { exact: true })).toBeVisible();

    const dot = page.locator('[data-news-new-badge="true"]').first();
    await expect(dot).toBeVisible();
    await expect(page.getByText("NEW", { exact: true })).toHaveCount(0);
    await expect(dot).toHaveCSS("background-color", "rgb(0, 102, 204)");
    // Each news item keeps at most 1 low-saturation meta tag
    const maxTagsPerCard = await cards(page).evaluateAll((els) =>
      Math.max(...els.map((el) => el.querySelectorAll('[data-news-meta-tag="true"]').length)),
    );
    expect(maxTagsPerCard).toBeLessThanOrEqual(1);
    await expect(serendipity).toHaveCSS("background-image", "none");
    await expect(serendipity).toHaveCSS("box-shadow", "none");
    const lightSerBg = await serendipity.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("folio:set-theme", { detail: { theme: "dark" } }),
      ),
    );
    await expect(dot).toHaveCSS("background-color", "rgb(88, 166, 255)");
    await expect(serendipity).toBeVisible();
    await expect(serendipity).toHaveCSS("background-image", "none");
    await expect(serendipity).toHaveCSS("box-shadow", "none");
    const darkSerBg = await serendipity.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    expect(darkSerBg).not.toBe(lightSerBg);
    const darkPaper = await serendipity.boundingBox();
    expect(darkPaper!.y + darkPaper!.height).toBeLessThanOrEqual((await masthead.boundingBox())!.y);

    const title = serendipity.getByRole("heading");
    const firstTitle = await title.innerText();
    const swap = serendipity.getByRole("button", { name: /换一篇|筛选中/ });
    let swaps = 0;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/news/serendipity", async route => {
      if (route.request().method() === "POST") {
        swaps++;
        await pending;
      }
      await route.continue();
    });
    await swap.click();
    await expect(swap).toBeDisabled();
    await expect(swap).toHaveText("筛选中…");
    await swap.evaluate(button => (button as HTMLButtonElement).click());
    release();
    await expect(title).not.toHaveText(firstTitle);
    await expect(swap).toBeEnabled();
    expect(swaps).toBe(1);
    const secondTitle = await title.innerText();

    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("folio:set-theme", { detail: { theme: "light" } }),
      ),
    );
    await expect(dot).toHaveCSS("background-color", "rgb(0, 102, 204)");
    await swap.click();
    await expect(title).not.toHaveText(secondTitle);
    await expect(title).not.toHaveText(firstTitle);
    await expect(serendipity.locator("p")).toHaveText([/。$/, /。$/]);
    expect(swaps).toBe(2);
    expect(errors).toEqual([]);
  });
}

test("keeps archives read-only while today's refresh is in flight", async ({
  page,
  request,
}) => {
  const errors = collectErrors(page);
  const realToday = await (
    await request.get(`/api/news?day=${today}&cachedOnly=1`)
  ).json();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await page.route("**/api/news/refresh", async (route) => {
    started.resolve();
    await finish.promise;
    await route.fulfill({
      json: {
        ...realToday,
        items: [
          { ...realToday.items[0], headlineZh: "ICML 公布修订后的会议安排" },
        ],
      },
    });
  });

  await page.goto("/pulse");
  await expect(warning(page)).toBeVisible();
  await dayButton(page, yesterday).click();
  await expect(cards(page)).toHaveText(/Gemini 开放研究员试用计划/);
  await expect(dayButton(page, yesterday)).toHaveText("昨天1");
  await expect(warning(page)).toHaveCount(0);
  await page.getByRole("button", { name: "更新快报", exact: true }).click();
  await started.promise;
  await dayButton(page, older).click();
  await expect(cards(page)).toHaveText(/Qwen 发布多模态评测框架/);
  finish.resolve();
  await expect(
    page.getByText(`已更新 ${today} 快报（精选 1 条）`),
  ).toBeVisible();
  await expect(dayButton(page, older)).toHaveAttribute("aria-pressed", "true");
  await expect(cards(page)).toHaveText(/Qwen 发布多模态评测框架/);
  const allowRevalidation = Promise.withResolvers<void>();
  await page.route(/\/api\/news\?day=/, async (route) => {
    await allowRevalidation.promise;
    await route.continue();
  });
  try {
    await dayButton(page, yesterday).click();
    await expect(cards(page)).toHaveText(/Gemini 开放研究员试用计划/);
    await expect(warning(page)).toHaveCount(0);
    await dayButton(page, today).click();
    await expect(cards(page)).toHaveText(/ICML 公布修订后的会议安排/);
  } finally {
    allowRevalidation.resolve();
  }
  expect(errors).toEqual([]);
});

test("refreshes Shanghai day keys at midnight and when the window regains focus", async ({
  page,
}) => {
  const errors = collectErrors(page);
  const midnight = Date.parse(today + "T16:00:00.000Z");
  await page.clock.install({ time: midnight - 120_000 });
  await page.goto("/pulse");
  await expect(dayButton(page, today)).toHaveAttribute("aria-pressed", "true");
  await expect(cards(page)).toHaveCount(5);
  await page.clock.fastForward(121_000);
  await expect(dayButton(page, tomorrow)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(cards(page)).toHaveText(/Anthropic 公布新一轮模型评测/);
  const nextDay = offsetDay(2);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const refreshPath = `/api/news?day=${nextDay}`;
  await page.route("**" + refreshPath, async (route) => {
    started.resolve();
    await finish.promise;
    await route.continue();
  }, { times: 1 });
  await page.clock.setFixedTime(midnight + 86400_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  try {
    await expect(dayButton(page, nextDay)).toHaveAttribute("aria-pressed", "true");
    await started.promise;
    const skeleton = page.getByRole("status", { name: "正在载入…" });
    await page.clock.runFor(40);
    await expect(skeleton).toHaveCount(0);
    await page.clock.runFor(330);
    await expect(skeleton).toBeVisible();
    // Today's in-flight refresh must not conceal a cached archive.
    await dayButton(page, tomorrow).click();
    await expect(cards(page)).toHaveText(/Anthropic 公布新一轮模型评测/);
  } finally {
    finish.resolve();
  }
  await dayButton(page, nextDay).click();
  await expect(dayButton(page, nextDay)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("今日快报尚未生成")).toBeVisible();
  expect(errors).toEqual([]);
});
