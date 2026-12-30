import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

async function capture(page: Page, name: string) {
  if (process.env.CAPTURE_FIX_SHOTS)
    await page.screenshot({ path: join(process.env.CAPTURE_FIX_SHOTS, name + ".png"), animations: "disabled" });
}

for (const action of ["save", "dismiss", "filtered"] as const) {
  test("A finished radar queue stays in its group after " + action + ", reload and new arrivals", async ({ page, request }) => {
    const narrow = action === "save";
    const filtered = action === "filtered";
    await page.setViewportSize(narrow ? { width: 375, height: 750 } : { width: 820, height: 580 });
    await page.emulateMedia({ reducedMotion: narrow ? "reduce" : "no-preference" });
    const ids: string[] = [];
    const papers = new Set<string>();
    const word = "Pending" + action;
    async function add(title: string) {
      const result = await request.post("/api/radar", { data: {
        title: word + " " + title, authors: [], uniqueKey: "title:" + crypto.randomUUID(),
        externalUrl: "https://example.org/" + crypto.randomUUID(), aiScore: 90 + ids.length,
      } });
      expect(result.status()).toBe(201);
      const id: string = (await result.json()).id;
      ids.push(id);
      return id;
    }
    const active = page.locator("[data-active-slide=true][data-paper-id]");
    const pending = page.getByRole("button", { name: "待看", exact: true });
    const search = page.getByRole("searchbox", { name: "搜索论文" });
    async function review(id: string) {
      await expect(active).toHaveAttribute("data-paper-id", id);
      const response = page.waitForResponse((r) => r.url().endsWith("/api/radar/" + id + "/triage") &&
        r.request().method() === "POST");
      await active.getByRole("button", { name: narrow ? "先收藏" : "不感兴趣" }).click();
      if (narrow) await page.getByRole("button", { name: "★★ 重点参考", exact: true }).click();
      const result = await response;
      expect(result.ok()).toBeTruthy();
      const paper = (await result.json()).paper;
      if (paper) papers.add(paper.id);
    }
    try {
      const second = await add("Second");
      const first = await add("First");
      await page.goto("/triage");
      if (filtered) {
        await search.fill("Unrelated");
        await expect(page.getByText("没有符合条件的论文")).toBeVisible();
        await page.goto("/triage?from=today");
        await search.fill(word);
        await expect(page).toHaveURL(/from=today/);
      }
      await expect(page.locator("[data-feed-counter=true]")).toHaveText("1 / 2");
      if (narrow) {
        await review(first);
        await page.getByRole("button", { name: "撤销" }).click();
        await expect(page.getByText("已撤销")).toBeVisible();
        await expect(active).toHaveAttribute("data-paper-id", first);
        await page.getByRole("button", { name: "下一篇" }).click();
        await expect(page).toHaveURL(new RegExp("item=" + second));
        await review(second);
      } else {
        await active.locator("[data-perspective-tab=model]").click();
        await expect(page).toHaveURL(/view=model/);
        await review(first);
      }
      const last = narrow ? first : second;
      await expect(active).toHaveAttribute("data-paper-id", last);
      await expect(page).toHaveURL(new RegExp("item=" + last));
      const link = page.url();
      await review(last);
      if (!filtered)
        await expect(page.locator("[data-completion-slide=true]")).toHaveAttribute("data-active-slide", "true");
      else await expect(page.getByText("没有符合条件的论文")).toBeVisible();
      await expect(pending).toContainText("0");
      await capture(page, action + "-done");
      if (!filtered) {
        await expect(page.locator("[data-completion-slide=true]")).not.toContainText(/下次|自动巡检已开启|20:00/);
        const undo = page.locator(".toast-region").filter({ has: page.getByRole("button", { name: "撤销" }) });
        await expect(undo).toBeVisible();
        const covered = await undo.evaluate((region) => {
          const toast = region.getBoundingClientRect();
          return Array.from(document.querySelectorAll(
            "main header button, main .toolbar button, [data-completion-slide=true] button",
          )).filter((button) => {
            const rect = button.getBoundingClientRect();
            return rect.width && rect.height && rect.right > toast.left && rect.left < toast.right &&
              rect.bottom > toast.top && rect.top < toast.bottom;
          }).map((button) => button.getAttribute("aria-label") || button.textContent);
        });
        expect(covered).toEqual([]);
      }
      for (let i = 0; i <= 2; i++) {
        if (i) {
          await page.reload();
          await expect(pending).toContainText("0");
          await expect(page.locator("main")).toContainText(/待审阅队列已清空|没有符合条件的论文|First|Second/);
          await capture(page, action + "-reload-" + i);
        }
        const params = new URL(page.url()).searchParams;
        expect.soft([...params.keys()].filter((key) => ["item", "view", "slide"].includes(key))).toEqual([]);
        await expect(pending).toHaveAttribute("aria-pressed", "true");
        await expect(active).toHaveCount(0);
        if (filtered) {
          expect(params.get("from")).toBe("today");
          expect(page.url()).not.toContain(word);
          await expect(search).toHaveValue(word);
        }
      }
      const next = await add("New arrival");
      await page.reload();
      await expect(active).toHaveAttribute("data-paper-id", next);
      await expect(active).toContainText(word + " New arrival");
      await expect(pending).toHaveAttribute("aria-pressed", "true");
      await capture(page, action + "-arrival");
      await page.goto(link);
      await expect(active).toHaveAttribute("data-paper-id", last);
      await expect(page.getByRole("button", { name: narrow ? "已收藏" : "不看了", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
      if (filtered) {
        await page.goto("/triage");
        await expect(search).toHaveValue("Unrelated");
      }
    } finally {
      for (const id of papers) await request.delete("/api/papers/" + id);
      for (const id of ids)
        await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
    }
  });
}

test("Choosing an already empty group discards the previous saved paper", async ({ page, request }) => {
  const papers: string[] = [];
  const ids: string[] = [];
  try {
    for (const title of ["GroupChoice A", "GroupChoice B"]) {
      const added = await request.post("/api/radar", { data: {
        title, authors: [], uniqueKey: "title:" + crypto.randomUUID(),
        externalUrl: "https://example.org/" + crypto.randomUUID(), aiScore: 98,
      } });
      expect(added.status()).toBe(201);
      const { id } = await added.json();
      ids.push(id);
      const saved = await request.post("/api/radar/" + id + "/triage", { data: { action: "save" } });
      papers.push((await saved.json()).paper.id);
    }
    await page.goto("/triage");
    const search = page.getByRole("searchbox", { name: "搜索论文" });
    const searched = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/radar" && r.request().headers()["x-folio-query"] === "GroupChoice");
    await search.fill("GroupChoice");
    await searched;
    for (const group of ["稍后看", "待看"]) {
      await page.getByRole("button", { name: "已收藏", exact: true }).click();
      const counter = page.locator("[data-feed-counter=true]");
      await expect(counter).toHaveText("1 / 2");
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(counter).toHaveText("2 / 2");
      await expect(page).toHaveURL(/item=/);
      const selected = page.getByRole("button", { name: group, exact: true });
      await selected.click();
      await expect(page.getByText("没有符合条件的论文")).toBeVisible();
      expect.soft(new URL(page.url()).searchParams.has("item")).toBe(false);
      await capture(page, "empty-" + group);
      await page.reload();
      await expect(page.locator("main")).toContainText(/没有符合条件的论文|GroupChoice [AB]/);
      await capture(page, "empty-reload-" + group);
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await expect(search).toHaveValue("GroupChoice");
      await expect(page.getByText("没有符合条件的论文")).toBeVisible();
      await expect(page).not.toHaveURL(/item=|view=|slide=|GroupChoice/);
    }
  } finally {
    for (const id of papers) await request.delete("/api/papers/" + id);
    for (const id of ids)
      await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
  }
});

for (const group of ["已收藏", "不看了"]) {
  test("Radar switch preserves the selected paper in " + group + " and forgets it on zero matches", async ({ page, request }) => {
    const entries = new Map<string, { title: string; paper?: string }>();
    try {
      const query = "ModeChoice" + (group === "已收藏" ? "Saved" : "Dismissed");
      for (const suffix of ["Alpha", "Beta"]) {
        const title = query + " " + suffix;
        const added = await request.post("/api/radar", { data: {
          title, authors: [], uniqueKey: "title:" + crypto.randomUUID(),
          externalUrl: "https://example.org/" + crypto.randomUUID(), aiScore: 96,
        } });
        expect(added.status()).toBe(201);
        const { id } = await added.json();
        const change = await request.post("/api/radar/" + id + "/triage",
          { data: { action: group === "已收藏" ? "save" : "dismiss" } });
        expect(change.ok()).toBeTruthy();
        const paper = (await change.json()).paper?.id;
        entries.set(id, { title, paper });
        if (paper) {
          const uploaded = await request.post("/api/papers/" + paper + "/download", { multipart: {
            file: { name: "fixture.pdf", mimeType: "application/pdf", buffer: buildFixturePdf([title]) },
          } });
          expect(uploaded.ok()).toBeTruthy();
        }
      }
      const today = group === "不看了";
      await page.goto(today ? "/triage?from=today" : "/triage");
      const search = page.getByRole("searchbox", { name: "搜索论文" });
      const filtered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/radar" &&
        r.request().headers()["x-folio-query"] === query);
      await search.fill(query);
      await filtered;
      const tab = page.getByRole("button", { name: group, exact: true });
      await tab.click();
      await expect(page.locator("[data-feed-counter=true]")).toHaveText("1 / 2");
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(page.locator("[data-feed-counter=true]")).toHaveText("2 / 2");
      const id = (await page.locator("[data-active-slide=true]").getAttribute("data-paper-id"))!;
      const { title, paper } = entries.get(id)!;
      await expect(page).toHaveURL(new RegExp("item=" + id));
      await capture(page, group + "-card");
      await page.getByRole("button", { name: "列表", exact: true }).click();
      const checkList = async () => {
        await expect(page.locator("[data-queue-id][aria-current=true]")).toHaveAttribute("data-queue-id", id);
        await expect(page.locator("[data-detail-body]")).toContainText(title);
        await expect(page).toHaveURL(new RegExp("item=" + id));
      };
      await expect(page.locator("[data-detail-body]")).toBeVisible();
      await capture(page, group + "-list");
      await checkList();
      if (paper) {
        await page.getByRole("button", { name: "打开阅读器" }).click();
        await expect(page).toHaveURL("/reader/" + paper);
        await expect(page.locator('[data-pdf-page="1"]')).toContainText(title);
        await page.getByRole("link", { name: "返回待审阅", exact: true }).click();
        await checkList();
      }
      await page.reload();
      await checkList();
      if (today) {
        await page.getByRole("button", { name: "刷流", exact: true }).click();
        await expect(page.locator("[data-active-slide=true]")).toHaveAttribute("data-paper-id", id);
      }
      await search.fill("NoResultsHere");
      for (let i = 0; i < 3; i++) {
        if (i) await page.reload();
        await expect(page.getByText("没有符合条件的论文")).toBeVisible();
        await expect(search).toHaveValue("NoResultsHere");
        await expect(tab).toHaveAttribute("aria-pressed", "true");
        await expect(page).not.toHaveURL(/item=|view=|slide=|NoResultsHere/);
      }
      await search.fill(query);
      await expect(page.locator(today ? "[data-active-slide=true]" : "[data-detail-body]")).toContainText(query);
    } finally {
      for (const [id, { paper }] of entries) {
        if (paper) await request.delete("/api/papers/" + paper);
        await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
      }
    }
  });
}
