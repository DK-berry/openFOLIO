import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { POST as retryRoute } from "@/app/api/jobs/[id]/retry/route";
import { POST as triggerRoute } from "@/app/api/patrol/trigger/route";
import { librarySession } from "@/server/library-session";
import * as database from "@/server/db";
import * as provider from "@/server/ai/provider";
import { addMemory } from "@/server/ai/memory";
import * as alex from "@/server/connectors/openalex";
import * as crossref from "@/server/connectors/crossref";
import { customUrlConnector } from "@/server/connectors/custom-url";
import { openRepository, shanghaiDay, type Repository } from "@/server/db";
import { jobs, radarEntries, radarItems } from "@/server/db/schema";
import {
  cancelJob,
  enqueueRadarSync,
  getJob,
  startJobRunner,
} from "@/server/pipeline/job-runner";
import {
  getPatrolState,
  getPatrolStatus,
  retryPatrol,
  runPatrolTick,
  triggerPatrol,
} from "@/server/pipeline/scheduler";
import { directionInput, venueInput } from "@/shared";

const morning = Date.parse("2026-03-09T08:00:00+08:00");
let repo: Repository;
let root: string;
let path: string;
let failures: Set<number>;
let sources: number[];
let batches: string[][];
let model: string;
let endpoint: string;
let disconnectBatch: number;
let malformed: string | undefined;
let direction: string;
const all = Array.from({ length: 10 }, (_, i) => i);

function sample(i: number) {
  return {
    uniqueKey: "doi:10.1000/test-" + i,
    doi: "10.1000/test-" + i,
    title: "Sample comparison " + i,
    abstract: "A validation experiment for sample " + i,
    authors: ["Example"],
    externalUrl: "https://papers.example.org/" + i,
    publishedAt: shanghaiDay(),
    rawSource: "custom_url",
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "patrol-test-"));
  path = join(root, "patrol.sqlite");
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DB_PATH", path);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(morning);
  repo = openRepository(path);
  direction = repo.addDirection(
    directionInput.parse({
      name: "Samples",
      slug: "samples",
      keywords: ["sample"],
    }),
  ).id;
  for (const i of all) {
    repo.addVenue(
      venueInput.parse({
        abbr: "V" + i,
        fullName: "Source " + i,
        kind: "feed",
        connectorType: "custom_url",
        connectorConfig: { index: i },
      }),
    );
  }
  failures = new Set();
  sources = [];
  batches = [];
  model = "";
  endpoint = "https://model.example.org";
  disconnectBatch = 2;
  malformed = undefined;
  vi.spyOn(customUrlConnector, "fetchCandidates").mockImplementation(
    async ({ config }) => {
      const i = Number(config.index);
      sources.push(i);
      if (failures.has(i)) throw Error("503");
      return [sample(i)];
    },
  );
  vi.spyOn(provider, "getAiConfig").mockImplementation(() => ({
    apiKey: model ? "test" : undefined,
    fastModel: model,
    strongModel: model,
    baseUrl: endpoint,
  }));
  vi.spyOn(provider, "chatJson").mockImplementation(async ({ prompt }) => {
    const rows: { title: string }[] = JSON.parse(prompt).candidates;
    batches.push(rows.map((row) => row.title));
    if (batches.length === disconnectBatch) throw Error("connection closed");
    const results = rows.map((row, index) =>
      row.title === malformed
        ? { index }
        : {
            index,
            aiScore: 92,
            matchedDirectionIds: [direction],
            aiTldr: "文章比较了不同样本的测量结果",
            aiTransferNote: "可以核对各组的观测条件",
          },
    );
    return { data: { results }, tokens: rows.length };
  });
});

afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function finished(id: string) {
  await vi.waitFor(
    () => expect(["failed", "succeeded"]).toContain(getJob(repo, id)?.status),
    { interval: 10, timeout: 3500 },
  );
  return getJob(repo, id)!;
}

function reopen() {
  repo.close();
  repo = openRepository(path);
  sources = [];
}

it("coalesces 20 starts and resumes only the three failures after reopening", async () => {
  failures = new Set([1, 4, 7]);
  const ids = await Promise.all(
    Array.from({ length: 20 }, async () => triggerPatrol(repo).jobId),
  );
  expect(new Set(ids).size).toBe(1);
  expect(provider.getAiConfig).toHaveBeenCalledTimes(1);
  const first = await finished(ids[0]);
  expect(first).toMatchObject({ status: "succeeded", partial: true, inserted: 7 });
  expect(sources).toEqual(all);
  reopen();
  failures.clear();
  const retry = await finished(triggerPatrol(repo).jobId);
  expect(sources).toEqual([1, 4, 7]);
  expect(retry).toMatchObject({ partial: false, inserted: 3, reusedVenues: 7 });
  expect(repo.db.select().from(radarItems).all()).toHaveLength(10);
  sources = [];
  await finished(triggerPatrol(repo).jobId);
  expect(sources).toEqual(all);
});

