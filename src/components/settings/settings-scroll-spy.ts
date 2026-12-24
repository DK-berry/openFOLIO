export type SettingsSectionId =
  | "appearance"
  | "profile"
  | "models"
  | "publishers"
  | "backup";

export const SETTINGS_SECTION_ORDER: readonly SettingsSectionId[] = [
  "appearance",
  "profile",
  "models",
  "publishers",
  "backup",
] as const;

export type SectionRectSnapshot = {
  id: SettingsSectionId;
  /** Offset of section top relative to the scroll container viewport top. */
  relativeTop: number;
  /** Offset of section bottom relative to the scroll container viewport top. */
  relativeBottom: number;
};

/**
 * Determine which settings anchor should be highlighted during manual scroll.
 * - At the very top of the scroll container -> first section ("appearance").
 * - At the very bottom of the scroll container -> last section ("backup").
 * - Otherwise -> the last section whose top has crossed the anchor threshold
 *   (or the highest intersecting section below it).
 */
export function resolveScrollSpySection(input: {
  sections: SectionRectSnapshot[];
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  anchorOffset: number;
  intersectingIds?: ReadonlySet<SettingsSectionId>;
}): SettingsSectionId {
  const {
    sections,
    scrollTop,
    scrollHeight,
    clientHeight,
    anchorOffset,
    intersectingIds,
  } = input;
  if (sections.length === 0) return "appearance";
  if (scrollTop <= 8) return sections[0]!.id;
  if (scrollHeight > clientHeight && scrollTop + clientHeight >= scrollHeight - 8) {
    return sections[sections.length - 1]!.id;
  }

  const threshold = anchorOffset + 12;
  let active = sections[0]!.id;
  for (const section of sections) {
    if (section.relativeTop <= threshold) {
      active = section.id;
    } else {
      break;
    }
  }

  if (intersectingIds && intersectingIds.size > 0) {
    if (intersectingIds.has(active)) return active;
    for (const section of sections) {
      if (intersectingIds.has(section.id)) return section.id;
    }
  }
  return active;
}
