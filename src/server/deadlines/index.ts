import { readCache, writeCache } from "../social/cache";
import { eq } from "drizzle-orm";
import catalogEntries from "../seed/venue-catalog.json";
import type { Repository } from "../db";
import { conferenceDeadlines, venueReleaseWatches } from "../db/schema";
import { calibrate, venueKey } from "./ccf-7th";
import { bundledSnapshot, supplement } from "./bundled-snapshot";
import {
  cachedText,
  mergeEdition,
  parseAi,
  parseCcf,
  sourcePaths,
  acceptRate,
} from "./sources";
import {
  DAY,
  type Series,
  type Edition,
  type DeadlineQuery,
  type ConferenceDeadlineItem,
  type ReleaseWatch,
} from "./types";
import { RankSchema } from "./schemas";

function category(key: string): Series["category"] {
  if (
    [
      "kdd",
      "www",
      "icde",
      "sigir",
      "cikm",
      "wsdm",
      "ecmlpkdd",
      "icdm",
      "recsys",
    ].includes(key)
  )
    return "DM";
  if (["chi", "cscw", "uist", "iui", "umap", "icwsm"].includes(key))
    return "HCI";
  if (["acl", "emnlp", "naacl", "coling"].includes(key)) return "NLP";
  if (["cvpr", "iccv", "acmmm", "eccv"].includes(key)) return "CV";
  if (
    ["sosp", "osdi", "atc", "nsdi", "asplos", "isca", "eurosys"].includes(key)
  )
    return "Systems";
  return ["aaai","ijcai","iclr","icml","neurips"].includes(key) ? "AI" : "Other";
}

const curated = [
  ...catalogEntries.filter(v => v.kind === "conference"),
  {
    abbr: "ICCV",
    fullName: "International Conference on Computer Vision",
    homeUrl: "https://iccv.thecvf.com/",
    rankValue: "CCF-A",
  },
  {
    abbr: "ECCV",
    fullName: "European Conference on Computer Vision",
    homeUrl: "https://eccv.ecva.net/",
    rankValue: "CCF-B",
  },
];

function catalog(repo: Repository) {
  const all = new Map<string, Series>();
  for (const v of [
    ...curated,
    ...repo.listVenues().filter((v) => v.kind === "conference"),
  ]) {
    const key = venueKey(v.abbr);
    all.set(key, {
      venueKey: key,
      title: v.abbr,
      fullName: v.fullName,
      category: category(key),
      ccfRank:
        RankSchema.safeParse(v.rankValue?.replace(/^CCF[- ]?/i, "")).data ??
        "N",
      websiteUrl: v.homeUrl ?? null,
    });
  }
  return all;
}
export function paperSlug(key: string) {
  return key === "neurips" ? "nips" : key;
}
export function openReviewGroup(key: string, year: number) {
  const group = new Map(
    Object.entries({ iclr: "ICLR.cc", icml: "ICML.cc", neurips: "NeurIPS.cc" }),
  ).get(key);
  return group ? group + "/" + year + "/Conference" : undefined;
}
export function watchMap(repo: Repository) {
  const records = repo.db.select().from(venueReleaseWatches).all();
  const byId = new Map(records.map((r) => [r.id, r]));
  return (id: string, enabled: boolean): ReleaseWatch => {
    const row = byId.get(id);
    return {
      status: "upcoming",
      lastCheckedAt: null,
      lastSyncedAt: null,
      acceptedTotal: 0,
      matchedCount: 0,
      importedCount: 0,
      sourceUsed: null,
      note: null,
      ...row?.watch,
      enabled: row?.override ?? enabled,
    };
  };
}
export function listDeadlines(
  repo: Repository,
  query: DeadlineQuery = {},
  now = Date.now(),
) {
  const items: ConferenceDeadlineItem[] = [];
  const watches = watchMap(repo);
  const venues = new Map(
    repo
      .listVenues()
      .filter((v) => v.kind === "conference")
      .map((v) => [venueKey(v.abbr), v]),
  );
  const current = new Date(now + 8 * 3600_000).getUTCFullYear();
  const editions = new Map(bundledSnapshot);
  for (const row of repo.db.select().from(conferenceDeadlines).all())
    editions.set(row.id, row.edition);
  const pending = new Set(
    repo.db
      .select()
      .from(venueReleaseWatches)
      .all()
      .filter(
        ({ watch }) =>
          watch.status === "error" ||
          watch.status === "syncing" ||
          watch.deferredCount,
      )
      .map((row) => row.id),
  );
  const knownYears = new Set(Array.from(editions.values(), (e) => e.year));
  for (const id of pending)
    if (/-\d{4}$/.test(id)) knownYears.add(Number(id.slice(-4)));
  for (const [key, series] of catalog(repo)) {
    const venue = venues.get(key);
    const tracked = !!venue?.enabled;
    if (
      (query.scope === "tracked" && !tracked) ||
      (query.category && query.category !== series.category) ||
      (query.q &&
        !(series.title + " " + series.fullName)
          .toLowerCase()
          .includes(query.q.toLowerCase()))
    )
      continue;
    const years = new Set([current, current + 1, ...knownYears]);
    for (const year of years) {
      const id = key + "-" + year;
      if ((query.year && year !== query.year) || (query.id && id !== query.id))
        continue;
      const edition = editions.get(id);
      if (
        !edition &&
        !pending.has(id) &&
        year !== current &&
        year !== current + 1
      )
        continue;
      if (
        !edition &&
        ["iccv", "eccv", "naacl", "coling"].includes(key) &&
        year <= 2027
      )
        continue;
      const ranks = calibrate(key, edition?.ccfRank ?? series.ccfRank);
      if (query.ccfRank && query.ccfRank !== ranks.ccfRank) continue;
      const milestones = supplement(
        id,
        edition ?? { year, milestones: [] },
      ).milestones;
      const next = milestones.find((m) => Date.parse(m.dateIso) >= now);
      const group = openReviewGroup(key, year);
      const slug = paperSlug(key);
      items.push({
        ...series,
        ...ranks,
        id,
        year,
        venueId: venue?.id ?? null,
        isTracked: tracked,
        coreRank: edition?.coreRank ?? null,
        milestones,
        nextMilestone: next
          ? {
              ...next,
              daysRemaining: Math.ceil((Date.parse(next.dateIso) - now) / DAY),
            }
          : null,
        place: edition?.place ?? null,
        dateText: edition?.dateText ?? null,
        websiteUrl: edition?.websiteUrl ?? series.websiteUrl,
        openreviewUrl: group
          ? "https://openreview.net/group?id=" + group
          : null,
        papercopilotUrl: [
          "iclr",
          "icml",
          "nips",
          "kdd",
          "www",
          "aaai",
          "acl",
          "colt",
          "ijcai",
          "emnlp",
          "naacl",
          "coling",
          "iccv",
          "eccv",
          "cvpr",
          "acmmm",
        ].includes(slug)
          ? "https://papercopilot.com/paper-list/" +
            slug +
            "-paper-list/" +
            slug +
            "-" +
            year +
            "-paper-list/"
          : null,
        acceptRateSummary: edition?.acceptRateSummary ?? null,
        releaseWatch: watches(id, tracked),
      });
    }
  }
  items.sort(
    (a, b) =>
      (a.nextMilestone?.dateIso ?? "~").localeCompare(
        b.nextMilestone?.dateIso ?? "~",
      ) || a.id.localeCompare(b.id),
  );
  return {
    items,
    stats: {
      total: items.length,
      tracked: items.filter((i) => i.isTracked).length,
      upcoming: items.filter((i) => i.nextMilestone).length,
      awaitingPublicList: items.filter(
        (i) => i.releaseWatch.status === "awaiting_public_list",
      ).length,
    },
  };
}