it("keeps the slot open until complete, then starts the next slot from scratch", async () => {
  failures = new Set([1, 4, 7]);
  const job = await finished(runPatrolTick(repo)!.jobId);
  expect(job.partial).toBe(true);
  expect(sources).toEqual(all);
  reopen();
  failures.clear();
  const state = getPatrolState(repo);
  expect(state.lastSlotKey).toBeNull();
  const retryAt = Date.parse(state.nextRetryAt!);
  expect(retryAt).toBe(Date.parse(job.updatedAt) + 900000);
  expect(runPatrolTick(repo, retryAt - 1)).toBeNull();
  vi.setSystemTime(retryAt);
  const retry = runPatrolTick(repo);
  expect(retry).toBeTruthy();
  await finished(retry!.jobId);
  expect(sources).toEqual([1, 4, 7]);
  expect(getPatrolState(repo).lastSlotKey).toBe("2026-03-09@08:00");
  sources = [];
  vi.setSystemTime(morning + 12 * 3600000);
  await finished(runPatrolTick(repo)!.jobId);
  expect(sources).toEqual(all);
});

it("reclaims the tenth source and rejects the old lease holder", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof sample>[]>();
  const original = vi.mocked(customUrlConnector.fetchCandidates).getMockImplementation()!;
  vi.mocked(customUrlConnector.fetchCandidates).mockImplementation(async (request) => {
    const rows = await original(request);
    return sources.length === 10 && request.config.index === 9 ? pending.promise : rows;
  });
  const id = triggerPatrol(repo).jobId;
  await vi.waitFor(() => expect(getJob(repo, id)?.completedVenues).toBe(9));
  const old = repo;
  repo = openRepository(path);
  try {
    vi.setSystemTime(morning + 13000);
    startJobRunner(repo);
    const job = await finished(id);
    console.log("reclaim", sources);
    pending.resolve([]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(sources).toEqual([...all, 9]);
    expect(job).toMatchObject({ reusedVenues: 9, inserted: 10 });
    expect(getJob(repo, id)).toEqual(job);
    expect(repo.db.select().from(jobs).where(eq(jobs.id, id)).get()?.attempts).toBe(2);
  } finally {
    old.close();
  }
});

it("reuses seven validated scores after the second batch disconnects", async () => {
  model = "fixture";
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first).toMatchObject({ partial: true, inserted: 10 });
  expect(batches.map((b) => b.length)).toEqual([3, 3, 3, 1]);
  reopen();
  const retry = await finished(triggerPatrol(repo).jobId);
  expect(sources).toEqual([]);
  expect(first.remainingScores).toBe(3);
  expect(batches.flat()).toHaveLength(13);
  expect(batches.slice(4)).toEqual([batches[1]]);
  expect(retry).toMatchObject({
    partial: false,
    inserted: 0,
    updated: 3,
    reusedScores: 7,
  });
});
function checkpoints() {
  return repo.client
    .prepare("SELECT count(*) FROM v3_cache WHERE key LIKE 'patrol:run:%'")
    .pluck()
    .get();
}

it("rejects missing, changed and expired outputs and keeps a failed repair open", async () => {
  failures.add(9);
  const first = await finished(triggerPatrol(repo).jobId);
  expect(checkpoints()).toBe(9);
  repo.client.exec(`
    DELETE FROM v3_cache WHERE key LIKE 'patrol:run:%:source:0';
    UPDATE v3_cache SET value_json=json_set(value_json,'$.value.rows[0].title','Edited')
      WHERE key LIKE 'patrol:run:%:source:2';
    UPDATE v3_cache SET expires_at='2000-01-01T00:00:00.000Z'
      WHERE key LIKE 'patrol:run:%:source:6';
  `);
  reopen();
  const second = await finished(retryPatrol(repo, first.jobId)!.jobId);
  expect(sources).toEqual([0, 2, 6, 9]);
  expect(second).toMatchObject({ partial: true, remainingVenues: 1, reusedVenues: 6 });
  expect(getJob(repo, first.jobId)?.continuedBy).toBe(second.jobId);
  expect(retryPatrol(repo, first.jobId)?.jobId).toBe(second.jobId);
  reopen();
  failures.clear();
  const third = await finished(triggerPatrol(repo).jobId);
  expect(sources).toEqual([9]);
  expect(third.partial).toBe(false);
  expect(checkpoints()).toBe(0);
  expect(retryPatrol(repo, third.jobId)).toBeUndefined();
});

