import { asc } from "drizzle-orm";
import type { Repository } from "@/server/db";
import { papers } from "@/server/db/schema";
import { attachmentIds } from "@/server/papers/attachment-identity";
import { componentsByAlias, fingerprintOf } from "./identity";

type Work = { members: string[]; conflict: boolean; stamp: string };

// Limit the projection to bibliographic fields. A bridge can be older
// than the last thirty saves, and can have no open task of its own.
export function readingWorks(repo: Repository, selected: ReadonlySet<string>) {
  const { id, doi, arxivId, uniqueKey, externalUrl, oaPdfUrl, authors, title } = papers;
  const rows = repo.db
    .select({ id, doi, arxivId, uniqueKey, externalUrl, oaPdfUrl, authors, title })
    .from(papers)
    .orderBy(asc(id))
    .all();
  const selectedWorks = new Map<string, Work>();
  for (const group of componentsByAlias(rows, (row) => {
    const { dois, preprints } = attachmentIds(row);
    return [...dois.map((d) => "doi:" + d), ...preprints.map((a) => "arxiv:" + a)];
  })) {
    const targets = group.filter((r) => selected.has(r.id));
    if (!targets.length) continue;
    const work = {
      members: group.map((r) => r.id),
      conflict: attachmentIds(...group).conflict,
      stamp: fingerprintOf(group),
    };
    for (const row of targets) selectedWorks.set(row.id, work);
  }
  return selectedWorks;
}

export function projectTasks(
  repo: Repository,
  libraryScope: string,
  ids: string[],
  works: Map<string, Work>,
) {
  const owners = new Map<string, string>();
  for (const id of ids) {
    const work = works.get(id);
    if (!work || work.conflict) throw Error("SOURCE_CHANGED");
    for (const alias of work.members) {
      if (owners.has(alias)) throw Error("DUPLICATE_WORK");
      owners.set(alias, id);
    }
  }
  const rows = repo.client
    .prepare(
      "SELECT * FROM research_tasks WHERE status='open' AND kind='reading' AND paper_id IN (SELECT value FROM json_each(?)) ORDER BY id",
    )
    .all(JSON.stringify([...owners.keys()])) as { id: string; paper_id: string }[];
  return {
    libraryScope,
    tasks: rows.map((row) => ({
      id: row.id,
      paperId: owners.get(row.paper_id)!,
      status: "open" as const,
      kind: "reading" as const,
      revision: 0,
      stamp: fingerprintOf([row]),
    })),
  };
}
