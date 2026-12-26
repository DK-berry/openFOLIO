import { checkLookup } from "@/server/library-session";
import { z } from "zod";
import { getId, respond, type Context } from "@/server/http";
import {
  paperMatrixRows,
  papers,
  radarItems,
  venues,
} from "@/server/db/schema";
import { readCache, writeCache } from "@/server/social/cache";
import { normalizeDoi, normalizeTitle } from "@/server/connectors/dedupe";
import { fetchCitingWorks } from "@/server/connectors/openalex";
import {
  crossrefRequest,
  parseCrossrefWork,
} from "@/server/connectors/crossref";

const relatedWork = z.object({
  title: z.string(),
  authors: z.array(z.string()),
  year: z.number().nullable(),
  venue: z.string().nullable(),
  citationCount: z.number().nullable(),
  doi: z.string().nullable(),
  url: z.string().nullable(),
  inFolioPaperId: z.string().optional(),
});
type RelatedWork = z.infer<typeof relatedWork>;
const response = z.object({
  paperId: z.string(),
  earlierWorks: z.array(relatedWork),
  laterWorks: z.array(relatedWork),
  similarInFolio: z.array(relatedWork),
});
type Links = Pick<z.infer<typeof response>, "earlierWorks" | "laterWorks">;
type Publication = {
  title: string;
  authors: string[];
  year?: number;
  publishedAt?: string | null;
  venueFullName?: string | null;
  citationCount?: number | null;
  doi?: string | null;
  externalUrl: string;
};
function describe(item: Publication): RelatedWork {
  return {
    title: item.title,
    authors: item.authors,
    year: item.year ?? (Number(item.publishedAt?.slice(0, 4)) || null),
    venue: item.venueFullName ?? null,
    citationCount: item.citationCount ?? null,
    doi: normalizeDoi(item.doi) ?? null,
    url: item.externalUrl,
  };
}
const reference = z.object({
  DOI: z.string().optional(),
  "article-title": z.string().optional(),
  "volume-title": z.string().optional(),
  "journal-title": z.string().optional(),
  author: z.string().optional(),
  year: z.coerce.number().int().optional(),
  unstructured: z.string().optional(),
});
function references(raw: unknown) {
  return (
    z
      .object({ reference: z.array(z.unknown()) })
      .safeParse(raw)
      .data?.reference.flatMap((r) => reference.safeParse(r).data ?? []) ?? []
  );
}
function workKey(row: RelatedWork) {
  return row.doi ?? normalizeTitle(row.title);
}
async function citationLinks(
  doi: string,
  paper: RelatedWork,
  signal: AbortSignal,
) {
  const earlier = new Map<string, RelatedWork>();
  const later = new Map<string, RelatedWork>();
  const addLater = (item: Publication) => {
    const row = describe(item);
    if (row.doi !== doi && (!paper.year || !row.year || row.year >= paper.year))
      later.set(workKey(row), row);
  };
  const results = await Promise.allSettled([
    crossrefRequest("works/" + encodeURIComponent(doi), {}, signal).then(
      (raw) => {
        for (const ref of references(raw)) {
          const key = normalizeDoi(ref.DOI);
          const title =
            ref["article-title"] ??
            ref["volume-title"] ??
            ref.unstructured ??
            key;
          if (!title || key === doi) continue;
          const row = {
            title,
            authors: ref.author ? [ref.author] : [],
            year: ref.year ?? null,
            venue: ref["journal-title"] ?? null,
            citationCount: null,
            doi: key ?? null,
            url: key ? "https://doi.org/" + key : null,
          };
          earlier.set(workKey(row), row);
        }
      },
    ),
    fetchCitingWorks(doi, signal).then((rows) => rows.forEach(addLater)),
    crossrefRequest(
      "works",
      {
        "query.bibliographic": paper.title,
        rows: "20",
        ...(paper.year
          ? { filter: "from-pub-date:" + paper.year + "-01-01" }
          : {}),
      },
      signal,
    ).then((raw) => {
      for (const item of z.object({ items: z.array(z.unknown()) }).parse(raw)
        .items) {
        if (!references(item).some((ref) => normalizeDoi(ref.DOI) === doi))
          continue;
        const work = parseCrossrefWork(item);
        if (work) addLater(work);
      }
    }),
  ]);
  return {
    links: {
      earlierWorks: [...earlier.values()],
      laterWorks: [...later.values()],
    },
    cacheable:
      earlier.size > 0 ||
      later.size > 0 ||
      results.every((r) => r.status === "fulfilled"),
  };
}

