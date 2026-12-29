import Database from "better-sqlite3";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as database from "@/server/db";
import { highlights, jobs, radarEntries, scholars } from "@/server/db/schema";
import {
  directionInput,
  highlight,
  jobProgress,
  jobTicket,
  radarList,
  venueInput,
} from "@/shared";
import { GET as feed } from "@/app/api/radar/route";
import { POST as sync } from "@/app/api/radar/sync/route";
import { GET as listJobs } from "@/app/api/jobs/route";
import { GET as detail } from "@/app/api/jobs/[id]/route";
import { POST as cancel } from "@/app/api/jobs/[id]/cancel/route";
import { POST as start } from "@/app/api/backfill/start/route";
import { GET as status } from "@/app/api/backfill/status/route";
import { offsetDay } from "@/server/pipeline/radar-sync";
import { startJobRunner } from "@/server/pipeline/job-runner";
import { registerRadarHooks } from "@/server/pipeline/ports";

let repo: database.Repository;
let folder: string;
const today = "2026-12-22";
const direction = directionInput.parse({
  slug: "tracing",
  name: "信息检索与诊断",
  keywords: ["information retrieval"],
});
const paper = {
  uniqueKey: "doi:10.1010/testing",
  title: "Information retrieval for operators",
  authors: ["Ada"],
  externalUrl: "https://example.org/paper",
  publishedAt: today,
  abstract: "A randomized experiment compared participant performance.",
};
const work = {
  display_name: paper.title,
  doi: "https://doi.org/10.1010/testing",
  publication_date: today,
  abstract: paper.abstract,
};
const request = (body: unknown) =>
  new Request("http://localhost", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const read = async (id: string) => {
  const res = await detail(new Request("http://localhost"), context(id));
  expect(res.headers.get("cache-control")).toBe("no-store");
  return jobProgress.parse(await res.json());
};
const finished = async (id: string) =>
  vi.waitFor(
    async () => {
      const job = await read(id);
      expect(job.status).toBe("succeeded");
      return job;
    },
    { interval: 10 },
  );
const getFeed = async (query = "") =>
  radarList.parse(
    await (await feed(new Request("http://localhost?" + query))).json(),
  );
const venue = () =>
  repo.addVenue(
    venueInput.parse({
      abbr: "KDD",
      fullName: "KDD",
      kind: "conference",
      connectorType: "openalex",
      connectorConfig: { sourceId: "S42", apiKey: "private-token" },
    }),
  );
beforeEach(() => {
  vi.setSystemTime(today + "T12:00:00+08:00");
  folder = mkdtempSync(join(tmpdir(), "folio-v3-"));
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockImplementation(() => repo);
  repo.addDirection(direction);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
});
afterEach(() => {
  registerRadarHooks({
    fetchFollowedScholarWorks: undefined,
    upsertScholarEvidence: undefined,
  });
  repo.close();
  rmSync(folder, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("migrates an empty DB and a populated copy of 0000 without changing FTS, saved links or text highlights", () => {
  expect(repo.db.all(sql`select * from __drizzle_migrations`)).toHaveLength(18);
  const source = join(process.cwd(), "src/server/db/migrations");
  mkdirSync(join(folder, "meta"));
  const journal = JSON.parse(
    readFileSync(join(source, "meta/_journal.json"), "utf8"),
  );
  journal.entries = journal.entries.slice(0, 1);
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify(journal));
  copyFileSync(
    join(source, "0000_foundation.sql"),
    join(folder, "0000_foundation.sql"),
  );
  const file = join(folder, "v2.db");
  const client = new Database(file);
  migrate(drizzle(client), { migrationsFolder: folder });
  client.exec(`
 INSERT INTO radar_items (id,unique_key,title,external_url,fetched_at,triage_status)
 VALUES ('r','title:old','Legacy tracing','https://example.org','2025-01-01T00:00:00Z','saved');
 INSERT INTO papers (id,unique_key,title,external_url,radar_item_id,created_at,updated_at)
 VALUES ('p','title:old','Legacy tracing','https://example.org','r','2025-01-01T00:00:00Z','2025-01-01T00:00:00Z');
 INSERT INTO highlights VALUES ('h','p',1,'[{"x":0,"y":0,"width":1,"height":1}]','excerpt','#ffff00',NULL,'2025-01-01T00:00:00Z','2025-01-01T00:00:00Z');
 `);
  client.close();
  const copy = join(folder, "copy.db");
  copyFileSync(file, copy);
  const upgraded = database.openRepository(copy);
  try {
    expect(upgraded.listPapers("lega")).toMatchObject([{ radarItemId: "r" }]);
    expect(upgraded.listRadar("tracing")).toMatchObject([
      { triageStatus: "saved" },
    ]);
    expect(upgraded.listFeed("latest")).toEqual([]);
    expect(
      highlight.parse(upgraded.db.select().from(highlights).get()),
    ).toMatchObject({ kind: "text", imagePath: null, text: "excerpt" });
    expect(upgraded.db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(
      upgraded.db.all(sql`select * from __drizzle_migrations`),
    ).toHaveLength(18);
  } finally {
    upgraded.close();
  }
});

it("returns 202 before fetching, coalesces 20 callers, and projects only public progress through completion", async () => {
  venue();
  const gate = Promise.withResolvers<Response>();
  const fetch = vi.fn(() => gate.promise);
  vi.stubGlobal("fetch", fetch);
  const responses = await Promise.all(
    Array.from({ length: 20 }, async () => {
      const req = request({});
      const res = await sync(req);
      expect(fetch).not.toHaveBeenCalled();
      expect(res.status).toBe(202);
      return jobTicket.parse(await res.json());
    }),
  );
  const { jobId } = responses[0];
  expect(new Set(responses.map((r) => r.jobId)).size).toBe(1);
  expect(responses.filter((r) => r.deduplicated)).toHaveLength(19);
  expect(await read(jobId)).toMatchObject({ phase: "queued", totalVenues: 1 });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const active = await (
    await listJobs(new Request("http://localhost?active=1"))
  ).json();
  expect(active).toMatchObject([
    { jobId, status: "running", phase: "fetch", currentVenue: "KDD" },
  ]);
  expect(JSON.stringify(active)).not.toMatch(
    /private-token|leaseUntil|payload|input/,
  );
  gate.resolve(Response.json({ results: [work] }));
  expect(await finished(jobId)).toMatchObject({
    phase: "done",
    scanned: 1,
    scored: 1,
    inserted: 1,
    partial: false,
  });
  expect(await getFeed()).toMatchObject([
    { recommendReason: `命中「信息检索与诊断」 · KDD · ${today}` },
  ]);
  expect(
    await (await listJobs(new Request("http://localhost?active=1"))).json(),
  ).toEqual([]);
  expect((await detail(request({}), context("missing"))).status).toBe(404);
});

it("aborts a running job idempotently, leaves unrelated jobs alone and fences late results", async () => {
  venue();
  repo.db
    .insert(jobs)
    .values({ id: "download", kind: "download", payload: {} })
    .run();
  const gate = Promise.withResolvers<Response>();
  let signal: AbortSignal | undefined;
  vi.stubGlobal("fetch", (_: unknown, init: RequestInit) => {
    signal = init.signal!;
    return gate.promise;
  });
  const { jobId } = await (await sync(request({}))).json();
  await vi.waitFor(() => expect(signal).toBeDefined());
  for (let i = 0; i < 2; i++) {
    const result = await cancel(request({}), context(jobId));
    expect(await result.json()).toMatchObject({
      status: "failed",
      phase: "failed",
      lastError: "已取消",
    });
  }
  expect(signal?.aborted).toBe(true);
  expect((await cancel(request({}), context("download"))).status).toBe(404);
  gate.resolve(Response.json({ results: [work] }));
  await new Promise((resolve) => setImmediate(resolve));
  expect(repo.listRadar()).toEqual([]);
  expect((await read(jobId)).lastError).toBe("已取消");
});

it("checks both ends of the Shanghai window, allows a true explicit since and preserves year precision only in the archive", async () => {
  const row = (key: string, publishedAt?: string) => ({
    ...paper,
    uniqueKey: "title:" + key,
    year: Number(today.slice(0, 4)),
    publishedAt,
  });
  const candidates = [
    row("year"),
    { ...row("dblp", today), rawSource: "dblp" },
    row("future", offsetDay(today, 1)),
    row("old", offsetDay(today, -30)),
    row("edge", offsetDay(today, -29)),
    row("now", today),
  ];
  const res = await sync(request({ candidates, async: true }));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ inserted: 2, filtered: 4 });
  expect((await getFeed()).map((i) => i.uniqueKey).sort()).toEqual([
    "title:edge",
    "title:now",
  ]);
  await sync(
    request({
      since: offsetDay(today, -30),
      candidates: [candidates.find((c) => c.uniqueKey === "title:old")],
    }),
  );
  expect(await getFeed()).toHaveLength(3);
  await sync(request({ stream: "backfill", candidates: [candidates[0]] }));
  expect(await getFeed("stream=backfill")).toMatchObject([
    { publicationDate: today.slice(0, 4), publishedAt: null },
  ]);
});

it("keeps saved and dismissed daily cards stable while indexing year slices and independently counting classics", async () => {
  await sync(
    request({ candidates: [paper, { ...paper, uniqueKey: "title:second" }] }),
  );
  const daily = await getFeed();
  repo.triage(daily[0].id, "saved");
  repo.triage(daily[1].id, "dismissed");
  const before = await getFeed();
  const calls: URL[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const u = new URL(url);
    calls.push(u);
    const filter = u.searchParams.get("filter")!;
    const year = filter.includes("<2025")
      ? 2019
      : Number(filter.match(/publication_year:(\d+)/)?.[1]);
    return Response.json({
      results: [
        {
          ...work,
          publication_year: year,
          publication_date: undefined,
          doi: year === 2025 ? work.doi : "10.1010/" + year,
          cited_by_count: 84,
        },
      ],
    });
  });
  const res = await start(
    request({ years: [2025, 2024], includeClassics: true }),
  );
  expect(res.status).toBe(202);
  const { jobId } = jobTicket.parse(await res.json());
  expect(await finished(jobId)).toMatchObject({
    completedVenues: 3,
    inserted: 3,
  });
  expect(calls).toHaveLength(3);
  expect(calls[2].searchParams.get("filter")).toContain(
    "publication_year:<2025,cited_by_count:>49",
  );
  expect(calls[0].searchParams.get("search")).toContain("information retrieval");
  expect(calls[0].searchParams.get("sort")).toBe("cited_by_count:desc");
  const after = await getFeed();
  expect(after.map((item) => ({ ...item, citationCount: null }))).toEqual(
    before,
  );
  expect(
    after.find((i) => i.uniqueKey === paper.uniqueKey)?.citationCount,
  ).toBe(84);
  const info = await (await status()).json();
  expect(info).toMatchObject({
    total: 3,
    byYear: { "2026": 0, "2025": 1, "2024": 1, pre2024: 1 },
    classics: 1,
    activeJob: null,
    lastJob: { jobId },
  });
  const classic = await getFeed("stream=backfill&year=classic&q=retrieval");
  expect(classic).toHaveLength(1);
  expect(classic[0]).toMatchObject({
    classic: true,
    recommendReason: "领域经典必读（引用 84） · 命中「信息检索与诊断」",
  });
  expect(
    await getFeed(
      "stream=backfill&year=2025&directionId=" +
        repo.listDirections()[0].id +
        "&minScore=80&limit=1",
    ),
  ).toHaveLength(1);
  expect(await getFeed("stream=all")).toHaveLength(4);
});

it("runs a daily refresh during a blocked archive page and resumes only its uncommitted cursor after lease loss", async () => {
  repo.close();
  const path = join(folder, "queue.db");
  repo = database.openRepository(path);
  repo.addDirection(direction);
  venue();
  const gate = Promise.withResolvers<Response>();
  const cursors: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const u = new URL(url);
    const cursor = u.searchParams.get("cursor");
    if (!cursor) return Response.json({ results: [work] });
    cursors.push(cursor);
    if (cursors.length === 2) return gate.promise;
    return Response.json({
      results: [
        {
          ...work,
          publication_date: "2024-03-12",
          doi: "10.1010/page" + cursor,
        },
      ],
      meta: { next_cursor: "next" },
    });
  });
  const { jobId } = await (
    await start(
      request({ years: [2024], includeClassics: false, limitPerSlice: 2 }),
    )
  ).json();
  await vi.waitFor(() => expect(cursors).toEqual(["*", "next"]));
  expect((await (await status()).json()).activeJob).toMatchObject({
    jobId,
    inserted: 1,
  });
  const daily = await (await sync(request({}))).json();
  expect(await finished(daily.jobId)).toMatchObject({ inserted: 1 });
  repo.db.run(
    sql`update jobs set payload_json=json_set(payload_json,'$.leaseUntil','2000-01-01') where id=${jobId}`,
  );
  const other = database.openRepository(path);
  try {
    startJobRunner(other);
    expect(await finished(jobId)).toMatchObject({ inserted: 2, scanned: 2 });
    expect(cursors).toEqual(["*", "next", "next"]);
    gate.resolve(
      Response.json({
        results: [
          { ...work, doi: "10.1010/stale", publication_date: "2024-03-01" },
        ],
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      repo.db.select().from(jobs).where(eq(jobs.id, jobId)).get()?.attempts,
    ).toBe(2);
    expect(repo.db.select().from(radarEntries).all()).toHaveLength(3);
    expect(repo.listRadar().some((i) => i.doi === "10.1010/stale")).toBe(false);
  } finally {
    other.close();
  }
});

it("scores followed-scholar works, filters off-topic papers from latest feed, and records all evidence", async () => {
  repo.db
    .insert(scholars)
    .values({
      id: "s",
      openAlexId: "A12",
      displayName: "Ada",
      followedAt: new Date().toISOString(),
    })
    .run();
  const evidence = vi.fn();
  registerRadarHooks({
    fetchFollowedScholarWorks: async () => [
      {
        ...paper,
        uniqueKey: "title:edu-scholar-work",
        title: "Information retrieval with adaptive feedback",
        abstract:
          "An empirical field study study analyzing how participant research outcomes improve with feedback.",
        rawSource: "openalex",
        scholarIds: ["s"],
      },
      {
        ...paper,
        uniqueKey: "title:robotics-offtopic",
        title: "Adapting foundation models for robotic manipulation",
        abstract:
          "A robot arm learns bimanual grasping and manipulation skills from teleoperation trajectories.",
        rawSource: "openalex",
        scholarIds: ["s"],
      },
    ],
    upsertScholarEvidence: evidence,
  });
  const { jobId } = await (await sync(request({}))).json();
  await finished(jobId);
  expect(evidence).toHaveBeenCalledOnce();
  expect(evidence.mock.calls[0]?.[1]).toHaveLength(2);
  const items = await getFeed();
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    title: "Information retrieval with adaptive feedback",
    matchedScholarIds: ["s"],
    recommendReason: expect.stringContaining("关注学者新作"),
  });
  expect(items[0]!.aiScore).toBeGreaterThanOrEqual(63);
  expect(items[0]!.aiTldr).toBe("");
});

