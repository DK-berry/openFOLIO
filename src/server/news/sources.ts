import { cleanAbstractMarkup, decodeHtmlEntities } from "@/shared/html-entities";
import {distinctNewsEvents} from "./events";
export {extractEventFingerprint} from "./events";
import { createHash } from "node:crypto";
import { normalizeTitle } from "../connectors/dedupe";
import type { NewsKind } from "@/shared/v6";
import { hasNewsDetail, isRelevantNews, shortenNewsText } from "./quality";
import { createNewsFeedFetcher, FeedHttpError } from "./fetch";
import type { ResearchContext } from "../ai/research-context";

function googleNewsRss(query: string, locale: "zh-CN" | "en-US") {
  const params =
    locale === "zh-CN"
      ? "&hl=zh-CN&gl=CN&ceid=CN:zh-Hans"
      : "&hl=en-US&gl=US&ceid=US:en";
  return (
    "https://news.google.com/rss/search?q=" +
    encodeURIComponent(query) +
    params
  );
}

const REDDIT_FEED_USER_AGENT =
  "Mozilla/5.0 (compatible; FolioFeedReader/1.0)";
function redditFallback(subreddit: string) {
  return googleNewsRss(`site:reddit.com/r/${subreddit}/comments AI when:3d`, "en-US");
}
export const REDDIT_FALLBACK_URL = redditFallback("MachineLearning");

export const NEWS_SOURCES = [
  {
    key: "qbitai",
    name: "量子位",
    kind: "xml",
    newsKind: "industry",
    url: "https://www.qbitai.com/feed",
  },
  {
    key: "techcrunch",
    name: "TechCrunch AI",
    kind: "xml",
    newsKind: "industry",
    url: "https://techcrunch.com/category/artificial-intelligence/feed/",
  },
  {
    key: "mit-tr",
    name: "MIT Technology Review AI",
    kind: "xml",
    newsKind: "industry",
    url: "https://www.technologyreview.com/topic/artificial-intelligence/feed",
  },
  {
    key: "nature",
    name: "Nature",
    kind: "xml",
    newsKind: "official",
    url: "https://www.nature.com/nature.rss",
  },
  {
    key: "google-news",
    name: "Google News Research",
    kind: "xml",
    newsKind: "industry",
    url: googleNewsRss(
      "genomics OR astronomy OR quantum OR climate OR economics when:3d",
      "en-US",
    ),
  },
  {
    key: "hacker-news",
    name: "Hacker News",
    kind: "hn",
    newsKind: "community",
    url: "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30",
  },
  {
    key: "ithome",
    name: "IT之家 AI",
    kind: "xml",
    newsKind: "industry",
    url: "https://www.ithome.com/rss/",
  },
  {
    key: "infoq",
    name: "InfoQ 中文",
    kind: "xml",
    newsKind: "industry",
    url: "https://www.infoq.cn/feed",
  },
  {
    key: "google-news-zh",
    name: "Google News 中文科研",
    kind: "xml",
    newsKind: "industry",
    url: googleNewsRss(
      "新研究 气候 OR 材料 OR 生命科学 OR 经济学 OR 物理学 OR 医学",
      "zh-CN",
    ),
  },
  {
    key: "ars",
    name: "Ars Technica AI",
    kind: "xml",
    newsKind: "industry",
    url: "https://feeds.arstechnica.com/arstechnica/technology-lab",
  },
  {
    key: "openai",
    name: "OpenAI News",
    kind: "xml",
    newsKind: "official",
    url: "https://openai.com/news/rss.xml",
  },
  {
    key: "huggingface",
    name: "HuggingFace Blog",
    kind: "xml",
    newsKind: "official",
    url: "https://huggingface.co/blog/feed.xml",
  },
  {
    key: "google-ai",
    name: "Google AI Blog",
    kind: "xml",
    newsKind: "official",
    url: "https://blog.google/innovation-and-ai/technology/ai/rss/",
  },
  {
    key: "carbon-brief",
    name: "Carbon Brief",
    kind: "xml",
    newsKind: "official",
    url: "https://www.carbonbrief.org/feed/",
  },
  {
    key: "ecb-research",
    name: "ECB Working Papers",
    kind: "xml",
    newsKind: "official",
    url: "https://www.ecb.europa.eu/rss/wppub.html",
  },
  {
    key: "science-daily",
    name: "ScienceDaily",
    kind: "xml",
    newsKind: "official",
    url: "https://www.sciencedaily.com/rss/top/science.xml",
  },
  {
    key: "science-news",
    name: "Science News",
    kind: "xml",
    newsKind: "official",
    url: "https://www.sciencenews.org/feed",
  },
  {
    key: "hf-papers",
    name: "Hugging Face Daily Papers",
    kind: "papers",
    newsKind: "community",
    url: "https://huggingface.co/api/daily_papers?limit=25",
  },
  {
    key: "reddit-ml",
    name: "Reddit r/MachineLearning 热议",
    kind: "reddit",
    newsKind: "community",
    url: "https://www.reddit.com/r/MachineLearning/hot/.rss",
    fallbackUrl: REDDIT_FALLBACK_URL,
    timeoutMs: 7000,
  },
  {
    key: "hn-discussions",
    name: "Hacker News 热门讨论",
    kind: "hn",
    newsKind: "community",
    url: "https://hn.algolia.com/api/v1/search?query=AI%20OR%20LLM%20OR%20research&tags=story&numericFilters=num_comments%3E%3D15&hitsPerPage=20",
    timeoutMs: 7000,
  },
  {
    key: "cn-social",
    name: "中文科研热议",
    kind: "xml",
    newsKind: "community",
    url: googleNewsRss("科研 论文 OR 成果 OR 实验 OR 预印本 OR 研究进展", "zh-CN"),
    timeoutMs: 7000,
  },
  {
    key: "x-buzz",
    name: "X 海外 AI 圈动态",
    kind: "xml",
    newsKind: "community",
    url: googleNewsRss(
      '("research paper" OR preprint OR "clinical trial" OR "open dataset") (replication OR benchmark OR evidence)',
      "en-US",
    ),
    timeoutMs: 7000,
  },
  {
    key: "conference-radar",
    name: "NeurIPS 官方会讯",
    kind: "xml",
    newsKind: "conference",
    url: "https://blog.neurips.cc/feed/",
    fallbackUrl: googleNewsRss(
      'NeurIPS ("Best Paper" OR "Outstanding Paper" OR "Test of Time" OR keynote) when:3d',
      "en-US",
    ),
  },
  {
    key: "icml",
    name: "ICML 官方会讯",
    kind: "xml",
    newsKind: "conference",
    url: "https://blog.icml.cc/feed/",
  },
  {
    key: "iclr",
    name: "ICLR 官方会讯",
    kind: "xml",
    newsKind: "conference",
    url: "https://blog.iclr.cc/feed/",
  },
] as const;

