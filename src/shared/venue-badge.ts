import type { Paper } from "./domain";

export function storedVenueLabel(metadata: Paper["metadata"]): string | null {
  for (const key of [
    "venueAbbr",
    "venueName",
    "venueFullName",
    "rawVenue",
    "venue",
    "journal",
    "publicationVenue",
  ] as const) {
    const val = metadata[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strips a redundant leading venue abbreviation prefix from a tier/rank badge
 * when rendered beside the venue abbreviation itself:
 *   formatVenueTierLabel("ICML 领域顶会", "ICML") -> "领域顶会"
 *   formatVenueTierLabel("CLIM 领域顶会", "CLIM") -> "领域顶会"
 *   formatVenueTierLabel("JDS 领域顶刊", "JDS · 2026") -> "领域顶刊"
 *   formatVenueTierLabel("CCF-A", "AAAI") -> "CCF-A"
 */
export function formatVenueTierLabel(
  tier?: string | null,
  venueAbbr?: string | null,
): string | null {
  const raw = tier?.trim() ?? "";
  if (!raw) return null;

  const baseAbbr =
    venueAbbr
      ?.trim()
      .replace(/(?:\s*[·•]\s*|\s+)(?:19|20)\d{2}$/, "")
      .trim() ?? "";
  if (!baseAbbr) return raw;

  if (raw.toLowerCase() === baseAbbr.toLowerCase()) {
    return null;
  }

  const prefixRe = new RegExp(
    `^${escapeRegExp(baseAbbr)}(?:\\s+|[-—·:/：]+)`,
    "i",
  );
  const stripped = raw.replace(prefixRe, "").trim();
  return stripped || raw;
}