it("deduplicates by normalized title before scoring and merges followed scholarIds with affinity boost", async () => {
  venue();
  repo.db
    .insert(scholars)
    .values({
      id: "s2",
      openAlexId: "A99",
      displayName: "Example Author 17",
      followedAt: new Date().toISOString(),
    })
    .run();
  const evidence = vi.fn();
  registerRadarHooks({
    fetchFollowedScholarWorks: async () => [
      {
        ...paper,
        uniqueKey: "doi:10.48550/arxiv.2604.00001",
        doi: "10.48550/arxiv.2604.00001",
        arxivId: "2604.00001",
        title:
          "A Multimodal Dataset of Academic Writing Under Generative AI: Information Retrieval Study",
        abstract:
          "A randomized controlled experiment evaluates information retrieval on participant writing.",
        rawSource: "openalex",
        scholarIds: ["s2"],
      },
    ],
    upsertScholarEvidence: evidence,
  });
  vi.stubGlobal("fetch", async () =>
    Response.json({
      results: [
        {
          id: "https://openalex.org/W777",
          display_name:
            "A Multimodal Dataset of Academic Writing Under Generative AI — Information Retrieval Study",
          publication_date: today,
          abstract:
            "A randomized controlled experiment evaluates information retrieval on participant writing.",
          primary_location: {
            landing_page_url: "https://arxiv.org/abs/2604.00001",
          },
        },
      ],
    }),
  );
  const { jobId } = await (await sync(request({}))).json();
  const job = await finished(jobId);
  expect(job.duplicates).toBeGreaterThanOrEqual(1);
  const items = await getFeed();
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    matchedScholarIds: ["s2"],
  });
  expect(items[0]!.aiScore).toBeLessThanOrEqual(95);
  expect(items[0]!.aiScore).toBeGreaterThanOrEqual(80);
  expect(items[0]!.aiTldr).toBe("");
  expect(evidence).toHaveBeenCalledOnce();
});

