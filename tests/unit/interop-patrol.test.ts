import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getConnector } from "@/server/connectors/registry";
import { openRepository, shanghaiDay } from "@/server/db";
import { getJob } from "@/server/pipeline/job-runner";
import { PATROL_PREFLIGHT_RETRY_MS } from "@/server/pipeline/patrol-state";
import {
  getPatrolState,
  retryPatrol,
  runPatrolTick,
  triggerPatrol,
} from "@/server/pipeline/scheduler";
import { directionInput, venueInput } from "@/shared";

it("persists a partial patrol across restart and deduplicates an explicit source retry", async () => {
  const root = mkdtempSync(join(tmpdir(), "openfolio-patrol-"));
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
    const now = Date.parse(day + "T08:01:00+08:00");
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

    expect(runPatrolTick(repo, now, { networkOnline: false })).toBeNull();
    const due = now + PATROL_PREFLIGHT_RETRY_MS;
    repo.close();
    repo = openRepository(filename);
    expect(runPatrolTick(repo, due - 1)).toBeNull();
    const first = runPatrolTick(repo, due)!;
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
    expect(getPatrolState(repo)).toMatchObject({
      lastSlotKey: null,
      activeSlotKey: slot,
      nextRetryAt: expect.any(String),
    });
    expect(runPatrolTick(repo, due + 1)).toBeNull();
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
    const ticket = retry();
    expect(ticket.jobId).not.toBe(first.jobId);
    expect(retry()).toMatchObject({ jobId: ticket.jobId, deduplicated: true });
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
