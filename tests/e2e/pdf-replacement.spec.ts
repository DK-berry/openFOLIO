import { randomUUID } from "node:crypto";
import { expect, test, type Locator } from "@playwright/test";
import { replacementToken } from "../../src/shared/pdf-access";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const file = (title: string) => ({
  name: title + ".pdf", mimeType: "application/pdf", buffer: buildFixturePdf([title, "Evidence"]),
});

for (const english of [false, true]) {
  test(`a transient PDF read failure allows retry or confirmed replacement (${english ? "EN" : "ZH"})`, async ({
    page, request,
  }) => {
    await page.setViewportSize({ width: 1680, height: 960 });
    const { paper } = await (await request.post("/api/papers/import", {
      multipart: { title: "Read retry " + randomUUID(), file: file("Original") },
    })).json();
    const path = "/api/papers/" + paper.id;
    const reader = "/reader/" + paper.id;
    const notes = path + "/notes";
    const scope = (await request.get(notes)).headers()["x-note-library"];
    const note = { markdown: "Original p. 2", revision: 1 };
    const replace = english ? "Replace PDF" : "替换 PDF";
    const cancel = english ? "Cancel" : "取消";
    const retry = english ? "Retry" : "重试加载";
    const alert = page.getByRole("alert").filter({ hasText: retry });
    const confirmation = page.getByRole("dialog", { name: replace });
    const rendered = page.locator('[data-pdf-page="1"]');
    const readFailure = async () => {
      await page.route("**" + path + "/pdf**", (route) => route.fulfill({ status: 503 }), { times: 1 });
      await page.goto(reader);
      await expect(alert).toBeVisible();
      await expect(alert.getByRole("button").first()).toHaveText(retry);
    };
    const choose = async (region: Locator, title: string) => {
      await expect(region.getByRole("button", { name: replace, exact: true })).toBeVisible();
      const chooser = page.waitForEvent("filechooser");
      await region.getByRole("button", { name: replace, exact: true }).click();
      await (await chooser).setFiles(file(title));
      await expect(confirmation).toContainText(title + ".pdf");
      await expect(confirmation).toContainText(english ? "original PDF" : "原 PDF");
      await expect(confirmation).toContainText(english ? "notes" : "笔记");
    };
    const confirm = async (status: number) => {
      const upload = page.waitForResponse("**" + path + "/download");
      await confirmation.getByRole("button", { name: replace, exact: true }).click();
      expect((await upload).status()).toBe(status);
    };
    const writes: string[] = [];
    page.on("request", (r) => { if (r.url().endsWith(path + "/download")) writes.push(r.method()); });
    try {
      expect((await request.put(notes, { data: {
        libraryScope: scope, expectedRevision: 0, markdown: note.markdown,
      } })).status()).toBe(200);
      await page.goto("/library");
      await page.getByRole("button", { name: english ? "EN" : "中文", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", english ? "en" : "zh-CN");
      await readFailure();
      await choose(alert, "Cancelled");
      await confirmation.getByRole("button", { name: cancel }).click();
      await alert.getByRole("button", { name: retry }).click();
      await expect(rendered).toContainText("Original");
      expect(writes).toEqual([]);

      await readFailure();
      await choose(alert, "Confirmed");
      await confirm(200);
      await expect(rendered).toContainText("Confirmed");
      const current = await (await request.get(path)).json();
      await readFailure();
      await choose(alert, "Stale");
      const newer = await request.post(path + "/download", {
        multipart: { replacePdf: replacementToken(current)!, file: file("Newer") },
      });
      expect(newer.status()).toBe(200);
      await confirm(409);
      await expect(rendered).toContainText("Newer");
      const highlight = await request.post(path + "/highlights", { data: {
        page: 1, text: "Newer", rects: [{ x: 10, y: 20, width: 45, height: 4 }],
        annotation: "Keep this passage", color: "#facc15",
      } });
      expect(highlight.status()).toBe(201);
      await choose(page.locator("body"), "Blocked");
      await confirm(409);
      await expect(rendered).toContainText("Newer");
      expect(writes).toEqual(["POST", "POST", "POST"]);
      expect((await (await request.get(notes)).json()).note).toMatchObject(note);
      expect((await (await request.get(path)).json()).metadata.pdfVersion).toBe(3);
      expect(await (await request.get(path + "/highlights")).json()).toMatchObject([
        { page: 1, annotation: "Keep this passage" },
      ]);
    } finally {
      await request.delete(path);
      if (english) {
        await page.goto("/library");
        await page.getByRole("button", { name: "中文", exact: true }).click();
      }
    }
  });
}
