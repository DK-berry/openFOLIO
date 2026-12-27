import { expect, test, type Page } from "@playwright/test";

async function openAssistant(page: Page) {
  const prompt = page.getByRole("textbox", { name: "发消息给助手" });
  if (!(await prompt.isVisible())) {
    await page
      .getByRole("button", { name: /^(?:Steward|助手|Folio 助手|openFOLIO 助手)$/ })
      .click();
  }
  await expect(prompt).toBeVisible();
  return prompt;
}

for (const [theme, width, height] of [
  ["light", 1440, 900],
  ["dark", 820, 620],
  ["light", 390, 844],
] as const) {
  test(`review and undo selected directions at ${width}px in ${theme} mode`, async ({
    page,
    request,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const papers: { title: string; id: string }[] = [];
    const directions: string[] = [];
    const patch = async (index: number, data: unknown) => {
      const response = await request.patch("/api/papers/" + papers[index].id, { data });
      expect(response.ok()).toBe(true);
    };
    const paper = async (index: number) =>
      (await request.get("/api/papers/" + papers[index].id)).json();
    const direction = async (name: string, slug: string, keywords: string[]) => {
      const response = await request.post("/api/directions", {
        data: { name, slug, keywords },
      });
      expect(response.ok()).toBe(true);
      const { id } = await response.json();
      directions.push(id);
      return id;
    };
    const capture = async (name: string) => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(
        await page.locator(".steward").evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      ).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(name + ".png") });
    };
    const history = "/api/steward/chat";
    await page.setViewportSize({ width, height });
    await page.addInitScript((value) => localStorage.setItem("folio-theme", value), theme);
    await request.delete(history);
    try {
      const target = await direction("光谱分析", "review-spectra", ["spectrometry"]);
      const manual = await direction("手动分组", "review-manual", []);
      for (let i = 1; i <= 12; i++) {
        const response = await request.post("/api/papers", {
          data: {
            title: "Spectrometry · Sample " + String(i).padStart(2, "0"),
            uniqueKey: "title:review-" + i,
            authors: [],
            externalUrl: "https://example.org/sample/" + i,
          },
        });
        expect(response.ok()).toBe(true);
        papers.push(await response.json());
      }
      await page.goto("/library");
      const prompt = await openAssistant(page);
      if (theme === "light") {
        await prompt.fill("重校相关性");
        await page.getByRole("button", { name: "发送消息", exact: true }).click();
        await page.getByRole("button", { name: "允许执行" }).click();
      } else {
        await page.getByRole("button", { name: "补齐文献研究方向" }).click();
      }
      const picker = page.getByRole("alertdialog", { name: "审阅文献方向" });
      const checkboxes = picker.getByRole("checkbox");
      await expect(checkboxes).toHaveCount(12);
      await expect(picker.getByRole("checkbox", { checked: true })).toHaveCount(0);
      await expect(picker.getByRole("button", { name: "批准 0 篇" })).toBeDisabled();
      await picker.getByRole("button", { name: "全选" }).click();
      await picker.getByRole("button", { name: "取消全选" }).click();
      for (const { title } of papers.slice(0, 8))
        await picker.getByRole("checkbox", { name: new RegExp(title) }).check();
      await capture("preview");
      for (let i = 0; i < 12; i++) expect((await paper(i)).directionIds).toEqual([]);
      await patch(1, { directionIds: [manual] });
      await picker.getByRole("button", { name: "批准 8 篇" }).dblclick();
      const receipt = page.getByRole("region", { name: "文献方向回执" }).first();
      await expect(receipt).toContainText("已写入 7 篇 · 跳过 1 篇 · 未选 4 篇");
      await receipt.locator("summary").click();
      await expect(receipt.getByText("已跳过 · 方向已被修改")).toBeVisible();
      await capture("applied");
      for (let i = 0; i < 12; i++)
        expect((await paper(i)).directionIds).toEqual(
          i === 1 ? [manual] : i < 8 ? [target] : [],
        );
      await patch(2, { directionIds: [manual] });
      await patch(0, {
        importance: 3,
        readStatus: "reading",
        readProgress: 41,
        tags: ["check"],
      });
      await page.reload();
      await openAssistant(page);
      await receipt.getByRole("button", { name: "撤销本次方向修改" }).dblclick();
      await expect(receipt).toContainText("已撤销 6 篇 · 保留 1 篇");
      await receipt.locator("summary").click();
      await expect(receipt.getByText("保留现状 · 方向已被修改")).toBeVisible();
      await capture("undone");
      for (let i = 0; i < 12; i++)
        expect((await paper(i)).directionIds).toEqual([1, 2].includes(i) ? [manual] : []);
      expect(await paper(0)).toMatchObject({
        importance: 3,
        readStatus: "reading",
        readProgress: 41,
        metadata: { tags: ["check"] },
      });

      await prompt.fill(`把《${papers[1].title}》的方向改为光谱分析`);
      await page.getByRole("button", { name: "发送消息", exact: true }).click();
      await expect(checkboxes).toHaveCount(1);
      await expect(picker).toContainText("手动分组");
      await checkboxes.check();
      await picker.getByRole("button", { name: "批准 1 篇" }).click();
      const single = page.getByRole("region", { name: "文献方向回执" }).last();
      await expect(single).toContainText("已写入 1 篇");
      expect((await paper(1)).directionIds).toEqual([target]);
      await single.getByRole("button", { name: "撤销本次方向修改" }).click();
      await expect(single).toContainText("已撤销 1 篇");
      expect((await paper(1)).directionIds).toEqual([manual]);
      expect(errors).toEqual([]);
    } finally {
      await request.delete(history);
      for (const { id } of papers) await request.delete("/api/papers/" + id);
      for (const id of directions) await request.delete("/api/directions/" + id);
    }
  });
}
