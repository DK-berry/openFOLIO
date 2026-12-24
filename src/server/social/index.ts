import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  scholar,
  type Scholar,
  type ScholarSearchCandidate,
} from "@/shared/v3";
import { date, httpUrl, label, count, year } from "@/shared/domain";
import type { Repository } from "../db";
import { scholarKey, scholarRecord } from "@/shared/v6";
import { publicScholar, type ScholarRow } from "./profiles";
import { papers, radarItems, scholars, deletedScholars } from "../db/schema";
import { normalizeDoi, normalizeTitle } from "../connectors/dedupe";
import {
  cacheAuthor,
  discoverAuthors,
  fetchAuthor,
  readCachedAuthor,
  recentWorks,
  resolveWork,
  type DiscoveredAuthor,
} from "./openalex-authors";

export const scholarFilters = z.strictObject({
  q: label.optional(),
  followed: z.boolean().optional(),
  group: z.enum(["primary", "general", "other"]).optional(),
});
export function listScholars(
  repo: Repository,
  { q, followed, group }: z.infer<typeof scholarFilters> = {},
  discovered?: ReadonlySet<string>,
) {
  const text = q?.trim().toLowerCase();
  return repo.db
    .select()
    .from(scholars)
    .where(
      and(
        group ? eq(scholars.group, group) : undefined,
        followed === undefined
          ? undefined
          : followed
            ? isNotNull(scholars.followedAt)
            : isNull(scholars.followedAt),
      ),
    )
    .orderBy(
      desc(sql`${scholars.followedAt} is not null`),
      desc(scholars.citedByCount),
      scholars.displayName,
      scholars.openAlexId,
    )
    .all()
    .filter(
      (s) =>
        !text ||
        discovered?.has(s.openAlexId) ||
        [s.displayName, s.displayNameZh, s.affiliation, ...s.topics].some(
          (value) => value?.toLowerCase().includes(text),
        ),
    );
}

function lookup(repo: Repository, id: string) {
  return repo.db
    .select()
    .from(scholars)
    .where(eq(scholars.openAlexId, id))
    .get();
}