const domestic = new Set<string>(
  NEWS_SOURCES.filter((s) =>
    [
      "qbitai",
      "ithome",
      "infoq",
      "google-news-zh",
      "cn-social",
    ].includes(s.key),
  ).map((s) => s.name),
);
const COMMUNITY_SOCIAL_AI =
  /\b(?:AI|AIGC|AGI|LLMs?|GPT|ChatGPT|OpenAI|Anthropic|Claude|Gemini|DeepSeek|Qwen|Llama|Mistral|NVIDIA|GPU|agent|agents|model|models|benchmark|open[- ]source|research|preprint|evidence|replication|Twitter|X post)\b|人工智能|大模型|智能体|机器学习|深度学习|开源|算力|英伟达|芯片|模型|科研|实测|公众号|知乎|小红书|新智元|机器之心|量子位|极客公园/i;
const filters: Partial<Record<NewsSource["key"], RegExp>> = {
  ithome:
    /\b(?:AI|OpenAI|DeepSeek|NVIDIA)\b|人工智能|大模型|芯片|英伟达|科研|智能体|机器人/i,
  infoq:
    /\b(?:AI|LLMs?|Agents?|OpenAI|DeepSeek)\b|人工智能|大模型|智能体|算力|架构/i,
  ars: /\b(?:AI|artificial intelligence|LLMs?|OpenAI|Anthropic|NVIDIA|GPUs?|chips?|semiconductors?|compute|computing|research(?:ers?)?)\b/i,
  "cn-social": COMMUNITY_SOCIAL_AI,
  "x-buzz": COMMUNITY_SOCIAL_AI,
};

export function isCommunityOrConference(item: { newsKind?: string }) {
  return item.newsKind === "community" || item.newsKind === "conference";
}

export function diversePicks<T extends { sourceName: string; newsKind?: string }>(
  ranked: readonly T[],
  limit: number,
  pinned: readonly T[] = [],
) {
  const picks = new Set<T>();
  const counts = new Map<string, number>();
  const regionCounts = [0, 0];
  let communityCount = 0;
  function add(item: T) {
    const n = counts.get(item.sourceName) ?? 0;
    if (picks.size >= limit || n >= 3 || picks.has(item)) return;
    picks.add(item);
    counts.set(item.sourceName, n + 1);
    regionCounts[Number(domestic.has(item.sourceName))]++;
    if (isCommunityOrConference(item)) communityCount++;
  }
  pinned.forEach(add);
  const research = new Set([
    "Nature",
    "Science News",
    "ECB Working Papers",
    "Carbon Brief",
    "ScienceDaily",
  ]);
  const isScholarlySource = (name: string) =>
    research.has(name) || /^(?:OpenAlex|Crossref)\s*·|学科动态/.test(name);
  const seen = new Set<string>();
  for (const item of ranked) {
    if (seen.size >= Math.ceil(limit / 3)) break;
    if (isScholarlySource(item.sourceName) && !seen.has(item.sourceName)) {
      add(item);
      seen.add(item.sourceName);
    }
  }
  for (const kind of ["conference", "official"]) {
    const first = ranked.find((item) => item.newsKind === kind);
    if (first) add(first);
  }
  const minimumPerRegion = Math.min(2, Math.floor(limit / 2));
  for (const item of ranked) {
    if (regionCounts[Number(domestic.has(item.sourceName))] < minimumPerRegion)
      add(item);
  }
  // Keep the daily briefing community-forward instead of an all-corporate feed.
  const communityTarget = Math.min(6, Math.floor(limit * 0.6));
  for (const item of ranked) {
    if (communityCount >= communityTarget) break;
    if (isCommunityOrConference(item)) add(item);
  }
  ranked.forEach(add);
  return ranked.filter((item) => picks.has(item));
}

export type NewsSource = (typeof NEWS_SOURCES)[number];
export type DynamicNewsSource = {
  readonly key: string;
  readonly name: string;
  readonly kind: "xml" | "hn" | "reddit" | "papers" | "openalex" | "crossref";
  readonly newsKind: NewsKind;
  readonly url: string;
  readonly fallbackUrl?: string;
  readonly timeoutMs?: number;
  readonly dynamicDiscipline?: boolean;
};

const AI_DIRECTION_PATTERN =
  /\b(?:ai|artificial intelligence|llm|llms|gpt|machine learning|deep learning|neural networks?|transformers?|nlp|computer vision|reinforcement learning|generative ai|diffusion models?|foundation models?|multimodal|agents?)\b|人工智能|大模型|机器学习|深度学习|自然语言处理|计算机视觉|强化学习|多模态|智能体|语言模型/i;

