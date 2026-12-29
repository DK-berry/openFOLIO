import type { Repository } from "@/server/db";
import { changed, sourceIdentity, verifyAttachment } from "@/server/db/reading-source";
import { annotationToken } from "@/shared/pdf-access";
import type { Paper } from "@/shared/domain";
import type { DiscoverHit, DiscoverResponse, DiscoverSource, LocalQuery } from "@/shared/discover";
import { echoCandidates } from "@/server/reader-companion/echo";
import { paperDetails, parsedPages } from "@/server/reader-companion/material";
import { revision } from "@/server/research/work/evidence";
import { pageText } from "@/shared/reader-source";
import { clues, match, type Clues } from "./rank";
import { references, differentField, subjectCues } from "./relations";
import { checkClip, findClips } from "./clips";
import { definitions, fragments, scored } from "./passages";

export async function checkLocation(repo: Repository, source: DiscoverSource) {
  const { paperId, attachment, page } = source;
  const paper = repo.getPaper(paperId);
  if (
    !paper ||
    !page ||
    !attachment ||
    annotationToken(paper) !== attachment ||
    typeof paper.metadata.pageCount !== "number" ||
    page > paper.metadata.pageCount
  )
    changed();
  const identity = sourceIdentity(paper.pdfPath);
  const digest = String(paper.metadata.pdfSha256);
  await verifyAttachment(paper, digest, page);
  const current = repo.getPaper(paperId);
  if (
    !current ||
    annotationToken(current) !== attachment ||
    !identity ||
    identity !== sourceIdentity(current.pdfPath)
  )
    changed();
  checkClip(repo, source);
  return { title: current.title, digest, pages: paper.metadata.pageCount };
}

type Ranked = DiscoverHit & { score: number };
function history(paper: Paper, marked: boolean): DiscoverHit["history"] {
  if (marked) return "marked";
  if (paper.readStatus === "read" || paper.readProgress > 0) return "read";
  return "saved";
}

function dateDetails(repo: Repository, paper: Paper) {
  const details = paperDetails(repo, paper);
  const match = !details.year && paper.arxivId?.match(/^(\d{2})(?:0[1-9]|1[012])\./);
  return match
    ? { ...details, year: 2000 + Number(match[1]), preprint: true }
    : { ...details, preprint: false };
}

function context(repo: Repository, paper: Paper, q: Clues, marked: boolean) {
  const { year, venue, preprint } = dateDetails(repo, paper);
  const inVenue = !!venue && q.text.toLowerCase().includes(venue.toLowerCase());
  const nearYear = q.year && year ? Math.max(0, 2 - Math.abs(q.year - year) / 2) : 0;
  return {
    base: { paperId: paper.id, title: paper.title, year, preprint, venue, history: history(paper, marked) },
    boost:
      (inVenue ? 2 : 0) +
      nearYear +
      Number(marked) +
      Number(paper.importance === 3) +
      Number(paper.readProgress > 0),
  };
}