function synthesizeScholar(
  row: DiscoveredAuthor,
  now = new Date().toISOString(),
): ScholarRow {
  return {
    source: "openalex",
    manualFields: [],
    bio: "",
    githubUrl: null,
    id: row.openAlexId,
    openAlexId: row.openAlexId,
    displayName: row.displayName,
    displayNameZh: null,
    orcid: row.orcid ?? null,
    affiliation: row.affiliation ?? null,
    hIndex: row.hIndex ?? null,
    worksCount: row.worksCount ?? null,
    citedByCount: row.citedByCount ?? null,
    topics: row.topics ?? [],
    group: "general",
    followedAt: null,
    lastSyncedAt: null,
    homepageUrl: null,
    googleScholarUrl: null,
    dblpUrl: null,
    linksCheckedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}
export const followInput = scholar
  .pick({
    displayName: true,
    affiliation: true,
    orcid: true,
    hIndex: true,
    worksCount: true,
    citedByCount: true,
    topics: true,
  })
  .partial();
export async function setFollow(
  repo: Repository,
  input: string,
  follow: boolean,
  details: z.infer<typeof followInput> = {},
) {
  const id = scholarKey.parse(input);
  let current = lookup(repo, id);
  if (!current && follow && !id.startsWith("manual:")) {
    const cached = details.displayName ? undefined : readCachedAuthor(repo, id);
    const data = details.displayName
      ? { ...details, displayName: details.displayName }
      : (cached ?? (await fetchAuthor(id).catch(() => undefined)));
    if (!data) return;
    repo.db
      .delete(deletedScholars)
      .where(eq(deletedScholars.openAlexId, id))
      .run();
    repo.db
      .insert(scholars)
      .values({
        ...data,
        source: "openalex",
        openAlexId: id,
        group: "general",
        followedAt: new Date().toISOString(),
      })
      .onConflictDoNothing()
      .run();
    current = lookup(repo, id);
  }
  if (!current || Boolean(current.followedAt) === follow) return current;
  return repo.db
    .update(scholars)
    .set({ followedAt: follow ? new Date().toISOString() : null })
    .where(eq(scholars.id, current.id))
    .returning()
    .get();
}

export const searchInput = z.object({
  q: label,
  workKey: label.optional(),
  doi: label.optional(),
});
function workDoi(repo: Repository, key?: string) {
  if (!key) return;
  if (/^doi:/i.test(key)) return key;
  for (const table of [papers, radarItems]) {
    const row = repo.db
      .select({ doi: table.doi })
      .from(table)
      .where(or(eq(table.uniqueKey, key), eq(table.id, key)))
      .get();
    if (row?.doi) return row.doi;
  }
}
export async function searchScholars(
  repo: Repository,
  input: z.infer<typeof searchInput>,
): Promise<ScholarSearchCandidate[]> {
  const { q, doi, workKey } = searchInput.parse(input);
  const identifier = normalizeDoi(doi ?? workDoi(repo, workKey));
  const [discovered, matched] = await Promise.all([
    discoverAuthors(repo, q).catch(() => []),
    identifier && /^10\.\d+\//.test(identifier)
      ? resolveWork(repo, identifier).catch(() => undefined)
      : undefined,
  ]);

  const byOpenAlexId = new Map<string, Scholar>();
  for (const local of listScholars(repo, { q })) {
    byOpenAlexId.set(local.openAlexId, local);
  }

  const now = new Date().toISOString();
  for (const candidate of discovered) {
    if (byOpenAlexId.has(candidate.openAlexId)) continue;
    const stored = lookup(repo, candidate.openAlexId);
    byOpenAlexId.set(
      candidate.openAlexId,
      stored ?? synthesizeScholar(candidate, now),
    );
  }

  return [...byOpenAlexId.values()]
    .map((s) => {
      const exact = matched?.authorIds.includes(s.openAlexId);
      return {
        ...s,
        matchedWork: !!exact,
        ...(exact && matched?.representativeWorks
          ? { representativeWorks: matched.representativeWorks }
          : {}),
      };
    })
    .sort(
      (a, b) =>
        Number(b.matchedWork) - Number(a.matchedWork) ||
        Number(Boolean(b.followedAt)) - Number(Boolean(a.followedAt)) ||
        (b.citedByCount ?? -1) - (a.citedByCount ?? -1) ||
        a.displayName.localeCompare(b.displayName) ||
        a.openAlexId.localeCompare(b.openAlexId),
    );
}

export const detailResponse = z.strictObject({
  scholar: scholarRecord,
  works: z.array(
    z.strictObject({
      title: z.string(),
      venue: label.nullable(),
      year: year.nullable(),
      publishedAt: date.nullable(),
      citedByCount: count.nullable(),
      url: httpUrl,
      doi: z.string().nullable(),
      pdfUrl: httpUrl.nullable(),
      abstract: z.string().nullable(),
      inLibrary: z.boolean(),
      paperId: z.string().nullable(),
      radarItemId: z.string().nullable(),
    }),
  ),
});

function indexPublications(
  repo: Repository,
  table: typeof papers | typeof radarItems,
) {
  const ids = new Map<string, string>();
  for (const row of repo.db
    .select({ id: table.id, doi: table.doi, title: table.title })
    .from(table)
    .all()) {
    if (row.doi) ids.set("doi:" + normalizeDoi(row.doi), row.id);
    ids.set("title:" + normalizeTitle(row.title), row.id);
  }
  return (row: { doi?: string; title: string }) =>
    ids.get("doi:" + row.doi) ??
    ids.get("title:" + normalizeTitle(row.title)) ??
    null;
}

export async function scholarDetail(repo: Repository, input: string) {
  const id = scholarKey.parse(input);
  let record = lookup(repo, id);
  if (id.startsWith("manual:"))
    return record ? { scholar: publicScholar(record), works: [] } : undefined;
  if (!record) {
    if (
      repo.db
        .select()
        .from(deletedScholars)
        .where(eq(deletedScholars.openAlexId, id))
        .get()
    )
      return;
    const cached = readCachedAuthor(repo, id);
    const remote = cached ?? (await fetchAuthor(id).catch(() => undefined));
    if (!remote) return;
    if (!cached) cacheAuthor(repo, remote);
    record = synthesizeScholar(remote);
  }
  const rows = await recentWorks(repo, id).catch(() => []);
  const library = indexPublications(repo, papers);
  const radar = indexPublications(repo, radarItems);
  return {
    scholar: publicScholar(record),
    works: rows.map(({ candidate: c }) => {
      const paperId = library(c);
      return {
        title: c.title,
        venue: c.venueAbbr ?? null,
        year: c.year ?? null,
        publishedAt: c.publishedAt ?? null,
        citedByCount: c.citationCount ?? null,
        url: c.externalUrl,
        doi: c.doi ?? null,
        pdfUrl: c.oaPdfUrl ?? null,
        abstract: c.abstract ?? null,
        inLibrary: !!paperId,
        paperId,
        radarItemId: radar(c),
      };
    }),
  };
}

export {
  registerV3SocialAndPulseHooks,
  registerV4SocialHooks,
  syncScholars,
  fetchFollowedScholarWorks,
  upsertScholarEvidence,
} from "./sync";
export {
  enrichScholarLinks,
  updateScholarLinks,
  linksPatchInput,
  harvestAuthorsOnPaperSaved,
  orcidIdFrom,
} from "./enrich";
export { rebuildScholarEdges, getScholarGraph } from "./graph";
