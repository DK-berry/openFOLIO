import { id, type Paper } from "@/shared/domain";
import { identifiers, type WorkIdentity } from "@/shared/identifiers";
import { recentSelection } from "@/shared/research-assistant-v2";
import { fingerprintOf } from "./identity";

type Source = Pick<Paper, "id" | "createdAt" | "title" | "readStatus"> &
  WorkIdentity & {
    stamp: string; // work/evidence.revision, obtained in the selection transaction
  };

// The repository should apply the same ORDER BY ... LIMIT 30 before loading
// material. Persist this projection, never live objects, paths or notes.
export function freezeRecent(libraryScope: string, rows: readonly Source[], now: number) {
  const scope = id.parse(libraryScope);
  const asOf = new Date(now).toISOString();
  const selected = rows
    .filter((row) => Date.parse(row.createdAt) <= now)
    .sort(
      (a, b) =>
        Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .slice(0, 30)
    .map((row) => ({
      kind: "paper" as const,
      id: row.id,
      title: row.title,
      readStatus: row.readStatus,
      createdAt: row.createdAt,
      ...identifiers(row),
      stamp: row.stamp,
    }));
  const papers = recentSelection.unwrap().shape.papers.parse(selected);
  return recentSelection.parse({
    libraryScope: scope,
    asOf,
    papers,
    selectionDigest: fingerprintOf([scope, asOf, papers]),
  });
}

// Rebuild only from the persisted rows. A changed or reordered projection
// must not silently refresh itself from today's collection.
export function restoreRecent(libraryScope: string, stored: unknown) {
  const snapshot = recentSelection.parse(stored);
  const { papers, selectionDigest, asOf } = snapshot;
  if (
    snapshot.libraryScope !== libraryScope ||
    fingerprintOf([libraryScope, asOf, papers]) !== selectionDigest ||
    freezeRecent(libraryScope, papers, Date.parse(asOf)).selectionDigest !== selectionDigest
  )
    throw Error("SELECTION_CHANGED");
  return snapshot;
}
