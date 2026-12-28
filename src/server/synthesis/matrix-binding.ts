import type { Repository } from "../db";
import type { MatrixRow } from "@/shared/v4";
import { hash } from "../research/work/store";
import { readCache, writeCache } from "../social/cache";
import { sourceStamp, type SourceView } from "./source-view";

const key = (id: string) => "matrix:inputs:v1:" + id;
type Binding = { row: string; inputs: [string, string, string][] };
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
export function bindMatrix(repo: Repository, row: MatrixRow, views: SourceView[]) {
  const inputs = views.map((v) => [v.paperId, v.stamp, proof(v)]);
  writeCache(repo, key(row.paperId), { row: hash(row), inputs }, 100 * 365 * 86400_000);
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

// A manual correction can retain the previous provenance but cannot bless a
// legacy row or change which attachments it came from.
export function retainBinding(repo: Repository, prior: MatrixRow, next: MatrixRow) {
  const binding = readCache<Binding>(repo, key(prior.paperId));
  if (binding?.row === hash(prior))
    writeCache(repo, key(prior.paperId), { ...binding, row: hash(next) }, 100 * 365 * 86400_000);
}
