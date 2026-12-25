import type Database from "better-sqlite3";
import type { Series } from "./types";

const aliases = new Map(
  Object.entries({
    nips: "neurips",
    sigkdd: "kdd",
    mm: "acmmm",
    thewebconference: "www",
  }),
);
export function venueKey(name: string) {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return aliases.get(key) ?? (key || encodeURIComponent(name));
}

const a = new Set(
  "iclr icml neurips aaai kdd www acmmm acl chi cscw sigir cvpr iccv uist icde".split(
    " ",
  ),
);
const b = new Set(
  "ijcai emnlp colt aamas cikm wsdm ecmlpkdd icdm recsys iui icwsm naacl coling".split(
    " ",
  ),
);

export function calibrate(name: string, fallback: Series["ccfRank"] = "N") {
  const key = venueKey(name);
  const ccfRank = a.has(key) ? "A" : b.has(key) ? "B" : fallback;
  const ccfNote = a.has(key) || b.has(key) ? "CCF 第七版（2026-03）" : null;
  return { ccfRank, ccfNote, domainCore: false };
}

export function reconcileRanks(db: Database.Database) {
  const rows = db
    .prepare("SELECT id,abbr,rank_value FROM venues WHERE rank_system='ccf'")
    .all() as { id: string; abbr: string; rank_value: string | null }[];
  const update = db.prepare(
    "UPDATE venues SET rank_value=? WHERE id=? AND rank_system='ccf' AND abbr=? AND rank_value IS ?",
  );
  for (const row of rows) {
    const rank = calibrate(row.abbr);
    if (rank.ccfNote && row.rank_value !== rank.ccfRank)
      update.run(rank.ccfRank, row.id, row.abbr, row.rank_value);
  }
}