const GENERAL_SCIENCE_KEYS = new Set([
  "nature",
  "google-news",
  "google-news-zh",
  "science-daily",
  "science-news",
  "cn-social",
  "x-buzz",
]);

export function extractResearchTopicTerms(research?: ResearchContext): string[] {
  if (!research) return [];
  const terms = new Set<string>();
  for (const dir of research.directions ?? []) {
    if (dir.name.trim()) terms.add(dir.name.trim());
    for (const kw of dir.keywords ?? []) {
      if (kw.trim().length >= 2) terms.add(kw.trim());
    }
  }
  const details = research.research_profile?.details;
  if (details) {
    for (const key of ["researchLines", "theories", "technologies"] as const) {
      const list = details[key];
      if (!Array.isArray(list)) continue;
      for (const value of list) {
        if (typeof value === "string" && value.trim().length >= 2) terms.add(value.trim());
      }
    }
  }
  return [...terms].slice(0, 24);
}

export function classifyResearchDomains(research?: ResearchContext) {
  const directions = (research?.directions ?? []).filter((d) => d.name.trim());
  const profileLines = (research?.research_profile?.details?.researchLines ?? [])
    .filter((v): v is string => typeof v === "string" && Boolean(v.trim()));
  const entries = directions.length
    ? directions.map((d) => ({
        name: d.name.trim(),
        queryTerms: [d.name.trim(), ...d.keywords.map((k) => k.trim()).filter(Boolean)].slice(0, 4),
        isAi: AI_DIRECTION_PATTERN.test(`${d.name} ${d.keywords.join(" ")}`),
      }))
    : profileLines.slice(0, 3).map((line) => ({
        name: line.trim(),
        queryTerms: [line.trim()],
        isAi: AI_DIRECTION_PATTERN.test(line),
      }));
  const nonAi = entries.filter((e) => !e.isAi);
  const ai = entries.filter((e) => e.isAi);
  return {
    entries,
    nonAi,
    ai,
    hasNonAi: nonAi.length > 0,
    isPureNonAi: nonAi.length > 0 && ai.length === 0,
  };
}

export function buildNewsSourcesForResearch(
  research?: ResearchContext,
  now = Date.now(),
): readonly DynamicNewsSource[] {
  const { nonAi, isPureNonAi } = classifyResearchDomains(research);
  if (!nonAi.length) return NEWS_SOURCES;
  const fromDate = new Date(now - 30 * 86_400_000).toISOString().slice(0, 10);
  const dynamicSources: DynamicNewsSource[] = [];
  for (const [idx, dir] of nonAi.slice(0, 3).entries()) {
    const label = dir.name.slice(0, 24);
    const hasHan = /\p{Script=Han}/u.test(dir.queryTerms.join(" "));
    const newsQuery = dir.queryTerms
      .map((term) => (term.includes(" ") ? `"${term}"` : term))
      .join(" OR ");
    dynamicSources.push({
      key: `discipline-news-${idx + 1}`,
      name: `${label} · 学科动态`,
      kind: "xml",
      newsKind: "industry",
      url: googleNewsRss(`${newsQuery} when:7d`, hasHan ? "zh-CN" : "en-US"),
      timeoutMs: 7000,
      dynamicDiscipline: true,
    });
    const scholarQuery = dir.queryTerms.slice(0, 2).join(" ");
    dynamicSources.push({
      key: `discipline-openalex-${idx + 1}`,
      name: `OpenAlex · ${label}`,
      kind: "openalex",
      newsKind: "official",
      url:
        "https://api.openalex.org/works?search=" +
        encodeURIComponent(scholarQuery) +
        `&filter=from_publication_date:${fromDate}&sort=publication_date:desc&per-page=8`,
      timeoutMs: 7000,
      dynamicDiscipline: true,
    });
    dynamicSources.push({
      key: `discipline-crossref-${idx + 1}`,
      name: `Crossref · ${label}`,
      kind: "crossref",
      newsKind: "official",
      url:
        "https://api.crossref.org/works?query=" +
        encodeURIComponent(scholarQuery) +
        `&filter=from-pub-date:${fromDate}&sort=published&order=desc&rows=6`,
      timeoutMs: 7000,
      dynamicDiscipline: true,
    });
  }
  if (isPureNonAi) {
    const generalBase: DynamicNewsSource[] = NEWS_SOURCES.filter((s) =>
      GENERAL_SCIENCE_KEYS.has(s.key),
    ).map((s) =>
      s.key === "cn-social" || s.key === "x-buzz"
        ? { ...s, dynamicDiscipline: true }
        : s,
    );
    // Include Carbon Brief / ECB when matching climate/econ topics.
    const joined = nonAi.map((d) => d.queryTerms.join(" ")).join(" ");
    if (/climate|carbon|energy|environment|气候|碳|环境|能源/i.test(joined)) {
      const cb = NEWS_SOURCES.find((s) => s.key === "carbon-brief");
      if (cb) generalBase.push(cb);
    }
    if (/econ|finance|monetary|macro|policy|经济|金融|货币|政策/i.test(joined)) {
      const ecb = NEWS_SOURCES.find((s) => s.key === "ecb-research");
      if (ecb) generalBase.push(ecb);
    }
    return [...dynamicSources, ...generalBase];
  }
  return [...NEWS_SOURCES, ...dynamicSources];
}

export type NewsCandidate = {
  id: string;
  title: string;
  snippet: string;
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  publishedAt: string | null;
  newsKind?: NewsKind;
  conferenceTag?: string | null;
};

