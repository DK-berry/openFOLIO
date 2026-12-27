import type { Repository } from "@/server/db";

export const enPrefix = "figure:en-US:v1:";
export function englishCaptionJoin(en: boolean) {
  return en ? `
    LEFT JOIN v3_cache en ON en.key='${enPrefix}'||h.id
      AND json_extract(en.value_json,'$.imagePath')=h.image_path
      AND (json_extract(en.value_json,'$.status')='manual' OR (
        coalesce(m.caption_status,'pending')<>'manual'
        AND json_extract(en.value_json,'$.sourceAt')=h.updated_at
        AND json_extract(en.value_json,'$.title')=p.title))` : "";
}

// Called inside the same transaction that removes the original material.
// Deleting a paper cascades through highlights but cannot cascade through v3_cache.
export function removeEnglishCaptions(repo: Repository, paperId: string, clipId?: string) {
  if (clipId !== undefined) {
    repo.client.prepare("DELETE FROM v3_cache WHERE key=?").run(enPrefix + clipId);
    return;
  }
  repo.client.prepare(`
    DELETE FROM v3_cache WHERE key IN (
      SELECT ?||id FROM highlights WHERE paper_id=? AND kind='area'
    )`).run(enPrefix, paperId);
}
