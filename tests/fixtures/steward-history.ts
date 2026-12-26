import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { chatHistoryV7, chatTurnV7 } from "@/shared/steward-v7";

// The panel reads back the persisted turn after POST. Keep the synthetic
// history in this page's test, with the same v7 contract as the real server.
export async function mockStewardHistory(page: Page) {
  const history = chatHistoryV7.parse({ messages: [], turns: [], llmConfigured: true });
  await page.route("**/api/steward/chat?version=7", (route) =>
    route.fulfill({ json: history }),
  );
  return (value: unknown) => {
    const turn = chatTurnV7.parse(value);
    history.messages.push(turn.userMessage, ...turn.toolCalls, turn.assistantMessage);
    history.turns.push({ runId: randomUUID(), turnId: randomUUID(), turn });
    return JSON.stringify(turn);
  };
}

export async function mockDeepSeekRouting(page: Page) {
  // The selector displays the effective deep route. Keep its write
  // independent of the legacy reader preference to catch a missed sync.
  const routing = {
    version: 2,
    unified: false,
    fast: { channel: "deepseek_api", model: "deepseek-chat" },
    deep: { channel: "deepseek_api", model: "deepseek-chat" },
  };
  await page.route("**/api/models/routing", (route) => {
    if (route.request().method() === "PUT") {
      Object.assign(routing, route.request().postDataJSON());
    }
    return route.fulfill({ json: { ...routing, ready: true, missingKeys: [] } });
  });
  return routing;
}