export function GET(request: Request, context: Context) {
  const rejected = checkLookup(request);
  if (rejected) return rejected;
  return respond(response, async (repo) => {
    const paperId = await getId(context);
    const paper = repo.getPaper(paperId);
    if (!paper) return undefined;
    const radar = new Map(
      repo.db
        .select()
        .from(radarItems)
        .all()
        .map((r) => [r.id, r]),
    );
    const matrix = new Map(
      repo.db
        .select()
        .from(paperMatrixRows)
        .all()
        .map((r) => [r.paperId, r.directionId]),
    );
    const labels = new Map(
      repo.db
        .select()
        .from(venues)
        .all()
        .map((v) => [v.id, v.abbr]),
    );
    const local = new Map<
      string,
      { row: RelatedWork; directions: Set<string> }
    >();
    for (const item of radar.values()) {
      const row = describe(item);
      if (!row.authors.length)
        row.authors = item.authorProfiles.map((a) => a.name);
      row.venue ??= labels.get(item.venueId ?? "") ?? null;
      local.set(workKey(row), {
        row,
        directions: new Set(item.matchedDirectionIds),
      });
    }
    function libraryItem(item: typeof papers.$inferSelect) {
      const linked = radar.get(item.radarItemId ?? "");
      const row = describe(item);
      row.inFolioPaperId = item.id;
      if (!row.authors.length && linked)
        row.authors = linked.authors.length
          ? linked.authors
          : linked.authorProfiles.map((a) => a.name);
      row.venue =
        linked?.venueFullName ??
        labels.get(String(item.metadata.venueId ?? linked?.venueId)) ??
        null;
      row.citationCount ??= linked?.citationCount ?? null;
      row.doi ??= normalizeDoi(linked?.doi) ?? null;
      const metadata = item.metadata.matchedDirectionIds;
      const directions = new Set(linked?.matchedDirectionIds);
      if (Array.isArray(metadata))
        for (const value of metadata)
          if (typeof value === "string") directions.add(value);
      const direction = matrix.get(item.id);
      if (direction) directions.add(direction);
      return { row, directions };
    }
    for (const saved of repo.db.select().from(papers).all()) {
      const item = libraryItem(saved);
      local.set(workKey(item.row), item);
    }
    const target = libraryItem(paper);
    const authors = new Set(
      target.row.authors.map(normalizeTitle).filter(Boolean),
    );
    const similarInFolio = [...local.values()]
      .flatMap(({ row, directions }) => {
        if (
          workKey(row) === workKey(target.row) ||
          normalizeTitle(row.title) === normalizeTitle(paper.title)
        )
          return [];
        const score =
          row.authors.filter((name) => authors.has(normalizeTitle(name)))
            .length +
          [...directions].filter((d) => target.directions.has(d)).length;
        return score ? [{ row, score }] : [];
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          (b.row.citationCount ?? 0) - (a.row.citationCount ?? 0),
      )
      .slice(0, 30)
      .map((item) => item.row);
    const doi = target.row.doi;
    const key = "related:" + doi;
    let links = doi ? readCache<Links>(repo, key) : undefined;
    if (doi && !links && process.env.FOLIO_DISABLE_LLM !== "1") {
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(6000),
      ]);
      const found = await citationLinks(doi, target.row, signal);
      links = found.links;
      if (found.cacheable) writeCache(repo, key, links, 86400_000);
    }
    const match = (row: RelatedWork) => local.get(workKey(row))?.row ?? row;
    return {
      paperId,
      similarInFolio,
      earlierWorks: links?.earlierWorks.map(match) ?? [],
      laterWorks: links?.laterWorks.map(match) ?? [],
    };
  });
}
