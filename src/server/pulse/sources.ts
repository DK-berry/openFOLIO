import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { count, date, httpUrl } from "@/shared/domain";
import { shanghaiDay, type Repository } from "../db";
import { pulseItems } from "../db/schema";
import { extractArxivId } from "../connectors/dedupe";
import { offsetDay } from "../pipeline/radar-sync";
import type { Observation } from "./evidence";

async function request(
  url: URL,
  signal: AbortSignal,
  accept = "application/json",
) {
  const response = await fetch(url.toString(), {
    signal,
    headers: { Accept: accept, "User-Agent": "Folio-Research-App" },
  });
  if (!response.ok) throw new Error(url.hostname + " HTTP " + response.status);
  return response;
}

const title = z.string().trim().min(1).max(4096);
const hfEntry = z.object({
  paper: z.object({
    id: z.string(),
    title: title.nullish(),
    summary: z.string().nullish(),
    publishedAt: date.nullish(),
    upvotes: count.nullish(),
    githubRepo: httpUrl.nullish().catch(null),
    authors: z.array(z.object({ name: title.nullish() })).nullish(),
  }),
  title: title.nullish(),
  summary: z.string().nullish(),
  publishedAt: date.nullish(),
});
export async function hfPapers(
  day: string,
  signal: AbortSignal,
): Promise<Observation[]> {
  const url = new URL("https://huggingface.co/api/daily_papers?limit=30");
  if (day !== shanghaiDay()) url.searchParams.set("date", day);
  const raw = z
    .array(z.unknown())
    .parse(await (await request(url, signal)).json());
  return raw.slice(0, 30).flatMap((value) => {
    const entry = hfEntry.safeParse(value).data;
    if (!entry) return [];
    const paper = entry.paper;
    const id = extractArxivId(paper.id);
    const name = paper.title ?? entry.title;
    if (!id || !name) return [];
    return [
      {
        source: "hf",
        externalId: id,
        canonicalKey: "arxiv:" + id,
        title: name,
        url: "https://huggingface.co/papers/" + id,
        publishedAt: paper.publishedAt ?? entry.publishedAt ?? null,
        evidence: {
          sourceLabel: "HF 每日热榜",
          metricLabel: paper.upvotes == null ? null : "HF ↑" + paper.upvotes,
          metricValue: paper.upvotes ?? null,
          authors: paper.authors?.flatMap((a) => a.name ?? []) ?? [],
          arxivId: id,
          pdfUrl: "https://arxiv.org/pdf/" + id + ".pdf",
          abstract: paper.summary ?? entry.summary ?? null,
          githubRepo: paper.githubRepo ?? null,
          listedAt: entry.publishedAt ?? null,
        },
      },
    ];
  });
}

const AI_RESEARCH_TOPICS = [
  "llm",
  "ai-agents",
  "machine-learning",
  "nlp",
  "deep-learning",
] as const;

const EXCLUDED_REPO_NAMES = new Set([
  "freecodecamp",
  "free-programming-books",
  "build-your-own-x",
  "developer-roadmap",
  "public-apis",
  "coding-interview-university",
  "tech-interview-handbook",
  "system-design-primer",
  "the-art-of-command-line",
  "cs-notes",
  "javascript-algorithms",
  "project-based-learning",
]);

export function isExcludedTutorialRepo(project: {
  full_name: string;
  description?: string | null;
}) {
  const fullName = project.full_name.trim().toLowerCase();
  const repoName = fullName.split("/")[1] ?? fullName;
  if (EXCLUDED_REPO_NAMES.has(repoName) || EXCLUDED_REPO_NAMES.has(fullName)) {
    return true;
  }
  if (
    /^(?:awesome(?:-|$)|.*-awesome$|30-seconds-of-|100-days-of-|.*-roadmap$|.*-cheatsheet$)/i.test(
      repoName,
    )
  ) {
    return true;
  }
  if (
    project.description &&
    /^\s*a curated list of\b/i.test(project.description)
  ) {
    return true;
  }
  return false;
}

