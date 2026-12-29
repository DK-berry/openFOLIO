import type { OutputContext } from "@/i18n/core/locale";
import { regionRect } from "@/shared/reader-regions";
import { z } from "zod";
import type { Repository } from "@/server/db";
import { isClipPaperId, clipFile } from "@/server/clips/storage";
import { clipImageUrl } from "@/server/clips/access";
import type {
  FigureClipItemV1, FigureGalleryResponseV1,
} from "@/shared/figure-gallery-v1";
import { englishCaptionJoin, enPrefix } from "./caption-projection";
import { gallerySelection } from "./search";

const clipType = z.enum(["architecture", "chart", "table", "formula", "other"]);
export const galleryQuery = z.strictObject({
  q: z.string().trim().max(256).default(""),
  type: z.union([z.literal("all"), clipType]).default("all"),
  paperId: z.string().refine(isClipPaperId).optional(),
  limit: z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).pipe(z.int().max(50_000)).optional(),
});

type Row = Pick<FigureClipItemV1,
  "id" | "paperId" | "paperTitle" | "page" | "createdAt" | "updatedAt" |
  "clipType" | "captionZh" | "captionEn" | "captionStatus"
> & {
  rectJson: string | null;
  rowid: number; sourceAt: string; annotation: string | null; imagePath: string; label: string;
  venue: string | null; fullName: string | null; year: number | null;
  tagsJson: string | null; width: number | null; height: number | null; byteSize: number | null;
};

// Old clips have no metadata. Join live paper and annotation data instead of
// copying titles, tags or notes to the persistent gallery table.
function fields(en: boolean) {
  return en
    ? `coalesce(json_extract(en.value_json,'$.clipType'),m.clip_type,'other') AS clipType,
       json_extract(en.value_json,'$.captionEn') AS captionEn`
    : "coalesce(m.clip_type,'other') AS clipType";
}

function select(en: boolean) {
  return `
  SELECT h.rowid,h.id,h.paper_id AS paperId,h.page,h.image_path AS imagePath,
    CASE WHEN json_valid(h.rects_json) THEN
      CASE WHEN json_type(h.rects_json, '$[0]') = 'object' THEN json_extract(h.rects_json, '$[0]') END
    END AS rectJson,
    h.created_at AS createdAt,h.updated_at AS sourceAt,h.text AS label,h.annotation,p.title AS paperTitle,
    coalesce(
      CASE WHEN json_valid(p.metadata_json) THEN nullif(trim(json_extract(p.metadata_json,'$.venueAbbr')),'') END,
      CASE WHEN json_valid(p.metadata_json) THEN nullif(trim(json_extract(p.metadata_json,'$.venue')),'') END,
      v.abbr,r.venue_full_name
    ) AS venue,
    coalesce(v.full_name,r.venue_full_name,
      CASE WHEN json_valid(p.metadata_json) THEN json_extract(p.metadata_json,'$.venueFullName') END
    ) AS fullName,
    cast(substr(coalesce(p.published_at,
      CASE WHEN json_valid(p.metadata_json) THEN json_extract(p.metadata_json,'$.year') END
    ),1,4) AS INTEGER) AS year,
    ${fields(en)}, coalesce(m.caption_zh,'') AS captionZh,
    ${en ? `coalesce(json_extract(en.value_json,'$.status'),CASE WHEN m.caption_status='manual' THEN 'manual' ELSE 'pending' END) AS captionStatus,
          coalesce(json_extract(en.value_json,'$.tags'),m.tags_json)`
        : "coalesce(m.caption_status,'pending') AS captionStatus, m.tags_json"} AS tagsJson,
    m.width,m.height,m.byte_size AS byteSize,
    max(h.updated_at,coalesce(m.updated_at,h.updated_at)${en ? ",coalesce(json_extract(en.value_json,'$.updatedAt'),h.updated_at)" : ""}) AS updatedAt
  FROM highlights h
  JOIN papers p ON p.id=h.paper_id
  LEFT JOIN radar_items r ON r.id=p.radar_item_id
  LEFT JOIN venues v ON v.id=coalesce(
    CASE WHEN json_valid(p.metadata_json) THEN json_extract(p.metadata_json,'$.venueId') END, r.venue_id)
  LEFT JOIN figure_clip_meta m ON m.highlight_id=h.id${englishCaptionJoin(en)}`;
}
const area = " WHERE h.kind='area' AND h.image_path IS NOT NULL";

