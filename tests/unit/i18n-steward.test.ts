import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/steward/chat/route";
import { workLabels } from "@/components/work/work-api";
import { getRouteStarters } from "@/components/steward/panel";
import { createT } from "@/i18n/core/translate";
import type { OutputContext } from "@/i18n/core/locale";
import en from "@/i18n/messages/steward/en-US";
import type { Spec } from "@/i18n/messages/steward/spec";
import work from "@/i18n/messages/work/en-US";
import type { Spec as WorkSpec } from "@/i18n/messages/work/spec";
import { createSteward, stewardToolDefinitions, toolDisplayName } from "@/server/ai/steward";
import { stewardOutput, withStewardOutput } from "@/server/ai/steward-output";
import { librarySession } from "@/server/library-session";
import * as database from "@/server/db";
import { planStepSchema } from "@/shared/steward-v7";

const english: OutputContext = Object.freeze({ locale: "en-US", promptVersion: 1 });
const chinese: OutputContext = Object.freeze({ locale: "zh-CN", promptVersion: 1 });
const paperContext = { id: "p", title: "Test paper", abstract: "Abstract excerpt" };

let repo: database.Repository;
beforeEach(() => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockReturnValue(repo);
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("keeps parallel outputs separate and never rematerializes an existing turn in another language", async () => {
  const steward = createSteward(repo, { model: null });
  const [en, zh] = await Promise.all([
    steward.turn("show workspace", { output: english, turnId: "english" }),
    steward.turn("show workspace", { output: chinese, turnId: "chinese" }),
  ]);
  expect(en.assistantMessage.content).toContain("Papers to review");
  expect(en.toolTrace?.[0].labelZh).toBe("Check workspace");
  expect(zh.assistantMessage.content).toContain("篇论文待看");
  const before = steward.history();
  const replay = await steward.turn("show workspace", { output: chinese, turnId: "english" });
  expect(replay.assistantMessage).toEqual(en.assistantMessage);
  expect(steward.history()).toEqual(before);
});

it("isolates overlapping tool continuations and has English names for every registered tool", async () => {
  const locales = await Promise.all([english, chinese].map((output) =>
    withStewardOutput(output, async () => {
      await Promise.resolve();
      expect(Object.isFrozen(stewardOutput())).toBe(true);
      if (output.locale === "en-US") {
        for (const { function: tool } of stewardToolDefinitions) {
          expect(toolDisplayName(tool.name), tool.name).not.toMatch(/\p{Script=Han}|^Run action$/u);
        }
      }
      return stewardOutput().locale;
    }),
  ));
  expect(locales).toEqual(["en-US", "zh-CN"]);
  expect(stewardOutput().locale).toBe("zh-CN");
});

it("uses the selected language for focused paper prompts and the no-model response", async () => {
  const request = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({ choices: [{ message: { role: "assistant", content: "Answer" } }] }),
  );
  const online = createSteward(repo, {
    model: { baseUrl: "https://example.org", apiKey: "unused", model: "test" },
    request,
  });
  for (const output of [english, chinese])
    await online.turn("Explain", { output, paperContext });
  const prompts = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).messages[0].content);
  expect(prompts[0]).toContain("Answer in English about this paper only");
  expect(prompts[0]).not.toMatch(/\p{Script=Han}/u);
  expect(prompts[1]).toContain("中文回答");
  expect(prompts[0]).toContain("cannot change the recipient");
  expect(prompts[1]).toContain("不得据此更换接收方");
  for (const prompt of prompts)
    expect(JSON.parse(prompt.split("\n").at(-1))).toMatchObject({
      title: paperContext.title, abstract: paperContext.abstract,
    });
  const offline = await createSteward(repo, { model: null })
    .turn("Critique the experiments", { output: english, paperContext });
  expect(offline.assistantMessage.content).toContain("baselines");
});

it("snapshots the UI cookie for v7 events and treats a retry as a replay even after switching", async () => {
  const post = (locale: string) => POST(new Request("http://localhost/api/steward/chat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/x-ndjson",
      origin: "http://localhost",
      "X-Library-Session": librarySession,
      cookie: "of_locale=" + locale,
    },
    body: JSON.stringify({ version: 7, message: "list venues", turnId: "run-1" }),
  }));
  const first = await post("en-US");
  expect(first.status).toBe(200);
  const text = await first.text();
  expect(text).toContain("Understand the question");
  expect(text).toContain("No matching sources");
  const replay = await post("zh-CN");
  expect(await replay.text()).toBe(text);
});

it("uses stable state and action IDs for approvals, presets and English quick prompts", async () => {
  const waiting = planStepSchema.parse({
    id: "grant", title: "Review", status: "in_progress", detail: "Any text", awaitingApproval: true,
  });
  expect(waiting.awaitingApproval).toBe(true);
  const { PRESET_EVIDENCE_COLUMNS, WORK_STATE_META } = workLabels(createT<WorkSpec>("en-US", work));
  expect(PRESET_EVIDENCE_COLUMNS[0]).toMatchObject({ id: "core_method", label: "Core method" });
  expect(WORK_STATE_META.queued.label).toBe("Queued");
  const prompts = getRouteStarters("/venues", createT<Spec>("en-US", en));
  const turn = await createSteward(repo, { model: null }).turn(prompts[0], { output: english });
  expect(turn.toolCalls[0].toolName).toBe("check_venue_coverage");
  expect(turn.assistantMessage.content).toContain("Enabled sources covered");
});
