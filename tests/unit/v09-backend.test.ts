import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { papers, radarEntries, radarItems } from "@/server/db/schema";
import { dataRevision } from "@/server/db/read-model";
import { getInsights } from "@/server/analytics/insights";
import { directionInput } from "@/shared";
import { progress, updateInfo } from "@/shared/desktop-update";
import { qaStreamEventSchema } from "@/shared/qa-stream";
import { legacyCleanupInput } from "@/shared/legacy-copies";
import * as accounts from "@/server/desktop/accounts";
import * as gateway from "@/server/outbound";
import * as qa from "@/app/api/papers/[id]/qa/route";
import {
  activate,
  stage,
  rollback,
  listCopies,
  cleanupCopies,
} from "@/server/import-legacy";
import { GET as copies } from "@/app/api/desktop/import/copies/route";
import { POST as cleanup } from "@/app/api/desktop/import/cleanup/route";
import { rememberFeedback, memoryState } from "@/server/ai/memory";
import { decide, patchMemory, settings } from "@/server/ai/memory-api";
import { resolveAiConfig } from "@/server/ai/provider";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { buildFixturePdf } from "../fixtures/reader-pdf";

let root: string, repo: db.Repository;
const context = (id = "p") => ({ params: Promise.resolve({ id }) });
const post = (data: unknown, signal?: AbortSignal, accept = "application/json") =>
  new Request("http://localhost/test", {
    method: "POST",
    headers: { "content-type": "application/json", accept },
    body: JSON.stringify(data),
    signal,
  });
const record = {
  title: "A controlled measurement",
  externalUrl: "https://example.org/article",
};
const count = () =>
  repo.client.prepare("SELECT count(*) FROM paper_qa_turns").pluck().get();