export type NewsFetchResult = {
  candidates: NewsCandidate[];
  sourcesChecked: string[];
  failedSources: string[];
  sourceIssues: NewsSourceIssue[];
  sourceStats: {
    sourceKey: string;
    failed: boolean;
    rawCount: number;
    parsedCount: number;
    keptCount: number;
    lastNonEmptyAt: string | null;
  }[];
};

type NewsSourceIssue = {
  sourceKey: string;
  attempt: "primary" | "fallback";
} & (
  | { reason: "http"; status: number }
  | { reason: "timeout" | "network" | "parse" }
);

const USER_AGENT = "Mozilla/5.0 FolioNews/5.0";
const TIMEOUT_MS = 7_000;
const FALLBACK_TIMEOUT_MS = 4_000;
const MAX_XML_CHARS = 4_000_000;

const TOP_CONFERENCES = [
  "NeurIPS",
  "NIPS",
  "ICML",
  "ICLR",
  "ACL",
  "EMNLP",
  "NAACL",
  "AAAI",
  "CHI",
  "KDD",
  "CVPR",
  "ICCV",
  "ECCV",
  "SIGIR",
  "WWW",
  "IJCAI",
  "UAI",
  "COLT",
  "COLM",
  "AISTATS",
  "ICRA",
  "IROS",
  "SIGMOD",
  "VLDB",
  "OSDI",
  "SOSP",
] as const;

const BEST_PAPER_PATTERN =
  /\b(?:best\s+(?:student\s+)?paper|outstanding\s+(?:paper|research|student\s+paper)|test\s+of\s+time|best\s+paper\s+award|keynote|proceedings|conference\s+opening|opening\s+keynote)\b|最佳(?:学生)?论文|优秀论文|杰出论文|时间检验奖|顶会开幕|会议开幕|大会开幕|主旨演讲|最佳论文奖/i;

