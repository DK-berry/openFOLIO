import { publicationStatus } from "@/shared/publication-status";
import { randomUUID } from "node:crypto";
import { recordDeskInterest } from "../interests/store";
import { annotationToken } from "@/shared/pdf-access";
import { clipImageUrl } from "../clips/access";
import { clipFile, isClipPaperId } from "../clips/storage";
import { clipSource } from "../gallery";
import { englishCaptionJoin } from "../gallery/caption-projection";
import { publicText } from "../research/work/public-text";
import {
  anchor,
  type DeskChange,
  type DeskEntry,
  type DeskReference,
  type DeskSnapshot,
} from "@/shared/desk";
import type { Repository } from "./index";
import { InvalidInput } from "../http";
import {
  changed,
  checkSource,
  readContext,
  sourceIdentity,
  verifyAttachment,
} from "./reading-source";

type Source = {
  title: string;
  paperId: string | null;
  radarId: string | null;
  arxiv: string | null;
  doi: string | null;
  year: string | null;
  version: string | null;
  pdfPath: string | null;
  uniqueKey: string;
  metadata: string | null;
  pages: number | null;
};

function citation(row: Source) {
  if (row.arxiv && /^([a-z.-]+\/)?\d{4,7}(\.\d{4,5})?(v\d+)?$/i.test(row.arxiv))
    return "arXiv " + row.arxiv;
  if (row.doi && /^10\.\d{4,9}\/[-.()/:\w]+$/i.test(row.doi))
    return "DOI " + row.doi.slice(0, 160);
  return row.year && /^\d{4}$/.test(row.year) ? row.year : undefined;
}

function list(repo: Repository, removed = 0) {
  const rows = repo.client
    .prepare(
      `
    SELECT d.id, d.anchor_json AS location, d.changed, d.clip_id AS clipId,
      h.page AS clipPage, h.image_path AS clipPath, m.caption_zh AS captionZh,
      json_extract(en.value_json,'$.captionEn') AS captionEn,
      coalesce(p.title,r.title) AS title, p.id AS paperId, coalesce(d.radar_id,p.radar_item_id) AS radarId,
      p.unique_key AS uniqueKey,
      CASE WHEN length(p.metadata_json)<=262144 THEN p.metadata_json END AS metadata,
      coalesce(p.doi,r.doi) AS doi, coalesce(p.arxiv_id,r.arxiv_id) AS arxiv,
      substr(coalesce(p.published_at,r.published_at),1,4) AS year,
      p.pdf_path AS pdfPath, CASE WHEN p.pdf_status='ready' AND json_valid(p.metadata_json) THEN json_extract(p.metadata_json,'$.pdfSha256') END AS version
    FROM desk_entries d
    LEFT JOIN radar_items r ON r.id=d.radar_id
    LEFT JOIN papers p ON p.id=d.paper_id OR p.radar_item_id=d.radar_id
    LEFT JOIN highlights h ON h.id=d.clip_id AND h.paper_id=d.paper_id
      AND h.kind='area' AND h.image_path IS NOT NULL
    LEFT JOIN figure_clip_meta m ON m.highlight_id=h.id
    ${englishCaptionJoin(true)}
    WHERE d.removed=? AND (p.id IS NOT NULL OR r.id IS NOT NULL)
    ORDER BY d.rank, d.id LIMIT 80
  `,
    )
    .all(removed) as (Source & {
    id: string;
    location: string | null;
    changed: number;
    clipId: string | null;
    clipPage: number | null;
    clipPath: string | null;
    captionZh: string | null;
    captionEn: string | null;
  })[];
  return rows.map((row): DeskEntry => {
    let status = "", statusEn = "";
    if (row.metadata) {
      try {
        const source = {
          uniqueKey: row.uniqueKey,
          arxivId: row.arxiv,
          doi: row.doi,
          metadata: JSON.parse(row.metadata),
        };
        const now = Date.now();
        status = publicationStatus(source, now).text;
        if (status) statusEn = publicationStatus(source, now, "en-US").text;
      } catch {
        /* Unreadable metadata cannot establish a publication status. */
      }
    }
    let target = null;
    if (row.location) {
      try {
        const { identity, ...value } = JSON.parse(row.location);
        const saved = anchor.parse(value);
        if (
          saved.version === row.version &&
          identity &&
          identity === sourceIdentity(row.pdfPath)
        )
          target = saved;
      } catch {
        /* Never project an invalid anchor. */
      }
    }
    const clip = row.clipId && row.paperId && row.clipPage &&
      isClipPaperId(row.paperId) && isClipPaperId(row.clipId) &&
      row.clipPath && clipFile(row.paperId, row.clipPath)
      ? {
          clipId: row.clipId,
          imageUrl: clipImageUrl(row.paperId, row.clipId),
          page: row.clipPage,
          captionZh: publicText(row.captionZh ?? ""),
          ...(row.captionEn != null && { captionEn: publicText(row.captionEn) }),
        }
      : undefined;
    const reference = citation(row);
    return {
      ...clip,
      id: row.id,
      title: row.title,
      paperId: row.paperId,
      radarId: row.radarId,
      citation: reference ?? "论文",
      ...(!reference && { citationEn: "Paper" }),
      status,
      ...(statusEn && { statusEn }),
      anchor: target,
      changed: Boolean(row.changed || (row.location && !target) || (row.clipId && !clip)),
    };
  });
}

