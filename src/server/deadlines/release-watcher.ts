import {sources as adapters} from "../connectors/source-capabilities";
import {contextProfile} from "@/server/ai/research-context";
import { sql } from "drizzle-orm";
import { scoreCandidates } from "../ai/scorer";
import {
  normalizeArxivId,
  normalizeDoi,
  normalizeTitle,
  computeUniqueKey,
  extractArxivId,
} from "../connectors/dedupe";
import {
  abortable,
  normalizedPaperCandidate,
  type NormalizedPaperCandidate as Candidate,
} from "../connectors/types";
import {
  getOpenAlexApiKey,
  OpenAlexQuotaError,
  openAlexConnector,
  fetchOpenAlexVenueSweep,
} from "../connectors/openalex";
import { openAlexByIssn } from "../pipeline/radar-sync";
import { dblpConnector } from "../connectors/dblp";
import {
  fetchCrossrefVenueSweep,
  isBannedHostOrVenue,
  venueIssns,
} from "../connectors/crossref";
import { hasVerifiedVenueScope } from "../connectors/venue-scope";
import { shanghaiDay, type Repository } from "../db";
import { radarItems, radarEntries, venueReleaseWatches } from "../db/schema";
import type { Venue } from "@/shared";
import { listDeadlines, openReviewGroup, paperSlug, watchMap } from "./index";
import { download, cachedText } from "./sources";
import { DAY, type ConferenceDeadlineItem, type ReleaseWatch } from "./types";

const ARCHIVE =
  "https://huggingface.co/datasets/papercopilot/paperlists/resolve/";
const SAMPLE = 262144;
const LIMIT = 5;
const DAILY_LIMIT = 15;
const accepted =
  /^(oral|spotlight|poster|accept(?:ed)?|findings|award|best paper|notable)\b/i;
type Row = Record<string, unknown>;
const isAccepted = (r: Row) =>
  typeof r.status === "string" &&
  accepted.test(r.status.trim()) &&
  !/reject|withdraw|active|pending/i.test(r.status);

async function editionFor(item: ConferenceDeadlineItem) {
  const slug = paperSlug(item.venueKey);
  const csv = await cachedText(ARCHIVE + "main/editions.csv", 6 * 3600000);
  if (!csv.startsWith("venue,year,records,download"))
    throw Error("归档索引不可用");
  for (const line of csv.split(/\r?\n/)) {
    const [key, year, count, url] = line.split(",");
    if (key !== slug || Number(year) !== item.year) continue;
    const suffix = url?.slice(ARCHIVE.length).split("/");
    if (
      !url?.startsWith(ARCHIVE) ||
      suffix.length !== 3 ||
      !/^(?:main|[a-f0-9]{40})$/.test(suffix[0]) ||
      suffix[1] !== slug ||
      suffix[2] !== slug + year + ".json" ||
      !/^\d+$/.test(count)
    )
      throw Error("无效归档");
    return { url, records: Number(count) };
  }
}

