import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import * as api from "@/server/ai/memory-api";
import { memoryState, suggestMemory } from "@/server/ai/memory";
import { researchContext } from "@/server/ai/research-context";
import { createSteward } from "@/server/ai/steward";
import * as provider from "@/server/ai/provider";
import { librarySession } from "@/server/library-session";

const marker = "preference-offline-example-19";
const item = { category: "reading_style" as const, content: marker };
let root: string;
let repo: db.Repository;
const offline = vi.fn<typeof fetch>().mockRejectedValue(Error("offline"));

function select(name: string) {
  repo?.close();
  const folder = join(root, name);
  vi.stubEnv("FOLIO_DATA_DIR", folder);
  repo = db.openRepository(join(folder, "app.db"), { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-check-")));
  vi.stubEnv("FOLIO_DISABLE_SCHEDULERS", "1");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal("fetch", offline.mockClear());
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2025, 3, 4));
  select("one");
});
afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true });
  expect(offline).not.toHaveBeenCalled();
});

function request(method: string, body?: unknown, session = librarySession) {
  return new Request("http://localhost/api/memory", {
    method,
    headers: { "Content-Type": "application/json", "X-Library-Session": session },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const profile = () => JSON.stringify(researchContext(repo));
const exported = async () => (await api.exportMemory(request("GET"))).text();
async function create() {
  const result = await api.createMemory(request("POST", item));
  expect(result.status).toBe(201);
  return (await result.json()).id as string;
}

it("uses only accepted and enabled preferences, and rejects stale edits after a restart", async () => {
  const suggestion = suggestMemory(repo, { ...item, reason: "local example" }, "steward_chat");
  expect(profile()).not.toContain(marker);
  const accepted = await api.decide(
    request("POST", { decision: "accept" }),
    context(suggestion.id),
  );
  const { memory } = await accepted.json();
  expect(profile()).toContain(marker);
  const toggle = (enabled: boolean, expectedRevision: number) =>
    api.patchMemory(request("PATCH", { enabled, expectedRevision }), context(memory.id));
  expect((await toggle(false, memory.revision)).status).toBe(200);
  select("one");
  expect(profile()).not.toContain(marker);
  expect(memoryState(repo).items).toMatchObject([{ content: marker, enabled: false }]);
  expect(await exported()).toContain("[ ]");
  expect((await toggle(true, memory.revision)).status).toBe(409);
  expect((await toggle(true, memory.revision + 1)).status).toBe(200);
  expect(profile()).toContain(marker);
});

it("deletes immediately from context, query and export, and permits same-library undo through 6000 ms", async () => {
  const id = await create();
  expect((await api.forgetMemory(request("DELETE", undefined, "stale"), context(id))).status).toBe(
    403,
  );
  expect(profile()).toContain(marker);
  expect((await api.forgetMemory(request("DELETE"), context(id))).status).toBe(200);
  expect(profile()).not.toContain(marker);
  expect(await exported()).not.toContain(marker);
  expect((await (await api.listMemory(request("GET"))).json()).items).toEqual([]);
  select("two");
  expect(profile()).not.toContain(marker);
  expect((await api.restoreMemory(request("POST", { id }))).status).toBe(409);
  const second = await create();
  expect(second).not.toBe(id);
  select("one");
  expect(profile()).not.toContain(marker);
  vi.setSystemTime(Date.now() + 6000);
  expect((await api.restoreMemory(request("POST", { id }))).status).toBe(200);
  expect(profile()).toContain(marker);
  expect((await api.restoreMemory(request("POST", { id }))).status).toBe(409);
  select("two");
  expect(memoryState(repo).items.map((m) => m.id)).toEqual([second]);
});

it("rejects late undo after restart and purges expired soft deletions on memory state refresh", async () => {
  const id = await create();
  await api.forgetMemory(request("DELETE"), context(id));
  vi.setSystemTime(Date.now() + 6001);
  select("one");
  expect((await api.restoreMemory(request("POST", { id }))).status).toBe(409);
  expect(profile()).not.toContain(marker);
  expect(memoryState(repo).items).toEqual([]);
  expect(repo.client.prepare("SELECT 1 FROM research_memories WHERE id=?").get(id)).toBeUndefined();
});

type Sent = { role: string; content: string };
const config = {
  provider: "openai" as const,
  providerLabel: "offline",
  modelLabel: "offline",
  model: "fixture",
  apiKey: "test-placeholder",
  baseUrl: "https://offline.invalid/v1",
};

async function sent(
  conversationId: string,
  current = "Describe the reading modes.",
  reply = "Local control answer.",
) {
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue(config);
  const capture = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json({ choices: [{ message: { role: "assistant", content: reply } }] }),
    );
  const steward = createSteward(repo, { conversationId, model: config, request: capture });
  await steward.turn(current);
  expect(capture).toHaveBeenCalledOnce();
  const messages = JSON.parse(String(capture.mock.calls[0][1]?.body)).messages as Sent[];
  return {
    messages,
    history: steward.history().messages,
    old: messages
      .slice(1, -1)
      .map((m) => m.content)
      .join("\n"),
  };
}

it("keeps history readable while removing preference statements and their echoes on the first request after forget", async () => {
  const id = await create();
  const instruction = "For later reference, " + marker;
  const reply = "I will remember " + marker + ". Keep the original figures.";
  const before = await sent("previous", instruction, reply);
  expect(before.messages[0].content).toContain(marker);
  expect(before.messages.at(-1)?.content).toBe(instruction);
  expect((await api.forgetMemory(request("DELETE"), context(id))).status).toBe(200);
  const after = await sent("previous");
  expect(after.history.map((m) => m.content)).toEqual(expect.arrayContaining([instruction, reply]));
  expect(after.old).toContain("Keep the original figures.");
  expect(JSON.stringify(after.messages)).not.toContain(marker);
  expect(JSON.stringify((await sent("fresh")).messages)).not.toContain(marker);
});

it("preserves unrelated sentences, paper citations, code and explicit current input, including identical text", async () => {
  const id = await create();
  const quote = "Paper p. 8 quotes “" + marker + "”.";
  const current = "Please remember that " + marker;
  const mixed =
    "我偏好" +
    marker +
    "。比较两种方法。\n" +
    quote +
    "\n> I prefer " +
    marker +
    "\n```\nRemember " +
    marker +
    "\n```";
  await sent("mixed", mixed, "根据你的偏好，" + marker + "。表格见第 9 页。");
  await api.forgetMemory(request("DELETE"), context(id));
  const after = await sent("mixed", current);
  expect(after.old).toContain("比较两种方法。");
  expect(after.old).toContain("表格见第 9 页。");
  expect(after.old).toContain(quote);
  expect(after.old).toContain("> I prefer " + marker);
  expect(after.old).toContain("Remember " + marker);
  expect(after.old).not.toContain("我偏好");
  expect(after.old).not.toContain("根据你的偏好");
  expect(after.messages.at(-1)?.content).toBe(current);
});

it("uses live, source-specific memory across disable, re-enable, deletion and same-library undo", async () => {
  const id = await create();
  const preference = "Please remember that " + marker;
  await sent("same", preference, "Noted: " + marker);
  const s = suggestMemory(
    repo,
    { category: "method", content: marker, reason: "example" },
    "steward_chat",
  );
  const accepted = await api.decide(request("POST", { decision: "accept" }), context(s.id));
  const other = (await accepted.json()).memory;
  expect(other.id).not.toBe(id);
  const enabled = async (value: boolean, rev: number) =>
    api.patchMemory(request("PATCH", { enabled: value, expectedRevision: rev }), context(id));
  expect((await enabled(false, 1)).status).toBe(200);
  const partial = await sent("same");
  expect(partial.old).not.toContain(marker);
  expect(partial.messages[0].content).toContain("method");
  expect(partial.messages[0].content).not.toContain("reading_style");
  await api.forgetMemory(request("DELETE"), context(other.id));
  expect(JSON.stringify((await sent("same")).messages)).not.toContain(marker);
  vi.setSystemTime(Date.now() + 5999);
  expect((await api.restoreMemory(request("POST", { id: other.id }))).status).toBe(200);
  expect((await sent("same")).messages[0].content).toContain(marker);
  expect((await enabled(true, 2)).status).toBe(200);
  await api.forgetMemory(request("DELETE"), context(other.id));
  const active = (await sent("same")).messages[0].content;
  expect(active).toContain("reading_style");
  expect(active).toContain(marker);
  select("two");
  expect(JSON.stringify((await sent("same")).messages)).not.toContain(marker);
  select("one");
  expect((await sent("same")).messages[0].content).toContain(marker);
});

it("keeps the old preference out of a new process after undo expiry and physical memory cleanup", async () => {
  const id = await create();
  await sent("restart", "请记住我偏好" + marker, "已记住你的偏好：" + marker + "。");
  await api.forgetMemory(request("DELETE"), context(id));
  vi.setSystemTime(Date.now() + 6001);
  expect((await api.restoreMemory(request("POST", { id }))).status).toBe(409);
  expect(memoryState(repo).items).toEqual([]);
  repo.close();
  writeFileSync(join(root, "test-root"), "synthetic");
  const out = execFileSync(
    process.execPath,
    ["--require", "tsx/cjs", "tests/replay/steward-reopen.ts"],
    {
      encoding: "utf8",
      timeout: 30000,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "test",
        HOME: root,
        TMPDIR: root,
        FOLIO_DATA_DIR: root,
        FOLIO_DISABLE_LLM: "1",
        FOLIO_DISABLE_SCHEDULERS: "1",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  );
  const result = JSON.parse(out);
  expect(JSON.stringify(result.history)).toContain(marker);
  expect(JSON.stringify(result.messages)).not.toContain(marker);
}, 40000);

it("keeps ordinary reference cues and neighbouring citations without replaying a mixed preference", async () => {
  const id = await create();
  const paper = "For later reference, see Figure 2 in the paper.";
  const line = "论文原文为「" + marker + "」。";
  const note = "I remember the paper's proof.";
  await sent(
    "source",
    paper + "\n我偏好" + marker + "；" + line,
    note + "\nUser preference: " + marker,
  );
  await api.forgetMemory(request("DELETE"), context(id));
  const { old } = await sent("source");
  expect(old).toContain(paper);
  expect(old).toContain(line);
  expect(old).toContain(note);
  expect(old).not.toContain("User preference:");
  expect(old).not.toContain("我偏好");
});

it("does not replay either part of a disabled or forgotten preference in the actual next request", async () => {
  const instruction = "Remember that I prefer Coastal; include NORTHFLAG only.";
  const suggestion = suggestMemory(
    repo,
    { ...item, content: "I prefer Coastal; include NORTHFLAG only.", reason: "fixture" },
    "steward_chat",
  );
  const response = await api.decide(
    request("POST", { decision: "accept", content: "Use Coastal" }),
    context(suggestion.id),
  );
  const { memory } = await response.json();
  await sent("span", instruction, "Noted: I prefer Coastal.");
  expect(
    (
      await api.patchMemory(
        request("PATCH", { enabled: false, expectedRevision: memory.revision }),
        context(memory.id),
      )
    ).status,
  ).toBe(200);
  expect(JSON.stringify((await sent("span")).messages)).not.toMatch(/NORTHFLAG|Coastal/);
  await api.forgetMemory(request("DELETE"), context(memory.id));
  const { messages, history } = await sent("span");
  expect(JSON.stringify(messages)).not.toMatch(/NORTHFLAG|Coastal/);
  expect(history.some((m) => m.content === instruction)).toBe(true);
});

it("stops a model loop when memory changes after the first request", async () => {
  const id = await create();
  const capture = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(async () => {
      await api.forgetMemory(request("DELETE"), context(id));
      return Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call1",
                  type: "function",
                  function: { name: "list_directions", arguments: "{}" },
                },
              ],
            },
          },
        ],
      });
    })
    .mockResolvedValue(new Response(null, { status: 503 }));
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue(config);
  const steward = createSteward(repo, {
    conversationId: "between",
    model: config,
    request: capture,
  });
  await steward.turn("Describe the reading modes.");
  expect(String(capture.mock.calls[0][1]?.body)).toContain(marker);
  expect(capture).toHaveBeenCalledOnce();
});