type Scheduled = { day: string; retry: boolean };
async function sync(repo: Repository, scheduled?: Scheduled) {
  const progressKey = "calendar:completed:" + scheduled?.day;
  const done = new Set(
    scheduled?.retry ? readCache<string[]>(repo, progressKey) : [],
  );
  const queue = [...catalog(repo).values()].filter(
    (s) => !done.has(s.venueKey) && /^[a-z0-9]+$/.test(s.venueKey),
  );
  const failed: string[] = [];
  let updated = 0;
  const worker = async () => {
    for (let series = queue.pop(); series; series = queue.pop()) {
      const key = series.venueKey;
      const [ccf, ai, rate] = sourcePaths(key, series.category);
      let ok = true;
      async function read<T>(url: string, parse: (s: string) => T) {
        try {
          return parse(await cachedText(url));
        } catch {
          ok = false;
          failed.push(url);
          return undefined;
        }
      }
      const c = await read(ccf, parseCcf);
      const a = await read(ai, parseAi);
      const summary = await read(rate, acceptRate);
      const years = new Map<number, Edition>();
      const current = new Date(Date.now() + 8 * 3600_000).getUTCFullYear();
      for (const row of [...(c ?? []), ...(a ?? [])]) {
        if (
          !Number.isInteger(row.year) ||
          row.year < current ||
          row.year > current + 2
        )
          continue;
        const id = key + "-" + row.year;
        const prev = years.get(row.year) ??
          repo.db
            .select()
            .from(conferenceDeadlines)
            .where(eq(conferenceDeadlines.id, id))
            .get()?.edition ??
          bundledSnapshot.get(id) ?? { year: row.year, milestones: [] };
        years.set(row.year, mergeEdition(prev, row));
      }
      for (const [year, edition] of years) {
        const id = key + "-" + year;
        if (summary) edition.acceptRateSummary = summary;
        const old = repo.db
          .select()
          .from(conferenceDeadlines)
          .where(eq(conferenceDeadlines.id, id))
          .get();
        if (JSON.stringify(old?.edition) === JSON.stringify(edition)) continue;
        repo.db
          .insert(conferenceDeadlines)
          .values({ id, edition })
          .onConflictDoUpdate({
            target: conferenceDeadlines.id,
            set: { edition },
          })
          .run();
        updated++;
      }
      if (scheduled && ok) {
        done.add(key);
        writeCache(repo, progressKey, [...done], 2 * 86400000);
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return { updated, failed };
}

const runtime = globalThis as typeof globalThis & {
  folioCalendarSync?: WeakMap<Repository, ReturnType<typeof sync>>;
};
const syncing = (runtime.folioCalendarSync ??= new WeakMap());
export function syncDeadlines(repo: Repository, scheduled?: Scheduled) {
  let task = syncing.get(repo);
  if (!task) {
    const at = new Date().toISOString();
    task = sync(repo, scheduled)
      .then((result) => {
        if (!scheduled)
          writeCache(
            repo,
            "manual:deadlines",
            { at, failed: result.failed.length },
            86400000 * 30,
          );
        return result;
      })
      .finally(() => syncing.delete(repo));
    syncing.set(repo, task);
  }
  return task;
}
export * from "./schemas";
export type * from "./types";
