import { cleanAcademicTitle } from "@/shared/abstract-structure";
import { eq } from "drizzle-orm";
import {
  identifiers,
  matchesWork,
  type WorkIdentity,
} from "@/shared/identifiers";
import { distinctKey } from "../connectors/dedupe";
import type { Repository } from "../db";
import { papers, radarItems } from "../db/schema";
import { InvalidInput } from "../http";

type Row = WorkIdentity & {
  id: string;
  uniqueKey: string;
  title: string;
  externalUrl: string | null;
};
type Query = Pick<Repository["db"], "select">;
type Draft = WorkIdentity & {
  uniqueKey: string;
  title: string;
  externalUrl?: string | null;
};

export function strong(row: WorkIdentity) {
  const { doi, arxivId } = identifiers(row);
  return !!(doi || arxivId);
}

export function exactTitle(title: string) {
  return cleanAcademicTitle(title)
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// An unlabelled record is never a bridge between two reliable identifiers.
// Keep the legacy title-only radar alias only while it is unclaimed.
export function findWork<T extends Row>(
  rows: T[],
  row: Draft,
  legacyRadar = false,
) {
  if (
    row.uniqueKey.startsWith("title:pdf-") ||
    row.uniqueKey.startsWith("title:connector-")
  ) {
    return rows.find((other) => other.uniqueKey === row.uniqueKey);
  }
  const matches = rows.filter((other) => matchesWork(other, row));
  if (matches.length > 1) {
    const exact = matches.filter(
      (other) => identifiers(other).arxivId === identifiers(row).arxivId,
    );
    return exact.length === 1 ? exact[0] : undefined;
  }
  if (matches.length) return matches[0];
  if (strong(row) && !legacyRadar) return;
  const weak = rows.filter(
    (other) =>
      !strong(other) &&
      exactTitle(row.title) === exactTitle(other.title) &&
      (legacyRadar ||
        ((other.uniqueKey === row.uniqueKey ||
          other.uniqueKey === distinctKey(row)) &&
          other.externalUrl === row.externalUrl)),
  );
  return weak.length === 1 ? weak[0] : undefined;
}

export function identityFields(table: typeof papers | typeof radarItems) {
  const { id, title, uniqueKey, doi, arxivId, externalUrl } = table;
  return { id, title, uniqueKey, doi, arxivId, externalUrl };
}

export function resolvePaper(tx: Query, input: Draft, unlinkedOnly = false) {
  const rows = tx
    .select({ ...identityFields(papers), radarItemId: papers.radarItemId })
    .from(papers)
    .all();
  const eligible = unlinkedOnly ? rows.filter((row) => !row.radarItemId) : rows;
  const match = findWork(eligible, input);
  if (!match && eligible.some((row) => matchesWork(row, input)))
    throw new InvalidInput("多个版本共用标识，请先核对文献", undefined, 409);
  const key =
    match?.uniqueKey ??
    (rows.some((row) => row.uniqueKey === input.uniqueKey)
      ? distinctKey(input)
      : input.uniqueKey);
  if (!match && rows.some((other) => other.uniqueKey === key))
    throw new InvalidInput("文献标识与已有版本冲突，请先核对", undefined, 409);
  const paper =
    match && tx.select().from(papers).where(eq(papers.id, match.id)).get();
  return { paper, key };
}