it("does not transmit a forgotten preference repeated in an assistant's explicit rationale", async () => {
  const id = await create();
  const text = "Remember that I prefer " + marker + "; the ablation used seed 41.";
  const echo = "Based on your preference for " + marker + ", I selected papers.";
  await sent("echo", text, echo);
  await api.forgetMemory(request("DELETE"), context(id));
  const captured = await sent("echo");
  expect(captured.history.some((m) => m.content === echo)).toBe(true);
  expect(captured.old).toContain("seed 41");
  expect(JSON.stringify(captured.messages)).not.toContain(marker);
});

it.each([
  [
    "Remember that I prefer ",
    "; the ablation uses 41 samples.",
    "Per your preference for ",
    ", the trial included 17 sites.",
  ],
  ["请记住我偏好", "；对照组共 41 人。", "考虑到你对", "的偏好，实验覆盖 17 个站点。"],
])(
  "projects only the recalled premise in the actual next request after %s",
  async (lead, fact, cue, conclusion) => {
    const id = await create();
    const declared = lead + marker + fact;
    const echo = cue + marker + conclusion;
    await sent("boundary", declared, echo);
    expect((await api.forgetMemory(request("DELETE"), context(id))).status).toBe(200);
    const current = "Compare " + marker + " with Table 3.";
    const result = await sent("boundary", current);
    expect(result.messages.at(-1)?.content).toBe(current);
    expect(JSON.stringify(result.messages.slice(0, -1))).not.toContain(marker);
    expect(result.old).toContain("41");
    expect(result.old).toContain("17");
    expect(result.history.map((m) => m.content)).toEqual(expect.arrayContaining([declared, echo]));
  },
);