const CONFERENCE_YEAR = /\b(20[2-3]\d)\b|['’](2\d)\b/;
const CONFERENCE_UPDATE =
  /\b(?:awards?|prizes?|accepted papers|peer review polic(?:y|ies)|reviewers|OpenReview|proceedings|keynotes?)\b/i;

function conferenceYear(text: string) {
  const match = CONFERENCE_YEAR.exec(text);
  if (!match) return "";
  if (match[1]) return match[1];
  return "20" + (match[2] ?? "");
}

function matchedConferences(text: string) {
  const found: string[] = [];
  for (const venue of TOP_CONFERENCES) {
    const pattern = new RegExp(
      `(?:^|[^A-Za-z])${venue}(?=$|[^A-Za-z])`,
      "i",
    );
    if (pattern.test(text)) found.push(venue === "NIPS" ? "NeurIPS" : venue);
  }
  return found;
}

export function extractConferenceTag(text: string): string | null {
  const venues = matchedConferences(text);
  if (!venues.length) return null;
  const venue = venues[0]!;
  const year = conferenceYear(text);
  const award = /\btest\s+of\s+time\b|时间检验奖/i.test(text)
    ? "Test of Time"
    : /\boutstanding\s+(?:paper|research|student\s+paper)\b|优秀论文|杰出论文/i.test(
          text,
        )
      ? "Outstanding Paper"
      : /\bbest\s+student\s+paper\b|最佳学生论文/i.test(text)
        ? "Best Student Paper"
        : /\bbest\s+paper\b|最佳论文/i.test(text)
          ? "Best Paper"
          : "";
  return [venue, year, award].filter(Boolean).join(" ");
}

export function classifyNewsKind(
  sourceKind: NewsKind,
  text: string,
): NewsKind {
  if (sourceKind === "conference") return "conference";
  if (matchedConferences(text).length && BEST_PAPER_PATTERN.test(text))
    return "conference";
  return sourceKind;
}

function inferSourceNewsKind(sourceKey: string, sourceName: string): NewsKind {
  if (sourceName === "顶会与最佳论文雷达") return "conference";
  const known = NEWS_SOURCES.find(
    (source) => source.key === sourceKey || source.name === sourceName,
  );
  if (known) return known.newsKind;
  if (/openai|huggingface|deepmind|官方/i.test(sourceName)) return "official";
  if (
    /reddit|hacker|社区|社媒|wechat|公众号|知乎|小红书|twitter|\bx\b/i.test(
      sourceName,
    )
  )
    return "community";
  if (/best paper|顶会|conference|neurips|icml|iclr/i.test(sourceName))
    return "conference";
  return "industry";
}

export function classifyCandidate(candidate: NewsCandidate): NewsCandidate {
  const sourceKind =
    candidate.newsKind ??
    inferSourceNewsKind(candidate.sourceKey, candidate.sourceName);
  const text = `${candidate.title} ${candidate.snippet}`;
  const newsKind = classifyNewsKind(sourceKind, text);
  const conferenceTag =
    candidate.conferenceTag ??
    (newsKind === "conference" || matchedConferences(text).length
      ? extractConferenceTag(text)
      : null);
  return {...candidate, newsKind, conferenceTag};
}

function stripCdata(value: string) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function cleanText(value: string, maxChars?: number) {
  const cleaned = cleanAbstractMarkup(
    stripCdata(value)
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
  if (!maxChars) return cleaned;
  const shortened = shortenNewsText(cleaned, maxChars);
  return shortened && shortened !== cleaned && !/[。！？.!?]["'”’」』）)]*$/u.test(shortened)
    ? shortened.replace(/[，、；：,:;]+$/u, "") + "…"
    : shortened;
}

function xmlTag(block: string, tag: string, prefix = "(?:[\\w-]+:)?") {
  const match = new RegExp(
    `<${prefix}${tag}\\b[^>]*>([\\s\\S]*?)<\\/${prefix}${tag}>`,
    "i",
  ).exec(block);
  return match?.[1] ? cleanText(match[1]) : undefined;
}

function atomLink(block: string) {
  let fallback: string | undefined;
  for (const match of block.matchAll(/<(?:[\w-]+:)?link\b([^>]*?)\/?>/gi)) {
    const attrs = match[1] ?? "";
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (!href) continue;
    const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const decoded = decodeHtmlEntities(href).trim();
    if (!rel || rel.toLowerCase() === "alternate") return decoded;
    if (!fallback) fallback = decoded;
  }
  return xmlTag(block, "link") || fallback;
}

function validHttp(value?: string) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:"
      ? trimmed
      : null;
  } catch {
    return null;
  }
}

function normalizeDate(raw?: string) {
  if (!raw) return null;
  const parsed = Date.parse(raw.trim());
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function candidateId(sourceKey: string, sourceUrl: string) {
  const digest = createHash("sha1")
    .update(sourceUrl)
    .digest("hex")
    .slice(0, 16);
  return sourceKey + ":" + digest;
}

const EXCLUDED_HOSTS = [
  "arxiv.org",
  "huggingface.co",
  "github.com",
  "gitlab.com",
  "raw.githubusercontent.com",
  "sourceforge.net",
] as const;

const PAPER_DUMP_TITLE =
  /\b(?:daily papers|paper list|arxiv daily|hugging ?face papers|awesome[- ]|github trending|repo dump|repository dump)\b|论文(?:清单|列表|合集|速递)|每日论文|GitHub\s*(?:热门榜|项目合集|仓库合集)/i;

const FLUFF_PATTERN =
  /\b(?:sponsored|advertisement|promo code|promotion|discount|coupon|giveaway|webinar|register now|buy now|best deals?|deal of the day)\b|广告|推广|优惠|折扣|抽奖|促销|软文|团购|限时抢购/i;

export function isExcludedNewsCandidate(candidate: {
  title: string;
  sourceUrl: string;
  sourceKey?: string;
}) {
  const url = validHttp(candidate.sourceUrl);
  if (!url) return true;
  const { hostname: host, pathname } = new URL(url);
  if (
    !(host === "huggingface.co" &&
      (pathname.startsWith("/blog/") ||
        (candidate.sourceKey === "hf-papers" && /^\/papers\/\d{4}\.\d{4,5}$/.test(pathname)))) &&
    EXCLUDED_HOSTS.some(
      (excluded) => host === excluded || host.endsWith("." + excluded),
    )
  ) {
    return true;
  }
  const title = candidate.title.trim();
  if (!title || title.length > 512) return true;
  if (
    /\b(?:changelog|patch notes|release notes|celebrity gossip|dating rumours?|office drama)\b|(?:更新日志|版本日志|修复日志|绯闻|八卦|吃瓜|恋情|网传分手)|\bv?\d+\.\d+\.\d+\s*(?:发布|上线|released)/i.test(
      title,
    )
  )
    return true;
  return PAPER_DUMP_TITLE.test(title) || FLUFF_PATTERN.test(title);
}

function buildCandidate(
  source: DynamicNewsSource,
  input: {
    title?: string;
    url?: string;
    snippet?: string;
    publishedAt?: string;
  },
): NewsCandidate | null {
  const title = input.title ? cleanText(input.title) : "";
  const sourceUrl = validHttp(input.url);
  if (!title || !sourceUrl) return null;
  const candidate: NewsCandidate = {
    id: candidateId(source.key, sourceUrl),
    title,
    snippet: cleanText(input.snippet ?? "", 400),
    sourceKey: source.key,
    sourceName: source.name,
    sourceUrl,
    publishedAt: normalizeDate(input.publishedAt),
  };
  const filter = source.dynamicDiscipline
    ? undefined
    : filters[source.key as NewsSource["key"]];
  if (filter && !filter.test(title + " " + candidate.snippet)) return null;
  if (isExcludedNewsCandidate(candidate)) return null;
  return classifyCandidate({
    ...candidate,
    newsKind: source.newsKind,
  });
}

export function parseRssOrAtom(
  xml: string,
  source: DynamicNewsSource,
): NewsCandidate[] {
  if (
    !xml ||
    xml.length > MAX_XML_CHARS ||
    /<!DOCTYPE|<!ENTITY/i.test(xml) ||
    !/<(?:[\w-]+:)?(rss|feed|rdf)(?:\s[^>]*)?>[\s\S]*<\/(?:[\w-]+:)?\1>(?:\s|<!--[\s\S]*?-->)*$/i.test(xml)
  ) {
    throw new Error(source.name + " 响应无效");
  }
  const blocks = [
    ...xml.matchAll(
      /<(?:[\w-]+:)?item\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?item>/gi,
    ),
    ...xml.matchAll(
      /<(?:[\w-]+:)?entry\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?entry>/gi,
    ),
  ].map((match) => match[1] ?? "");
  const candidates: NewsCandidate[] = [];
  for (const block of blocks) {
    const title = xmlTag(block, "title");
    const link = atomLink(block);
    const snippet =
      xmlTag(block, "description", "") ||
      xmlTag(block, "content:encoded") ||
      xmlTag(block, "content") ||
      xmlTag(block, "summary") ||
      "";
    const publishedAt =
      xmlTag(block, "pubDate") ||
      xmlTag(block, "published") ||
      xmlTag(block, "updated") ||
      xmlTag(block, "date");
    if (source.key === "conference-radar" || source.key === "icml" || source.key === "iclr") {
      const story = title ?? "";
      const venue = source.key === "conference-radar" ? "NeurIPS" : source.key.toUpperCase();
      const officialHost = `blog.${venue.toLowerCase()}.cc`;
      const url = validHttp(link);
      if (!url) continue;
      const official = new URL(url).hostname === officialHost;
      if (!BEST_PAPER_PATTERN.test(story) &&
          !(official && CONFERENCE_UPDATE.test(story)) &&
          !(matchedConferences(story).length && CONFERENCE_UPDATE.test(story)))
        continue;
      if (!official && !matchedConferences(story).length) continue;
      const candidate = buildCandidate(source, { title, url, snippet, publishedAt });
      if (candidate)
        candidates.push({ ...candidate, conferenceTag: extractConferenceTag(official ? `${venue} ${story}` : story) });
      continue;
    }
    const candidate = buildCandidate(source, {
      title,
      url: link,
      snippet,
      publishedAt,
    });
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

const HN_AI_RELEVANCE =
  /\b(?:ai|artificial intelligence|llm|llms|gpt|chatgpt|openai|anthropic|claude|gemini|deepseek|nvidia|gpu|gpus|cuda|machine learning|deep learning|neural|model|models|transformer|agent|agents|reasoning|robotics|dataset|benchmark|research|researcher|researchers|paper|neurips|icml|iclr|cvpr|acl|jepa|world model|hinton|lecun|bengio|karpathy|xai|mistral|llama|qwen|inference|training|fine-tuning|chip|chips|semiconductor|datacenter|data center)\b/i;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseHackerNews(
  payload: unknown,
  source: DynamicNewsSource,
): NewsCandidate[] {
  const hits = asRecord(payload)?.hits;
  if (!Array.isArray(hits)) throw new Error(source.name + " 响应无效");
  const candidates: NewsCandidate[] = [];
  for (const raw of hits) {
    const hit = asRecord(raw);
    if (!hit) continue;
    const title = typeof hit.title === "string" ? hit.title.trim() : "";
    if (!title) continue;
    const storyText =
      typeof hit.story_text === "string" ? cleanText(hit.story_text) : "";
    const externalUrl = typeof hit.url === "string" ? validHttp(hit.url) : null;
    const objectId =
      typeof hit.objectID === "string" || typeof hit.objectID === "number"
        ? String(hit.objectID)
        : "";
    const fallbackUrl = objectId
      ? "https://news.ycombinator.com/item?id=" + encodeURIComponent(objectId)
      : null;
    const url = externalUrl ?? fallbackUrl;
    if (!url) continue;
    if (!HN_AI_RELEVANCE.test(`${title} ${storyText} ${url}`)) continue;
    const points =
      typeof hit.points === "number" && Number.isFinite(hit.points)
        ? Math.round(hit.points)
        : null;
    const comments =
      typeof hit.num_comments === "number" && Number.isFinite(hit.num_comments)
        ? Math.round(hit.num_comments)
        : null;
    const author = typeof hit.author === "string" ? hit.author : "";
    const meta = [
      source.key === "hn-discussions"
        ? "Hacker News 热议"
        : "Hacker News front page",
      points != null ? `${points} points` : null,
      comments != null ? `${comments} comments` : null,
      author ? `by ${author}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const candidate = buildCandidate(source, {
      title,
      url,
      snippet: storyText ? `${storyText} (${meta})` : meta,
      publishedAt:
        typeof hit.created_at === "string" ? hit.created_at : undefined,
    });
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

export function parseDailyPapers(
  payload: unknown,
  source: DynamicNewsSource,
): NewsCandidate[] {
  if (!Array.isArray(payload)) throw new Error(source.name + " 响应无效");
  return payload.flatMap((raw) => {
    const row = asRecord(raw);
    const paper = asRecord(row?.paper);
    if (!paper || typeof paper.upvotes !== "number" || paper.upvotes < 20 ||
        typeof paper.id !== "string" || !/^\d{4}\.\d{4,5}$/.test(paper.id))
      return [];
    const candidate = buildCandidate(source, {
      title: typeof paper.title === "string" ? paper.title : undefined,
      snippet: typeof paper.summary === "string" ? paper.summary : undefined,
      url: `https://huggingface.co/papers/${paper.id}`,
      publishedAt: typeof paper.submittedOnDailyAt === "string"
        ? paper.submittedOnDailyAt
        : typeof paper.publishedAt === "string" ? paper.publishedAt : undefined,
    });
    return candidate ? [candidate] : [];
  });
}

function reconstructOpenAlexAbstract(index: unknown): string {
  const map = asRecord(index);
  if (!map) return "";
  const words: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(map)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === "number" && Number.isFinite(pos) && pos >= 0 && pos < 120) {
        words.push([pos, word]);
      }
    }
  }
  return words
    .sort((a, b) => a[0] - b[0])
    .map(([, w]) => w)
    .join(" ");
}

