function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strips a redundant leading venue abbreviation prefix from a tier/rank badge
 * when rendered beside the venue abbreviation itself:
 *   formatVenueTierLabel("LAK 领域顶会", "LAK") -> "领域顶会"
 *   formatVenueTierLabel("AIED 领域顶会", "AIED") -> "领域顶会"
 *   formatVenueTierLabel("JLA 领域顶刊", "JLA · 2026") -> "领域顶刊"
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