it("treats broken JSON and a swapped score as local misses", async () => {
  model = "fixture";
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first.remainingScores).toBe(3);
  repo.client.exec(`
    UPDATE v3_cache SET value_json='{'
      WHERE key LIKE 'patrol:run:%:source:2';
    UPDATE v3_cache SET value_json=(SELECT value_json FROM v3_cache WHERE key LIKE 'patrol:run:%:score:%' ORDER BY key DESC LIMIT 1)
      WHERE key=(SELECT key FROM v3_cache WHERE key LIKE 'patrol:run:%:score:%' ORDER BY key LIMIT 1);
  `);
  reopen();
  const job = await finished(triggerPatrol(repo).jobId);
  expect(sources).toEqual([2]);
  expect(job).toMatchObject({ reusedScores: 6, remainingScores: 0 });
  expect(batches.slice(4).map((b) => b.length)).toEqual([3, 1]);
  expect(checkpoints()).toBe(0);
});

it("rechecks one merged paper when the missing venue adds richer evidence", async () => {
  failures.add(9);
  model = "fixture";
  disconnectBatch = -1;
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first.inserted).toBe(9);
  expect(batches.flat()).toHaveLength(9);
  reopen();
  vi.mocked(customUrlConnector.fetchCandidates).mockResolvedValueOnce([
    { ...sample(3), abstract: sample(3).abstract + " with additional measurements" },
  ]);
  const second = await finished(triggerPatrol(repo).jobId);
  expect(batches.slice(3)).toEqual([[sample(3).title]]);
  expect(second).toMatchObject({ reusedScores: 8, inserted: 0, partial: false });
});

it("does not hide one malformed assessment inside a successful model batch", async () => {
  model = "fixture";
  disconnectBatch = -1;
  malformed = sample(4).title;
  const first = await finished(runPatrolTick(repo)!.jobId);
  expect(first).toMatchObject({
    status: "succeeded",
    partial: true,
    remainingVenues: 0,
    remainingScores: 1,
  });
  expect(getPatrolState(repo).lastSlotKey).toBeNull();
  expect(getPatrolStatus(repo).retryJob?.jobId).toBe(first.jobId);
  malformed = undefined;
  reopen();
  const second = await finished(retryPatrol(repo, first.jobId)!.jobId);
  expect(second).toMatchObject({ updated: 1, reusedScores: 9, partial: false });
  expect(sources).toEqual([]);
  expect(batches.slice(4)).toEqual([[sample(4).title]]);
  expect(getPatrolState(repo).lastSlotKey).toBe("2026-03-09@08:00");
});

it("protects saved, dismissed, snoozed and edited cards during model recovery", async () => {
  model = "fixture";
  const upstream = vi.mocked(provider.chatJson).getMockImplementation()!;
  vi.mocked(provider.chatJson).mockRejectedValue(Error("closed"));
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first.remainingScores).toBe(10);
  const edits = [
    { triageStatus: "saved" as const },
    { triageStatus: "dismissed" as const },
    { triageStatus: "snoozed" as const },
    { abstract: "Edited" },
    { aiTransferNote: "用户笔记" },
    { aiScore: 93 },
  ];
  for (const [i, edit] of edits.entries()) {
    repo.db
      .update(radarItems)
      .set(edit)
      .where(eq(radarItems.uniqueKey, sample(i).uniqueKey))
      .run();
  }
  const before = repo.db.select().from(radarItems).all();
  repo.db
    .update(radarEntries)
    .set({ score: 94 })
    .where(eq(radarEntries.radarItemId, before[6].id))
    .run();
  vi.mocked(provider.chatJson).mockImplementation(upstream);
  disconnectBatch = -1;
  const retry = await finished(triggerPatrol(repo).jobId);
  expect(retry).toMatchObject({ updated: 3, inserted: 0, remainingScores: 0 });
  for (const row of before.slice(0, 7)) expect(repo.getRadar(row.id)).toEqual(row);
  for (const row of before.slice(7)) expect(repo.getRadar(row.id)?.aiScore).toBe(92);
});