export function parseOpenAlexNews(
  payload: unknown,
  source: DynamicNewsSource,
): NewsCandidate[] {
  const results = asRecord(payload)?.results;
  if (!Array.isArray(results)) throw new Error(source.name + " 响应无效");
  const candidates: NewsCandidate[] = [];
  for (const raw of results) {
    const work = asRecord(raw);
    if (!work) continue;
    const title = typeof work.display_name === "string" ? work.display_name.trim() : "";
    const primary = asRecord(work.primary_location);
    const venue = asRecord(primary?.source)?.display_name;
    const url =
      (typeof primary?.landing_page_url === "string" ? validHttp(primary.landing_page_url) : null) ??
      (typeof work.doi === "string" ? validHttp(work.doi) : null);
    if (!title || !url) continue;
    const abstract = reconstructOpenAlexAbstract(work.abstract_inverted_index);
    const venueText = typeof venue === "string" && venue.trim() ? `Published in ${venue.trim()}. ` : "";
    const snippet = abstract || `${venueText}Recent peer-reviewed study indexed by OpenAlex.`;
    const pubDate =
      typeof work.publication_date === "string" ? work.publication_date : undefined;
    const candidate = buildCandidate(source, {
      title,
      url,
      snippet,
      publishedAt: pubDate,
    });
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

export function parseCrossrefNews(
  payload: unknown,
  source: DynamicNewsSource,
): NewsCandidate[] {
  const items = asRecord(asRecord(payload)?.message)?.items;
  if (!Array.isArray(items)) throw new Error(source.name + " 响应无效");
  const candidates: NewsCandidate[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    if (!item) continue;
    const titles = Array.isArray(item.title) ? item.title : [];
    const title = typeof titles[0] === "string" ? titles[0].trim() : "";
    const doi = typeof item.DOI === "string" ? item.DOI.trim() : "";
    const url =
      (typeof item.URL === "string" ? validHttp(item.URL) : null) ??
      (doi ? validHttp(`https://doi.org/${doi}`) : null);
    if (!title || !url) continue;
    const container =
      Array.isArray(item["container-title"]) && typeof item["container-title"][0] === "string"
        ? item["container-title"][0].trim()
        : "";
    const abstract = typeof item.abstract === "string" ? cleanText(item.abstract, 400) : "";
    const snippet =
      abstract ||
      (container
        ? `Published in ${container}. Recent scholarly research indexed by Crossref.`
        : "Recent scholarly publication indexed by Crossref.");
    const created = asRecord(item.created);
    const publishedAt =
      typeof created?.["date-time"] === "string" ? created["date-time"] : undefined;
    const candidate = buildCandidate(source, {
      title,
      url,
      snippet,
      publishedAt,
    });
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

export function parseReddit(
  payload: unknown,
  source: DynamicNewsSource,
): NewsCandidate[] {
  const children = asRecord(asRecord(payload)?.data)?.children;
  if (!Array.isArray(children)) throw new Error(source.name + " 响应无效");
  const candidates: NewsCandidate[] = [];
  for (const raw of children) {
    const post = asRecord(asRecord(raw)?.data);
    if (!post) continue;
    // Stickied moderator posts and removed/NSFW threads are not community signal.
    if (
      post.stickied === true ||
      post.pinned === true ||
      post.distinguished === "moderator" ||
      post.over_18 === true ||
      typeof post.removed_by_category === "string"
    )
      continue;
    const title = typeof post.title === "string" ? post.title.trim() : "";
    if (!title) continue;
    const permalink =
      typeof post.permalink === "string" ? post.permalink.trim() : "";
    const redditUrl = permalink
      ? validHttp(
          permalink.startsWith("http")
            ? permalink
            : "https://www.reddit.com" +
              (permalink.startsWith("/") ? permalink : "/" + permalink),
        )
      : null;
    const externalUrl =
      typeof post.url === "string" ? validHttp(post.url) : null;
    const url = redditUrl ?? externalUrl;
    if (!url) continue;
    const selftext =
      typeof post.selftext === "string" ? cleanText(post.selftext) : "";
    const subreddit =
      typeof post.subreddit === "string" && post.subreddit
        ? "r/" + post.subreddit
        : "";
    const author = typeof post.author === "string" ? post.author : "";
    const score =
      typeof post.score === "number" && Number.isFinite(post.score)
        ? Math.round(post.score)
        : null;
    const comments =
      typeof post.num_comments === "number" &&
      Number.isFinite(post.num_comments)
        ? Math.round(post.num_comments)
        : null;
    const meta = [
      subreddit,
      score != null ? `${score} upvotes` : null,
      comments != null ? `${comments} comments` : null,
      author ? `u/${author}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const created =
      typeof post.created_utc === "number" && Number.isFinite(post.created_utc)
        ? new Date(post.created_utc * 1000).toISOString()
        : typeof post.created_utc === "string"
          ? post.created_utc
          : undefined;
    const candidate = buildCandidate(source, {
      title,
      url,
      snippet: selftext ? `${selftext} (${meta})` : meta,
      publishedAt: created,
    });
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

export function parseRedditRss(
  xml: string,
  source: DynamicNewsSource,
): NewsCandidate[] {
  // Reddit's official .rss endpoint speaks Atom; reuse the hardened XML parser.
  return parseRssOrAtom(xml, source);
}

function timestampOf(candidate: NewsCandidate) {
  return candidate.publishedAt ? Date.parse(candidate.publishedAt) : 0;
}

async function enrichHuggingFacePosts(
  candidates: NewsCandidate[],
  fetcher: ReturnType<typeof createNewsFeedFetcher>,
  signal: AbortSignal,
  now: number,
) {
  // The official feed omits article excerpts. Retrieve only a few fresh posts
  // from its own blog and give them the remainder of the same source deadline.
  const fresh = candidates
    .filter((post) => {
      const time = timestampOf(post);
      return (
        !post.snippet &&
        time <= now &&
        now - time <= 72 * 3600_000 &&
        new URL(post.sourceUrl).hostname === "huggingface.co" &&
        new URL(post.sourceUrl).pathname.startsWith("/blog/")
      );
    })
    .sort((a, b) => timestampOf(b) - timestampOf(a))
    .slice(0, 3);
  await Promise.all(
    fresh.map(async (post) => {
      try {
        const html = await fetcher.text(
          post.sourceUrl,
          {
            "User-Agent": USER_AGENT,
            Accept: "text/html",
          },
          signal,
        );
        const start = html.search(/class=["'][^"']*\bblog-content\b/i);
        if (start < 0) return;
        const content = html.slice(start);
        const paragraphs = [
          ...content.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi),
        ]
          .slice(0, 3)
          .map((match) => cleanText(match[1] ?? ""));
        post.snippet = cleanText(paragraphs.join(" "), 400);
      } catch {
        // Missing article text only drops that candidate at the quality gate.
      }
    }),
  );
}

export function finalizeNewsCandidates(
  all: readonly NewsCandidate[],
  now = Date.now(),
  topicTerms?: readonly string[],
): NewsCandidate[] {
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const unique: NewsCandidate[] = [];
  const valid = all.filter(candidate=>{
    const ts = timestampOf(candidate);
    return ts && ts <= now && now - ts <= 72 * 3600_000 &&
      !isExcludedNewsCandidate(candidate) &&
      hasNewsDetail(candidate.title, 6) && hasNewsDetail(candidate.snippet, 10) &&
      isRelevantNews(candidate.title, candidate.snippet, topicTerms);
  });
  for(const candidate of distinctNewsEvents(valid)){
    const titleKey = normalizeTitle(candidate.title);
    if (
      !titleKey ||
      seenUrls.has(candidate.sourceUrl) ||
      seenTitles.has(titleKey)
    ) {
      continue;
    }
    seenUrls.add(candidate.sourceUrl);
    seenTitles.add(titleKey);
    unique.push(candidate);
  }
  const sorted = unique.sort((a, b) => {
    const diff = timestampOf(b) - timestampOf(a);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
  const buckets = new Map<string, NewsCandidate[]>();
  const cap = 3;
  for (const item of sorted) {
    const feed = buckets.get(item.sourceKey) ?? [];
    if (feed.length < cap) feed.push(item);
    buckets.set(item.sourceKey, feed);
  }
  const balanced: NewsCandidate[] = [];
  for (let i = 0; i < cap; i++) {
    for (const feed of buckets.values()) if (feed[i]) balanced.push(feed[i]!);
  }
  return balanced;
}

export async function fetchNewsCandidates(
  now = Date.now(),
  options?: { research?: ResearchContext },
): Promise<NewsFetchResult> {
  const fetcher = createNewsFeedFetcher();
  const activeSources = buildNewsSourcesForResearch(options?.research, now);
  const topicTerms = extractResearchTopicTerms(options?.research);
  const sourcesChecked = activeSources.map((source) => source.name);
  try {
    const results = await Promise.all(
      activeSources.map(async (source) => {
        let rawCount = 0;
        const issues: NewsSourceIssue[] = [];
        const isJson =
          source.kind === "hn" ||
          source.kind === "papers" ||
          source.kind === "openalex" ||
          source.kind === "crossref";
        const headers = {
          "User-Agent": source.kind === "reddit" ? REDDIT_FEED_USER_AGENT : USER_AGENT,
          Accept: isJson
            ? "application/json"
            : "application/rss+xml, application/atom+xml, application/xml, text/xml",
        };

        async function read(url: string, timeoutMs: number, attempt: "primary" | "fallback") {

          let body: string;
          try {
            body = await fetcher.text(url, headers, timeoutMs);
          } catch (error) {
            const base = { sourceKey: source.key, attempt };
            issues.push(
              error instanceof FeedHttpError
                ? { ...base, reason: "http", status: error.status }
                : {
                    ...base,
                    reason:
                      error instanceof Error &&
                      /TimeoutError|AbortError/.test(error.name)
                        ? "timeout"
                        : "network",
                  },
            );
            return null;
          }
          try {
            if (isJson) {
              const json = JSON.parse(body);
              const rows =
                source.kind === "hn"
                  ? json?.hits
                  : source.kind === "openalex"
                    ? json?.results
                    : source.kind === "crossref"
                      ? json?.message?.items
                      : json;
              rawCount += Array.isArray(rows) ? rows.length : 0;
              return source.kind === "hn"
                ? parseHackerNews(json, source)
                : source.kind === "openalex"
                  ? parseOpenAlexNews(json, source)
                  : source.kind === "crossref"
                    ? parseCrossrefNews(json, source)
                    : parseDailyPapers(json, source);
            }
            rawCount +=
              body.match(/<(?:[\w-]+:)?(?:item|entry)\b/gi)?.length ?? 0;
            const candidates = source.kind === "reddit"
              ? parseRedditRss(body, source)
              : parseRssOrAtom(body, source);
            if (source.key === "huggingface")
              await enrichHuggingFacePosts(
                candidates,
                fetcher,
                AbortSignal.timeout(timeoutMs),
                now,
              );
            return candidates;
          } catch {
            issues.push({ sourceKey: source.key, attempt, reason: "parse" });
            return null;
          }
        }

        const timeoutMs = source.timeoutMs ?? TIMEOUT_MS;
        let candidates = await read(source.url, timeoutMs, "primary");
        if (!candidates?.length && source.fallbackUrl)
          candidates =
            (await read(source.fallbackUrl, FALLBACK_TIMEOUT_MS, "fallback")) ??
            candidates;
        return { source, candidates, issues, rawCount };
      }),
    );
    const candidates = finalizeNewsCandidates(
      results.flatMap((result) => result.candidates ?? []),
      now,
      topicTerms,
    );
    return {
      candidates,
      sourceStats: results.map((result) => ({
        sourceKey: result.source.key,
        failed: result.candidates === null,
        rawCount: result.rawCount,
        parsedCount: result.candidates?.length ?? 0,
        keptCount: candidates.filter((c) => c.sourceKey === result.source.key)
          .length,
        lastNonEmptyAt: result.candidates?.length
          ? new Date(now).toISOString()
          : null,
      })),
      sourcesChecked,
      failedSources: results
        .filter((result) => result.candidates === null)
        .map((result) => result.source.name),
      sourceIssues: results.flatMap((result) => result.issues),
    };
  } finally {
    fetcher.close();
  }
}
