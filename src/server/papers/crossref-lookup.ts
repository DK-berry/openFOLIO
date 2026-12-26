import { z } from "zod";
import {
  cleanAcademicTitle,
  cleanAcademicAbstract,
} from "@/shared/abstract-structure";
import { normalizeDoi } from "@/shared/identifiers";
import { crossrefEvidence, updateDate } from "@/shared/publication-status";
import { httpUrl, label } from "@/shared/domain";
import { readBounded } from "../outbound";

const message = z.object({
  DOI: z.string(),
  title: z.array(z.string()).catch([]),
  author: z
    .array(
      z.object({
        family: z.string().optional(),
        given: z.string().optional(),
        name: z.string().optional(),
      }),
    )
    .catch([]),
  published: z.unknown().optional(),
  abstract: z.string().optional().catch(undefined),
  link: z
    .array(z.object({ URL: httpUrl, "content-type": z.string() }))
    .catch([]),
  "is-referenced-by-count": z.int().nonnegative().nullable().catch(null),
});

// Exactly one identifier to a fixed host. Do not follow redirects, append a
// profile/contact address, forward request headers or persist raw responses.
export async function lookupDoiMetadata(doi: string, signal?: AbortSignal) {
  try {
    const deadline = AbortSignal.timeout(8000);
    const timeout = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const res = await fetch(
      "https://api.crossref.org/works/" + encodeURIComponent(doi),
      {
        headers: { Accept: "application/json", "User-Agent": "Folio/1.0" },
        signal: timeout,
        cache: "no-store",
        redirect: "error",
        credentials: "omit",
      },
    );
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const raw = JSON.parse(
      (await readBounded(res.body, 4000000, timeout)).toString("utf8"),
    ).message;
    const msg = message.parse(raw);
    if (normalizeDoi(msg.DOI) !== doi) return null;
    const names = msg.author.map(
      (a) =>
        [a.given, a.family].filter(Boolean).join(" ").trim() ||
        a.name?.trim() ||
        "",
    );
    const authors = z.array(label).max(300).safeParse(names).data ?? [];
    const title = label
      .max(4096)
      .safeParse(cleanAcademicTitle(msg.title[0] ?? "")).data;
    const pdf = msg.link.find(
      (l) => l["content-type"].toLowerCase() === "application/pdf",
    );
    return {
      doi,
      title,
      authors,
      abstract: msg.abstract
        ? cleanAcademicAbstract(msg.abstract).slice(0, 80000) || null
        : null,
      publishedAt: updateDate(msg.published),
      citationCount: msg["is-referenced-by-count"],
      oaPdfUrl: pdf?.URL ?? null,
      evidence: crossrefEvidence(raw, doi, new Date().toISOString()),
    };
  } catch {
    return null;
  }
}