export async function discover(
  repo: Repository,
  input: LocalQuery,
  signal: AbortSignal,
): Promise<DiscoverResponse> {
  const { source, scope, mode } = input;
  const seed = source && repo.getPaper(source.paperId);
  if (source?.page) await checkLocation(repo, source);
  const origin = seed && revision(seed);
  // Passive hints use the strongest bounded passage on the visible page.
  // Never substitute an abstract, adjacent page or another saved edition.
  const visible =
    mode === "echo" && seed && source?.page && seed.metadata.pdfPageIndexVersion === 2
      ? parsedPages(seed).find((p) => p.page === source.page)?.text
      : undefined;
  const focus =
    visible &&
    fragments(visible)
      .map((fragment) => {
        const features = clues(fragment.excerpt);
        return {
          ...fragment,
          weight:
            features.groups.length * 3 +
            (fragment.kind === "figure" || fragment.kind === "table"
              ? 6
              : fragment.kind === "formula"
                ? 2
                : 0) +
            Math.min(features.terms.length, 12) / 12,
        };
      })
      .sort((a, b) => b.weight - a.weight)[0];
  const query =
    mode === "echo" ? (focus && focus.excerpt) || "" : input.query || source?.text || source?.caption || "";
  const fromCaption = source?.kind === "area" && mode === "similar" &&
    !!source.caption?.replace(/\s+/g, " ").includes(query);
  const q = clues(query, fromCaption);
  const result: DiscoverResponse = {
    source:
      focus && source
        ? {
            ...source,
            kind: focus.kind === "abstract" ? "text" : focus.kind,
            text: focus.quote ?? focus.excerpt,
            caption: focus.excerpt,
          }
        : source,
    title: seed?.title,
    year: seed && dateDetails(repo, seed).year,
    suggestion: q.suggestion,
    fieldCues: mode === "transfer" && seed ? subjectCues(seed) : undefined,
    items: [],
  };
  const refs = mode === "origin" && seed && source ? await references(repo, seed, source) : undefined;
  result.references = refs?.entries;
  if (!query || (!q.expanded && !refs?.cited.size)) return result;
  const found = await echoCandidates(repo, q.expanded, source?.paperId ?? "");
  result.warming = found.warming;
  const limit = mode === "echo" ? 12 : 48;
  const ranked: Ranked[] = [];
  const revisions = new Map<string, string>();
  const marked = repo.client.prepare("SELECT 1 FROM highlights WHERE paper_id=? LIMIT 1");
  result.limited = found.limited || found.ids.length > limit;
  const clips = mode !== "echo" ? await findClips(repo, q, source?.paperId, signal) : undefined;
  if (clips?.limited) result.limited = true;
  // A broad gallery query must not turn into a synchronous full-library
  // PDF scan. Rank image hits first and give them their own bounded budget.
  const images = Array.from(clips?.groups ?? [], ([id, rows]) => ({
    id,
    score: Math.max(...rows.map((row) => row.score)),
  })).sort((a, b) => b.score - a.score);
  if (images.length > limit) result.limited = true;
  const candidates = new Set([
    ...(refs?.cited.keys() ?? []),
    ...found.ids.slice(0, limit),
    ...images.slice(0, limit).map(({ id }) => id),
  ]);
  let visited = 0;
  for (const id of candidates) {
    signal.throwIfAborted();
    const paper = repo.getPaper(id);
    if (!paper) continue;
    const { base, boost } = context(repo, paper, q, !!marked.get(id));
    const citation = refs?.cited.get(id);
    const field = mode === "transfer" && seed && differentField(repo, seed, paper, result.fieldCues ?? []);
    if (
      !citation &&
      ((mode === "origin" && (!base.year || !result.year || base.year >= result.year)) ||
        (mode === "later" && (!base.year || !result.year || base.year <= result.year)) ||
        (mode === "transfer" && !field))
    )
      continue;
    const relation: DiscoverHit["relation"] = citation
      ? "cited"
      : mode === "origin"
        ? "earlier"
        : mode === "later"
          ? "later"
          : field
            ? "different"
            : mode === "similar"
              ? "similar"
              : undefined;
    const details = { ...base, relation, citation, field: field || undefined };
    const stamp = revision(paper);
    revisions.set(id, stamp);
    const attachment = annotationToken(paper);
    const hits: Ranked[] = [];
    for (const row of clips?.groups.get(id) ?? []) {
      const hit = { ...row, ...details, score: row.score + boost + (citation ? 100 : 0) };
      if (hit.page && hit.attachment === attachment) hits.push(hit);
      else if (!hit.page) ranked.push(hit);
    }
    if (attachment && paper.metadata.pdfPageIndexVersion === 2) {
      const pages = parsedPages(paper);
      const slice = pages.slice(0, Math.min(180, Math.max(0, 1200 - visited)));
      if (slice.length < pages.length) result.limited = true;
      const glossary = definitions(slice);
      for (const { page, text } of slice) {
        if (++visited % 16 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          signal.throwIfAborted();
        }
        const best = new Set<string>();
        for (const h of scored(q, text, glossary)) {
          if (
            mode === "echo" &&
            h.strong < 2 &&
            !(
              q.groups.includes("interval") &&
              h.strong &&
              /interevent|recurrence interval|time interval|time gap|elapsed time|间隔/i.test(
                h.terms.join(" "),
              )
            ) &&
            (h.terms.length < 4 || !h.terms.some((t) => t.length >= 7))
          )
            continue;
          if (best.has(h.kind)) continue;
          best.add(h.kind);
          hits.push({
            ...details,
            kind: h.kind,
            attachment,
            page,
            excerpt: h.excerpt,
            definition: h.definition,
            score: h.score + boost + (citation ? 100 : 0),
            terms: h.terms,
            quote: h.quote,
          });
        }
      }
    }
    if (hits.length) {
      try {
        await checkLocation(repo, { paperId: id, page: hits[0].page, attachment, kind: "text" });
        if (revision(repo.getPaper(id)) !== stamp) continue;
        ranked.push(...hits);
      } catch {
        /* An unavailable attachment has no page hits. */
      }
    } else if (mode !== "echo" && scope === "all") {
      const excerpt = [paper.title, paper.abstract].filter(Boolean).join(" ").slice(0, 1200);
      const h = match(q, excerpt, "abstract");
      if (h || citation)
        ranked.push({
          ...details,
          kind: "abstract",
          terms: h?.terms ?? [],
          excerpt: pageText(excerpt),
          score: citation ? 100 : (h?.score ?? 0) + boost - 4,
        });
    }
  }
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  // Surface one strong match per paper before repeated, similarly scored
  // windows. Keep different material kinds on the same page available.
  const first = new Set<string>();
  const firstKind = new Set<string>();
  for (const row of ranked.sort((a, b) => b.score - a.score)) {
    const key = row.paperId + ":" + row.kind;
    if (!first.has(row.paperId)) row.score += 6;
    if (!firstKind.has(key) && row.kind !== "text") row.score += 5;
    firstKind.add(key);
    first.add(row.paperId);
  }
  for (const hit of ranked.sort((a, b) => b.score - a.score)) {
    const { paperId, kind, page } = hit;
    if (scope !== "all" && !(scope === "visual" ? kind !== "text" && kind !== "abstract" : kind === scope))
      continue;
    const key = [paperId, hit.clipId ?? page, kind === "text" ? "page" : kind].join(":");
    const count = counts.get(paperId) ?? 0;
    if (seen.has(key)) continue;
    if (count >= 5) {
      result.limited = true;
      continue;
    }
    if (revisions.get(paperId) !== revision(repo.getPaper(paperId))) continue;
    seen.add(key);
    seen.add([paperId, page, "page"].join(":"));
    counts.set(paperId, count + 1);
    const { score, ...item } = hit;
    if (score > 0) result.items.push(item);
    if (mode === "echo" && result.items.length) break;
    if (result.items.length >= 60) {
      result.limited = true;
      break;
    }
  }
  if (seed && origin !== revision(repo.getPaper(seed.id))) changed();
  return result;
}
