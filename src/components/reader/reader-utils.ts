import type { Paper } from "@/shared";

export const READER_READ_STATUS_OPTIONS: Array<[Paper["readStatus"], string]> =
  [
    ["unread", "未读"],
    ["reading", "精读中"],
    ["read", "已读"],
    ["archived", "归档"],
  ];

export type ReaderBackTarget = {
  href: string;
  label: string;
  title: string;
};

const ALLOWED_RETURN_ROUTES: Array<{
  prefix: string;
  label: string;
  title: string;
}> = [
  { prefix: "/triage", label: "待审阅", title: "返回待审阅" },
  { prefix: "/backfill", label: "历史补档", title: "返回历史补档" },
  { prefix: "/library", label: "我的文献", title: "返回我的文献" },
  { prefix: "/pulse", label: "学术热点", title: "返回学术热点" },
  { prefix: "/scholars", label: "学术洞察", title: "返回学术洞察" },
];

const DEFAULT_BACK_TARGET: ReaderBackTarget = {
  href: "/library",
  label: "我的文献",
  title: "返回我的文献",
};

function validateInternalReturnPath(raw: string | null | undefined): ReaderBackTarget | null {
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
  const route = ALLOWED_RETURN_ROUTES.find(
    (entry) =>
      parsed.pathname === entry.prefix ||
      parsed.pathname.startsWith(`${entry.prefix}/`),
  );
  if (!route) return null;
  return {
    href: `${parsed.pathname}${parsed.search}`,
    label: route.label,
    title: route.title,
  };
}

export function resolveReaderBackTarget(
  fromParam?: string | null,
  referrer?: string | null,
  currentOrigin?: string | null,
): ReaderBackTarget {
  const fromValidated = validateInternalReturnPath(fromParam);
  if (fromValidated) return fromValidated;

  if (referrer && currentOrigin) {
    try {
      const refUrl = new URL(referrer);
      if (refUrl.origin === currentOrigin) {
        const refValidated = validateInternalReturnPath(
          `${refUrl.pathname}${refUrl.search}`,
        );
        if (refValidated) return refValidated;
      }
    } catch {
      // Ignore invalid referrer strings.
    }
  }

  return DEFAULT_BACK_TARGET;
}
