import type { Locale } from "@/i18n/core/locale";
import { z } from "zod";
import { doiId, type Paper } from "./domain";
import { identifiers, normalizeDoi } from "./identifiers";

const source = z.enum([
  "Crossref",
  "Crossref · 出版方",
  "Crossref · Retraction Watch",
  "OpenAlex",
  "arXiv",
]);
const kind = z.enum([
  "retraction",
  "correction",
  "concern",
  "reinstatement",
  "update",
  "unflagged",
  "preprint",
  "published",
]);
export const evidenceItem = z
  .strictObject({
    subject: doiId.or(z.string().regex(/^arxiv:[a-z0-9./-]{1,128}$/)),
    source,
    kind,
    role: z.enum(["original", "notice", "version"]),
    target: doiId
      .refine((target) => normalizeDoi(target) === target)
      .nullable(),
    noticeId: z
      .string()
      .regex(/^W\d{1,16}$/)
      .optional(),
    date: z.iso.date().nullable(),
    record: z
      .string()
      .regex(/^\d{1,16}$/)
      .nullable(),
    seen: z.iso.datetime().nullable(),
  })
  .refine((item) => {
    if (item.source === "OpenAlex")
      return (
        item.role === "original" &&
        !item.target &&
        (item.kind === "retraction" ||
          (item.kind === "unflagged" && !item.noticeId))
      );
    if (!item.target || item.noticeId || item.kind === "unflagged")
      return false;
    if (item.role === "version")
      return item.kind === "preprint" || item.kind === "published";
    return (
      item.source !== "arXiv" &&
      item.kind !== "preprint" &&
      item.kind !== "published"
    );
  });
export type Evidence = z.infer<typeof evidenceItem>;
export const evidenceList = z.array(evidenceItem).max(64);
export const kindLabel = {
  retraction: "撤稿",
  correction: "更正",
  concern: "关注",
  reinstatement: "恢复",
  update: "其他更新",
  unflagged: "未标为撤稿",
  preprint: "预印本",
  published: "发表版",
};

export function subjectOf(paper: Pick<Paper, "doi" | "arxivId" | "uniqueKey">) {
  const { doi, arxivId } = identifiers(paper);
  return doi ?? (arxivId ? "arxiv:" + arxivId : undefined);
}

