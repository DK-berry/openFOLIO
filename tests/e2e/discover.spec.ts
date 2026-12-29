import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { annotationToken } from "../../src/shared/pdf-access";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const pdf = (text: string[]) => ({
  name: "observations.pdf",
  mimeType: "application/pdf",
  buffer: buildFixturePdf(text),
});

async function upload(page: Page, pages: string[]) {
  const response = await page.request.post("/api/papers/import", {
    multipart: { title: "Observations " + randomUUID(), file: pdf(pages) },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).paper;
}

test("opens two physical pages, explores, returns in place and disables passive hints", async ({ page }) => {
  test.setTimeout(90_000);
  const key = "sensor" + randomUUID().slice(0, 8);
  const title = "Two streams are combined through gated fusion in " + key + ".";
  const right = await upload(page, ["Observations.", "Site selection.", "Figure 4: " + title]);
  const left = await upload(page, ["Overview.", title]);
  await page.setViewportSize({ width: 1440, height: 860 });
  const writes: string[] = [];
  const requests: string[] = [];
  await page.addInitScript(() => {
    window.addEventListener("folio:temporary-session", (event) => {
      const { action, temporarySessionId } = (event as CustomEvent).detail;
      document.documentElement.dataset.lastSession = action + ":" + temporarySessionId;
    });
  });
  page.on("request", (request) => {
    if (request.url().endsWith("/api/desk") && request.method() === "PATCH")
      writes.push(
        request.postDataJSON().change.action + ":" + request.headers()["x-folio-temporary-session"],
      );
    if (request.method() !== "GET" && request.method() !== "HEAD" && request.url().includes("/api/"))
      requests.push(request.url().split("/api/")[1] + " " + (request.postData() ?? ""));
  });
  await page.goto("/reader/" + left.id + "?page=2");
  const pane = page.locator("[data-pdf-pane]");
  const scroll = () => pane.evaluate((el) => el.scrollTop);
  const hint = page.locator("[data-discover-pair]");
  await expect(hint).toBeVisible({ timeout: 20_000 });
  const original = await scroll();
  requests.length = 0;
  await hint.click();
  const dialog = page.locator("[data-discover-dialog]");
  const id = await dialog.getAttribute("data-temporary-session");
  expect(id).toBeTruthy();
  await expect(page.locator("html")).toHaveAttribute("data-last-session", "enter:" + id);
  for (const pageNumber of [2, 3]) {
    await expect(
      dialog.locator('[data-located="true"][data-discover-page="' + pageNumber + '"] canvas'),
    ).toBeVisible({ timeout: 20_000 });
  }
  await expect(dialog).toContainText(right.title);
  await dialog.getByRole("button", { name: "继续探索" }).first().click();
  const hit = dialog.locator("[data-discover-hit]").filter({ hasText: right.title }).first();
  await expect(hit).toBeVisible();
  const aside = hit.locator("[data-discover-aside]");
  await aside.click();
  await hit.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(aside).not.toHaveAttribute("aria-label", "撤销");
  expect(writes).toEqual(["add:" + id, "remove:" + id]);
  await hit.getByRole("button", { name: "并排看原页" }).click();
  await expect(dialog).toHaveAttribute("data-temporary-session", id!);
  await dialog.getByRole("button", { name: "返回", exact: true }).click();
  await expect(hit).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(scroll).toBe(original);
  await expect(page.locator("html")).toHaveAttribute("data-last-session", "leave:" + id);
  expect(requests.some((value) => value.includes(id!))).toBe(true);
  expect(requests.some((value) => /profile|interest|\/chat|action":"public|\/position/.test(value))).toBe(
    false,
  );
  await page.locator("[data-reader-echo-btn]").click();
  await page.getByLabel("提示本页相关收藏").uncheck();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await page.locator("[data-reader-echo-btn]").click();
  await expect(page.getByLabel("提示本页相关收藏")).not.toBeChecked();
});

test("a remembered figure remains local and an obsolete hit cannot open the replacement", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const key = "observation" + randomUUID().slice(0, 8);
  const item = await upload(page, [
    "A separate observation.",
    "Figure 2: " + key + " is a two-branch gated network.",
  ]);
  const calls: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/reader/discover")) calls.push(req.postData() ?? "");
  });
  await page.goto("/library");
  await page.locator("[data-discover-open]").first().click();
  const dialog = page.locator("[data-discover-dialog]");
  await dialog.getByLabel("描述你记得的内容").fill("记得 2019 年的双分支门控图 " + key);
  await dialog.getByRole("button", { name: "查找", exact: true }).click();
  const hit = dialog.locator("[data-discover-hit=figure]").filter({ hasText: item.title });
  await expect(hit).toHaveAttribute("data-page", "2", { timeout: 20_000 });
  await dialog.locator("summary").click();
  await expect(dialog.getByLabel("准备发送的检索词")).toBeVisible();
  expect(calls.some((body) => body.includes('"action":"public"'))).toBe(false);
  const updated = await page.request.post("/api/papers/" + item.id + "/download", {
    multipart: { replacePdf: annotationToken(item)!, file: pdf(["Unrelated text.", "A different result."]) },
  });
  expect(updated.ok()).toBe(true);
  await hit.getByRole("button", { name: "看原页", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("无法核对附件版本");
  await expect(dialog.locator("[data-located=true]:visible")).toHaveCount(0);
});

test("area handoff uses text inside the box and carries the caller's temporary session", async ({ page }) => {
  test.setTimeout(60_000);
  const first = "Two branches and gated fusion for " + randomUUID().slice(0, 8);
  const item = await upload(page, [
    first + " with observations in a second line. Unrelated subject.",
    "Other page.",
  ]);
  const temporarySessionId = randomUUID();
  await page.goto("/reader/" + item.id + "?page=1");
  await page.locator("[data-reader-echo-btn]").waitFor();
  const detail = {
    paperId: item.id,
    page: 1,
    attachment: annotationToken(item),
    kind: "area",
    temporarySessionId,
    rect: { x: 0.04, y: 0.065, width: 0.9, height: 0.031 },
  };
  const selected = page.waitForRequest(
    (req) => req.url().endsWith("/api/reader/discover") && req.postDataJSON().mode === "similar",
  );
  await page.evaluate((data) => {
    window.dispatchEvent(new CustomEvent("folio:explore", { detail: data }));
  }, detail);
  const request = await selected;
  expect(request.headers()["x-folio-temporary-session"]).toBe(temporarySessionId);
  expect(request.postDataJSON().query).toContain(first);
  expect(request.postDataJSON().query).not.toContain("Unrelated subject");
  const dialog = page.locator("[data-discover-dialog]");
  await expect(dialog).toHaveAttribute("data-temporary-session", temporarySessionId);
  await dialog.getByRole("button", { name: /原页 · 物理页 1/ }).click();
  await expect(dialog.locator("[data-located=true]:visible canvas")).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});
