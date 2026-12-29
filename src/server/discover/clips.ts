import { box, type DiscoverHit, type DiscoverSource } from "@/shared/discover";
import { annotationToken } from "@/shared/pdf-access";
import { dimensions, openClip } from "@/server/clips/storage";
import { clipSource, gallery } from "@/server/gallery";
import { changed } from "@/server/db/reading-source";
import type { Repository } from "@/server/db";
import { match, type Clues } from "./rank";

// Look for two separated, comparably sized bands of non-white pixels with
// repeated blocks. This weak cue says nothing about the meaning of a gate.
function repeatedBands(pixels: Uint8ClampedArray) {
  const side = 64;
  for (const horizontal of [true, false]) {
    const bands: { first: number; last: number; mask: Set<number> }[] = [];
    for (let i = 0; i < side; i++) {
      const mask = [];
      for (let j = 0; j < side; j++) {
        const at = (horizontal ? i * side + j : j * side + i) * 4;
        if (Math.min(pixels[at], pixels[at + 1], pixels[at + 2]) < 192) mask.push(j);
      }
      if (mask.length < 9) continue;
      const band = bands.at(-1);
      if (band && i <= band.last + 2) {
        band.last = i;
        mask.forEach((p) => band.mask.add(p));
      } else bands.push({ first: i, last: i, mask: new Set(mask) });
    }
    const large = bands.filter((b) => b.last - b.first >= 4);
    if (large.length !== 2) continue;
    const [a, b] = large;
    const same = [...a.mask].filter((p) => b.mask.has(p)).length;
    const ratio = (a.last - a.first) / (b.last - b.first);
    if (
      b.first - a.last >= 5 &&
      ratio > 0.6 &&
      ratio < 1.7 &&
      same >= 16 &&
      same >= Math.max(a.mask.size, b.mask.size) * 0.7
    )
      return true;
  }
  return false;
}

async function paired(repo: Repository, id: string) {
  try {
    const row = clipSource(repo, id);
    if (!row) return false;
    const image = openClip(row.paperId, row.imagePath);
    if (!image) return false;
    const bytes = Buffer.from(await new Response(image.stream).arrayBuffer());
    const size = dimensions(bytes, image.type === "image/png" ? "png" : "webp");
    if (!size || size.width > 8192 || size.height > 8192 || size.width * size.height > 12_000_000)
      return false;
    const { createCanvas, loadImage } = await import(/* webpackIgnore: true */ "@napi-rs/canvas");
    const canvas = createCanvas(64, 64).getContext("2d");
    canvas.fillStyle = "white";
    canvas.fillRect(0, 0, 64, 64);
    canvas.drawImage(await loadImage(bytes), 0, 0, 64, 64);
    return repeatedBands(canvas.getImageData(0, 0, 64, 64).data);
  } catch {
    return false;
  } // Optional PDF.js codec may be absent.
}

export function clipAnchor(repo: Repository, paperId: string, clipId: string) {
  const row = repo.client
    .prepare<[string, string], { page: number; rect: string }>(
      "SELECT page,json_extract(rects_json,'$[0]') rect FROM highlights WHERE id=? AND paper_id=? AND kind='area'",
    )
    .get(clipId, paperId);
  const paper = repo.getPaper(paperId);
  const attachment = paper && annotationToken(paper);
  const rect = row && box.safeParse(JSON.parse(row.rect));
  if (!row || !attachment || !rect?.success || !clipSource(repo, clipId)) return;
  return { attachment, page: row.page, rect: rect.data };
}

export function checkClip(repo: Repository, source: DiscoverSource) {
  if (!source.clipId) return;
  const current = clipAnchor(repo, source.paperId, source.clipId);
  if (
    !current ||
    current.attachment !== source.attachment ||
    current.page !== source.page ||
    JSON.stringify(current.rect) !== JSON.stringify(source.rect)
  )
    changed();
}

export async function findClips(
  repo: Repository,
  q: Clues,
  exclude: string | undefined,
  signal: AbortSignal,
) {
  const limit = 3000;
  const { items, total } = gallery(
    repo,
    { q: "", type: "all", limit },
    { locale: "en-US", promptVersion: 1 },
  );
  const groups = new Map<string, (DiscoverHit & { score: number })[]>();
  let budget = 18;
  for (const clip of items) {
    if (clip.paperId === exclude) continue;
    const kind = clip.clipType === "formula" || clip.clipType === "table" ? clip.clipType : "figure";
    const excerpt = [clip.captionEn, clip.captionZh, ...clip.tags, clip.noteExcerpt]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 2048);
    let h = match(q, excerpt, kind);
    if (!h && q.groups.includes("pair") && budget > 0 && kind === "figure" && match(q, excerpt, kind, true)) {
      signal.throwIfAborted();
      budget--;
      if (await paired(repo, clip.id)) h = match(q, excerpt, kind, true);
    }
    if (!h) continue;
    const rows = groups.get(clip.paperId) ?? [];
    rows.push({
      kind,
      paperId: clip.paperId,
      title: clip.paperTitle,
      clipId: clip.id,
      imageUrl: clip.imageUrl,
      clipStatus: clip.captionStatus,
      excerpt,
      ...clipAnchor(repo, clip.paperId, clip.id),
      terms: h.terms,
      layout: h.layout,
      score: h.score + 8,
    });
    groups.set(clip.paperId, rows);
  }
  return { groups, limited: total > limit || !budget };
}
