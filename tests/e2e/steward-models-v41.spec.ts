import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Locator, type Page } from "@playwright/test";

const chat = "/api/steward/chat";
const flash = "DeepSeek V4.1 Flash (1214)";
const routePrompt = "挑 3 篇最值得精读的待看论文";
const readerPrompt = "这篇论文的实验设计与局限是什么？";

async function selectModel(page: Page, pill: Locator, model: string) {
  await pill.click();
  await page.getByRole("menuitemradio", { name: model, exact: true }).click();
  await expect(pill).toHaveText(model);
}

async function addModel(page: Page, pill: Locator, id: string) {
  await page.getByRole("button", { name: "拉取 API 最新模型" }).click();
  await expect(
    page.getByRole("menuitemradio", {
      name: "DeepSeek · upstream/research-1214",
    }),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "自定义模型 ID" }).fill(id);
  await page.getByRole("button", { name: "添加并切换" }).click();
  await expect(pill).toHaveText(id);
}

test("guides a fresh chat and shares discovery and role selections with the reader and settings", async ({
  page,
  request,
  colorScheme,
  viewport,
}) => {
  const errors: string[] = [];
  const sentPrompts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === chat)
      sentPrompts.push(request.postDataJSON().message);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      errors.push(message.text());
  });
  await page.addInitScript(
    (theme) => localStorage.setItem("folio-theme", theme),
    colorScheme ?? "light",
  );

  const release = Promise.withResolvers<void>();
  const requests: Array<{ model: string; prompt: string; system: string }> = [];
  let discovered = 0;
  const upstream = createServer(async (incoming, response) => {
    if (incoming.url === "/v1/models") {
      discovered++;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          data: [{ id: "upstream/research-1214" }, { id: "deepseek-flash" }],
        }),
      );
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const { model, messages, stream, response_format } = JSON.parse(
      Buffer.concat(chunks).toString(),
    );
    const prompt = messages.at(-1).content;
    requests.push({ model, prompt, system: messages[0].content });
    if (stream) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const delta = (content: string) =>
        response.write(
          `data: ${JSON.stringify({ model, choices: [{ delta: { content } }] })}\n\n`,
        );
      // The reader streams a JSON answer, while steward chat streams plain text.
      delta(
        response_format
          ? JSON.stringify({ answer: "精读模型已回答。", citations: [] })
          : prompt === routePrompt
            ? "开始梳理 IR/GA 文献。"
            : "实验采用跨域测试。",
      );
      if (prompt === routePrompt) await release.promise;
      if (prompt === routePrompt) delta("已列出研究切入点。");
      response.end("data: [DONE]\n\n");
      return;
    }
    response.setHeader("content-type", "application/json");
    const content = response_format
      ? JSON.stringify({ answer: "精读模型已回答。", citations: [] })
      : "旧测试记录";
    response.end(
      JSON.stringify({
        model,
        choices: [{ message: { role: "assistant", content } }],
      }),
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const { port } = upstream.address() as AddressInfo;
    const config = await request.put("/api/models", {
      data: {
        allowPlaintextDev: true,
        providerUpdate: {
          id: "deepseek",
          apiKey: `test-e2e-fixture-${port}`,
          baseUrl: `http://127.0.0.1:${port}/v1`,
        },
        activeChatProvider: "deepseek",
        activeChatModel: "deepseek-chat",
        activeReaderProvider: "deepseek",
        activeReaderModel: "deepseek-chat",
      },
    });
    expect(config.ok()).toBe(true);
    expect((await request.delete(chat)).ok()).toBe(true);
    expect(
      (await request.post(chat, { data: { message: "旧消息" } })).ok(),
    ).toBe(true);

    await page.goto("/triage");
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      colorScheme ?? "light",
    );
    await page.getByRole("button", { name: "助手", exact: true }).click();
    const panel = page.locator("[data-steward-panel]");
    const guide = panel.getByRole("region", { name: "助手能力" });
    const help = panel.getByRole("button", { name: "能做什么" });
    await expect(panel.getByText("旧测试记录")).toBeVisible();
    await help.click();
    await expect(guide).toBeVisible();
    await help.click();
    await expect(guide).toHaveCount(0);
    if (viewport?.width === 1440)
      await expect(page.locator(".workspace > .inspector")).toHaveCSS(
        "position",
        "relative",
      );

    await panel.getByRole("button", { name: "清空聊天记录" }).click();
    await page
      .getByRole("dialog", { name: "清空聊天记录" })
      .getByRole("button", { name: "清空聊天记录" })
      .click();
    await expect(guide.getByRole("button")).toHaveCount(8);
    await expect(guide.getByText("切换到浅色主题")).toHaveCount(0);
    await expect(guide.getByText("8 个研究方向")).toHaveCount(0);
    for (const title of [
      "挑文献与归纳方向",
      "关注学者与科研雷达",
      "精读库对比与产物简报",
      "后台巡检与补档调度",
    ])
      await expect(
        guide.getByRole("button", { name: new RegExp(title) }),
      ).toBeVisible();
    expect((await (await request.get(chat)).json()).messages).toEqual([]);

    const chatPill = page.locator("[data-steward-model-btn]");
    await selectModel(page, chatPill, flash);
    const pillOverflow = await chatPill.evaluate((el) => {
      const label = el.querySelector("span") ?? el;
      return label.scrollWidth - label.clientWidth;
    });
    expect(pillOverflow).toBeLessThanOrEqual(1);
    await guide.getByRole("button", { name: routePrompt }).click();
    await expect(panel.locator("[data-steward-streaming]")).toHaveText(
      "开始梳理 IR/GA 文献。",
    );
    await expect(panel.getByRole("button", { name: "停止生成" })).toBeVisible();
    release.resolve();
    await expect(panel.locator("[data-assistant-model-label]")).toHaveText(
      `${flash} · 在线`,
    );
    await expect(
      panel.getByText("开始梳理 IR/GA 文献。已列出研究切入点。"),
    ).toBeVisible();
    await chatPill.click();
    await addModel(page, chatPill, "gateway/custom-chat");

    const composer = panel.getByRole("textbox", { name: "发消息给助手" });
    await composer.blur();
    for (const key of ["j", "k", "s", "x"]) await page.keyboard.press(key);
    await expect(composer).toHaveValue("");
    await expect(page).toHaveURL(/\/triage$/);
    expect(sentPrompts).toEqual([routePrompt]);

    const imported = await request.post("/api/papers/import", {
      data: {
        title: `V4.1 reader fixture ${viewport?.width} ${colorScheme}`,
        doi: `10.1000/v41-${viewport?.width}-${colorScheme}`,
        lookupRemote: false,
      },
    });
    expect(imported.status()).toBe(201);
    const { paper } = await imported.json();
    await page.goto(`/reader/${paper.id}`);
    await expect(
      page.getByRole("banner").getByRole("heading", { name: paper.title }),
    ).toBeVisible();
    const readerTab = page.getByRole("tab", { name: "AI 精读助手" });
    const closedInspector = page
      .getByRole("button", { name: "右栏", exact: true })
      .and(page.locator('[aria-expanded="false"]'));
    if (await closedInspector.isVisible()) await closedInspector.click();
    await readerTab.click();
    const readerPill = page.locator("[data-reader-model-btn]");
    await selectModel(page, readerPill, flash);
    await readerPill.click();
    await addModel(page, readerPill, "gateway/custom-reader");
    await page.getByRole("tab", { name: "问论文" }).click();
    await page
      .getByRole("button", { name: "核心建模假设与方法是什么？" })
      .click();
    await expect(page.getByText("精读模型已回答。")).toBeVisible();
    expect(requests.at(-1)?.model).toBe("gateway/custom-reader");

    await page.getByRole("button", { name: "openFOLIO 助手", exact: true }).click();
    // Both selectors write the deep route. The reader's latest choice must
    // also govern the next steward turn.
    await expect(chatPill).toHaveText("gateway/custom-reader");
    await panel.getByRole("button", { name: "能做什么" }).click();
    await guide.getByRole("button", { name: readerPrompt }).click();
    await expect(
      panel.locator("[data-assistant-model-label]").last(),
    ).toContainText("gateway/custom-reader");
    await expect(panel.getByText("实验采用跨域测试。")).toBeVisible();
    expect(
      requests.find(({ prompt }) => prompt === readerPrompt),
    ).toMatchObject({
      model: "gateway/custom-reader",
      prompt: readerPrompt,
      system: expect.stringContaining(paper.title),
    });

    await page.goto("/settings?tab=models");
    const settings = page.locator('[data-model-provider-card="deepseek"]');
    const summary = settings.locator("button[aria-expanded]");
    if ((await summary.getAttribute("aria-expanded")) === "false")
      await summary.click();
    await settings.getByRole("button", { name: "拉取 API 最新模型" }).click();
    await expect(page.getByText("已拉取 2 个模型")).toBeVisible();
    await expect(
      settings
        .getByLabel("DeepSeek 默认模型")
        .locator('option[value="gateway/custom-reader"]'),
    ).toHaveCount(1);
    await settings
      .getByLabel("DeepSeek 自定义模型 ID")
      .fill("gateway/settings-custom");
    await settings.getByRole("button", { name: "保存凭据" }).click();
    await expect
      .poll(
        async () =>
          (await (await request.get("/api/models")).json()).activeReader.model,
      )
      .toBe("gateway/settings-custom");
    expect((await (await request.get("/api/models")).json()).activeChat.model)
      .toBe("gateway/settings-custom");
    expect(discovered).toBe(3);
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