function valid(row: Pick<Row, "id" | "paperId" | "imagePath">) {
  return isClipPaperId(row.id) && isClipPaperId(row.paperId) && clipFile(row.paperId, row.imagePath);
}

export function clipItem(row: Row): FigureClipItemV1 {
  const title = row.paperTitle.replace(/\s+/g, " ").trim();
  return {
    id: row.id, paperId: row.paperId, paperTitle: row.paperTitle,
    paperShortTitle: title.length > 56 ? title.slice(0, 55) + "…" : title,
    venue: row.venue || row.fullName || undefined,
    year: row.year && row.year >= 1000 && row.year <= 9999 ? row.year : undefined,
    rect: row.rectJson ? regionRect.safeParse(JSON.parse(row.rectJson)).data : undefined,
    page: row.page, imageUrl: clipImageUrl(row.paperId, row.id),
    mimeType: row.imagePath.endsWith(".webp") ? "image/webp" : "image/png",
    width: row.width ?? undefined, height: row.height ?? undefined, byteSize: row.byteSize ?? undefined,
    ...(row.captionEn != null && { captionEn: row.captionEn }),
    clipType: row.clipType, captionZh: row.captionZh, captionStatus: row.captionStatus,
    tags: row.tagsJson ? JSON.parse(row.tagsJson).filter((tag: unknown) => typeof tag === "string") : [],
    noteExcerpt: row.annotation?.trim().slice(0, 240) || undefined,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

export function clipSource(repo: Repository, id: string, en = false) {
  const row = repo.client.prepare<[string], Row>(select(en) + area + " AND h.id=?").get(id);
  return row && valid(row) ? row : undefined;
}

export function figureClip(repo: Repository, id: string) {
  const row = clipSource(repo, id);
  return row && clipItem(row);
}

function* documents(repo: Repository, en: boolean) {
  const rows = repo.client.prepare<[], Row>(select(en) + area);
  for (const row of rows.iterate()) {
    yield {
      rowid: row.rowid,
      text: [
        row.captionEn, row.captionZh, row.tagsJson, row.label.slice(0, 8192), row.annotation?.slice(0, 8192),
        row.paperTitle, row.venue, row.fullName, row.year,
      ].join(" "),
    };
  }
}

function* countRows(repo: Repository, en: boolean, paperId?: string, matches?: string) {
  type CountRow = Pick<Row, "rowid" | "id" | "paperId" | "imagePath" | "clipType" | "captionZh" | "captionEn">;
  const args: string[] = [];
  let sql = `
    SELECT h.rowid,h.id,h.paper_id AS paperId,h.image_path AS imagePath,
      ${fields(en)},coalesce(m.caption_zh,'') AS captionZh,
      ${en ? "coalesce(json_extract(en.value_json,'$.status'),m.caption_status,'pending')" : "coalesce(m.caption_status,'pending')"} AS captionStatus
    FROM highlights h JOIN papers p ON p.id=h.paper_id
    LEFT JOIN figure_clip_meta m ON m.highlight_id=h.id${englishCaptionJoin(en)}`;
  if (matches) {
    args.push(matches);
    sql += " JOIN json_each(?) hit ON h.rowid=hit.value";
  }
  sql += area;
  if (paperId) {
    sql += " AND h.paper_id=?";
    args.push(paperId);
  }
  sql += matches ? " ORDER BY hit.key" : " ORDER BY h.created_at DESC,h.id";
  for (const row of repo.client.prepare<string[], CountRow>(sql).iterate(...args)) {
    if (valid(row)) yield row;
  }
}

export function gallery(repo: Repository, input: z.infer<typeof galleryQuery>, output?: OutputContext): FigureGalleryResponseV1 {
  const en = output?.locale === "en-US";
  const start = performance.now();
  const { q: query, type: clipType, paperId, limit } = input;
  const nested = repo.client.inTransaction;
  return repo.client.transaction(() => {
    const { counts, rows } = gallerySelection(
      repo, nested, query, paperId, () => documents(repo, en), (matches) => countRows(repo, en, paperId, matches), en,
    );
    const ids = rows[clipType].slice(0, limit);
    const items: FigureClipItemV1[] = [];
    if (ids.length) {
      const page = repo.client.prepare<[string], Row>(
        select(en) + " JOIN json_each(?) hit ON h.rowid=hit.value" + area + " ORDER BY hit.key",
      );
      for (const row of page.iterate(JSON.stringify(ids))) items.push(clipItem(row));
    }
    return { items, counts: { ...counts }, total: counts[clipType], query, clipType, elapsedMs: Math.round(performance.now() - start) };
  }).deferred();
}

const tags = z.array(z.string().trim().min(1).max(48)).max(5)
  .transform((values) => [...new Set(values)]);
export const updateRequest = z.strictObject({
  captionEn: z.string().trim().max(512),
  captionZh: z.string().trim().max(512),
  clipType,
  tags,
}).partial().refine((input) =>
  Object.keys(input).length > 0 && (input.captionEn === undefined || input.captionZh === undefined));
export const generatedCaption = z.object({
  captionZh: z.string().trim().min(1).max(240).regex(/\p{Script=Han}/u),
  clipType,
  tags,
});
export const generatedEnglishCaption = generatedCaption.omit({ captionZh: true }).extend({
  captionEn: z.string().trim().min(1).max(240).regex(/^[^\p{Script=Han}]+$/u),
});
export type EnglishCaption = z.infer<typeof generatedEnglishCaption>;
export type Caption = z.infer<typeof generatedCaption>;
export type ClipSource = Row;

// These are saved projections of explicit generation actions, never a
// translation of a manual caption. Isolate them from canonical clip metadata.
export function saveEnglishCaption(
  repo: Repository, source: Row, data: EnglishCaption, status: "ready" | "manual" = "ready",
) {
  const updatedAt = new Date().toISOString();
  const { sourceAt, imagePath, paperTitle: title } = source;
  repo.client.prepare(`
    INSERT INTO v3_cache(key,value_json,expires_at) VALUES(?,?,'9999-12-31T23:59:59.999Z')
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,expires_at=excluded.expires_at
  `).run(enPrefix + source.id, JSON.stringify({ ...data, sourceAt, imagePath, title, updatedAt, status }));
  repo.client.exec("UPDATE read_model_revision SET gallery_version=gallery_version+1 WHERE id=1");
  return { ...clipItem(source), ...data, captionStatus: status, updatedAt };
}

export function saveCaption(
  repo: Repository, clip: FigureClipItemV1, patch: Partial<Caption>, status: "manual" | "ready",
) {
  const updatedAt = new Date().toISOString();
  repo.client.prepare(`
    INSERT INTO figure_clip_meta
      (highlight_id,clip_type,caption_zh,tags_json,caption_status,mime_type,updated_at)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(highlight_id) DO UPDATE SET
      clip_type=excluded.clip_type, caption_zh=excluded.caption_zh, tags_json=excluded.tags_json,
      caption_status=excluded.caption_status, updated_at=excluded.updated_at
  `).run(
    clip.id, patch.clipType ?? clip.clipType, patch.captionZh ?? clip.captionZh,
    JSON.stringify(patch.tags ?? clip.tags), status, clip.mimeType, updatedAt,
  );
  return { ...clip, ...patch, captionStatus: status, updatedAt };
}

export function updateClip(repo: Repository, id: string, input: z.infer<typeof updateRequest>) {
  return repo.client.transaction(() => {
    const { captionEn, ...original } = input;
    if (captionEn !== undefined) {
      const source = clipSource(repo, id, true);
      if (!source) return;
      const clip = clipItem(source);
      return { clip: saveEnglishCaption(repo, source, {
        captionEn, clipType: input.clipType ?? clip.clipType, tags: input.tags ?? clip.tags,
      }, "manual") };
    }
    const clip = figureClip(repo, id);
    if (clip) return { clip: saveCaption(repo, clip, original, "manual") };
  }).immediate();
}

export function captionCandidates(repo: Repository, limit: number, en = false) {
  const ids: string[] = [];
  let skippedManual = 0;
  const rows = repo.client.prepare<[], Row>(select(en) + area + `
    AND (m.caption_status='manual' OR ${en ? "en.key IS NULL OR json_extract(en.value_json,'$.status')='manual'" : "coalesce(m.caption_zh,'')=''"})
    ORDER BY h.created_at DESC,h.id`);
  for (const row of rows.iterate()) {
    if (!valid(row)) continue;
    if (row.captionStatus === "manual") skippedManual++;
    else ids.push(row.id);
    if (ids.length >= limit) break;
  }
  return { ids, skippedManual };
}
