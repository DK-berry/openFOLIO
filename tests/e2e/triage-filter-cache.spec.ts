import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { RADAR_PAGE_SIZE } from "@/shared/radar-feed-contract";

async function add(request: APIRequestContext, title: string, aiScore: number): Promise<string> {
  const added = await request.post("/api/radar", { data: {
    title, authors: [], uniqueKey: "title:" + crypto.randomUUID(),
    externalUrl: "https://example.org/" + crypto.randomUUID(), aiScore,
  } });
  expect(added.status()).toBe(201);
  return (await added.json()).id;
}

for (const scenario of ["dismiss", "save", "undo", "undo in new scope", "late write", "late page"] as const) {
  test("filtered review survives sidebar navigation: " + scenario, async ({ page, request }) => {
    await page.setViewportSize({ width: 1420, height: 860 });
    const restored = scenario === "undo" || scenario === "undo in new scope";
    const save = scenario === "save" || restored;
    const ids: string[] = [];
    let paper: string | undefined;
    const writing = Promise.withResolvers<void>();
    const releaseWrite = Promise.withResolvers<void>();
    const snapshot = Promise.withResolvers<void>();
    const releasePage = Promise.withResolvers<void>();
    const query = page.getByRole("searchbox", { name: "搜索论文" });
    const inbox = page.getByRole("button", { name: "待看", exact: true });
    const nav = page.locator('.sidebar a[href="/triage"]');
    const badge = nav.locator(".nav-badge");
    const active = page.locator("[data-active-slide=true][data-paper-id]");
    const counter = page.locator("[data-feed-counter=true]");
    const list = page.locator("[data-queue-id]");
    const undo = page.getByRole("button", { name: "撤销", exact: true });
    const libraryCount = async () => (await (await request.get("/api/papers/count")).json()).total;
    const before = await libraryCount();
    const toLibrary = async () => {
      await page.locator('.sidebar a[href="/library"]').click();
      await expect(page).toHaveURL(/\/library$/);
    };
    const allReceived = async () => {
      await page.locator("header .popover-btn").click();
      await page.getByRole("button", { name: "全部已推论文" }).click();
      await page.locator("header .popover-btn").click();
    };
    const shot = async (name: string) => {
      if (process.env.CAPTURE_FIX_SHOTS) await page.screenshot({
        path: join(process.env.CAPTURE_FIX_SHOTS, scenario + "-" + name + ".png"),
      });
    };
    try {
      ids.push(await add(request, "Observation of Gravitational Waves from a Binary Black Hole Merger", 98));
      ids.push(await add(request, "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale", 99));
      const [ligo, image] = ids;
      await page.goto("/triage");
      await expect(counter).toHaveText("1 / 2");
      await expect(badge).toHaveText("2");
      await query.fill("Image");
      await expect(counter).toHaveText("1 / 1");
      await expect(active).toHaveAttribute("data-paper-id", image);
      await expect(page).not.toHaveURL(/Image/);
      const path = "/api/radar/" + image + "/triage";
      if (scenario === "late write" || scenario === "late page") {
        await page.route("**" + path, async (route) => {
          writing.resolve();
          await releaseWrite.promise;
          await route.continue();
        });
      }
      const written = page.waitForResponse((r) => r.url().endsWith(path));
      await active.getByRole("button", { name: save ? "先收藏" : "不感兴趣" }).click();
      if (save) await page.getByRole("button", { name: "★★ 重点参考", exact: true }).click();
      await expect(inbox).toHaveText("待看0");
      if (scenario === "late write") {
        await writing.promise;
        await toLibrary();
      } else if (scenario === "late page") {
        // Read a different queue before the write, deliver it after the write.
        await writing.promise;
        await query.clear();
        await expect(active).toHaveAttribute("data-paper-id", ligo);
        let firstPage = true;
        await page.route("**/api/radar?stream=all&status=new&*", async (route) => {
          if (!firstPage) return route.continue();
          firstPage = false;
          const stale = await route.fetch();
          expect((await stale.json()).map((row: { id: string }) => row.id)).toContain(image);
          snapshot.resolve();
          await releasePage.promise;
          await route.fulfill({ response: stale });
        });
        await allReceived();
        await snapshot.promise;
      }
      releaseWrite.resolve();
      const response = await written;
      expect(response.ok()).toBe(true);
      paper = (await response.json()).paper?.id;
      await expect(badge).toHaveText("1");
      if (scenario === "late page") {
        await expect(undo).toBeVisible();
        releasePage.resolve();
        await expect(active).toHaveAttribute("data-paper-id", ligo);
      }
      if (restored) {
        await query.clear();
        await expect(active).toHaveAttribute("data-paper-id", ligo);
        if (scenario === "undo in new scope") {
          const read = page.waitForResponse("**/api/radar?stream=all&status=new&*");
          await allReceived();
          expect((await (await read).json()).map((row: { id: string }) => row.id)).toEqual([ligo]);
          await expect(counter).toHaveText("1 / 1");
        }
        await undo.click();
        await expect(badge).toHaveText("2");
        await expect(active).toHaveAttribute("data-paper-id", image);
      }
      if (scenario !== "late write") await toLibrary();
      await nav.click();
      await expect(inbox).toHaveAttribute("aria-pressed", "true");
      if (!restored && scenario !== "late page") {
        await expect(query).toHaveValue("Image");
        await expect(inbox).toHaveText("待看0");
        if (scenario === "save") await page.getByRole("button", { name: "清空筛选" }).click();
        else await query.clear();
      }
      await expect(query).toHaveValue("");
      const total = restored ? "2" : "1";
      const first = restored ? image : ligo;
      await expect(badge).toHaveText(total);
      await expect(active).toBeVisible();
      await expect.soft(inbox).toHaveText("待看" + total);
      await shot("feed");
      await expect.soft(counter).toHaveText("1 / " + total);
      await expect.soft(active).toHaveAttribute("data-paper-id", first);
      const saved = before + Number(scenario === "save");
      expect(await libraryCount()).toBe(saved);
      const libraryBadge = page.locator('.sidebar a[href="/library"] .nav-badge');
      if (saved) await expect(libraryBadge).toHaveText(saved > 99 ? "99+" : String(saved));
      else await expect(libraryBadge).toHaveCount(0);
      await page.getByRole("button", { name: "列表", exact: true }).click();
      await expect(list.first()).toBeVisible();
      await shot("list");
      await expect.soft(list).toHaveCount(Number(total));
      await expect.soft(list.first()).toHaveAttribute("data-queue-id", first);
      await expect(page.locator("[data-detail-body]")).toContainText(restored ? "Image" : "Gravitational");
      expect((await (await request.get("/api/radar/" + image)).json()).triageStatus)
        .toBe(restored ? "new" : save ? "saved" : "dismissed");
      await page.reload();
      await expect(inbox).toHaveText("待看" + total);
      await expect(badge).toHaveText(total);
      await expect(list).toHaveCount(Number(total));
      await expect(list.first()).toHaveAttribute("data-queue-id", first);
      await shot("reload");
    } finally {
      releaseWrite.resolve();
      releasePage.resolve();
      if (paper) await request.delete("/api/papers/" + paper);
      for (const id of ids) await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
    }
  });
}

