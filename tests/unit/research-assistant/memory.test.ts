import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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

// Capture the actual serialized context before transport. No provider or network.
async function deletedConversation() {
  const id = await create();
  const config = {
    provider: "openai" as const,
    providerLabel: "offline",
    modelLabel: "offline",
    model: "fixture",
    apiKey: "test-placeholder",
    baseUrl: "https://offline.invalid/v1",
  };
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue(config);
  const capture = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
  const previous = createSteward(repo, { conversationId: "previous", model: null });
  await previous.turn("For later reference, " + marker);
  expect(previous.history().messages.some((m) => m.content.includes(marker))).toBe(true);
  expect((await api.forgetMemory(request("DELETE"), context(id))).status).toBe(200);
  select("one");
  const read = async (conversationId: string) => {
    capture.mockClear();
    await createSteward(repo, { conversationId, model: config, request: capture }).turn(
      "Please describe the available reading modes.",
    );
    expect(capture).toHaveBeenCalledOnce();
    return JSON.parse(String(capture.mock.calls[0][1]?.body)).messages as {
      role: string;
      content: string;
    }[];
  };
  return { fresh: await read("fresh"), prior: await read("previous") };
}

it("keeps deleted memory out of system data and a new conversation", async () => {
  const { fresh, prior } = await deletedConversation();
  expect(fresh.some((m) => m.content.includes(marker))).toBe(false);
  expect(prior[0].role).toBe("system");
  expect(prior[0].content).not.toContain(marker);
});

// Known X4 gap: the visible-message tail is still passed to the next turn.
// Remove .fails when the history policy changes. The preceding control
// independently verifies this fixture reaches the transport boundary.
it.fails("does not reintroduce forgotten content through old chat history", async () => {
  const { prior } = await deletedConversation();
  expect(
    prior
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n"),
  ).not.toContain(marker);
});