it("bounds unresponsive model requests, preserves rule scores and publishes at most 20 per day", async () => {
  venue();
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "fake");
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    timeout(ms === 6000 ? 40 : ms),
  );
  let models = 0;
  const results = Array.from({ length: 30 }, (_, i) => ({
    ...work,
    doi: "10.1010/gem" + i,
  }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.includes("openalex.org")) return Response.json({ results });
    models += JSON.parse(String(init.body))
      .messages.map((m: { role: string; content: string }) =>
        m.role === "user" ? JSON.parse(m.content).candidates.length : 0,
      )
      .reduce((a: number, b: number) => a + b, 0);
    return new Promise<Response>(() => {});
  });
  const { jobId } = await (await sync(request({ limit: 30 }))).json();
  expect(await finished(jobId)).toMatchObject({
    inserted: 20,
    partial: true,
    scored: 30,
  });
  expect(models).toBe(20);
  expect(await getFeed()).toHaveLength(20);
  const next = await (await sync(request({ limit: 30, useLlm: false }))).json();
  expect(await finished(next.jobId)).toMatchObject({ inserted: 0 });
});

it("marks stalled sources partial and does not turn a year-only OpenAlex work into a fresh paper", async () => {
  venue();
  repo.addVenue(
    venueInput.parse({
      abbr: "Other",
      fullName: "Other",
      kind: "conference",
      connectorType: "openalex",
      connectorConfig: { sourceId: "S99" },
    }),
  );
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    timeout(ms === 6000 ? 40 : ms),
  );
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("S99")) return new Promise<Response>(() => {});
    return Response.json({
      results: [
        work,
        {
          ...work,
          doi: "10.1010/no-date",
          publication_year: Number(today.slice(0, 4)),
          publication_date: undefined,
        },
      ],
    });
  });
  const { jobId } = await (await sync(request({}))).json();
  const job = await finished(jobId);
  expect(job).toMatchObject({
    partial: true,
    completedVenues: 2,
    inserted: 1,
    filtered: 1,
    failedVenues: [{ abbr: "Other" }],
  });
  expect(await getFeed()).toHaveLength(1);
});