function item(id: string, title: string) {
  repo.db
    .insert(radarItems)
    .values({
      ...record,
      id,
      title,
      uniqueKey: id,
      abstract: "",
      triageStatus: "new",
      aiScore: 85,
    })
    .run();
  repo.db
    .insert(radarEntries)
    .values({
      id: "e" + id,
      radarItemId: id,
      stream: "backfill",
      day: "2025-03-01",
      score: 85,
      recommendReason: "Selected phrase",
      directionIds: ["d", "d"],
    })
    .run();
}
function desktop(channel = "ollama") {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubGlobal("openfolio", { keys: {}, native: vi.fn() });
  writeFileSync(
    join(root, "desktop.json"),
    JSON.stringify({
      version: 2,
      deep: { channel, model: "synthetic" },
      fast: { channel: "deepseek_api", model: "fast" },
    }),
  );
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "folio-contract-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("OPENFOLIO_LIBRARY_ROOT", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = db.openRepository(join(root, "app.db"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
  repo.db
    .insert(papers)
    .values({ ...record, id: "p", uniqueKey: "paper" })
    .run();
});
afterEach(() => {
  if (repo.isOpen()) repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("rebuilds projections on upgrade and keeps cross-connection changes and rollback coherent", async () => {
  item("x", "Über Straße");
  item("y", "雨水");
  const scope = {
    stream: "backfill" as const,
    directionId: "d",
    fields: true,
    q: "ÜBE",
  };
  expect(repo.radarFeed.page(scope, 40).items.map((i) => i.id)).toEqual(["x"]);
  expect(repo.radarFeed.count({ ...scope, q: "雨水" }).total).toBe(1);
  await vi.waitFor(() =>
    expect(
      repo.client
        .prepare("SELECT count(*) FROM radar_search_keys WHERE dirty=1")
        .pluck()
        .get(),
    ).toBe(0),
  );
  expect(repo.radarFeed.count({ ...scope, q: "STRaße" }).total).toBe(1);
  expect(repo.radarFeed.count({ ...scope, q: "phrase" }).total).toBe(2);
  const insights = getInsights(repo),
    revision = dataRevision(repo.client);
  const other = new Database(join(root, "app.db"));
  try {
    other.exec(
      "INSERT OR REPLACE INTO workspace_state VALUES(1,'existing',2,'personal',1,1)",
    );
    expect(getInsights(repo)).toBe(insights);
    expect(dataRevision(repo.client)).toBe(revision);
    other.exec("UPDATE radar_items SET title='New title' WHERE id='x'");
    expect(getInsights(repo)).not.toBe(insights);
    expect(repo.radarFeed.page(scope, 40).items).toEqual([]);
    expect(repo.radarFeed.count({ ...scope, q: "new title" }).total).toBe(1);
    repo.client.exec("BEGIN; DELETE FROM radar_entries WHERE id='ex'");
    expect(repo.radarFeed.count({ ...scope, q: "new title" }).total).toBe(0);
    repo.client.exec("ROLLBACK");
    expect(repo.radarFeed.count({ ...scope, q: "new title" }).total).toBe(1);
    other.exec(
      "UPDATE radar_entries SET direction_ids_json='[\"other\"]' WHERE id='ex'",
    );
    expect(repo.radarFeed.count({ ...scope, q: undefined }, true).directions).toEqual([
      { id: "d", count: 1 },
    ]);
  } finally {
    other.close();
  }
  repo.client.exec(
    "DELETE FROM radar_feed_facts;UPDATE read_model_revision SET initialized=0",
  );
  repo.close();
  repo = db.openRepository(join(root, "app.db"));
  expect(repo.radarFeed.count({ stream: "backfill" }).total).toBe(2);
});

const parse = (text: string) =>
  text
    .trim()
    .split("\n\n")
    .map((frame) => {
      const [event, line] = frame.split("\n");
      const value = qaStreamEventSchema.parse(JSON.parse(line.slice(6)));
      expect(event).toBe("event: " + value.type);
      return value;
    });
function controlledStream() {
  let output!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const upstream = vi.spyOn(gateway, "outboundFetch").mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            output = controller;
          },
          cancel,
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  );
  const delta = (content: string) => {
    const chunk = Buffer.from(
      "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\r\n\r\n",
    );
    for (const byte of chunk) output.enqueue(Uint8Array.of(byte));
  };
  return {
    upstream,
    delta,
    cancel,
    finish() {
      output.enqueue(Buffer.from("data: [DONE]\n\n"));
      output.close();
    },
    truncate() {
      output.close();
    },
  };
}
it("streams split UTF-8 and escaped JSON on the deep Ollama route before committing a complete turn", async () => {
  await storeAndParsePaperPdf(repo, "p", buildFixturePdf(["A controlled measurement."]));
  desktop();
  const stream = controlledStream();
  const response = await qa.POST(
    post({ question: "What?" }, undefined, "application/json, text/event-stream"),
    context(),
  );
  expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
  expect(response.headers.get("vary")).toBe("Accept");
  expect(response.headers.get("x-accel-buffering")).toBe("no");
  const reader = response.body!.getReader();
  const next = async () =>
    parse(new TextDecoder().decode((await reader.read()).value))[0];
  expect(await next()).toMatchObject({ type: "meta", mode: "llm" });
  expect(stream.upstream.mock.calls[0][0]).toBe(
    "http://127.0.0.1:11434/v1/chat/completions",
  );
  expect(JSON.parse(String(stream.upstream.mock.calls[0][1]?.body))).toMatchObject({
    stream: true,
    model: "synthetic",
  });
  stream.delta('{"answer":"首段\\u');
  expect(await next()).toEqual({ type: "delta", text: "首段" });
  expect(count()).toBe(0);
  stream.delta('0021","citations":[{"page":1,"quote":"measurement"}]}');
  stream.finish();
  expect(await next()).toEqual({ type: "delta", text: "!" });
  expect(await next()).toMatchObject({ type: "citation", citation: { page: 1 } });
  const done = await next();
  expect(done).toMatchObject({
    type: "done",
    result: { answer: "首段!", mode: "llm" },
  });
  expect(done.type === "done" && done.turnId).toBe(
    repo.client.prepare("SELECT id FROM paper_qa_turns").pluck().get(),
  );
  expect((await reader.read()).done).toBe(true);
});
it.each(["cancel", "abort", "truncate"])(
  "keeps incomplete SSE out of history on %s",
  async (mode) => {
    desktop();
    const stream = controlledStream(),
      controller = new AbortController();
    const response = await qa.POST(
      post({ question: "test", stream: true }, controller.signal),
      context(),
    );
    const reader = response.body!.getReader();
    await reader.read();
    stream.delta('{"answer":"draft');
    await reader.read();
    if (mode === "cancel") await reader.cancel();
    if (mode === "abort") controller.abort();
    if (mode === "truncate") {
      stream.truncate();
      expect(parse(new TextDecoder().decode((await reader.read()).value))[0]).toEqual({
        type: "error",
        code: "QA_FAILED",
        message: "回答未完成，请稍后重试。",
      });
    } else {
      expect(stream.upstream.mock.calls[0][1]?.signal?.aborted).toBe(true);
      await vi.waitFor(() => expect(stream.cancel).toHaveBeenCalled());
    }
    expect((await reader.read()).done).toBe(true);
    expect(count()).toBe(0);
  },
);
it.each(["agy", "codex", "gemini", "claude"])(
  "uses the deep %s account without a key",
  async (channel) => {
    desktop(channel);
    const cli = vi
      .spyOn(accounts, "complete")
      .mockImplementation(async (_, __, signal, emit) => {
        expect(signal?.aborted).toBe(false);
        const json = '{"answer":"ready","citations":[]}';
        emit?.(json);
        return json;
      });
    const frames = parse(
      await (await qa.POST(post({ question: "test", stream: true }), context())).text(),
    );
    expect(cli.mock.calls[0][0].mode).toBe(channel);
    expect(frames.at(-1)).toMatchObject({
      type: "done",
      result: { mode: "llm", answer: "ready" },
    });
  },
);
it.each(["gemini", "openai", "deepseek"])("uses the deep %s API", async (provider) => {
  desktop(provider + "_api");
  const { baseUrl } = resolveAiConfig({ role: "reader" });
  writeFileSync(
    join(root, "ai-models.json"),
    JSON.stringify({ providers: { [provider]: { keyBaseUrl: baseUrl } } }),
  );
  vi.stubGlobal("openfolio", {
    keys: { [provider]: { apiKey: randomUUID(), keyBaseUrl: baseUrl } },
  });
  const stream = controlledStream();
  const response = await qa.POST(post({ question: "test", stream: true }), context());
  expect(stream.upstream.mock.calls[0]?.[0]).toBe(baseUrl + "/chat/completions");
  stream.delta('{"answer":"ok","citations":[]}');
  stream.finish();
  expect(parse(await response.text()).at(-1)).toMatchObject({
    type: "done",
    result: { mode: "llm", answer: "ok" },
  });
});
it("resets malformed model output to an offline answer and keeps JSON backward compatible", async () => {
  desktop();
  const stream = controlledStream();
  const r = await qa.POST(post({ question: "test", stream: true }), context());
  stream.delta('{"answer":"draft","citations":false}');
  stream.finish();
  const frames = parse(await r.text());
  expect(frames).toContainEqual(
    expect.objectContaining({ type: "delta", reset: true }),
  );
  const json = await qa.POST(
    post({ question: "test", useLlm: false }, undefined, "text/event-stream;q=0"),
    context(),
  );
  expect(frames.at(-1)).toMatchObject({ type: "done", result: await json.json() });
});

