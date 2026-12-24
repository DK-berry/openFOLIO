export const stewardPages = {
  triage: "待审阅",
  backfill: "历史补档",
  library: "我的文献",
  pulse: "学术热点",
  scholars: "学术洞察",
  venues: "会议与期刊",
  directions: "研究兴趣",
  settings: "偏好与设置",
} as const;

export type StewardPage = keyof typeof stewardPages;
export const stewardPageIds = Object.keys(stewardPages) as StewardPage[];
export const stewardSettingsAnchors = ["profile", "models", "publishers", "backup"] as const;
export type StewardSettingsAnchor = (typeof stewardSettingsAnchors)[number];

const aliases: Record<string, StewardPage> = {
  论文雷达: "triage",
  雷达: "triage",
  学者图谱: "scholars",
  文献库: "library",
  研究方向: "directions",
  设置: "settings",
  ...Object.fromEntries(stewardPageIds.map((page) => [stewardPages[page], page])),
};

export function resolveStewardPage(name: string) {
  return Object.hasOwn(aliases, name) ? aliases[name] : undefined;
}

export function stewardNavigation(
  page: StewardPage,
  query: Record<string, string> = {},
  anchor?: StewardSettingsAnchor,
) {
  const path = "/" + page;
  if (page === "settings") {
    const section = anchor ?? stewardSettingsAnchors.find((value) => value === query.tab);
    return { path: section ? path + "#" + section : path, query: {} };
  }
  if (page !== "backfill") return { path, query: {} };
  return {
    path,
    query: {
      ...(/^(?:\d{4}|classic)$/.test(query.year ?? "") && { year: query.year }),
      ...(query.venue?.trim() && { venue: query.venue.trim() }),
      ...(query.direction?.trim() && { direction: query.direction.trim() }),
    },
  };
}

export function stewardHref(
  page: StewardPage,
  query?: Record<string, string>,
  anchor?: StewardSettingsAnchor,
) {
  const target = stewardNavigation(page, query, anchor);
  const params = new URLSearchParams(target.query).toString();
  return target.path + (params ? "?" + params : "");
}

export function stewardRefreshPayload(resources: Iterable<string>) {
  const scopes = Array.from(new Set(resources));
  return { resources: scopes, scopes };
}