it("falls back from an empty scoped source search and rejects low citation classics and dates inside the daily window", async () => {
  venue();
  const queries: URL[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const u = new URL(url);
    queries.push(u);
    if (u.hostname === "api.crossref.org") return new Response(null, { status: 404 });
    if (u.searchParams.get("filter")!.includes("source.id:S42"))
      return Response.json({ results: [] });
    return Response.json({
      results: [
        work,
        ...[49, 50].map((n) => ({
          ...work,
          publication_date: "2023-08-01",
          doi: "10.1010/legacy" + n,
          cited_by_count: n,
        })),
      ],
    });
  });
  const { jobId } = await (
    await start(request({ years: [], includeClassics: true }))
  ).json();
  expect(await finished(jobId)).toMatchObject({ inserted: 1, filtered: 2 });
  expect(queries).toHaveLength(3);
  expect(queries[1].hostname).toBe("api.crossref.org");
  expect(queries[1].searchParams.get("query.container-title")).toBe("ACM SIGKDD Conference on Knowledge Discovery and Data Mining");
  expect(queries[2].searchParams.get("filter")).toContain(
    "to_publication_date:" + offsetDay(today, -30),
  );
  expect(await getFeed("stream=backfill")).toMatchObject([
    { citationCount: 50, classic: true },
  ]);
});

it("rejects oversize requests and bounds lock contention without creating a phantom ticket", async () => {
  expect((await sync(request({ ignored: "a".repeat(262144) }))).status).toBe(
    413,
  );
  repo.close();
  const path = join(folder, "busy.db");
  repo = database.openRepository(path);
  const writer = new Database(path);
  writer.exec("BEGIN IMMEDIATE");
  try {
    const res = await sync(request({}));
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("1");
    expect(repo.db.select().from(jobs).all()).toEqual([]);
  } finally {
    writer.close();
  }
});
