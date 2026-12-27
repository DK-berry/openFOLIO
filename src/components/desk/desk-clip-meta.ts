import type { DeskEntry } from "@/shared/desk";

// A paper may have many clips and a separate paper card. Only this entry's
// session-bound URL identifies its image. Never cache it across library runs.
export function resolveDeskClipAttachment(item: DeskEntry) {
  const { paperId, clipId, imageUrl, page, captionZh } = item;
  if (!paperId || !clipId || !imageUrl || !page || item.changed) return null;
  return {
    paperId,
    clipId,
    imageUrl,
    page,
    captionZh: captionZh ?? "",
    paperShortTitle: item.title,
  };
}
