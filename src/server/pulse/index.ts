import { eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import type { PulseItem, PulseResponse } from "@/shared/v3";
import { shanghaiDay, type Repository } from "../db";
import { pulseItems, scholars } from "../db/schema";
import { abortable } from "../connectors/types";
import { readCache, writeCache } from "../social/cache";
import { syncScholars } from "../social/sync";
import { recordObservation, type Observation } from "./evidence";
import { arxiv, hfPapers, repositories } from "./sources";
import { buildBrief, rankItems, cachedBrief } from "./briefing";

type Source = PulseItem["source"];
// App Router can load the GET and POST handlers in separate module bundles.
const runtime = globalThis as typeof globalThis & {
  folioPulseFlights?: WeakMap<Repository, Map<string, Promise<PulseResponse>>>;
};
const flights = (runtime.folioPulseFlights ??= new WeakMap<
  Repository,
  Map<string, Promise<PulseResponse>>
>());
export const refreshInput = z.strictObject({
  day: z.iso.date().optional(),
  useLlm: z.boolean().optional(),
});

function current(repo: Repository, day: string) {
  const following = new Set(
    repo.db
      .select({ id: scholars.openAlexId })
      .from(scholars)
      .where(isNotNull(scholars.followedAt))
      .all()
      .map((s) => s.id),
  );
  const rows = repo.db
    .select()
    .from(pulseItems)
    .where(eq(pulseItems.day, day))
    .all()
    .filter((row) => {
      if (row.source !== "scholar") return true;
      const ids = row.evidence.scholarIds;
      return (Array.isArray(ids) ? ids : [row.evidence.scholarId]).some((id) =>
        following.has(id),
      );
    });
  return rankItems(repo, rows);
}

export function readPulse(
  repo: Repository,
  day = shanghaiDay(),
): PulseResponse {
  const ranked = current(repo, day);
  const failedSources = readCache<Source[]>(repo, "pulse:" + day) ?? [];
  return {
    day,
    items: ranked.map((r) => r.item),
    brief: cachedBrief(repo, day, ranked),
    partial: failedSources.length > 0,
    failedSources,
  };
}

async function refresh(repo: Repository, day: string, useLlm: boolean) {
  const directions = repo.listDirections();
  const store = (signal: AbortSignal, items: Observation[]) =>
    repo.db.transaction((tx) => {
      signal.throwIfAborted();
      for (const row of items) recordObservation(tx, day, row, directions);
    });
  const tasks: Record<Source, (signal: AbortSignal) => Promise<boolean>> = {
    hf: async (signal) => {
      store(signal, await hfPapers(day, signal));
      return true;
    },
    github: async (signal) => {
      const { items, partial } = await repositories(repo, day, signal);
      store(signal, items);
      return !partial;
    },
    arxiv: async (signal) => {
      store(signal, await arxiv(day, signal));
      return true;
    },
    scholar: async (signal) =>
      (await syncScholars(repo, day, signal)).failedBatches === 0,
  };
  const sources = Object.keys(tasks) as Source[];
  const results = await Promise.all(
    sources.map((source) => {
      const signal = AbortSignal.timeout(12000);
      return abortable(signal, () => tasks[source](signal)).catch(() => false);
    }),
  );
  const failedSources = sources.filter((_, i) => !results[i]);
  writeCache(repo, "pulse:" + day, failedSources, 1800000);
  const ranked = current(repo, day);
  await buildBrief(repo, day, ranked, useLlm);
  return readPulse(repo, day);
}

export function refreshPulse(
  repo: Repository,
  { day = shanghaiDay(), useLlm = true }: z.infer<typeof refreshInput> = {},
): Promise<PulseResponse> {
  let days = flights.get(repo);
  if (!days) {
    days = new Map();
    flights.set(repo, days);
  }
  const pending = days.get(day);
  if (pending) return pending;
  const task = refresh(repo, day, useLlm).finally(() => days.delete(day));
  days.set(day, task);
  return task;
}

export async function getPulse(
  repo: Repository,
  day = shanghaiDay(),
  cachedOnly = false,
) {
  if (cachedOnly) return readPulse(repo, day);
  const pending = flights.get(repo)?.get(day);
  if (pending) return pending;
  const cached = readPulse(repo, day);
  if (readCache(repo, "pulse:" + day)) return cached;
  if (cached.items.length) {
    void refreshPulse(repo, { day }).catch(() => {});
    return cached;
  }
  return refreshPulse(repo, { day });
}
