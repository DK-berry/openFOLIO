import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { getConnector } from "@/server/connectors/registry";
import { openRepository, shanghaiDay, type Repository } from "@/server/db";
import { getJob } from "@/server/pipeline/job-runner";
import {
  PATROL_FAILURE_RETRY_MS,
  PATROL_PREFLIGHT_RETRY_MS,
} from "@/server/pipeline/patrol-state";
import {
  getPatrolState,
  retryPatrol,
  runPatrolTick,
  triggerPatrol,
  updatePatrolConfig,
} from "@/server/pipeline/scheduler";
import { directionInput, venueInput } from "@/shared";

afterEach(() => {
  vi.useRealTimers();
});

// Settlement reads Date.now() asynchronously. Keep it on the scheduler's clock
// while leaving the real job pump and waitFor timers running.
function tick(repo: Repository, at: number, networkOnline = true) {
  vi.setSystemTime(at);
  return runPatrolTick(repo, at, { networkOnline });
}

it.each([
  ["2026-12-27T08:06:00.123+08:00", "2026-12-27@00:00", "2026-12-27@00:00"],
  ["2026-12-27T00:00:00.000Z", "2026-12-27@00:00", "2026-12-27@00:00"],
  ["2027-01-01T00:00:00.000+08:00", "2026-12-31@00:00", "2027-01-01@00:00"],
])("queues exactly one patrol at the retry boundary %s", (instant, before, after) => {
  const due = Date.parse(instant);
  const start = due - PATROL_PREFLIGHT_RETRY_MS;
  vi.setSystemTime(start);
  const repo = openRepository(":memory:");
  try {
    updatePatrolConfig(repo, { times: ["00:00"] });
    expect(tick(repo, start, false)).toBeNull();
    expect(getPatrolState(repo)).toMatchObject({
      deferredSlotKey: before,
      nextRetryAt: new Date(due).toISOString(),
    });
    expect(tick(repo, due - 1)).toBeNull();
    const ticket = tick(repo, due);
    expect(ticket).toMatchObject({ deduplicated: false, status: "pending" });
    expect(getPatrolState(repo)).toMatchObject({
      activeSlotKey: after,
      lastJobId: ticket!.jobId,
      nextRetryAt: null,
    });
    expect(tick(repo, due + 1)).toBeNull();
  } finally {
    repo.close();
  }
});

it.each(["explicit", "automatic"])("deduplicates an %s retry of a partial patrol after restart", async (mode) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "openfolio-patrol-"));
  const now = Date.parse("2026-12-27T08:01:00+08:00");
  vi.setSystemTime(now);
  const filename = join(root, "app.db");
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DB_PATH", filename);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  const outbound = vi.fn(() => {
    throw Error("Unexpected outbound request");
  });
  vi.stubGlobal("fetch", outbound);
  let repo = openRepository(filename);
  try {
    repo.addDirection(
      directionInput.parse({
        name: "Field measurements",
        slug: "measurements",
        keywords: ["tracers"],
      }),
    );
    const venues = ["North", "South"].map((abbr) =>
      repo.addVenue(
        venueInput.parse({
          abbr,
          fullName: abbr + " series",
          kind: "preprint",
          connectorType: "arxiv",
          connectorConfig: { series: abbr },
        }),
      ),
    );
    const day = shanghaiDay();
    const slot = day + "@08:00";
    const article = (name: string) => ({
      uniqueKey: "title:" + name,
      title: name + " tracers in field measurements",
      abstract: "A controlled experiment with a comparison dataset.",
      authors: [],
      publishedAt: day,
      externalUrl: "https://example.org/" + name,
      rawSource: "arxiv",
    });
    let recovered = false;
    const calls: string[] = [];
    vi.spyOn(getConnector("arxiv"), "fetchCandidates").mockImplementation(
      async ({ config }) => {
        calls.push(String(config.series));
        if (config.series === "North") return [article("Copper")];
        if (!recovered) throw Error("Synthetic source unavailable");
        return [article("Copper"), article("Zinc")];
      },
    );

    expect(tick(repo, now, false)).toBeNull();
    const due = now + PATROL_PREFLIGHT_RETRY_MS;
    repo.close();
    repo = openRepository(filename);
    expect(tick(repo, due - 1)).toBeNull();
    const first = tick(repo, due)!;
    expect(first.deduplicated).toBe(false);
    expect(triggerPatrol(repo, due)).toMatchObject({
      jobId: first.jobId,
      deduplicated: true,
    });
    await vi.waitFor(() =>
      expect(getJob(repo, first.jobId)).toMatchObject({
        status: "succeeded",
        partial: true,
        inserted: 1,
        failedVenues: [{ id: venues[1].id }],
      }),
    );
    expect(calls.slice().sort()).toEqual(["North", "South"]);
    const saved = repo.listRadar()[0]!;
    repo.triage(saved.id, "snoozed");
    repo.close();
    repo = openRepository(filename);
    const retryDue = due + PATROL_FAILURE_RETRY_MS;
    expect(getPatrolState(repo)).toMatchObject({
      lastSlotKey: null,
      activeSlotKey: slot,
      nextRetryAt: new Date(retryDue).toISOString(),
    });
    expect(tick(repo, due + 1)).toBeNull();
    expect(tick(repo, retryDue - 1)).toBeNull();
    const partial = getJob(repo, first.jobId)!;
    expect(partial.failedVenues).toHaveLength(1);
    const other = openRepository(join(root, "other.db"));
    try {
      expect(getJob(other, first.jobId)).toBeUndefined();
      expect(getPatrolState(other).lastSlotKey).toBeNull();
    } finally {
      other.close();
    }

    recovered = true;
    const retry = () => retryPatrol(repo, first.jobId)!;
    const ticket = mode === "explicit" ? retry() : tick(repo, retryDue)!;
    expect(ticket.jobId).not.toBe(first.jobId);
    expect(retry()).toMatchObject({ jobId: ticket.jobId, deduplicated: true });
    expect(tick(repo, retryDue + 1)).toBeNull();
    await vi.waitFor(() =>
      expect(getJob(repo, ticket.jobId)).toMatchObject({
        status: "succeeded",
        partial: false,
        inserted: 1,
        failedVenues: [],
      }),
    );
    expect(getPatrolState(repo)).toMatchObject({ lastSlotKey: slot, nextRetryAt: null });
    expect(calls.slice(2)).toEqual(["South"]);
    expect(repo.getRadar(saved.id)?.triageStatus).toBe("snoozed");
    expect(repo.listRadar()).toHaveLength(2);
    expect(repo.client.prepare("SELECT count(*) FROM jobs").pluck().get()).toBe(2);
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    repo.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