export function doiLink(doi: string) {
  return "https://doi.org/" + doi.split("/").map(encodeURIComponent).join("/");
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function array(value: unknown) {
  return Array.isArray(value) ? value.slice(0, 64) : [];
}
export function updateDate(value: unknown) {
  const parts = array(object(value)["date-parts"])[0];
  const iso = object(value)["date-time"];
  const candidate =
    typeof iso === "string" &&
    z.iso.datetime({ offset: true }).safeParse(iso).success
      ? iso.slice(0, 10)
      : Array.isArray(parts) &&
          parts.length === 3 &&
          parts.every(Number.isInteger)
        ? parts.map((n) => String(n).padStart(2, "0")).join("-")
        : undefined;
  return z.iso.date().safeParse(candidate).data ?? null;
}
const kinds = new Map<string, Evidence["kind"]>([
  ["retraction", "retraction"],
  ["correction", "correction"],
  ["erratum", "correction"],
  ["corrigendum", "correction"],
  ["expression-of-concern", "concern"],
  ["reinstatement", "reinstatement"],
  ["reinstated", "reinstatement"],
]);
export function crossrefEvidence(
  raw: unknown,
  subject: string,
  seen: string | null,
): Evidence[] {
  const work = object(raw);
  if (normalizeDoi(work.DOI as string) !== subject) return [];
  const result: Evidence[] = [];
  for (const field of ["updated-by", "update-to"]) {
    for (const value of array(work[field])) {
      const update = object(value);
      const target = normalizeDoi(update.DOI as string);
      if (!target || typeof update.type !== "string" || !update.type.trim())
        continue;
      const provider = update.source;
      const record = update["record-id"];
      result.push({
        subject,
        target,
        seen,
        date: updateDate(update.updated),
        record: /^(?:\d{1,16})$/.test(
          typeof record === "number"
            ? String(record)
            : typeof record === "string"
              ? record
              : "",
        )
          ? String(record)
          : null,
        role: field === "updated-by" ? "original" : "notice",
        kind:
          kinds.get(update.type.toLowerCase().replace(/[ _]/g, "-")) ??
          "update",
        source:
          provider === "retraction-watch"
            ? "Crossref · Retraction Watch"
            : provider === "publisher"
              ? "Crossref · 出版方"
              : "Crossref",
      });
    }
  }
  const relation = object(work.relation);
  for (const field of ["has-preprint", "is-preprint-of"]) {
    for (const value of array(relation[field])) {
      const link = object(value);
      const target = normalizeDoi(link.id as string);
      if (link["id-type"] !== "doi" || !target || target === subject) continue;
      result.push({
        subject,
        target,
        role: "version",
        source: "Crossref",
        date: null,
        seen,
        record: null,
        kind: field === "has-preprint" ? "preprint" : "published",
      });
    }
  }
  return combineEvidence(result);
}

export function openAlexEvidence(
  raw: unknown,
  subject: string,
  seen: string | null,
): Evidence[] {
  const work = object(raw);
  const doi = normalizeDoi((work.doi ?? object(work.ids).doi) as string);
  if (doi !== subject || typeof work.is_retracted !== "boolean") return [];
  const noticeId =
    work.is_retracted &&
    array(work.pull_notice_works)
      .map(object)
      .flatMap((link) => {
        if (link.link_type !== "retraction" || typeof link.id !== "string")
          return [];
        const id = /^https:\/\/openalex\.org\/(W\d{1,16})$/.exec(link.id)?.[1];
        return id ? [id] : [];
      })[0];
  return [
    {
      subject,
      source: "OpenAlex",
      ...(noticeId ? { noticeId } : {}),
      kind: work.is_retracted ? "retraction" : "unflagged",
      role: "original",
      target: null,
      date: null,
      record: null,
      seen,
    },
  ];
}

export function arxivRelation(arxivId: string, doi: string): Evidence {
  return {
    subject: "arxiv:" + arxivId,
    source: "arXiv",
    kind: "published",
    role: "version",
    target: doi,
    date: null,
    record: null,
    seen: new Date().toISOString(),
  };
}

// Preserve dated assertions (including contradictory ones). OpenAlex supplies a
// snapshot, not a history. Only a newer valid snapshot can replace its flag.
export function combineEvidence(
  ...lists: (Evidence[] | undefined)[]
): Evidence[] {
  const unique = new Map<string, Evidence>();
  for (const item of lists.flat()) {
    if (!item) continue;
    const { source, subject, role, kind, date, record, target } = item;
    const key = JSON.stringify(
      source === "OpenAlex"
        ? [source, subject]
        : [source, subject, role, kind, date, record, target],
    );
    const prior = unique.get(key);
    if (!prior || (item.seen ?? "") > (prior.seen ?? "")) unique.set(key, item);
  }
  return [...unique.values()]
    .sort(
      (a, b) =>
        (b.seen ?? "").localeCompare(a.seen ?? "") ||
        (b.date ?? "").localeCompare(a.date ?? "") ||
        a.kind.localeCompare(b.kind),
    )
    .slice(0, 64);
}

export type SourcePaper = Pick<
  Paper,
  "metadata" | "doi" | "arxivId" | "uniqueKey"
>;
export function localEvidence(paper: SourcePaper): Evidence[] {
  const m = paper.metadata;
  if (
    !m.publicationEvidence &&
    !m.crossref &&
    !m.openalex &&
    !m["updated-by"] &&
    !m["update-to"] &&
    !m.relation &&
    typeof m.is_retracted !== "boolean"
  )
    return [];
  const subject = subjectOf(paper);
  if (!subject) return [];
  const saved = array(m.publicationEvidence).flatMap((value) => {
    const item = evidenceItem.safeParse(value).data;
    return item?.subject === subject ? [item] : [];
  });
  // Historical imports may have retained a raw response. Never infer its age.
  const crossref = object(m.crossref);
  return combineEvidence(
    saved,
    crossrefEvidence(crossref.message ?? crossref, subject, null),
    openAlexEvidence(m.openalex, subject, null),
    crossrefEvidence({ DOI: subject, ...m }, subject, null),
    openAlexEvidence({ doi: subject, ...m }, subject, null),
  );
}

const englishKinds = {
  retraction: "Retraction", correction: "Correction", concern: "Expression of concern",
  reinstatement: "Reinstatement", update: "Other update", unflagged: "No retraction flag",
  preprint: "Preprint", published: "Published version",
} satisfies typeof kindLabel;

export function publicationStatus(paper: SourcePaper, now = Date.now(), locale: Locale = "zh-CN") {
  const en = locale === "en-US";
  const labels = en ? englishKinds : kindLabel;
  const evidence = localEvidence(paper);
  const history = evidence.filter(
    (e) => e.role === "original" && e.source !== "OpenAlex",
  );
  const snapshot = evidence.find(
    (e) => e.role === "original" && e.source === "OpenAlex",
  );
  const retracted = history.filter((e) => e.kind === "retraction");
  const restored = history.filter((e) => e.kind === "reinstatement");
  const dated = [...retracted, ...restored].sort((a, b) =>
    (b.date ?? "").localeCompare(a.date ?? ""),
  );
  const active = dated[0]?.kind;
  const conflict =
    history.some((a) =>
      history.some(
        (b) =>
          a.kind !== b.kind &&
          ((a.record && a.source === b.source && a.record === b.record) ||
            (a.target === b.target && a.date === b.date)),
      ),
    ) ||
    !!(
      retracted.length &&
      restored.length &&
      (dated.some((e) => !e.date) ||
        dated.some((e) => e.date === dated[0]?.date && e.kind !== active))
    ) ||
    (active === "retraction" && snapshot?.kind === "unflagged") ||
    (snapshot?.kind === "retraction" &&
      (active === "reinstatement" ||
        (!active && evidence.some((e) => e.role === "notice"))));
  const label = conflict
    ? en ? "Conflicting evidence, review required" : "证据冲突，待核实"
    : active
      ? labels[active]
      : snapshot?.kind === "retraction"
        ? en ? "Retraction flag" : "撤稿标记"
        : history.some((e) => e.kind === "concern")
          ? labels.concern
          : history.some((e) => e.kind === "correction")
            ? labels.correction
            : history.length
              ? labels.update
              : evidence.some((e) => e.role === "notice")
                ? en ? "Update notice" : "更新通知"
                : "";
  const stale = evidence.some(
    (e) =>
      e.role !== "version" &&
      (!e.seen ||
        Date.parse(e.seen) > now ||
        now - Date.parse(e.seen) > 30 * 86400000),
  );
  const text = label && (stale && !conflict ? label + (en ? " · Review required" : " · 需复核") : label);
  return { evidence, stale, text, conflict };
}
