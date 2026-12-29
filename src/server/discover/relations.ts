import { fieldCues, otherField } from "@/shared/discover-fields";
import type { Paper } from "@/shared/domain";
import { normalizeDoi } from "@/shared/identifiers";
import { pageText, quoteIndex } from "@/shared/reader-source";
import type { DiscoverSource } from "@/shared/discover";
import type { Repository } from "@/server/db";
import { physicalPageText } from "@/server/db/reading-source";
import { parsedPages } from "@/server/reader-companion/material";
import { glance, reference } from "@/server/reader-companion/glance";

// A local citation requires the selected marker on this physical page,
// and an unambiguous identifier or sufficiently specific title in its entry.
// Even then this is evidence of a citation, never priority or inheritance.
export async function references(repo: Repository, paper: Paper, source: DiscoverSource) {
  const entries: string[] = [];
  const cited = new Map<string, string>();
  const fragment = pageText(source.text || source.caption || "").trim();
  if (!source.page || !/\[\d{1,4}\]/.test(fragment)) return { entries, cited };
  const text = await physicalPageText(
    paper,
    String(paper.metadata.pdfSha256),
    source.page,
    Number(paper.metadata.pageCount),
  ).catch(() => "");
  if (!text || quoteIndex(text, fragment) < 0) return { entries, cited };
  for (const marker of new Set(fragment.match(/\[\d{1,4}\]/g)?.slice(0, 6))) {
    const entry = reference(paper, marker);
    if (entry === marker) continue;
    const citation = marker + " " + entry;
    entries.push(citation);
    const candidate = glance(repo, { sourcePaperId: paper.id, citationText: entry });
    const target = candidate?.paper && repo.getPaper(candidate.paper.id);
    if (!target) continue;
    const doi = normalizeDoi(entry.match(/10\.\d{4,9}\/[^\s"<>\]]+/i)?.[0]);
    const title = target.title.trim().toLowerCase();
    if (
      doi ? doi === normalizeDoi(target.doi ?? "") : title.length >= 18 && entry.toLowerCase().includes(title)
    )
      cited.set(target.id, citation);
  }
  return { entries, cited };
}

function context(paper: Paper) {
  const opening = paper.abstract || (paper.metadata.pdfPageIndexVersion === 2 && parsedPages(paper)[0]?.text);
  return paper.title + " " + (opening || "").slice(0, 2500);
}

export function subjectCues(source: Paper) {
  return fieldCues(context(source));
}
export function differentField(repo: Repository, source: Paper, target: Paper, cues: string[]) {
  if (
    source.directionIds.length &&
    target.directionIds.length &&
    !source.directionIds.some((id) => target.directionIds.includes(id))
  ) {
    const direction = repo.listDirections().find((d) => target.directionIds.includes(d.id));
    if (direction) return direction.name;
  }
  return otherField(cues, context(target));
}