it.each([
  "day",
  "venue",
  "direction",
  "profile",
  "memory",
  "model",
  "endpoint",
  "availability",
  "mode",
  "whitelist",
])("invalidates the run when %s changes", async (field) => {
  model = "fixture";
  failures.add(1);
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first.partial).toBe(true);
  reopen();
  failures.clear();
  switch (field) {
    case "day":
      vi.setSystemTime(morning + 86400000);
      break;
    case "venue":
      repo.client.exec("UPDATE venues SET full_name='Revised' WHERE abbr='V2'");
      break;
    case "direction":
      repo.updateDirection(direction, { weight: 2 });
      break;
    case "profile":
      repo.setProfile({ ...repo.profile()!, markdown: "Revised" });
      break;
    case "memory":
      addMemory(repo, { category: "method", content: "Check inputs", source: "manual" });
      break;
    case "model":
      model = "fixture-v2";
      break;
    case "endpoint":
      endpoint += "/v2";
      break;
    case "availability":
      model = "";
      break;
    case "mode":
      repo.client.exec(
        "INSERT INTO workspace_state(id,origin,seed_version,discovery_mode,onboarding_completed) VALUES(1,'new',2,'balanced',1)",
      );
      break;
    case "whitelist":
      repo.addVenue(
        venueInput.parse({
          abbr: "VZ",
          fullName: "New",
          kind: "feed",
          connectorType: "custom_url",
          connectorConfig: { index: 10 },
        }),
      );
      break;
  }
  const retry = await finished(retryPatrol(repo, first.jobId)!.jobId);
  expect(retry).toMatchObject({ reusedVenues: 0, reusedScores: 0, partial: false });
  expect(sources).toEqual(field === "whitelist" ? [...all, 10] : all);
});

it("blocks publication on a mid-request configuration change", async () => {
  vi.mocked(customUrlConnector.fetchCandidates).mockImplementationOnce(async () => {
    repo.updateDirection(direction, { weight: 3 });
    return [sample(0)];
  });
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first.status).toBe("failed");
  expect(first.lastError).toContain("重新采集");
  expect(checkpoints()).toBe(0);
  expect(repo.db.select().from(radarItems).all()).toEqual([]);
  reopen();
  expect((await finished(triggerPatrol(repo).jobId)).inserted).toBe(10);
  expect(sources).toEqual(all);
});

it("isolates new requests, limits, scoped retries and explicit fresh starts", async () => {
  failures.add(4);
  const partial = await finished(triggerPatrol(repo).jobId);
  expect(partial.partial).toBe(true);
  reopen();
  const fresh = await finished(triggerPatrol(repo, Date.now(), true).jobId);
  expect(fresh.reusedVenues).toBe(0);
  expect(sources).toEqual(all);
  sources = [];
  const limited = await finished(enqueueRadarSync(repo, { limit: 7 }).jobId);
  expect(limited.reusedVenues).toBe(0);
  expect(sources).toEqual(all);
  const ids = repo
    .listVenues()
    .slice(3, 6)
    .map((row) => row.id);
  sources = [];
  const scoped = await finished(
    enqueueRadarSync(repo, { venueIds: ids, limit: 7 }).jobId,
  );
  expect(sources).toEqual([3, 4, 5]);
  failures.clear();
  sources = [];
  const tickets = Array.from({ length: 20 }, () => retryPatrol(repo, scoped.jobId)!);
  expect(new Set(tickets.map((t) => t.jobId)).size).toBe(1);
  const retry = await finished(tickets[0].jobId);
  expect(sources).toEqual([4]);
  expect(retry).toMatchObject({ totalVenues: 3, reusedVenues: 2 });
  expect(getPatrolState(repo).lastJobId).toBe(fresh.jobId);
});

it("includes unstarted sources after a network circuit break and preserves empty outputs", async () => {
  for (let i = 10; i < 22; i++)
    repo.addVenue(
      venueInput.parse({
        abbr: "Z" + i,
        fullName: "Extra " + i,
        kind: "feed",
        connectorType: "custom_url",
        connectorConfig: { index: i },
      }),
    );
  vi.mocked(customUrlConnector.fetchCandidates).mockImplementation(async ({ config }) => {
    sources.push(Number(config.index));
    if (config.index === 0) return [];
    throw Error("network error");
  });
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first.status).toBe("failed");
  expect(first.remainingVenues).toBe(21);
  expect(first.failedVenues.length).toBeLessThan(21);
  reopen();
  vi.mocked(customUrlConnector.fetchCandidates).mockImplementation(async ({ config }) => {
    sources.push(Number(config.index));
    return [];
  });
  expect((await finished(triggerPatrol(repo).jobId)).partial).toBe(false);
  expect(sources).toHaveLength(21);
  expect(sources).not.toContain(0);
});