// Never send the private recent position, other excerpts or a stale source
// to an audience document.
export function presentationEntry(repo: Repository, id: string) {
  return list(repo).find((item) => item.id === id && !item.changed);
}

function recent(repo: Repository) {
  const row = repo.client
    .prepare(
      `
    SELECT p.id AS paperId, p.title, pos.page, pos.pdf_version AS saved,
      CASE WHEN json_valid(p.metadata_json) THEN json_extract(p.metadata_json,'$.pageCount') END AS pages,
      p.pdf_path AS pdfPath, CASE WHEN p.pdf_status='ready' AND json_valid(p.metadata_json) THEN json_extract(p.metadata_json,'$.pdfSha256') END AS version
    FROM paper_reading_positions pos JOIN papers p ON p.id=pos.paper_id
    ORDER BY pos.updated_at DESC, pos.rowid DESC LIMIT 1
  `,
    )
    .get() as
    | (Source & { paperId: string; page: number; saved: string })
    | undefined;
  if (!row) return null;
  const pages =
    Number.isSafeInteger(row.pages) && row.pages! > 0 && row.pages! <= 100000
      ? row.pages
      : null;
  return {
    paperId: row.paperId,
    title: row.title,
    page: row.page,
    pages,
    changed:
      row.version !== row.saved ||
      !sourceIdentity(row.pdfPath) ||
      Boolean(pages && row.page > pages),
  };
}

// Board reconciliation needs membership and a revision, not the reader's
// recent position. Keep both reads in the caller's SQLite snapshot.
export function deskMaterials(repo: Repository) {
  const state = repo.client
    .prepare("SELECT revision,focus FROM desk_state")
    .get() as Pick<DeskSnapshot, "revision" | "focus">;
  const items = list(repo);
  return { ...state, items };
}

export function snapshot(repo: Repository) {
  const { items, ...state } = deskMaterials(repo);
  const focus =
    items.find((item) => item.id === state.focus)?.id ?? items[0]?.id ?? null;
  return { items, focus, revision: state.revision, recent: recent(repo) };
}

function resolve(repo: Repository, source: DeskReference) {
  if ("paperId" in source) {
    const paper = repo.getPaper(source.paperId) ?? changed();
    const clipId = "clipId" in source ? source.clipId : undefined;
    if (clipId !== undefined && clipSource(repo, clipId)?.paperId !== paper.id)
      throw new InvalidInput("这张剪藏已不存在或不属于所选论文");
    if (source.anchor) {
      checkSource(paper, source.anchor.version, source.anchor.page);
    }
    return {
      paperId: paper.id,
      radarId: paper.radarItemId,
      clipId,
      anchor: source.anchor ?? null,
      identity: source.anchor
        ? (sourceIdentity(paper.pdfPath) ?? changed())
        : null,
    };
  }
  const row = repo.client
    .prepare(
      `
    SELECT r.id AS radarId, p.id AS paperId FROM radar_items r
    LEFT JOIN papers p ON p.radar_item_id=r.id WHERE r.id=?
  `,
    )
    .get(source.radarId) as
    | { radarId: string; paperId: string | null }
    | undefined;
  if (!row) throw new InvalidInput("这篇论文已不在待审阅中");
  return { ...row, clipId: undefined, anchor: null };
}

export function sameReference(
  a: Pick<DeskEntry, "paperId" | "radarId" | "anchor" | "clipId">,
  b: typeof a,
) {
  if (
    !(a.paperId && a.paperId === b.paperId) &&
    !(a.radarId && a.radarId === b.radarId)
  )
    return false;
  if (a.clipId || b.clipId) return a.clipId === b.clipId;
  const first = a.anchor,
    second = b.anchor;
  if (!first || !second) return first === second;
  if (
    first.version !== second.version ||
    first.page !== second.page ||
    first.selection?.text !== second.selection?.text
  )
    return false;
  const x = first.selection?.rects[0],
    y = second.selection?.rects[0];
  return (
    !x || !y || (Math.abs(x.x - y.x) < 0.01 && Math.abs(x.y - y.y) < 0.004)
  );
}

function conflict(): never {
  throw new InvalidInput("手边已变动，请查看最新顺序后重试", undefined, 409);
}

