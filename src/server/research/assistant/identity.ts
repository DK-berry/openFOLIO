import { createHash } from "node:crypto";
import { identifiers, incompatible, type WorkIdentity } from "@/shared/identifiers";

export function fingerprintOf(parts: readonly unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export type WorkRef = WorkIdentity & {
  kind: "paper" | "radar";
  id: string;
  radarItemId?: string | null;
};

// Titles are not identifiers. Use explicit links and normalized aliases, but
// quarantine a whole connected component if any of its strong IDs disagree.
export function groupWorks<T extends WorkRef>(rows: readonly T[]) {
  return componentsByAlias(rows, (row) => {
    const { doi, arxivId } = identifiers(row);
    const keys = [row.kind + ":" + row.id];
    if (row.radarItemId) keys.push("radar:" + row.radarItemId);
    if (doi) keys.push("doi:" + doi);
    if (arxivId) keys.push("arxiv:" + arxivId);
    return keys;
  }).map((members) => {
    const aliases: WorkIdentity = {};
    const conflict = members.some((row) => {
      if (incompatible(aliases, row)) return true;
      const ids = identifiers(row);
      aliases.doi ??= ids.doi;
      aliases.arxivId ??= ids.arxivId;
      return false;
    });
    return { members, conflict };
  });
}

export function componentsByAlias<T>(rows: readonly T[], aliases: (row: T) => string[]) {
  const byAlias = new Map<string, number>();
  const parent = rows.map((_, i) => i);
  function root(i: number) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  rows.forEach((row, i) => {
    for (const key of aliases(row)) {
      const previous = byAlias.get(key);
      if (previous === undefined) byAlias.set(key, i);
      else parent[root(i)] = root(previous);
    }
  });
  const groups = new Map<number, T[]>();
  rows.forEach((row, i) => {
    const key = root(i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  });
  return Array.from(groups.values());
}
