import type { Repository } from "../db";
import type { MatrixRow } from "@/shared/v4";
import { hash } from "../research/work/store";
import { readCache, writeCache } from "../social/cache";
import { sourceStamp, type SourceView } from "./source-view";

const key = (id: string) => "matrix:inputs:v1:" + id;
type Cells = Record<string, string>;
type Binding = { row: string; inputs: [string, string, string][]; cells?: Cells };
const cellDigests = (cells: Cells) =>
  Object.fromEntries(Object.entries(cells).map(([name, value]) => [name, hash(value)]));
const proof = (v: SourceView) =>
  hash([
    v.status,
    v.passages,
    v.snippets,
    v.highlights,
    v.notes.map((n) => [n.id, n.evidenceStatus]),
  ]);

// LLM rows share a packet. A change to any contributor invalidates every
// dependent result. A missing / old binding is not an invitation to backfill.
const dependency = (v: SourceView): Binding["inputs"][number] => [v.paperId, v.stamp, proof(v)];

export function bindMatrix(repo: Repository, row: MatrixRow, views: SourceView[], cells: Cells) {
  const inputs = views.map(dependency);
  writeCache(
    repo,
    key(row.paperId),
    { row: hash(row), inputs, cells: cellDigests(cells) },
    100 * 365 * 86400_000,
  );
}

export function matrixContributors(repo: Repository, row: MatrixRow): string[] {
  if (row.mode === "manual") return [];
  const binding = readCache<Binding>(repo, key(row.paperId));
  if (
    !binding ||
    binding.row !== hash(row) ||
    !Array.isArray(binding.inputs) ||
    !binding.inputs.length
  )
    return [];
  return binding.inputs.map(([id]) => id);
}

export function currentMatrix(repo: Repository, row: MatrixRow, views?: Map<string, SourceView>) {
  if (row.mode === "manual") return true;
  const binding = readCache<Binding>(repo, key(row.paperId));
  if (
    !binding ||
    binding.row !== hash(row) ||
    !Array.isArray(binding.inputs) ||
    !binding.inputs.length
  )
    return false;
  return binding.inputs.every(([id, stamp, digest]) => {
    const v = views?.get(id);
    if (views && (!v || proof(v) !== digest)) return false;
    return stamp === (v?.stamp ?? sourceStamp(repo, id));
  });
}

// The editor keeps even hidden values. Re-enabling an old column must not
// inherit a new row's evidence. Project only explicitly edited or rebuilt cells.
export function currentCells(repo: Repository, row: MatrixRow, cells: Cells) {
  if (row.mode === "manual") return cells;
  const binding = readCache<Binding>(repo, key(row.paperId));
  if (binding?.row !== hash(row)) return {};
  return Object.fromEntries(
    Object.entries(cells).filter(([name, value]) => binding.cells?.[name] === hash(value)),
  );
}

// A manual correction cannot bless a legacy row. Adding generated cells
// keeps the existing dependencies and includes every contributor to this batch.
export function retainBinding(
  repo: Repository,
  prior: MatrixRow,
  next: MatrixRow,
  edits: Cells,
  views: SourceView[] = [],
) {
  const binding = readCache<Binding>(repo, key(prior.paperId));
  if (binding?.row !== hash(prior)) return;
  const inputs = [...binding.inputs];
  for (const v of views) {
    if (!inputs.some(([id]) => id === v.paperId)) inputs.push(dependency(v));
  }
  const cells = { ...binding.cells, ...cellDigests(edits) };
  writeCache(repo, key(prior.paperId), { inputs, cells, row: hash(next) }, 100 * 365 * 86400_000);
}
