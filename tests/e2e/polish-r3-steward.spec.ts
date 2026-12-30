import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";

const chat = "/api/steward/chat";

async function openAssistant(page: Page) {
  const prompt = page.getByRole("textbox", { name: "发消息给助手" });
  if (!(await prompt.isVisible()))
    await page
      .getByRole("button", { name: /^(?:Steward|助手|Folio 助手|openFOLIO 助手)$/ })
      .click();
  await expect(prompt).toBeVisible();
  return prompt;
}

test("streams before completion, stops upstream, and keeps the real model after reload", async ({
  page,
  request,
  baseURL,
}) => {
  expect(new URL(baseURL!).port).not.toBe("13210");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      errors.push(message.text());
  });
  const release = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const requests: string[] = [];
  const models: string[] = [];
  const upstream = createServer(async (incoming, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const prompt = payload.messages.at(-1).content as string;
    requests.push(prompt);
    models.push(payload.model);
    const stopping = prompt === "测试停止";
    response.writeHead(200, { "content-type": "text/event-stream" });
    const delta = (content: string) =>
      response.write(
        `data: ${JSON.stringify({
          model: "gpt-4o-2024-08-06",
          choices: [{ delta: { content }, finish_reason: null }],
        })}\n\n`,
      );
    response.on("close", () => {
      if (stopping && !response.writableEnded) cancelled.resolve();
    });
    delta(stopping ? "停止前的片段" : "流式首段");
    if (stopping) return;
    await release.promise;
    delta("和最终内容");
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const { port } = upstream.address() as AddressInfo;
    const configured = await request.put("/api/models", {
      data: {
        allowPlaintextDev: true,
        providerUpdate: {
          id: "openai",
          apiKey: "test-e2e-fixture-only",
          baseUrl: `http://127.0.0.1:${port}/v1`,
        },
        activeChatProvider: "openai",
        activeChatModel: "gpt-4o",
        // Without an explicit routing config the deep endpoint comes from the reader.
        activeReaderProvider: "openai",
        activeReaderModel: "gpt-4o",
      },
    });
    expect(configured.ok()).toBe(true);
    expect((await request.delete(chat)).ok()).toBe(true);

    await page.goto("/triage");
    const prompt = await openAssistant(page);
    const pill = page.locator("[data-steward-model-btn]");
    const stop = page.getByRole("button", { name: "停止生成" });
    const footer = page.locator("[data-assistant-model-label]");
    await expect(pill).toHaveText("GPT-4o");

    // Sampling only after the history request misses a one-commit duplicate.
    const handoff = await page
      .locator('[data-steward-panel] [role="log"]')
      .evaluateHandle((log) => {
        const peak = { questions: 0, answers: 0 };
        const observer = new MutationObserver(() => {
          const text = log.textContent ?? "";
          peak.questions = Math.max(
            peak.questions,
            text.split("测试流式").length - 1,
          );
          peak.answers = Math.max(
            peak.answers,
            text.split("流式首段").length - 1,
          );
        });
        observer.observe(log, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        return { peak, observer };
      });
    await prompt.fill("测试流式");
    await page.getByRole("button", { name: "发送消息" }).click();
    await expect(page.locator("[data-steward-streaming]")).toHaveText(
      "流式首段",
    );
    await expect(footer).toHaveCount(0);
    await expect(stop).toBeVisible();
    release.resolve();
    await expect(
      page.getByText("流式首段和最终内容", { exact: true }),
    ).toBeVisible();
    await expect(footer).toHaveText("OpenAI GPT · gpt-4o-2024-08-06 · 在线");
    await expect(footer).toHaveAttribute("title", "OpenAI GPT · 请求模型 GPT-4o");
    expect(
      await handoff.evaluate(({ peak, observer }) => {
        observer.disconnect();
        return peak;
      }),
    ).toEqual({ questions: 1, answers: 1 });

    await prompt.fill("测试停止");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await expect(page.locator("[data-steward-streaming]")).toHaveText(
      "停止前的片段",
    );
    await stop.click();
    await expect(stop).toHaveCount(0);
    await cancelled.promise;
    await expect
      .poll(async () => {
        const history = await (await request.get(chat)).json();
        return history.messages.at(-1)?.modelInfo?.errorReason;
      })
      .toBe("已手动停止");

    await page.reload();
    await openAssistant(page);
    await expect(footer.filter({ hasText: "在线" })).toHaveText(
      "OpenAI GPT · gpt-4o-2024-08-06 · 在线",
    );
    await expect(footer.filter({ hasText: "失败" })).toHaveText(
      "OpenAI GPT · gpt-4o-2024-08-06 · 失败 · 已手动停止",
    );

    // A malformed save response exercises the failure path without a browser network error.
    await page.route("**/api/models/routing", async (route) => {
      if (route.request().method() === "PUT")
        await route.fulfill({ json: { saved: false } });
      else await route.continue();
    });
    await pill.click();
    await page
      .getByRole("menuitemradio", { name: "GPT-4.1", exact: true })
      .click();
    await expect(page.getByText("助手模型保存失败，请重试")).toBeVisible();
    await expect(pill).toHaveText("GPT-4o");

    await prompt.blur();
    for (const key of ["j", "k", "s", "x"]) await page.keyboard.press(key);
    await expect(prompt).toHaveValue("");
    await expect(footer).toHaveCount(2);
    expect(new URL(page.url()).pathname).toBe("/triage");
    expect(requests).toEqual(["测试流式", "测试停止"]);
    expect(models).toEqual(["gpt-4o", "gpt-4o"]);
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