it("scopes negative feedback to shared phrases, accepts edits and requires revisions for content", async () => {
  const d = repo.addDirection(
    directionInput.parse({ slug: "metrics", name: "Observations", enabled: true }),
  );
  await settings(post({ autoLearn: true }));
  for (const id of ["one", "two", "three"]) {
    item(id, "Spectral clustering of " + id);
    rememberFeedback(repo, "triage:" + id, [d.id, d.id], "dislike", "triage_feedback");
  }
  expect(memoryState(repo).suggestions).toHaveLength(0);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7000);
  const [s] = memoryState(repo).suggestions;
  expect(s).toMatchObject({
    scope: "subtopic",
    parentDirection: d.name,
    sampleCount: 3,
  });
  expect(s.content).toContain("spectral clustering");
  const { memory } = await (
    await decide(
      post({ decision: "accept", content: " Fewer spectral tests " }),
      context(s.id),
    )
  ).json();
  expect(memory.content).toBe("Fewer spectral tests");
  expect(memoryState(repo).suggestions).toHaveLength(0);
  expect(
    (await patchMemory(post({ category: "direction" }), context(memory.id))).status,
  ).toBe(428);
  expect((await patchMemory(post({ enabled: false }), context(memory.id))).status).toBe(
    200,
  );
  expect(
    (
      await patchMemory(
        post({ expectedRevision: 1, content: "stale" }),
        context(memory.id),
      )
    ).status,
  ).toBe(409);
});
it("does not suppress a core direction when dismissed papers have no common phrase", async () => {
  const d = repo.addDirection(
    directionInput.parse({ slug: "metrics", name: "Observations", enabled: true }),
  );
  await settings(post({ autoLearn: true }));
  for (const id of ["one", "two", "three", "four"])
    rememberFeedback(
      repo,
      id,
      [d.id],
      id === "four" ? "direction" : "dislike",
      "triage_feedback",
    );
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7000);
  expect(memoryState(repo).suggestions).toEqual([]);
});
it("keeps fallback provenance and treats unknown asset size as unknown only in progress", () => {
  const payload = {
    available: true,
    current: "0.8.0",
    latest: "999.0.1",
    metadataSource: "direct_fallback",
    fallbackReason: "rate_limited",
    asset: { name: "openFOLIO_999.0.1_arm64.dmg" },
  };
  expect(updateInfo.parse(payload)).toEqual(payload);
  expect(
    progress.parse({
      downloadedBytes: 42,
      totalBytes: 0,
      percent: 0,
      speedBps: 15,
      etaSec: 0,
    }).totalBytes,
  ).toBe(0);
  expect(
    updateInfo.safeParse({ ...payload, releaseUrl: "https://example.org/bad" }).success,
  ).toBe(false);
  expect(
    updateInfo.safeParse({ ...payload, asset: { ...payload.asset, size: -1 } }).success,
  ).toBe(false);
});
it("requires desktop authentication, canonical IDs and literal confirmation", async () => {
  expect((await copies(new Request("http://localhost"))).status).toBe(403);
  desktop();
  for (const id of [
    "../app.db",
    "restored-123",
    ".imports/" + randomUUID() + "/..",
    "active-library",
    "",
  ]) {
    expect(legacyCleanupInput.safeParse({ ids: [id], confirm: true }).success).toBe(
      false,
    );
    expect((await cleanup(post({ ids: [id], confirm: true }))).status).toBe(400);
  }
  expect(
    (await cleanup(post({ ids: ["restored-" + randomUUID()], confirm: false }))).status,
  ).toBe(400);
});
it("revalidates active, all rollback links, running library, candidates and byte counts under the library lock", async () => {
  desktop();
  const other = realpathSync(mkdtempSync(join(tmpdir(), "legacy-input-")));
  try {
    db.openRepository(join(other, "app.db")).close();
    const a = (await stage(other, root)).runId;
    await activate(root, a);
    const b = (await stage(other, root)).runId;
    await activate(root, b);
    const c = (await stage(other, root)).runId;
    const list = await (await copies(new Request("http://localhost"))).json();
    expect(list.activeLibrary).toBe("restored-" + b);
    expect(list.copies).toContainEqual(
      expect.objectContaining({ id: "restored-" + a, protectReason: "rollback_chain" }),
    );
    expect(list.copies).toContainEqual(
      expect.objectContaining({ id: ".imports/" + b, protectReason: "active" }),
    );
    expect(list.copies).toContainEqual(
      expect.objectContaining({
        id: ".imports/" + c,
        kind: "staged_candidate",
        protected: false,
      }),
    );
    const ids = [
      "restored-" + a,
      ".imports/" + a,
      "restored-" + b,
      ".imports/" + b,
      ".imports/" + c,
    ];
    const result = await (await cleanup(post({ ids, confirm: true }))).json();
    expect(result).toEqual({
      ok: true,
      deletedIds: ids.slice(-1),
      skippedIds: ids.slice(0, -1),
      freedBytes: list.reclaimableBytes,
    });
    expect(result.freedBytes).toBeGreaterThan(0);
    const second = db.openRepository(join(root, "restored-" + b, "app.db"));
    try {
      await rollback(root, b);
      expect((await listCopies(root)).copies).toContainEqual(
        expect.objectContaining({ id: "restored-" + b, protectReason: "in_progress" }),
      );
    } finally {
      second.close();
    }
    vi.stubEnv("FOLIO_DATA_DIR", join(root, "restored-" + b));
    expect((await listCopies(root)).copies).toContainEqual(
      expect.objectContaining({ id: "restored-" + b, protectReason: "in_progress" }),
    );
    vi.stubEnv("FOLIO_DATA_DIR", root);
    expect((await cleanupCopies(root, { ids, confirm: true })).deletedIds).toEqual([
      "restored-" + b,
      ".imports/" + b,
    ]);
    expect(existsSync(join(root, "restored-" + a, "app.db"))).toBe(true);
    await rollback(root, a);
    expect((await listCopies(root)).activeLibrary).toBe("");
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});
it("fails closed on links and invalid manifests and refuses an occupied cross-process lock", async () => {
  const id = randomUUID(),
    copy = "restored-" + id;
  mkdirSync(join(root, copy));
  const lock = new Database(join(root, ".library-switch.sqlite"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
    await expect(
      cleanupCopies(root, { ids: [copy], confirm: true }),
    ).rejects.toMatchObject({ code: "SQLITE_BUSY" });
  } finally {
    lock.close();
  }
  symlinkSync(join(root, "app.db"), join(root, copy, "alias"));
  await expect(cleanupCopies(root, { ids: [copy], confirm: true })).rejects.toThrow();
  expect(existsSync(join(root, "app.db"))).toBe(true);
  rmSync(join(root, copy, "alias"));
  mkdirSync(join(root, ".imports", id), { recursive: true });
  writeFileSync(
    join(root, ".imports", id, "manifest.json"),
    '{"sums":{},"previous":"../outside"}',
  );
  await expect(cleanupCopies(root, { ids: [copy], confirm: true })).rejects.toThrow();
  expect(existsSync(join(root, copy))).toBe(true);
});

it("ignores nested fields and never emits a fabricated page or quote", async () => {
  desktop();
  const stream = controlledStream();
  const response = await qa.POST(post({ question: "test", stream: true }), context());
  stream.delta(
    '{"extra":{"answer":"internal"},"answer":"actual","citations":[{"page":2,"quote":"measurement"},{"page":1,"quote":"unrelated"}]}',
  );
  stream.finish();
  const frames = parse(await response.text());
  expect(frames.filter((f) => f.type === "delta")).toEqual([
    { type: "delta", text: "actual" },
  ]);
  expect(frames.at(-1)).toMatchObject({ type: "done", result: { citations: [] } });
});
it("aborts an official account when its reader disconnects", async () => {
  desktop("codex");
  const call = vi
    .spyOn(accounts, "complete")
    .mockImplementation(async (_choice, _message, signal, emit) => {
      emit?.('{"answer":"draft');
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(Error("cancelled")), {
          once: true,
        }),
      );
    });
  const response = await qa.POST(post({ question: "test", stream: true }), context());
  const reader = response.body!.getReader();
  await reader.read();
  await reader.read();
  await reader.cancel();
  expect(call.mock.calls[0][2]?.aborted).toBe(true);
  expect(count()).toBe(0);
});
it("accepts one strong If-Match and increments revisions on edit", async () => {
  const m = await (
    await import("@/server/ai/memory")
  ).addMemory(repo, { category: "method", content: "observations", source: "manual" });
  const edit = (tag: string) => {
    const req = post({ content: "comparison" });
    req.headers.set("if-match", tag);
    return patchMemory(req, context(m!.id));
  };
  expect((await edit('W/"1"')).status).toBe(400);
  expect((await edit('"1"')).headers.get("etag")).toBe('"2"');
  expect((await edit('"1"')).status).toBe(412);
});