it("does not mark partial pages as complete or reissue successful OpenAlex groups", async () => {
  const venues = repo.listVenues();
  for (let i = 0; i < 3; i++) {
    repo.updateVenue(venues[i].id, {
      connectorType: "openalex",
      kind: "journal",
      connectorConfig: i === 0 ? { byTitle: true } : { sourceId: "S" + i },
    });
  }
  const batch = vi.spyOn(alex, "fetchOpenAlexBatchBySources").mockResolvedValue([]);
  const sweep = vi
    .spyOn(crossref, "fetchCrossrefVenueSweep")
    .mockResolvedValueOnce({
      partial: true,
      error: "timeout",
      scanned: 1,
      totalReported: 2,
      candidates: [sample(0)],
    })
    .mockResolvedValue({
      partial: false,
      error: undefined,
      scanned: 0,
      totalReported: 0,
      candidates: [],
    });
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first).toMatchObject({ partial: true, remainingVenues: 1 });
  expect(batch.mock.calls[0][0]).toEqual(["S1", "S2"]);
  expect((await finished(triggerPatrol(repo).jobId)).partial).toBe(false);
  expect(batch).toHaveBeenCalledTimes(1);
  expect(sweep).toHaveBeenCalledTimes(2);
});

it("clears checkpoints and suppresses automatic catch-up on explicit cancellation", async () => {
  const gate = Promise.withResolvers<ReturnType<typeof sample>[]>();
  vi.mocked(customUrlConnector.fetchCandidates).mockReturnValueOnce(gate.promise);
  const { jobId } = runPatrolTick(repo)!;
  await vi.waitFor(() => expect(checkpoints()).toBe(9));
  expect(cancelJob(repo, jobId)?.lastError).toBe("已取消");
  gate.resolve([]);
  expect(checkpoints()).toBe(0);
  expect(retryPatrol(repo, jobId)).toBeUndefined();
  expect(runPatrolTick(repo, morning + 1800000)).toBeNull();
  expect(getPatrolState(repo).lastSlotKey).toBeNull();
});
it("applies the model budget before reuse and repairs cards even when the day is full", async () => {
  model = "fixture";
  vi.mocked(customUrlConnector.fetchCandidates).mockImplementation(async ({ config }) => {
    const i = Number(config.index) * 3;
    return [sample(i), sample(i + 1), sample(i + 2)];
  });
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first).toMatchObject({ scored: 30, inserted: 20, remainingScores: 3 });
  expect(batches.flat()).toHaveLength(20);
  const second = await finished(triggerPatrol(repo).jobId);
  expect(second).toMatchObject({ inserted: 0, updated: 3, reusedScores: 17 });
  expect(batches.slice(7)).toEqual([batches[1]]);
  expect(repo.db.select().from(radarEntries).all()).toHaveLength(20);
});

it("resumes a balanced workspace without requiring a user direction", async () => {
  repo.removeDirection(direction);
  repo.client.exec(
    "INSERT INTO workspace_state(id,origin,seed_version,discovery_mode,onboarding_completed) VALUES(1,'new',2,'balanced',1)",
  );
  failures.add(0);
  const first = await finished(triggerPatrol(repo).jobId);
  expect(first.inserted).toBe(9);
  reopen();
  failures.clear();
  const retry = await finished(triggerPatrol(repo).jobId);
  expect(sources).toEqual([0]);
  expect(retry.inserted).toBe(1);
});

it("replans an expired job once if the user added a source before restarting", async () => {
  const gate = Promise.withResolvers<ReturnType<typeof sample>[]>();
  vi.mocked(customUrlConnector.fetchCandidates).mockReturnValueOnce(gate.promise);
  const first = triggerPatrol(repo);
  await vi.waitFor(() => expect(checkpoints()).toBe(9));
  const old = repo;
  repo = openRepository(path);
  try {
    vi.setSystemTime(morning + 13000);
    sources = [];
    repo.addVenue(
      venueInput.parse({
        abbr: "VZ",
        fullName: "New",
        kind: "feed",
        connectorType: "custom_url",
        connectorConfig: { index: 10 },
      }),
    );
    expect(triggerPatrol(repo).jobId).toBe(first.jobId);
    const resumed = await finished(first.jobId);
    expect(resumed).toMatchObject({ inserted: 11, reusedVenues: 0 });
    expect(sources).toEqual([...all, 10]);
    expect(repo.db.select().from(jobs).all()).toHaveLength(1);
    gate.resolve([]);
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    old.close();
  }
});

it("reclaims a model request without repeating the other three batches", async () => {
  model = "fixture";
  disconnectBatch = -1;
  const gate = Promise.withResolvers<void>();
  const upstream = vi.mocked(provider.chatJson).getMockImplementation()!;
  vi.mocked(provider.chatJson).mockImplementation(async (request) => {
    const wait = batches.length === 1;
    const result = await upstream(request);
    if (wait) await gate.promise;
    return result;
  });
  const first = triggerPatrol(repo);
  await vi.waitFor(() => expect(checkpoints()).toBe(17));
  const old = repo;
  repo = openRepository(path);
  try {
    vi.setSystemTime(morning + 13000);
    const resumed = await finished(triggerPatrol(repo).jobId);
    expect(resumed).toMatchObject({
      jobId: first.jobId,
      reusedVenues: 10,
      reusedScores: 7,
      inserted: 10,
    });
    expect(batches.slice(4)).toEqual([batches[1]]);
    gate.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(checkpoints()).toBe(0);
    expect(getJob(repo, first.jobId)).toEqual(resumed);
  } finally {
    old.close();
  }
});

