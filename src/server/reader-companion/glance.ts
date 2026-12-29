import type { OutputContext } from "@/i18n/core/locale";
import { z } from "zod";
import { id, type Paper } from "@/shared/domain";
import { normalizeDoi } from "@/shared/identifiers";
import type { ReaderGlanceRequestV1, ReaderGlanceResponseV1 } from "@/shared/reader-companion-v1";
import type { Repository } from "@/server/db";
import { firstSentence, paperDetails, parsedPages, shortRead } from "./material";

export const glanceRequest = z.strictObject({
  sourcePaperId: id,
  targetPaperId: id.optional(),
  citationText: z.string().trim().min(1).max(2048).optional(),
  doi: z.string().trim().max(1024).refine((s) => !!normalizeDoi(s)).optional(),
}).refine((q) => q.targetPaperId || q.citationText || q.doi);

// Resolve one numbered marker only within this PDF's bibliography. Never
// guess a target from page numbers or fetch a remote citation service.
export function reference(source: Paper, citation: string) {
  const marker = citation.match(/^\[(\d{1,4})\]$/);
  if (!marker) return citation;
  const text = parsedPages(source).slice(-40).map((p) => p.text).join("\n");
  const bibliography = text.split(/^[ \t]*(?:references|bibliography|参考文献)[ \t]*$/im).at(-1);
  if (!bibliography || bibliography === text) return citation;
  const parts = bibliography.split(/^[ \t]*(?:\[(\d{1,4})\]|(\d{1,4})[.)])\s*/m);
  for (let i = 1; i + 2 < parts.length; i += 3) {
    if ((parts[i] ?? parts[i + 1]) === marker[1])
      return parts[i + 2].replace(/\s+/g, " ").trim().slice(0, 1024) || citation;
  }
  return citation;
}

function match(repo: Repository, source: Paper, citation: string, doi?: string) {
  if (doi) {
    const matches = repo.client.prepare(
      "SELECT id FROM papers WHERE id<>? AND (doi=? COLLATE NOCASE OR unique_key=?) LIMIT 2",
    ).pluck().all(source.id, doi, "doi:" + doi);
    return matches.length === 1 ? repo.getPaper(String(matches[0])) : undefined;
  }
  if (!/\p{L}/u.test(citation)) return;
  const authorYear = citation.normalize("NFKC").match(
    /^\(?([\p{L}’'-]{2,64}?)(?:\s+et al\.?|等)?[,\s(]+((?:18|19|20)\d{2})\)?$/iu,
  );
  if (authorYear) {
    const [, author, year] = authorYear;
    const ids = repo.client.prepare(
      "SELECT id, json_extract(authors_json,'$[0]') AS first_author FROM papers " +
      "WHERE id<>? AND substr(published_at,1,4)=? AND (first_author=? COLLATE NOCASE " +
      "OR first_author LIKE ? OR first_author LIKE ?) LIMIT 2",
    ).pluck().all(source.id, year, author, "% " + author, author + ",%");
    return ids.length === 1 ? repo.getPaper(String(ids[0])) : undefined;
  }
  const matches = repo.client.prepare<[string, string], { id: string; exact: number }>(`
    SELECT id, lower(title)=q AS exact FROM papers, (SELECT lower(?) AS q)
      WHERE id<>? AND (lower(title)=q OR
        (length(q)>=4 AND instr(lower(title),q)>0) OR
        (length(title)>=4 AND instr(q,lower(title))>0))
      ORDER BY exact DESC LIMIT 2`).all(citation, source.id);
  if (matches.length && matches[0].exact !== matches[1]?.exact)
    return repo.getPaper(matches[0].id);
}

export function glance(repo: Repository, q: ReaderGlanceRequestV1, output?: OutputContext): ReaderGlanceResponseV1 | undefined {
  const source = repo.getPaper(q.sourcePaperId);
  if (!source) return;
  let target = q.targetPaperId ? repo.getPaper(q.targetPaperId) : undefined;
  if (!target) {
    const citation = q.doi ? q.citationText ?? "" : reference(source, q.citationText ?? "");
    const doi = normalizeDoi(q.doi ?? citation.match(/10\.\d{4,9}\/[^\s"<>\]]+/i)?.[0]);
    target = match(repo, source, citation, doi);
    if (!target) {
      const searchQuery = doi || citation || (output?.locale === "en-US" ? "Enter a title or DOI" : "请输入题名或 DOI");
      return {
        found: false, inLibrary: false,
        externalHint: { citationText: q.citationText || searchQuery, searchQuery },
      };
    }
  }
  const radar = target.radarItemId ? repo.getRadar(target.radarItemId) : undefined;
  const details = paperDetails(repo, target);
  const saved = shortRead(target, { locale: "zh-CN", promptVersion: 1 }) ?? firstSentence(radar?.aiTldr);
  const abstract = firstSentence(target.abstract);
  return {
    found: true, inLibrary: true,
    paper: {
      id: target.id, title: target.title, authors: target.authors,
      ...details, venue: details.venue ?? radar?.venueFullName ?? undefined,
      ...(output?.locale === "en-US" && {
        tldrEn: shortRead(target, output) ?? (abstract && !/\p{Script=Han}/u.test(abstract) ? abstract : undefined),
      }),
      tldrZh: saved
        ?? (/\p{Script=Han}/u.test(target.abstract ?? "") ? firstSentence(target.abstract) : undefined),
      abstractSnippet: target.abstract?.trim().slice(0, 300) || undefined,
      starRating: target.importance, readStatus: target.readStatus,
    },
  };
}
