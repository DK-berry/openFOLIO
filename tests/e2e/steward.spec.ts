import { expect, test, type Page } from "@playwright/test";

const historyApi = "/api/steward/chat";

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

test("a changed library cancels a pending turn and removes the old conversation until reload", async ({
  page,
  request,
}) => {
  const marker = "合成会话样本";
  await request.delete(historyApi);
  try {
    expect((await request.post(historyApi, { data: { message: marker } })).ok()).toBe(true);
    await page.goto("/library");
    const prompt = await openAssistant(page);
    const panel = page.locator("[data-steward-panel]");
    await expect(panel).toContainText(marker);
    const probed = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let posted = false;
    await page.route("**/api/collections", async (route) => {
      if (route.request().method() !== "HEAD") return route.continue();
      const response = await route.fetch();
      probed.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    await page.route("**/api/steward/chat**", (route) => {
      if (route.request().method() !== "GET") posted = true;
      return route.fulfill({ status: 403, body: "" });
    });
    try {
      await prompt.fill("待发送的合成消息");
      await page.getByRole("button", { name: "发送消息", exact: true }).click();
      await probed.promise;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(panel.getByRole("alert")).toContainText("文库已切换，请刷新");
    } finally {
      release.resolve();
    }
    await expect(prompt).toHaveCount(0);
    await expect(panel).not.toContainText(marker);
    await panel.getByRole("button", { name: "关闭助手" }).click();
    await page.getByRole("button", { name: /^(?:openFOLIO )?助手$/ }).click();
    await expect(panel.getByRole("alert")).toContainText("文库已切换，请刷新");
    expect(posted).toBe(false);
  } finally {
    await request.delete(historyApi);
  }
});

test("openFOLIO 助手 recommends real papers, applies changes, and remembers the conversation", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  expect((await request.delete(historyApi)).ok()).toBe(true);
  expect(
    (await request.post(historyApi, { data: { message: " " } })).status(),
  ).toBe(400);
  expect(await (await request.get(historyApi)).json()).toEqual({
    llmConfigured: false,
    messages: [],
  });

  const venueIds: string[] = [];
  const radarIds: string[] = [];
  async function addVenue(
    abbr: string,
    kind: "conference" | "journal",
    enabled: boolean,
  ) {
    const response = await request.post("/api/venues", {
      data: {
        abbr,
        fullName: abbr,
        kind,
        enabled,
        rankValue: "CCF-A",
        connectorType: "dblp",
      },
    });
    expect(response.ok()).toBe(true);
    const { id } = await response.json();
    venueIds.push(id);
    return id as string;
  }

  async function addPaper(title: string, aiScore: number, venueId: string) {
    const response = await request.post("/api/radar", {
      data: {
        uniqueKey: `title:${encodeURIComponent(title)}`,
        title,
        aiScore,
        venueId,
        authors: ["Sample Author Two"],
        publishedAt: "2025-08-10",
        aiTldr: "比较两种检索反馈策略。",
        externalUrl: `https://example.org/${encodeURIComponent(title)}`,
      },
    });
    expect(response.ok()).toBe(true);
    const paper = await response.json();
    radarIds.push(paper.id);
    return paper as { id: string; title: string; externalUrl: string };
  }

  try {
    const conference = await addVenue(
      "Assistant-E2E Conference",
      "conference",
      false,
    );
    const journal = await addVenue("Assistant-E2E Journal", "journal", true);
    const recommended = await addPaper(
      "Laboratory Evidence E2E",
      96,
      conference,
    );
    const skipped = await addPaper("Out-of-Scope Paper E2E", 35, journal);

    await page.goto("/triage");
    const prompt = await openAssistant(page);
    const chat = page.getByRole("log", { name: "助手对话" });
    await expect(
      page.getByText("openFOLIO 助手", { exact: true }),
    ).toBeVisible();
    await chat
      .getByRole("button", { name: "看看今天最值得读的新论文" })
      .click();
    const idle = page.getByRole("button", { name: "发送消息" });
    await expect(idle).toBeVisible();
    await expect(
      chat.getByText(
        `${recommended.title}（Assistant-E2E Conference · 2025 · 96 分）`,
        { exact: false },
      ),
    ).toBeVisible();
    await expect(chat.getByRole("link", { name: "看原文" })).toHaveAttribute(
      "href",
      recommended.externalUrl,
    );
    await expect(chat).not.toContainText(skipped.title);
    await expect(chat.locator("pre")).toHaveCount(0);
    await expect(chat).not.toContainText(
      /list_radar_items|模型工具调用|本地指令/,
    );

    const details = chat.getByRole("button", { name: /检索雷达/ });
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await details.click();
    await expect(chat.locator("[data-tool-pill-details]")).toContainText(recommended.title);

    await page.evaluate(() => {
      window.addEventListener(
        "folio:data-mutated",
        () => {
          document.body.dataset.assistantMutation = "received";
        },
        { once: true },
      );
    });
    const triagePrompt = "把低于 65 分的论文全部略过";
    await prompt.fill(triagePrompt);
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    const approve = page.getByRole("button", { name: "允许执行" });
    await expect(approve).toBeVisible();
    expect(await (await request.get(`/api/radar/${skipped.id}`)).json()).toMatchObject({
      triageStatus: "new",
    });
    await approve.click();
    await expect(idle).toBeVisible();
    const triageReceipt = chat.locator("p").filter({ hasText: "已略过 1 篇论文" });
    await expect(triageReceipt).toBeVisible();
    await expect(page.locator("body")).toHaveAttribute(
      "data-assistant-mutation",
      "received",
    );
    expect(
      await (await request.get(`/api/radar/${skipped.id}`)).json(),
    ).toMatchObject({ triageStatus: "dismissed" });
    expect(
      await (await request.get(`/api/radar/${recommended.id}`)).json(),
    ).toMatchObject({ triageStatus: "new" });

    await prompt.fill("只保留顶会来源");
    await page.getByRole("button", { name: "发送消息" }).click();
    await approve.click();
    await expect(idle).toBeVisible();
    const venues: { enabled: boolean }[] = await (await request.get("/api/venues")).json();
    const enabled = venues.filter((v) => v.enabled).length;
    await expect(chat).toContainText(
      `已只保留顶会来源（${enabled} 个会议启用，${venues.length - enabled} 个来源暂停）`,
    );
    await page.getByRole("button", { name: "管理设置" }).click();
    await page
      .getByRole("navigation", { name: "工作台" })
      .getByRole("link", { name: /学术源|会议与期刊|关注的会议/ })
      .click();
    await expect(page).toHaveURL(/\/venues$/);
    expect(
      await (await request.get(`/api/venues/${conference}`)).json(),
    ).toMatchObject({ enabled: true });
    expect(
      await (await request.get(`/api/venues/${journal}`)).json(),
    ).toMatchObject({ enabled: false });

    await page.reload();
    await openAssistant(page);
    await expect(triageReceipt).toBeVisible();
    await expect(chat.getByText(triagePrompt, { exact: true })).toBeVisible();
    await expect(chat.getByRole("link", { name: "看原文" })).toBeVisible();
    const clear = page.getByRole("button", { name: "清空聊天记录" });
    await clear.click();
    const dialog = page.getByRole("dialog", { name: "清空聊天记录" });
    await expect(
      dialog.getByText("清空后将无法从对话撤销文献方向修改。"),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(triageReceipt).toBeVisible();
    await clear.click();
    await dialog.getByRole("button", { name: "清空聊天记录" }).click();
    await expect(triageReceipt).toHaveCount(0);
    expect(
      await (await request.get(`/api/radar/${skipped.id}`)).json(),
    ).toMatchObject({ triageStatus: "dismissed" });
  } finally {
    for (const id of radarIds) {
      await request.post(`/api/radar/${id}/triage`, {
        data: { action: "dismiss" },
      });
    }
    for (const id of venueIds) await request.delete(`/api/venues/${id}`);
    await request.delete(historyApi);
  }

  expect(errors, "Browser console and uncaught page errors").toEqual([]);
});

test("folio:ask-paper opens openFOLIO 助手 with focused paper banner and answers grounded questions", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  expect((await request.delete(historyApi)).ok()).toBe(true);

  const paperDetail = {
    id: "ask-paper-e2e-1",
    title: "Runtime Trace Analysis for Multilingual Retrieval",
    venue: "CLIM",
    year: 2026,
    abstract:
      "We evaluate a dual-channel causal tracing model that separates AI-assisted solutions from independent participant transfer.",
    aiTldr: "利用运行日志比较索引更新前后的跨语种检索效果。",
    aiTransferNote: "可直接迁移到数据集的跨域复现评估。",
    externalUrl: "https://arxiv.org/abs/2604.09876",
  };

  try {
    await page.goto("/triage");
    // The toolbar portal mounts after hydration, when the workspace can receive events.
    await expect(page.getByRole("searchbox", { name: "搜索论文" })).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "发消息给助手" }),
    ).toHaveCount(0);

    await page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent("folio:ask-paper", { detail }));
    }, paperDetail);

    const banner = page.getByRole("region", { name: "正在讨论这篇论文" });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(paperDetail.title);
    await expect(banner).toContainText("CLIM · 2026");

    const starterMethod = banner.getByRole("button", {
      name: "这篇的核心方法和最大局限是什么？",
    });
    await expect(starterMethod).toBeVisible();
    await expect(
      banner.getByRole("button", { name: "它能怎么用到我的研究里？" }),
    ).toBeVisible();
    await expect(
      banner.getByRole("button", { name: "挑一挑这篇的实验漏洞" }),
    ).toBeVisible();

    await starterMethod.click();

    const chat = page.getByRole("log", { name: "助手对话" });
    await expect(chat).toContainText(paperDetail.title);
    await expect(chat).toContainText(paperDetail.aiTldr);
    await expect(chat.getByRole("link", { name: "看原文" })).toHaveAttribute(
      "href",
      paperDetail.externalUrl,
    );

    await banner.getByRole("button", { name: "清除当前论文上下文" }).click();
    await expect(banner).toHaveCount(0);
  } finally {
    await request.delete(historyApi);
  }

  expect(errors, "Browser console and uncaught page errors").toEqual([]);
});