test("filtering down to an unloaded paper also corrects the first page total", async ({ page, request }) => {
  const ids: string[] = [];
  try {
    ids.push(await add(request, "Image Transformer", 80));
    for (let i = 0; i < RADAR_PAGE_SIZE; i++) ids.push(await add(request, "Gravity study " + i, 99));
    const inbox = page.getByRole("button", { name: "待看", exact: true });
    const query = page.getByRole("searchbox", { name: "搜索论文" });
    const nav = page.locator('.sidebar a[href="/triage"]');
    const initial = page.waitForResponse("**/api/radar?stream=latest&status=new&*");
    await page.goto("/triage");
    await expect(inbox).toHaveText("待看" + ids.length);
    expect((await (await initial).json()).map((row: { id: string }) => row.id)).not.toContain(ids[0]);
    await query.fill("Image");
    const active = page.locator("[data-active-slide=true][data-paper-id]");
    await expect(active).toHaveAttribute("data-paper-id", ids[0]);
    await active.getByRole("button", { name: "不感兴趣" }).click();
    await expect(nav.locator(".nav-badge")).toHaveText(String(RADAR_PAGE_SIZE));
    await page.locator('.sidebar a[href="/library"]').click();
    await expect(page).toHaveURL(/\/library$/);
    await nav.click();
    await expect(query).toHaveValue("Image");
    await query.clear();
    await expect(inbox).toHaveText("待看" + RADAR_PAGE_SIZE);
    await expect(page.locator("[data-feed-counter]")).toHaveText("1 / " + RADAR_PAGE_SIZE);
    await page.getByRole("button", { name: "列表", exact: true }).click();
    await expect(page.locator("[data-queue-id]")).toHaveCount(RADAR_PAGE_SIZE);
    await expect(page.getByRole("button", { name: "下一页" })).toHaveCount(0);
  } finally {
    for (const id of ids) await request.post("/api/radar/" + id + "/triage", { data: { action: "dismiss" } });
  }
});
