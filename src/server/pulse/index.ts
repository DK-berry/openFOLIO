import type { OutputContext } from "@/i18n/core/locale";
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
import { buildBrief, rankItems, cachedBrief, pulseItemsForOutput } from "./briefing";

type Source = PulseItem["source"];
// Coalesce feed I/O per day, but only coalesce explicit model work for the
// same language. A simultaneous GET must neither launch nor suppress it.
type Flight = {
  sources: Promise<void>;
  briefs: Map<string, Promise<void>>;
  readers: number;
};
const runtime = globalThis as typeof globalThis & {
  folioPulseFlights?: WeakMap<Repository, Map<string, Flight>>;
};
const flights = runtime.folioPulseFlights ??= new WeakMap<Repository, Map<string, Flight>>();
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
  output?: OutputContext,
): PulseResponse {
  const ranked = current(repo, day);
  const failedSources = readCache<Source[]>(repo, "pulse:" + day) ?? [];
  return {
    day,
    items: pulseItemsForOutput(repo, day, ranked, output),
    brief: cachedBrief(repo, day, ranked, output),
    partial: failedSources.length > 0,
    failedSources,
  };
}

async function refreshSources(repo: Repository, day: string) {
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
}

export async function refreshPulse(
  repo: Repository,
  { day = shanghaiDay(), useLlm = true }: z.infer<typeof refreshInput> = {},
  output?: OutputContext,
): Promise<PulseResponse> {
  let days = flights.get(repo);
  if (!days) {
    days = new Map();
    flights.set(repo, days);
  }
  let flight = days.get(day);
  if (!flight) {
    flight = { sources: refreshSources(repo, day), briefs: new Map(), readers: 0 };
    days.set(day, flight);
  }
  flight.readers++;
  try {
    const key = (output?.locale ?? "zh-CN") + ":" + (output?.promptVersion ?? 1);
    let result = flight.briefs.get(key);
    if (useLlm && !result) {
      result = flight.sources.then(() => buildBrief(repo, day, current(repo, day), true, output));
      flight.briefs.set(key, result);
    }
    await (result ?? flight.sources);
    return readPulse(repo, day, output);
  } finally {
    if (!--flight.readers) days.delete(day);
  }
}

export async function getPulse(
  repo: Repository,
  day = shanghaiDay(),
  cachedOnly = false,
  output?: OutputContext,
) {
  if (cachedOnly) return readPulse(repo, day, output);
  if (flights.get(repo)?.has(day)) return refreshPulse(repo, { day, useLlm: false }, output);
  const cached = readPulse(repo, day, output);
  if (readCache(repo, "pulse:" + day)) return cached;
  if (cached.items.length) {
    void refreshPulse(repo, { day, useLlm: false }, output).catch(() => {});
    return cached;
  }
  // Loading a view (including a locale switch) can fetch feed data but
  // model inference belongs to the explicit refresh operation.
  return refreshPulse(repo, { day, useLlm: false }, output);
}