const github = z.object({
  id: z.int().positive(),
  full_name: title,
  html_url: httpUrl,
  language: z.string().nullish(),
  stargazers_count: count,
  pushed_at: date,
  description: z.string().nullish(),
});
export async function repositories(
  repo: Repository,
  day: string,
  signal: AbortSignal,
) {
  const topicGroup = `(${AI_RESEARCH_TOPICS.map((t) => `topic:${t}`).join(" OR ")})`;
  const createdSince = offsetDay(day, -180);
  const pushedSince = offsetDay(day, -7);
  const buildSearchUrl = (q: string) => {
    const endpoint = new URL("https://api.github.com/search/repositories");
    endpoint.search = new URLSearchParams({
      q,
      sort: "stars",
      order: "desc",
      per_page: "30",
    }).toString();
    return endpoint;
  };
  const search = async (endpoint: URL) => {
    const response = await request(
      endpoint,
      signal,
      "application/vnd.github+json",
    );
    const result = z
      .object({
        items: z.array(z.unknown()),
        incomplete_results: z.boolean().optional(),
      })
      .parse(await response.json());
    return {
      items: result.items
        .flatMap((value) => github.safeParse(value).data ?? [])
        .filter((project) => !isExcludedTutorialRepo(project)),
      partial: !!result.incomplete_results,
    };
  };
  const safeSearch = (endpoint: URL) =>
    search(endpoint).catch((error) => {
      if (error instanceof Error && error.message.endsWith("422"))
        return { items: [], partial: false };
      throw error;
    });

  let raw = await safeSearch(
    buildSearchUrl(
      `${topicGroup} created:>=${createdSince} stars:>=150 archived:false fork:false`,
    ),
  );
  // Secondary fallback: active mid-to-high-star AI repos pushed in the last week.
  if (!raw.items.length) {
    raw = await safeSearch(
      buildSearchUrl(
        `${topicGroup} pushed:>=${pushedSince} stars:200..60000 archived:false fork:false`,
      ),
    );
  }
  // GitHub's legacy search may interpret parenthesized qualifiers literally.
  if (!raw.items.length) {
    const responses = await Promise.allSettled(
      AI_RESEARCH_TOPICS.map((topic) =>
        search(
          buildSearchUrl(
            `topic:${topic} created:>=${createdSince} stars:>=150 archived:false fork:false`,
          ),
        ),
      ),
    );
    const projects = responses.flatMap((r) =>
      r.status === "fulfilled" ? r.value.items : [],
    );
    raw = {
      items: [...new Map(projects.map((p) => [p.id, p])).values()].sort(
        (a, b) => b.stargazers_count - a.stargazers_count,
      ),
      partial: responses.some(
        (r) => r.status === "rejected" || r.value.partial,
      ),
    };
  }
  const previous = repo.db
    .select()
    .from(pulseItems)
    .where(
      and(
        eq(pulseItems.day, offsetDay(day, -1)),
        eq(pulseItems.source, "github"),
      ),
    )
    .all();
  const items: Observation[] = [];
  for (const project of raw.items.slice(0, 20)) {
    if (shanghaiDay(Date.parse(project.pushed_at)) > day) continue;
    const id = String(project.id);
    const prior = previous.find((i) => i.externalId === id);
    const stars = project.stargazers_count;
    const base = prior?.evidence.metricValue;
    const starsDelta = typeof base === "number" ? stars - base : null;
    items.push({
      source: "github",
      externalId: id,
      canonicalKey: "github:" + id,
      title: project.full_name,
      url: project.html_url,
      publishedAt: project.pushed_at,
      evidence: {
        sourceLabel: "近期活跃研究仓库",
        metricLabel: "GitHub ★" + stars.toLocaleString("en-US"),
        metricValue: stars,
        starsDelta,
        previousObservedAt: prior?.observedAt ?? null,
        repoLanguage: project.language ?? null,
        abstract: project.description ?? null,
      },
    });
  }
  return { items, partial: raw.partial };
}

// The connector reduces published/updated to a single calendar date. Pulse
// needs the original publication instant for a rolling 48-hour window.
function atomText(xml: string, tag: string) {
  const raw = new RegExp(
    "<(?:[\\w-]+:)?" +
      tag +
      "(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?" +
      tag +
      ">",
    "i",
  ).exec(xml)?.[1];
  const entities: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
  };
  return raw
    ?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, code: string) => {
      if (code[0] !== "#") return entities[code.toLowerCase()];
      const n =
        code[1] === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/\s+/g, " ")
    .trim();
}
export async function arxiv(day: string, signal: AbortSignal) {
  const url = new URL("https://export.arxiv.org/api/query");
  url.search = new URLSearchParams({
    search_query: "(cat:cs.AI OR cat:cs.CL OR cat:cs.CY OR cat:cs.LG)",
    sortBy: "submittedDate",
    sortOrder: "descending",
    max_results: "25",
  }).toString();
  const xml = await (await request(url, signal, "application/atom+xml")).text();
  if (
    xml.length > 4000000 ||
    /<!DOCTYPE|<!ENTITY/i.test(xml) ||
    !/<(?:\w+:)?feed\b/.test(xml) ||
    !/<\/(?:\w+:)?feed>/.test(xml)
  )
    throw new Error("arXiv 响应无效");
  const until = Math.min(Date.now(), Date.parse(day + "T23:59:59.999+08:00"));
  const items: Observation[] = [];
  for (const [, entry] of xml.matchAll(
    /<(?:\w+:)?entry\b[^>]*>([\s\S]*?)<\/(?:\w+:)?entry>/gi,
  )) {
    const id = extractArxivId(atomText(entry, "id"));
    const name = title.safeParse(atomText(entry, "title")).data;
    const publishedAt = date.safeParse(atomText(entry, "published")).data;
    if (!id || !name || !publishedAt) continue;
    const age = until - Date.parse(publishedAt);
    if (age < 0 || age > 48 * 3600000) continue;
    const authors = Array.from(
      entry.matchAll(/<(?:\w+:)?author\b[^>]*>([\s\S]*?)<\/(?:\w+:)?author>/gi),
    ).flatMap(([, a]) => atomText(a, "name") || []);
    items.push({
      source: "arxiv",
      externalId: id,
      canonicalKey: "arxiv:" + id,
      title: name,
      url: "https://arxiv.org/abs/" + id,
      publishedAt,
      evidence: {
        sourceLabel: "arXiv 最新前沿",
        metricLabel: null,
        metricValue: null,
        authors,
        arxivId: id,
        pdfUrl: "https://arxiv.org/pdf/" + id + ".pdf",
        abstract: atomText(entry, "summary") ?? null,
      },
    });
    if (items.length === 25) break;
  }
  return items;
}