export async function editDesk(
  repo: Repository,
  revision: number,
  change: DeskChange,
  options?: { temporarySessionId?: string },
) {
  let verifiedIdentity: string | undefined;
  if (
    change.action === "add" &&
    "paperId" in change.source &&
    change.source.anchor
  ) {
    const { paperId, anchor } = change.source;
    const paper = repo.getPaper(paperId) ?? changed();
    verifiedIdentity = sourceIdentity(paper.pdfPath) ?? changed();
    await verifyAttachment(paper, anchor.version, anchor.page);
    // Do expensive text-layer inspection outside the transaction, then pin
    // the write to the same file, paper and version inside it.
    if (anchor.selection || !Number.isInteger(paper.metadata.pageCount))
      await readContext(paper, anchor);
  }
  return repo.client
    .transaction(() => {
      const state = snapshot(repo);
      if (state.revision !== revision) conflict();
      const entries = state.items;
      let focus = state.focus;
      const full = () => {
        if (entries.length >= 80)
          throw new InvalidInput("手边已有 80 份材料，请先移除一些");
      };
      if (change.action === "add") {
        const source = resolve(repo, change.source);
        if (verifiedIdentity && source.identity !== verifiedIdentity) changed();
        if (entries.some((e) => !e.changed && sameReference(e, source)))
          return state;
        full();
        const id = randomUUID();
        repo.client
          .prepare(
            `INSERT INTO desk_entries(id,paper_id,radar_id,clip_id,anchor_json,rank)
        VALUES(?,?,?,?,?,(SELECT coalesce(max(rank),0)+1 FROM desk_entries))`,
          )
          .run(
            id,
            source.paperId,
            source.paperId ? null : source.radarId,
            source.clipId ?? null,
            source.anchor
              ? JSON.stringify({ ...source.anchor, identity: source.identity })
              : null,
          );
        const deskPaper = source.paperId ? repo.getPaper(source.paperId) : undefined;
        recordDeskInterest(repo, {
          deskEntryId: id,
          paperId: source.paperId,
          radarItemId: source.radarId,
          attachment:
            source.anchor && deskPaper ? annotationToken(deskPaper) : undefined,
          page: source.anchor?.page,
          anchorKind: source.clipId
            ? "area"
            : source.anchor?.selection
              ? "selection"
              : "paper",
          temporarySessionId: options?.temporarySessionId,
        });
        focus ??= id;
      } else if (change.action === "undo") {
        full();
        const target =
          list(repo, 1).find((e) => e.id === change.id) ?? conflict();
        if (
          target.changed ||
          entries.some((e) => !e.changed && sameReference(e, target))
        )
          conflict();
        repo.client
          .prepare("UPDATE desk_entries SET removed=0 WHERE id=?")
          .run(target.id);
        const restoredPaper = target.paperId
          ? repo.getPaper(target.paperId)
          : undefined;
        recordDeskInterest(repo, {
          deskEntryId: target.id,
          paperId: target.paperId,
          radarItemId: target.radarId,
          attachment:
            target.anchor && restoredPaper
              ? annotationToken(restoredPaper)
              : undefined,
          page: target.anchor?.page ?? target.page,
          anchorKind: target.clipId
            ? "area"
            : target.anchor?.selection
              ? "selection"
              : "paper",
          temporarySessionId: options?.temporarySessionId,
        });
        focus ??= target.id;
      } else {
        const index = entries.findIndex((e) => e.id === change.id);
        if (index < 0) conflict();
        if (change.action === "remove") {
          // Retain at most one undo, still subject to both source cascades.
          repo.client.exec("DELETE FROM desk_entries WHERE removed=1");
          repo.client
            .prepare("UPDATE desk_entries SET removed=1 WHERE id=?")
            .run(change.id);
          if (focus === change.id)
            focus = entries[index + 1]?.id ?? entries[index - 1]?.id ?? null;
        } else if (change.action === "move") {
          const other = entries[index + change.by] ?? conflict();
          const rank = repo.client
            .prepare("SELECT rank FROM desk_entries WHERE id=?")
            .pluck();
          const a = rank.get(other.id),
            b = rank.get(change.id);
          const set = repo.client.prepare(
            "UPDATE desk_entries SET rank=? WHERE id=?",
          );
          set.run(a, change.id);
          set.run(b, other.id);
        } else focus = change.id;
      }
      repo.client
        .prepare("UPDATE desk_state SET focus=?,revision=revision+1")
        .run(focus);
      return snapshot(repo);
    })
    .immediate();
}

export function contextFor(repo: Repository, id: string) {
  const entry = list(repo).find((e) => e.id === id) ?? conflict();
  if (entry.changed) changed();
  if (entry.anchor && entry.paperId) {
    const result = readContext(
      repo.getPaper(entry.paperId) ?? changed(),
      entry.anchor,
    );
    if (!(result instanceof Promise)) return result;
    return result.then((context) => {
      const current = list(repo).find((item) => item.id === id);
      if (!current || current.changed || !sameReference(current, entry))
        changed();
      return context;
    });
  }
  const row = entry.paperId
    ? repo.client
        .prepare("SELECT substr(abstract,1,2200) FROM papers WHERE id=?")
        .pluck()
        .get(entry.paperId)
    : repo.client
        .prepare("SELECT substr(abstract,1,2200) FROM radar_items WHERE id=?")
        .pluck()
        .get(entry.radarId);
  return { before: typeof row === "string" ? row : "", after: "" };
}
