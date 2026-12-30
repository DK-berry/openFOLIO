import type { Locale } from "@/i18n/core/locale";
import type { Paper } from "@/shared";

export const READER_READ_STATUS_OPTIONS: Array<[Paper["readStatus"], string]> =
  [
    ["unread", "未读"],
    ["reading", "精读中"],
    ["read", "已读"],
    ["archived", "归档"],
  ];

export const READER_READ_STATUS_KEYS: ReadonlyArray<
  readonly [
    Paper["readStatus"],
    "statusUnread" | "statusReading" | "statusRead" | "statusArchived",
  ]
> = [
  ["unread", "statusUnread"],
  ["reading", "statusReading"],
  ["read", "statusRead"],
  ["archived", "statusArchived"],
];

export type ReaderBackTarget = {
  href: string;
  label: string;
  title: string;
};

const ALLOWED_RETURN_ROUTES: Array<{
  prefix: string;
  label: Record<Locale, string>;
  title: Record<Locale, string>;
}> = [
  {
    prefix: "/triage",
    label: { "zh-CN": "待审阅", "en-US": "Inbox" },
    title: { "zh-CN": "返回待审阅", "en-US": "Back to Inbox" },
  },
  {
    prefix: "/backfill",
    label: { "zh-CN": "历史补档", "en-US": "Backfill" },
    title: { "zh-CN": "返回历史补档", "en-US": "Back to Backfill" },
  },
  {
    prefix: "/library",
    label: { "zh-CN": "我的文献", "en-US": "My Library" },
    title: { "zh-CN": "返回我的文献", "en-US": "Back to My Library" },
  },
  {
    prefix: "/pulse",
    label: { "zh-CN": "学术热点", "en-US": "Pulse" },
    title: { "zh-CN": "返回学术热点", "en-US": "Back to Pulse" },
  },
  {
    prefix: "/scholars",
    label: { "zh-CN": "学术洞察", "en-US": "Insights" },
    title: { "zh-CN": "返回学术洞察", "en-US": "Back to Insights" },
  },
];

function validateInternalReturnPath(
  raw: string | null | undefined,
  locale: Locale,
): ReaderBackTarget | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (/[\r\n\\]/.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, "http://folio.local");
  } catch {
    return null;
  }
  if (parsed.origin !== "http://folio.local") return null;
  // Today shares the Pulse prefix but has its own reading destination.
  if (parsed.pathname === "/pulse/today" || parsed.pathname === "/pulse/today/") {
    return {
      href: `${parsed.pathname}${parsed.search}`,
      label: locale === "en-US" ? "Today" : "今日",
      title: locale === "en-US" ? "Back to Today" : "返回今日",
    };
  }
  const route = ALLOWED_RETURN_ROUTES.find(
    (entry) =>
      parsed.pathname === entry.prefix ||
      parsed.pathname.startsWith(`${entry.prefix}/`),
  );
  if (!route) return null;
  return {
    href: `${parsed.pathname}${parsed.search}`,
    label: route.label[locale],
    title: route.title[locale],
  };
}

export function resolveReaderBackTarget(
  fromParam?: string | null,
  referrer?: string | null,
  currentOrigin?: string | null,
  locale: Locale = "zh-CN",
): ReaderBackTarget {
  const fromValidated = validateInternalReturnPath(fromParam, locale);
  if (fromValidated) return fromValidated;

  if (referrer && currentOrigin) {
    try {
      const refUrl = new URL(referrer);
      if (refUrl.origin === currentOrigin) {
        const refValidated = validateInternalReturnPath(
          `${refUrl.pathname}${refUrl.search}`,
          locale,
        );
        if (refValidated) return refValidated;
      }
    } catch {
      // Ignore invalid referrer strings.
    }
  }

  return {
    href: "/library",
    label: locale === "en-US" ? "My Library" : "我的文献",
    title: locale === "en-US" ? "Back to My Library" : "返回我的文献",
  };
}
