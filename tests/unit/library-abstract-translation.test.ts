import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { POST } from "@/app/api/papers/[id]/translate/route";
import * as db from "@/server/db";
import { papers } from "@/server/db/schema";
import { librarySession } from "@/server/library-session";
import { abstractTranslationKey } from "@/shared/abstract-structure";
import { writeCache } from "@/server/social/cache";

let repo: db.Repository;
const id = "lake-survey";
const abstract = "We sampled ten lakes.";
const abstractKey = abstractTranslationKey("lib:" + id, abstract);
const input = { abstractKey, confirmed: true };
const run = (data: object, session = librarySession, origin = "http://localhost") =>
  POST(new Request("http://localhost/api/papers/" + id + "/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Library-Session": session, origin },
    body: JSON.stringify(data),
  }), { params: Promise.resolve({ id }) });

beforeEach(() => {
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
  repo.db.insert(papers).values({
    id, title: "Unsent title", uniqueKey: "title:lake-survey",
    externalUrl: "https://example.org/survey", abstract,
  }).run();
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "mock");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    choices: [{ message: { content: "我们采样了十座湖泊。" } }],
  })));
});

afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("requires this library, a matching abstract and explicit permission before translating", async () => {
  expect((await run(input, "")).status).toBe(403);
  expect((await run(input, librarySession, "https://example.org")).status).toBe(403);
  expect((await run({ ...input, abstract: "untrusted" })).status).toBe(400);
  expect((await run({ ...input, abstractKey: "stale" })).status).toBe(409);
  writeCache(repo, "abstract_zh:" + abstractTranslationKey(id, abstract), "雷达译文", 60000);
  expect(await (await run({ abstractKey })).json()).toMatchObject({ mode: "confirm" });
  expect(fetch).not.toHaveBeenCalled();
  expect(await (await run(input)).json()).toMatchObject({ mode: "llm", cached: false });
  const sent = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
  expect(sent.messages.at(-1).content).toBe(abstract);
  expect(JSON.stringify(sent)).not.toContain("Unsent title");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  expect(await (await run({ abstractKey })).json()).toEqual({
    cached: true, translationZh: "我们采样了十座湖泊。",
  });
  repo.db.update(papers).set({ abstract: "Edited." }).where(eq(papers.id, id)).run();
  expect((await run(input)).status).toBe(409);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("never calls a model offline, after deletion or for a missing abstract", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  expect(await (await run(input)).json()).toMatchObject({ mode: "offline", cached: false });
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  repo.db.update(papers).set({ abstract: null }).run();
  expect((await run(input)).status).toBe(409);
  repo.db.delete(papers).run();
  expect((await run(input)).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});