// Scan a top-level JSON array, holding at most one bounded object. A Range
// response may stop mid-string. A full scan must reach the closing bracket.
export async function* streamPapers(
  res: Response,
  sample = false,
): AsyncGenerator<Row> {
  if (!res.ok || !res.body || (!sample && res.status === 206)) {
    void res.body?.cancel().catch(() => {});
    throw Error("无法读取论文归档 HTTP " + res.status);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf8", { fatal: true });
  let bytes = 0,
    depth = 0,
    quoted = false,
    escaped = false,
    object = "";
  let state: "start" | "first" | "next" | "separator" | "done" = "start";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = sample ? value.subarray(0, SAMPLE - bytes) : value;
      bytes += chunk.length;
      const text = decoder.decode(chunk, { stream: true });
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (!depth) {
          if (/\s/.test(ch)) continue;
          if (state === "start" && ch === "[") {
            state = "first";
            continue;
          }
          if (state === "separator" && ch === ",") {
            state = "next";
            continue;
          }
          if ((state === "first" || state === "separator") && ch === "]") {
            state = "done";
            continue;
          }
          if ((state !== "first" && state !== "next") || ch !== "{")
            throw Error("归档不是 JSON 数组");
          start = i;
        }
        if (escaped) {
          escaped = false;
          continue;
        }
        if (quoted && ch === "\\") {
          escaped = true;
          continue;
        }
        if (ch === '"') quoted = !quoted;
        if (quoted) continue;
        if (ch === "{") depth++;
        if (ch === "}" && --depth === 0) {
          object += text.slice(start, i + 1);
          if (object.length > 2000000) throw Error("单条论文记录过大");
          yield JSON.parse(object) as Row;
          object = "";
          state = "separator";
        }
      }
      if (depth) object += text.slice(start);
      if (object.length > 2000000) throw Error("单条论文记录过大");
      if (sample && bytes >= SAMPLE) return;
    }
    if (!sample && state !== "done") throw Error("归档未传输完整");
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function released(url: string) {
  const response = await download(url, { Range: "bytes=0-" + (SAMPLE - 1) });
  for await (const row of streamPapers(response, true))
    if (isAccepted(row)) return true;
  return false;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
function candidate(row: Row, item: ConferenceDeadlineItem) {
  const title = text(row.title);
  if (!normalizeTitle(title)) return;
  const doi = normalizeDoi(text(row.doi));
  const arxivId = extractArxivId(text(row.arxiv) || text(row.arxiv_id) || doi);
  const authors = Array.isArray(row.authors)
    ? row.authors.map(text)
    : text(row.author)
        .split(";")
        .map((s) => s.trim());
  const externalUrl = [
    row.site,
    row.url,
    doi && "https://doi.org/" + doi,
    arxivId && "https://arxiv.org/abs/" + arxivId,
    item.openreviewUrl &&
      text(row.id) &&
      "https://openreview.net/forum?id=" + encodeURIComponent(text(row.id)),
    item.papercopilotUrl,
    item.websiteUrl,
  ]
    .map(text)
    .find((url) => /^https?:\/\//i.test(url) && URL.canParse(url));
  const parsed = normalizedPaperCandidate.safeParse({
    uniqueKey: computeUniqueKey({ doi, arxivId, title }),
    title,
    doi,
    arxivId,
    authors: authors.filter(Boolean),
    abstract: text(row.abstract),
    year: item.year,
    externalUrl,
    venueAbbr: item.title,
    rawSource: "papercopilot",
  });
  return parsed.data;
}

type Target = {
  id: string;
  title: string;
  venue?: Venue;
  item?: ConferenceDeadlineItem;
  watch: ReleaseWatch;
};
function targets(repo: Repository, now: number) {
  const venues = new Map(repo.listVenues().map((v) => [v.id, v]));
  const getWatch = watchMap(repo);
  const result: Target[] = listDeadlines(repo, {}, now).items.map((item) => ({
    item,
    id: item.id,
    venue: venues.get(item.venueId ?? ""),
    title: item.title,
    watch: item.releaseWatch,
  }));
  for (const venue of venues.values())
    if (venue.kind === "journal" && venue.enabled) {
      const id = "journal-" + venue.id;
      result.push({ id, title: venue.abbr, venue, watch: getWatch(id, true) });
    }
  return result;
}
function project(t: Target) {
  return {
    ...t.watch,
    id: t.id,
    title: t.title,
    venueId: t.venue?.id ?? null,
    year: t.item?.year ?? null,
  };
}
export function releaseStatus(repo: Repository, now = Date.now()) {
  return {
    items: targets(repo, now)
      .filter((t) => t.watch.enabled || t.watch.lastCheckedAt || t.venue)
      .map(project),
  };
}

export function inWindow(item: ConferenceDeadlineItem, now: number) {
  const dates = item.milestones
    .filter((m) => m.type === "notification")
    .map((m) => Date.parse(m.dateIso));
  return (
    item.releaseWatch.status === "error" ||
    item.releaseWatch.status === "syncing" ||
    !!item.releaseWatch.deferredCount ||
    dates.some((d) => now >= d - DAY && now <= d + 45 * DAY) ||
    (item.year === Number(shanghaiDay(now).slice(0, 4)) &&
      item.releaseWatch.status !== "synced")
  );
}

type Stage = NonNullable<ReleaseWatch["errorStage"]>;
function problem(
  target: string,
  stage: Stage,
  provider: string,
  error: unknown,
) {
  if (error instanceof OpenAlexQuotaError) {
    const detail = error.message;
    console.warn("放榜监控", { target, stage, provider, detail });
    return detail;
  }
  const message =
    error instanceof Error ? error.name + " " + error.message : "";
  const code = message.match(/\b(?:202|[45]\d\d)\b/)?.[0];
  if (provider.startsWith("OpenAlex") && (code === "401" || code === "429")) {
    const hasKey = Boolean(getOpenAlexApiKey());
    const detail =
      code === "401"
        ? hasKey
          ? "OpenAlex API Key 无效或额度受限(401)，已切备源"
          : "OpenAlex 共享额度受限(401)，建议配置免费 OPENALEX_API_KEY，已切备源"
        : hasKey
          ? "OpenAlex 当日额度已耗尽(429)，已切备源"
          : "OpenAlex 共享额度受限(429)，建议配置免费 OPENALEX_API_KEY，已切备源";
    console.warn("放榜监控", { target, stage, provider, detail });
    return detail;
  }
  const detail =
    code === "202" || code === "403"
      ? "触发访问校验 (HTTP " + code + ")"
      : code
        ? "请求失败 (HTTP " + code + ")"
        : /timeout|timed out|abort|超时/i.test(message)
          ? "请求超时"
          : /分页/.test(message)
            ? "分页未完成"
            : {
                parse: "数据解析失败",
                score: "论文评分失败",
                import: "本地导入失败",
                index: "索引不可用",
                primary: "主源查询失败",
                fallback: "备源查询失败",
              }[stage];
  console.warn("放榜监控", { target, stage, provider, detail });
  return provider + " " + detail;
}

async function publications(
  t: Target,
  now: number,
  errors: string[],
  setStage: (stage: Stage) => void,
): Promise<{ rows: Candidate[]; source: string | null; stage?: Stage }> {
  const v = t.venue;
  if (!v) {
    if (errors.length) {
      setStage("index");
      throw Error("无备源");
    }
    return { rows: [], source: null };
  }
  const year = t.item?.year;
  const since = year
    ? year + "-01-01"
    : (t.watch.pendingSince ??
      shanghaiDay(
        t.watch.lastSyncedAt ? Date.parse(t.watch.lastSyncedAt) : now - 7 * DAY,
      ));
  const until = year ? year + "-12-31" : shanghaiDay(now);
  const verified = (r: Candidate) =>
    (hasVerifiedVenueScope(r, v.abbr) ||
      (v.abbr === adapters.archiveKey &&
        r.rawSource === "crossref" &&
        r.venueAbbr === adapters.archiveKey)) &&
    (year
      ? (r.year ?? Number(r.publishedAt?.slice(0, 4))) === year
      : !!r.publishedAt &&
        r.publishedAt >= since &&
        r.publishedAt.slice(0, 10) <= until);
  const issns = venueIssns(v);
  let interrupted:
    | { rows: Candidate[]; source: string; stage: Stage }
    | undefined;
  let currentStage: Stage = "primary";
  function sweep(
    page: { partial: boolean; candidates: Candidate[]; error?: unknown },
    source: string,
  ) {
    if (!page.partial) return page.candidates;
    const rows = page.candidates.filter(verified);
    if (rows.length && !interrupted)
      interrupted = { rows, source, stage: currentStage };
    throw page.error ?? Error("分页未完成");
  }
  const sources: {
    name: string;
    run: (signal: AbortSignal) => Promise<Candidate[]>;
  }[] = [];
  if (v.connectorType === "dblp")
    sources.push({
      name: "DBLP",
      run: (signal) =>
        dblpConnector.fetchCandidates({
          config: v.connectorConfig,
          year,
          since,
          limit: 200,
          signal,
        }),
    });
  if (v.connectorType === "openalex" && v.abbr !== "CSCW")
    sources.push({
      name: "OpenAlex",
      run: async (signal) => {
        if (!year)
          return (
            await openAlexConnector.fetchCandidates({
              config: v.connectorConfig,
              since,
              limit: 200,
              signal,
            })
          ).filter(
            (r) =>
              r.venueSourceId ===
              String(v.connectorConfig.sourceId).toUpperCase(),
          );
        const page = await fetchOpenAlexVenueSweep(v, {
          yearFrom: year,
          yearTo: year,
          signal,
          perPage: 200,
          maxPages: 5,
        });
        return sweep(page, "openalex");
      },
    });
  if (year || (issns.length && v.abbr !== adapters.journalKey))
    sources.push({
      name: "Crossref",
      run: async (signal) => {
        const page = await fetchCrossrefVenueSweep(v, {
          fromDate: since,
          untilDate: until,
          signal,
          rows: 50,
          maxPages: year ? 3 : 5,
          preferPrefix: true,
        });
        return sweep(page, "crossref");
      },
    });
  if (!year && issns.length)
    sources.push({
      name: "OpenAlex ISSN",
      run: (signal) => openAlexByIssn(issns, since, until, signal),
    });
  let empty: string | null = null;
  for (const { name, run } of sources) {
    const stage = empty || errors.length ? "fallback" : "primary";
    currentStage = stage;
    setStage(stage);
    const signal = AbortSignal.timeout(stage === "primary" ? 15000 : 30000);
    try {
      const rows = (await abortable(signal, () => run(signal))).filter(
        verified,
      );
      const source = name.toLowerCase().replace(" ", "-");
      if (rows.length) return { rows, source };
      empty = source;
    } catch (error) {
      errors.push(problem(t.id, stage, name, error));
    }
  }
  if (interrupted) return interrupted;
  if (!empty && errors.length) throw Error("查询失败");
  return { rows: [], source: empty };
}

function identities(row: {
  uniqueKey: string;
  doi?: string | null;
  arxivId?: string | null;
  title: string;
}) {
  const doi = normalizeDoi(row.doi);
  const arxiv = normalizeArxivId(row.arxivId) ?? extractArxivId(doi);
  return [
    row.uniqueKey,
    "normalized:" + normalizeTitle(row.title),
    ...(doi ? ["doi:" + doi] : []),
    ...(arxiv ? ["arxiv:" + arxiv] : []),
  ];
}

// Reuse calibrated direction scoring in bounded batches. Keep only the best
// unseen matches and leave the window open until they are exhausted.
function shortlist(repo: Repository, t: Target) {
  const directions = repo.listDirections().filter((d) => d.enabled);
  const profile = contextProfile(repo);
  const best: Awaited<ReturnType<typeof scoreCandidates<Candidate>>>["items"] =
    [];
  let known: Set<string> | undefined;
  let matched = 0;
  const batch: Candidate[] = [];
  async function flush() {
    if (!batch.length) return;
    const { items } = await scoreCandidates(
      batch.splice(0),
      directions,
      profile,
      false,
    );
    for (const entry of items) {
      if (entry.score.aiScore < 72 || !entry.score.matchedDirectionIds.length)
        continue;
      if (!known) {
        known = new Set();
        for (const row of repo.publicationIdentities())
          for (const id of identities(row)) known.add(id);
      }
      const keys = identities(entry.candidate);
      if (keys.some((id) => known!.has(id))) continue;
      for (const key of keys) known.add(key);
      matched++;
      best.push(entry);
      best.sort(
        (a, b) =>
          b.score.aiScore - a.score.aiScore ||
          a.candidate.uniqueKey.localeCompare(b.candidate.uniqueKey),
      );
      best.length = Math.min(best.length, LIMIT);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return {
    async consider(c?: Candidate) {
      if (
        !c ||
        isBannedHostOrVenue(c.venueFullName, c.externalUrl) ||
        isBannedHostOrVenue(null, c.doi)
      )
        return;
      batch.push({ ...c, venueAbbr: t.title });
      if (batch.length >= 100) await flush();
    },
    async finish() {
      await flush();
      return { best, matched };
    },
  };
}

type Matches = Awaited<
  ReturnType<ReturnType<typeof shortlist>["finish"]>
>["best"];
function imports(repo: Repository, t: Target, best: Matches, now: number) {
  if (!best.length) return 0;
  return repo.enqueueTransaction((tx) => {
    const previous = tx.get<{ total: number }>(sql`
 SELECT count(*) AS total FROM radar_entries e
 JOIN radar_items i ON i.id=e.radar_item_id
 WHERE e.stream='latest' AND e.day=${shanghaiDay(now)} AND i.arrival_tag IS NOT NULL`)!;
    const slots = DAILY_LIMIT - previous.total;
    if (slots <= 0) return 0;
    const keys = new Set<string>();
    const wanted = new Set(
      best.flatMap(({ candidate }) => identities(candidate)),
    );
    for (const r of repo.publicationIdentities()) {
      for (const key of identities(r)) if (wanted.has(key)) keys.add(key);
    }
    let count = 0;
    for (const { candidate: c, score } of best) {
      const ids = identities(c);
      if (ids.some((id) => keys.has(id))) continue;
      if (count >= slots) return count;
      ids.forEach((id) => keys.add(id));
      const tag =
        (t.item ? "新放榜" : "新期") +
        " · " +
        t.title +
        " " +
        (t.item?.year ?? c.year ?? c.publishedAt?.slice(0, 4));
      const { id } = tx
        .insert(radarItems)
        .values({
          uniqueKey: c.uniqueKey,
          title: c.title,
          authors: c.authors,
          authorProfiles: c.authorProfiles,
          abstract: c.abstract,
          doi: c.doi,
          arxivId: c.arxivId,
          externalUrl: c.externalUrl,
          oaPdfUrl: c.oaPdfUrl,
          citationCount: c.citationCount,
          venueId: t.venue?.id,
          venueFullName: t.venue?.fullName ?? t.item?.fullName,
          venueTier: t.venue?.rankValue,
          publishedAt: c.publishedAt?.length === 4 ? null : c.publishedAt,
          fetchedAt: new Date(now).toISOString(),
          ...score,
        })
        .returning({ id: radarItems.id })
        .get();
      tx.run(sql`UPDATE radar_items SET arrival_tag=${tag} WHERE id=${id}`);
      tx.insert(radarEntries)
        .values({
          radarItemId: id,
          day: shanghaiDay(now),
          stream: "latest",
          publicationDate: c.publishedAt ?? String(t.item?.year),
          score: score.aiScore,
          directionIds: score.matchedDirectionIds,
          recommendReason: tag,
        })
        .run();
      count++;
    }
    return count;
  });
}

async function openReviewNote(item: ConferenceDeadlineItem) {
  const group = openReviewGroup(item.venueKey, item.year);
  if (!group) return "";
  try {
    // Only the public group endpoint. Never retry a challenge or request private notes.
    const response = await download(
      "https://api2.openreview.net/groups?id=" + encodeURIComponent(group),
      {},
      800,
    );
    void response.body?.cancel().catch(() => {});
    if (response.status === 403)
      return "openreview_challenge_fallback_papercopilot";
  } catch (error) {
    return problem(item.id, "primary", "OpenReview", error);
  }
  return "";
}

function persist(repo: Repository, t: Target, override?: boolean) {
  const record = { id: t.id, watch: t.watch, override };
  repo.db
    .insert(venueReleaseWatches)
    .values(record)
    .onConflictDoUpdate({
      target: venueReleaseWatches.id,
      set: { watch: t.watch, override },
    })
    .run();
  return project(t);
}

async function probe(
  repo: Repository,
  t: Target,
  now: number,
  override?: boolean,
  trigger: "auto" | "manual" = "manual",
) {
  if (override !== undefined) {
    t.watch.enabled = override;
    if (!override) return persist(repo, t, override);
  }
  const started = Date.now();
  const clock = () => now + Math.max(0, Date.now() - started);
  function finish() {
    t.watch.lastCheckedAt = new Date(clock()).toISOString();
    t.watch.lastTrigger = trigger;
    return persist(repo, t);
  }
  const errors: string[] = [];
  let stage: Stage = "index";
  const previous = { ...t.watch };
  t.watch = {
    ...t.watch,
    errorStage: undefined,
    status: "syncing",
    acceptedTotal: 0,
    matchedCount: 0,
    importedCount: 0,
    note: null,
    sourceUsed: null,
  };
  persist(repo, t, override);
  const item = t.item;
  try {
    let archive;
    if (item?.papercopilotUrl) {
      try {
        archive = await editionFor(item);
      } catch (error) {
        errors.push(problem(t.id, "index", "PaperCopilot", error));
      }
    }
    stage = "score";
    const top = shortlist(repo, t);
    let note = "";
    let useArchive = false;
    let interrupted: Stage | undefined;
    if (archive && item) {
      if (
        previous.status === "synced" &&
        previous.sourceUsed === "papercopilot" &&
        archive.url.match(/\/resolve\/[0-9a-f]{40}\//) &&
        previous.archiveUrl === archive.url
      ) {
        t.watch = { ...previous, importedCount: 0 };
        return finish();
      }
      stage = "primary";
      try {
        const [found, groupNote] = await Promise.all([
          released(archive.url),
          openReviewNote(item),
        ]);
        note = groupNote;
        useArchive = true;
        if (!found) {
          t.watch.sourceUsed = "papercopilot";
          const past = item.milestones.some(
            (m) => m.type === "notification" && Date.parse(m.dateIso) <= now,
          );
          t.watch.status =
            past || !item.milestones.some((m) => m.type === "notification")
              ? "awaiting_public_list"
              : "upcoming";
          t.watch.note = [
            (past ? "放榜日已过，" : "") +
              "PaperCopilot 公开录用名单尚未更新（当前快照 " +
              archive.records.toLocaleString("en-US") +
              " 篇投稿，Active 等状态不计为录用，抽样未见录用标记），系统将每日自动复查",
            note,
          ]
            .filter(Boolean)
            .join(" · ");
          return finish();
        }
      } catch (error) {
        errors.push(problem(t.id, "primary", "PaperCopilot", error));
      }
    }
    if (useArchive && item && archive) {
      t.watch.sourceUsed = "papercopilot";
      t.watch.archiveUrl = archive.url;
      let response;
      try {
        response = await download(archive.url, {}, 15000);
        if (!response.ok) {
          await response.body?.cancel();
          throw Error("HTTP " + response.status);
        }
      } catch (error) {
        errors.push(problem(t.id, "primary", "PaperCopilot", error));
        response = undefined;
        useArchive = false;
      }
      if (response) {
        stage = "parse";
        for await (const row of streamPapers(response)) {
          if (!isAccepted(row)) continue;
          const parsed = candidate(row, item);
          if (!parsed) continue;
          t.watch.acceptedTotal++;
          stage = "score";
          await top.consider(parsed);
          stage = "parse";
        }
      }
    }
    if (!useArchive) {
      const {
        rows,
        source,
        stage: incomplete,
      } = await publications(t, now, errors, (value) => (stage = value));
      interrupted = incomplete;
      note = errors.join("，");
      t.watch.sourceUsed = source;
      t.watch.acceptedTotal = rows.length;
      stage = "score";
      for (const c of rows) await top.consider(c);
    }
    if (!t.watch.acceptedTotal && previous.deferredCount) {
      t.watch.status = "awaiting_public_list";
      t.watch.note = "待推送窗口暂未返回论文，保留上次进度";
    } else if (item && !t.watch.acceptedTotal) {
      t.watch.status = item.milestones.some(
        (m) => m.type === "notification" && Date.parse(m.dateIso) > now,
      )
        ? "upcoming"
        : "awaiting_public_list";
      t.watch.note = [note, "尚未发现公开录用论文，系统将每日自动复查"]
        .filter(Boolean)
        .join(" · ");
    } else {
      stage = "score";
      const { matched, best } = await top.finish();
      stage = "import";
      const count = imports(repo, t, best, clock());
      t.watch.importedCount = count;
      t.watch.matchedCount = matched;
      const deferred = Math.max(0, matched - count);
      t.watch.deferredCount = deferred;
      t.watch.status = deferred ? "awaiting_public_list" : "synced";
      if (!deferred && !interrupted) {
        t.watch.lastSyncedAt = new Date(clock()).toISOString();
        delete t.watch.pendingSince;
        delete t.watch.deferredSince;
      } else {
        if (deferred) t.watch.deferredSince ??= shanghaiDay(now);
        if (!item && !previous.lastSyncedAt)
          t.watch.pendingSince ??= shanghaiDay(now - 7 * DAY);
      }
      if (interrupted) {
        t.watch.status = "error";
        t.watch.errorStage = interrupted;
      }
      t.watch.note =
        [note, deferred ? "达到精选上限，剩余 " + deferred + " 篇待推送" : ""]
          .filter(Boolean)
          .join(" · ") || null;
    }
  } catch (error) {
    t.watch.status = "error";
    t.watch.errorStage = stage;
    if (!errors.length || ["parse", "score", "import"].includes(stage))
      errors.push(problem(t.id, stage, t.watch.sourceUsed ?? "本地", error));
    t.watch.note = errors.join("，");
  }
  return finish();
}

const runtime = globalThis as typeof globalThis & {
  folioReleaseChecks?: WeakMap<
    Repository,
    Map<string, ReturnType<typeof probe>>
  >;
};
const running = (runtime.folioReleaseChecks ??= new WeakMap());
export async function checkReleases(
  repo: Repository,
  options: {
    id?: string;
    enabled?: boolean;
    retry?: boolean;
    trigger?: "auto" | "manual";
  } = {},
  now = Date.now(),
) {
  const started = Date.now();
  const selected = targets(repo, now).filter((t) =>
    options.id
      ? t.id === options.id
      : t.watch.enabled &&
        (!t.item || inWindow(t.item, now)) &&
        (!options.retry ||
          t.watch.status === "error" ||
          t.watch.status === "syncing" ||
          !t.watch.lastCheckedAt ||
          shanghaiDay(Date.parse(t.watch.lastCheckedAt)) !== shanghaiDay(now)),
  );
  // Oldest unconsumed windows get first access to the next day's 15 slots.
  selected.sort((a, b) =>
    (a.watch.deferredSince ?? "9999").localeCompare(
      b.watch.deferredSince ?? "9999",
    ),
  );
  if (options.id && !selected.length) return;
  let locks = running.get(repo);
  if (!locks) running.set(repo, (locks = new Map()));
  const items = [];
  for (const t of selected) {
    let task = locks.get(t.id);
    if (task && options.enabled !== undefined) {
      await task;
      const latest = watchMap(repo)(t.id, t.watch.enabled);
      if (latest.enabled !== options.enabled) {
        t.watch = latest;
        task = undefined;
      }
    }
    if (!task) {
      task = probe(
        repo,
        t,
        now + Math.max(0, Date.now() - started),
        options.enabled,
        options.trigger,
      ).finally(() => locks.delete(t.id));
      locks.set(t.id, task);
    }
    items.push(await task);
  }
  return { items };
}