it("bounds automatic partial retries and does not carry a failed slot into the evening", async () => {
  failures.add(3);
  await finished(runPatrolTick(repo)!.jobId);
  for (let i = 1; i <= 3; i++) {
    sources = [];
    vi.setSystemTime(Date.parse(getPatrolState(repo).nextRetryAt!));
    const retry = await finished(runPatrolTick(repo)!.jobId);
    expect(retry).toMatchObject({ status: "succeeded", partial: true, reusedVenues: 9 });
    expect(sources).toEqual([3]);
    expect(getPatrolState(repo).slotRetryCount).toBe(i);
  }
  expect(getPatrolState(repo).nextRetryAt).toBeNull();
  expect(runPatrolTick(repo, morning + 2 * 3600000)).toBeNull();
  failures.clear();
  sources = [];
  vi.setSystemTime(morning + 12 * 3600000);
  await finished(runPatrolTick(repo)!.jobId);
  expect(sources).toEqual(all);
});

it("keeps source contents, credentials and request context out of progress", async () => {
  const venue = repo.listVenues()[0];
  repo.updateVenue(venue.id, { connectorConfig: { index: 0, token: "fixture-token" } });
  repo.setProfile({ ...repo.profile()!, markdown: "fixture-profile" });
  failures.add(8);
  const first = await finished(triggerPatrol(repo).jobId);
  const job = repo.db.select().from(jobs).get()!;
  for (const value of [first, job.payload, getPatrolStatus(repo)]) {
    expect(JSON.stringify(value)).not.toMatch(
      /fixture-token|fixture-profile|validation experiment/,
    );
  }
});
it("separates active scopes and limits even while work is queued", async () => {
  const ids = repo
    .listVenues()
    .slice(0, 2)
    .map((venue) => venue.id);
  const first = enqueueRadarSync(repo, { venueIds: ids, limit: 1 });
  const same = enqueueRadarSync(repo, { venueIds: [ids[1], ...ids], limit: 1 });
  const larger = enqueueRadarSync(repo, { venueIds: ids, limit: 2 });
  const subset = enqueueRadarSync(repo, { venueIds: [ids[0]], limit: 2 });
  expect(same.jobId).toBe(first.jobId);
  expect(new Set([first.jobId, larger.jobId, subset.jobId]).size).toBe(3);
  await finished(subset.jobId);
  expect(sources).toEqual([0, 1, 0, 1, 0]);
});

it("rejects retries of inline, archive, active and unrelated jobs", async () => {
  const queued = enqueueRadarSync(repo);
  expect(retryPatrol(repo, queued.jobId)).toBeUndefined();
  const archive = enqueueRadarSync(repo, { stream: "backfill", year: 2022 });
  repo.db.update(jobs).set({ status: "failed" }).where(eq(jobs.id, archive.jobId)).run();
  expect(retryPatrol(repo, archive.jobId)).toBeUndefined();
  for (const kind of ["fetch", "score", "download"] as const) {
    const row = repo.db
      .insert(jobs)
      .values({ kind, payload: {}, status: "failed" })
      .returning()
      .get();
    expect(retryPatrol(repo, row.id)).toBeUndefined();
  }
  expect(retryPatrol(repo, "missing")).toBeUndefined();
  await finished(queued.jobId);
});

it("keeps the successor and new checkpoints associated when settings change in the queue", async () => {
  failures.add(1);
  const first = await finished(runPatrolTick(repo)!.jobId);
  sources = [];
  const queued = retryPatrol(repo, first.jobId)!;
  repo.updateDirection(direction, { weight: 3 });
  const changed = await finished(queued.jobId);
  expect(sources).toEqual(all);
  expect(changed).toMatchObject({ partial: true, reusedVenues: 0 });
  expect(getJob(repo, first.jobId)?.continuedBy).toBe(queued.jobId);
  expect(getPatrolState(repo).lastJobId).toBe(queued.jobId);
  const row = repo.db.select().from(jobs).where(eq(jobs.id, queued.jobId)).get()!;
  expect(row.payload.runId).toBe(queued.jobId);
  vi.spyOn(database, "repository").mockImplementation(() => repo);
  const replay = await retryRoute(
    new Request("http://localhost/api/jobs/" + first.jobId + "/retry", { method: "POST" }),
    { params: Promise.resolve({ id: first.jobId }) },
  );
  expect(replay.status).toBe(202);
  expect(await replay.json()).toMatchObject({ jobId: queued.jobId, deduplicated: true });
  expect(repo.db.select().from(jobs).all()).toHaveLength(2);
  reopen();
  failures.clear();
  const final = await finished(retryPatrol(repo, queued.jobId)!.jobId);
  expect(sources).toEqual([1]);
  expect(final).toMatchObject({ reusedVenues: 9, partial: false });
  expect(getPatrolState(repo).lastSlotKey).toBe("2026-03-09@08:00");
});

