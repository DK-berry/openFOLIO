import { and, count, desc, eq, ne, sql } from "drizzle-orm";
import { paperSearch, type Repository } from "@/server/db";
import { libraryViews, papers, paperCollectionItems } from "@/server/db/schema";
import {
  defaultCriteria,
  savedView,
  type LibraryCriteria,
  type SavedView,
} from "@/shared/library-views";

function decode({ criteriaJson, ...record }: typeof libraryViews.$inferSelect) {
  if (typeof criteriaJson !== "string" || criteriaJson.length > 8192) return;
  try {
    const criteria = JSON.parse(criteriaJson);
    if (!criteria || typeof criteria !== "object" || Array.isArray(criteria)) return;
    // Older records may omit the display order. Missing predicates must
    // still invalidate the row rather than silently widening the result.
    const { sortField, sortDir } = defaultCriteria;
    const result = savedView.safeParse({
      ...record,
      criteria: { sortField, sortDir, ...criteria },
    });
    if (result.success) return result.data;
  } catch {
    // Skip only the unreadable row. Leave the original in the database.
  }
}

export function readView(repo: Repository, id: string) {
  const row = repo.db.select().from(libraryViews).where(eq(libraryViews.id, id)).get();
  return row && decode(row);
}

// Use the same keyword index as the library. Keep facet counts independent
// of their own filter, including zero matches and legacy direction metadata.
const year = sql<string>`substr(trim(${papers.publishedAt}), 1, 4)`;
const directions = sql`json_each(case
  when json_array_length(${papers.directionIds}) > 0 then ${papers.directionIds}
  when json_type(${papers.metadata}, '$.matchedDirectionIds') = 'array'
    then json_extract(${papers.metadata}, '$.matchedDirectionIds')
  else '[]' end)`;

export function where(c: LibraryCriteria, omit?: "year" | "stars" | "direction") {
  const stars = c.importanceFilter;
  return and(
    paperSearch(c.query, omit === "stars" || stars === "all" ? undefined : stars),
    c.statusFilter === "all" ? undefined : eq(papers.readStatus, c.statusFilter),
    c.pdfFilter === "all"
      ? undefined
      : c.pdfFilter === "ready"
        ? eq(papers.pdfStatus, "ready")
        : ne(papers.pdfStatus, "ready"),
    omit === "year" || c.yearFilter === "all"
      ? undefined
      : sql`${year} = ${c.yearFilter} and length(trim(${papers.publishedAt})) > 4`,
    omit === "direction" || !c.directionFilter
      ? undefined
      : sql`exists (select 1 from ${directions} where value = ${c.directionFilter})`,
    !c.collectionFilter
      ? undefined
      : sql`${papers.id} in (select ${paperCollectionItems.paperId} from ${paperCollectionItems}
          where ${paperCollectionItems.collectionId} = ${c.collectionFilter})`,
  );
}

export function withCount(repo: Repository, view: SavedView) {
  const matchCount = repo.db
    .select({ n: count() })
    .from(papers)
    .where(where(view.criteria))
    .get()!.n;
  return { ...view, matchCount };
}

export function listViews(repo: Repository) {
  return repo.db
    .select()
    .from(libraryViews)
    .orderBy(desc(libraryViews.updatedAt), libraryViews.id)
    .all()
    .flatMap((row) => {
      const view = decode(row);
      return view ? [withCount(repo, view)] : [];
    });
}

// total_changes() covers this connection. data_version covers other writers.
export function libraryRevision(repo: Repository) {
  return repo.client
    .prepare("SELECT total_changes() || '-' || data_version FROM pragma_data_version")
    .pluck()
    .get() as string;
}

export function queryView(repo: Repository, id: string, draft?: Partial<LibraryCriteria>) {
  const view = readView(repo, id);
  if (!view) return;
  const revision = libraryRevision(repo);
  const c = { ...view.criteria, ...draft };
  const db = repo.db;
  const items = db
    .select()
    .from(papers)
    .where(where(c))
    .orderBy(desc(papers.createdAt), papers.id)
    .all();

  const stars = { 1: 0, 2: 0, 3: 0 };
  for (const row of db
    .select({ value: papers.importance, n: count() })
    .from(papers)
    .where(where(c, "stars"))
    .groupBy(papers.importance)
    .all()) {
    stars[row.value] = row.n;
  }
  const years = db
    .select({ year, count: count() })
    .from(papers)
    .where(and(where(c, "year"), sql`length(trim(${papers.publishedAt})) > 4`))
    .groupBy(year)
    .orderBy(desc(year))
    .all()
    .filter((entry) => /^\d{4}$/.test(entry.year));
  if (c.yearFilter !== "all" && !years.some((y) => y.year === c.yearFilter)) {
    years.push({ year: c.yearFilter, count: 0 });
    years.sort((a, b) => Number(b.year) - Number(a.year));
  }
  const groups = db.all<{ value: string; n: number }>(sql`
    select d.value, count(distinct ${papers.id}) as n from ${papers}, ${directions} as d
    where d.type = 'text' and length(trim(d.value)) between 1 and 128
      and ${where(c, "direction") ?? sql`1`} group by d.value
  `);
  return {
    view,
    revision,
    papers: items,
    facets: {
      years,
      stars,
      directions: groups.map(({ value, n }): [string, number] => [value, n]),
    },
  };
}