it.each(["queued", "retry"])(
  "never widens a damaged single-source request during %s",
  async (phase) => {
    failures.add(1);
    const ticket = enqueueRadarSync(repo, {
      venueIds: [repo.listVenues()[1].id],
      limit: 2,
    });
    if (phase === "retry") {
      expect((await finished(ticket.jobId)).status).toBe("failed");
      expect(sources).toEqual([1]);
      sources = [];
    }
    repo.client
      .prepare(
        "UPDATE jobs SET payload_json=json_remove(payload_json,'$.input.venueIds') WHERE id=?",
      )
      .run(ticket.jobId);
    if (phase === "queued") {
      expect((await finished(ticket.jobId)).status).toBe("failed");
    } else {
      expect(retryPatrol(repo, ticket.jobId)).toBeUndefined();
      vi.spyOn(database, "repository").mockReturnValue(repo);
      const rejected = await retryRoute(
        new Request("http://localhost/api/jobs/" + ticket.jobId + "/retry", {
          method: "POST",
        }),
        { params: Promise.resolve({ id: ticket.jobId }) },
      );
      expect(rejected.status).toBe(404);
    }
    expect(sources).toEqual([]);
    expect(repo.db.select().from(jobs).all()).toHaveLength(1);
  },
);

it("does not substitute a full scheduled or manual patrol when retry inputs are unreadable", async () => {
  failures.add(1);
  const first = await finished(runPatrolTick(repo)!.jobId);
  repo.client
    .prepare("UPDATE jobs SET payload_json=json_remove(payload_json,'$.input') WHERE id=?")
    .run(first.jobId);
  const when = Date.parse(getPatrolState(repo).nextRetryAt!);
  vi.setSystemTime(when);
  expect(runPatrolTick(repo)).toBeNull();
  expect(() => triggerPatrol(repo)).toThrow(/范围/);
  expect(repo.db.select().from(jobs).all()).toHaveLength(1);
  failures.clear();
  await finished(triggerPatrol(repo, when, true).jobId);
  expect(sources).toEqual([...all, ...all]);
});

it("does not let a stored plan substitute a second source for the requested one", async () => {
  const ids = repo.listVenues().map((v) => v.id);
  const ticket = enqueueRadarSync(repo, { venueIds: [ids[1]] });
  repo.client
    .prepare(
      "UPDATE jobs SET payload_json=json_set(payload_json,'$.plan.venueIds[0]',?) WHERE id=?",
    )
    .run(ids[3], ticket.jobId);
  await finished(ticket.jobId);
  expect(sources).toEqual([1]);
});

it("rechecks enabled sources on a scoped retry and ignores unrelated archive work", async () => {
  failures.add(1);
  const ids = repo.listVenues().map((v) => v.id);
  const first = await finished(enqueueRadarSync(repo, { venueIds: ids.slice(0, 3) }).jobId);
  repo.updateVenue(ids[1], { enabled: false });
  const archive = enqueueRadarSync(repo, {
    stream: "backfill",
    year: 2022,
    venueIds: [ids[4]],
  });
  repo.client
    .prepare("UPDATE jobs SET run_at=? WHERE id=?")
    .run(new Date(morning + 86400_000).toISOString(), archive.jobId);
  sources = [];
  const second = await finished(retryPatrol(repo, first.jobId)!.jobId);
  expect(sources).toEqual([0, 2]);
  expect(second).toMatchObject({ reusedVenues: 0, totalVenues: 2 });
  expect(getJob(repo, archive.jobId)).toMatchObject({
    status: "pending",
    stream: "backfill",
  });
  expect(retryPatrol(repo, archive.jobId)).toBeUndefined();
});

it("restricts patrol actions to the local app without consuming a retry", async () => {
  vi.spyOn(database, "repository").mockReturnValue(repo);
  failures.add(0);
  const first = await finished(triggerPatrol(repo).jobId);
  sources = [];
  failures.clear();
  const base = "http://127.0.0.1:42817/api/";
  const context = { params: Promise.resolve({ id: first.jobId }) };
  for (const headers of [
    { origin: "https://other.example.org" },
    { origin: "http://127.0.0.1:42818" },
    { "sec-fetch-site": "cross-site" },
    { origin: "null" },
  ] as HeadersInit[]) {
    const post = (path: string) => new Request(base + path, { method: "POST", headers });
    const results = await Promise.all([
      triggerRoute(post("patrol/trigger?fresh=1")),
      retryRoute(post("jobs/" + first.jobId + "/retry"), context),
    ]);
    expect(results.map((r) => r.status)).toEqual([403, 403]);
  }
  for (const session of [null, "stale"]) {
    const headers = new Headers({ origin: new URL(base).origin });
    if (session) headers.set("X-Library-Session", session);
    const denied = await retryRoute(
      new Request(base + "jobs/" + first.jobId + "/retry", { method: "POST", headers }),
      context,
    );
    expect(denied.status).toBe(403);
  }
  expect(repo.db.select().from(jobs).all()).toHaveLength(1);
  expect(getJob(repo, first.jobId)?.continuedBy).toBeUndefined();
  const response = await retryRoute(
    new Request(base + "jobs/" + first.jobId + "/retry", {
      method: "POST",
      headers: { origin: new URL(base).origin, "X-Library-Session": librarySession },
    }),
    context,
  );
  expect(response.status).toBe(202);
  const resumed = await finished((await response.json()).jobId);
  expect(resumed.reusedVenues).toBe(9);
  expect(sources).toEqual([0]);
});

it("preserves distinct same-title preprints across a batch, recovery and a later patrol", async () => {
  const preprint = (i: number) => {
    const arxivId = "2603.0000" + i;
    return {
      ...sample(i),
      title: "Sample comparison",
      doi: undefined,
      arxivId,
      uniqueKey: "arxiv:" + arxivId,
    };
  };
  let round = 0;
  vi.mocked(customUrlConnector.fetchCandidates).mockImplementation(async ({ config }) => {
    const index = Number(config.index);
    if (index === 0) return [preprint(1), preprint(2)];
    if (index === 1 && round === 0) throw Error("503");
    if (index === 1) return [preprint(3)];
    return round === 2 && index === 2 ? [preprint(4)] : [];
  });
  const first = await finished(triggerPatrol(repo).jobId);
  round++;
  const retry = await finished(retryPatrol(repo, first.jobId)!.jobId);
  round++;
  const later = await finished(triggerPatrol(repo).jobId);
  expect([first.inserted, retry.inserted, later.inserted]).toEqual([2, 1, 1]);
  expect(retry.reusedVenues).toBe(9);
  expect(
    repo
      .listRadar()
      .map((item) => item.arxivId)
      .sort(),
  ).toEqual([1, 2, 3, 4].map((i) => preprint(i).arxivId));
});

it("never falls back to balanced discovery for a disabled explicit direction", async () => {
  repo.client.exec(
    "INSERT INTO workspace_state(id,origin,seed_version,discovery_mode,onboarding_completed) VALUES(1,'new',2,'balanced',1)",
  );
  failures.add(1);
  const first = await finished(
    enqueueRadarSync(repo, {
      venueIds: [repo.listVenues()[1].id],
      directionIds: [direction],
    }).jobId,
  );
  repo.updateDirection(direction, { enabled: false });
  sources = [];
  failures.clear();
  const next = await finished(retryPatrol(repo, first.jobId)!.jobId);
  expect(sources).toEqual([]);
  expect(next.status).toBe("failed");
  expect(repo.listRadar()).toEqual([]);
});

it("limits a legacy v3 request to recorded sources even after losing an input filter", async () => {
  const id = repo.listVenues()[4].id;
  const ticket = enqueueRadarSync(repo, { venueIds: [id] });
  repo.client
    .prepare(
      "UPDATE jobs SET payload_json=json_remove(payload_json,'$.input.venueIds','$.runId','$.requestKey') WHERE id=?",
    )
    .run(ticket.jobId);
  expect((await finished(ticket.jobId)).inserted).toBe(1);
  expect(sources).toEqual([4]);
});

it("refuses to reconnect a retry to a job for another source", async () => {
  failures.add(2);
  const ids = repo.listVenues().map((v) => v.id);
  const failed = await finished(enqueueRadarSync(repo, { venueIds: [ids[2]] }).jobId);
  const other = await finished(enqueueRadarSync(repo, { venueIds: [ids[3]] }).jobId);
  repo.client
    .prepare(
      "UPDATE jobs SET payload_json=json_set(payload_json,'$.progress.continuedBy',?) WHERE id=?",
    )
    .run(other.jobId, failed.jobId);
  expect(retryPatrol(repo, failed.jobId)).toBeUndefined();
  expect(sources).toEqual([2, 3]);
});
