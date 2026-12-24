import { cleanAcademicTitle, cleanAcademicAbstract } from "@/shared/abstract-structure";
import { outboundFetch, outboundUrl, readBounded } from "../outbound";
import { z } from "zod";
import {
  normalizedPaperCandidate,
  type ConnectorValidation,
  type FetchInput,
  type NormalizedPaperCandidate,
  type SourceConnector,
} from "./types";
import {
  computeUniqueKey,
  extractArxivId,
  normalizeDoi,
} from "./dedupe";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_HTML_BYTES = 3_000_000;
const USER_AGENT = "Folio/1.0";

function isSafeHttpUrl(value: string): boolean {
  try {
    outboundUrl(value);
    return true;
  } catch {
    return false;
  }
}

const customUrlConfigSchema = z
  .object({
    url: z.string().trim().min(1).optional(),
    endpoint: z.string().trim().min(1).optional(),
    timeoutMs: z.number().int().min(50).max(30_000).optional(),
  })
  .refine((config) => Boolean(config.url ?? config.endpoint), {
    message: "custom_url 配置缺少 url",
  })
  .refine((config) => isSafeHttpUrl(config.url ?? config.endpoint ?? ""), {
    message: "custom_url 必须是公开可访问的 http(s) 地址",
  });

type CustomUrlConfig = z.infer<typeof customUrlConfigSchema>;

// ---------------------------------------------------------------------------
// Safe HTML metadata extraction
// ---------------------------------------------------------------------------

type HtmlTag = { name: string; attributes: Record<string, string> };

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g,
    (match, body: string) => {
      if (body[0] !== "#") return HTML_ENTITIES[body.toLowerCase()] ?? match;
      const isHex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(
        isHex ? body.slice(2) : body.slice(1),
        isHex ? 16 : 10,
      );
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    },
  );
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  let index = 0;
  while (index < raw.length) {
    while (index < raw.length && /\s/.test(raw[index]!)) index++;
    if (index >= raw.length) break;
    const nameStart = index;
    while (index < raw.length && !/[\s=/>]/.test(raw[index]!)) index++;
    const name = raw.slice(nameStart, index);
    if (!name) {
      index++;
      continue;
    }
    while (index < raw.length && /\s/.test(raw[index]!)) index++;
    let value = "";
    if (raw[index] === "=") {
      index++;
      while (index < raw.length && /\s/.test(raw[index]!)) index++;
      const quote = raw[index];
      if (quote === '"' || quote === "'") {
        index++;
        const valueStart = index;
        while (index < raw.length && raw[index] !== quote) index++;
        value = raw.slice(valueStart, index);
        if (index < raw.length) index++;
      } else {
        const valueStart = index;
        while (index < raw.length && !/\s/.test(raw[index]!)) index++;
        value = raw.slice(valueStart, index);
      }
    }
    attributes[name.toLowerCase()] = decodeHtmlEntities(value);
  }
  return attributes;
}

function findTagEnd(html: string, from: number): number {
  let quote: string | undefined;
  for (let index = from; index < html.length; index++) {
    const char = html[index]!;
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return index;
    }
  }
  return -1;
}

function scanTags(html: string): HtmlTag[] {
  const tags: HtmlTag[] = [];
  let index = 0;
  while (index < html.length) {
    const lt = html.indexOf("<", index);
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      index = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      const end = html.indexOf("]]>", lt + 9);
      index = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<?", lt)) {
      const end = html.indexOf("?>", lt + 2);
      index = end < 0 ? html.length : end + 2;
      continue;
    }
    if (html.startsWith("<!", lt)) {
      const gt = findTagEnd(html, lt + 2);
      index = gt < 0 ? html.length : gt + 1;
      continue;
    }
    const gt = findTagEnd(html, lt + 1);
    if (gt < 0) break;
    let inner = html.slice(lt + 1, gt).trim();
    index = gt + 1;
    if (!inner || inner.startsWith("/")) continue;
    if (inner.endsWith("/")) inner = inner.slice(0, -1).trim();
    const nameMatch = inner.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
    if (!nameMatch?.[1]) continue;
    const name = nameMatch[1].toLowerCase();
    if (name === "script" || name === "style") {
      // Skip raw script/style content so embedded strings are not treated as tags.
      const closePattern = new RegExp(`</${name}\\s*>`, "i");
      const rest = html.slice(index);
      const closeMatch = closePattern.exec(rest);
      if (closeMatch && closeMatch.index !== undefined) {
        index += closeMatch.index + closeMatch[0].length;
      }
    }
    tags.push({ name, attributes: parseAttributes(inner.slice(nameMatch[1].length)) });
  }
  return tags;
}

function resolveUrl(value: string | undefined, base: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed, base);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function extractDoi(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = value.match(/10\.\d{4,9}\/[^\s"'<>]+/i);
  if (!match?.[0]) return undefined;
  return normalizeDoi(match[0].replace(/[.,;)]+$/, ""));
}

function isoDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = value
    .trim()
    .match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (!match?.[1] || !match[2] || !match[3]) return undefined;
  const month = match[2].padStart(2, "0");
  const day = match[3].padStart(2, "0");
  const date = `${match[1]}-${month}-${day}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    return undefined;
  }
  return date;
}

interface ExtractedMetadata {
  title?: string;
  authors: string[];
  abstract?: string;
  doi?: string;
  arxivId?: string;
  oaPdfUrl?: string;
  publishedAt?: string;
  year?: number;
}

function extractMetadata(html: string, pageUrl: string): ExtractedMetadata {
  const tags = scanTags(html);
  const metas: Array<{ key: string; content: string }> = [];
  let baseHref: string | undefined;
  let canonicalHref: string | undefined;
  let pdfLinkHref: string | undefined;

  for (const tag of tags) {
    if (tag.name === "base" && !baseHref && tag.attributes.href) {
      baseHref = tag.attributes.href;
    }
    if (tag.name === "link") {
      const rel = (tag.attributes.rel ?? "").toLowerCase().split(/\s+/);
      const type = (tag.attributes.type ?? "").toLowerCase();
      if (rel.includes("canonical") && !canonicalHref && tag.attributes.href) {
        canonicalHref = tag.attributes.href;
      }
      if (
        !pdfLinkHref &&
        tag.attributes.href &&
        (type === "application/pdf" ||
          rel.includes("pdf") ||
          /\.pdf(?:$|[?#])/i.test(tag.attributes.href))
      ) {
        pdfLinkHref = tag.attributes.href;
      }
    }
    if (tag.name !== "meta") continue;
    const key = (
      tag.attributes.name ??
      tag.attributes.property ??
      tag.attributes.itemprop ??
      tag.attributes["http-equiv"] ??
      ""
    )
      .trim()
      .toLowerCase();
    if (!key) continue;
    const content = tag.attributes.content;
    if (content === undefined) continue;
    const collapsed = collapse(decodeHtmlEntities(content));
    if (collapsed) metas.push({ key, content: collapsed });
  }

  const firstMeta = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const found = metas.find((meta) => meta.key === key.toLowerCase());
      if (found) return found.content;
    }
    return undefined;
  };
  const allMeta = (key: string): string[] =>
    metas
      .filter((meta) => meta.key === key.toLowerCase())
      .map((meta) => meta.content);

  const baseUrl =
    resolveUrl(baseHref, pageUrl) ??
    resolveUrl(canonicalHref, pageUrl) ??
    pageUrl;

  const titleFromTag = (() => {
    const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
    if (!match?.[1]) return undefined;
    const value = collapse(decodeHtmlEntities(match[1]));
    return value || undefined;
  })();
  const title =
    firstMeta("citation_title", "og:title", "twitter:title", "dc.title") ??
    titleFromTag;

  let authors = allMeta("citation_author");
  if (authors.length === 0) {
    authors = [
      ...allMeta("dc.creator"),
      ...allMeta("author"),
    ];
  }
  const seenAuthors = new Set<string>();
  const normalizedAuthors: string[] = [];
  for (const author of authors) {
    const cleaned = collapse(author);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seenAuthors.has(key)) continue;
    seenAuthors.add(key);
    normalizedAuthors.push(cleaned);
  }

  const abstract =
    firstMeta(
      "citation_abstract",
      "og:description",
      "description",
      "twitter:description",
      "dc.description",
    ) || undefined;

  const doi = extractDoi(
    firstMeta("citation_doi", "prism.doi", "dc.identifier", "og:doi"),
  );
  const arxivId =
    extractArxivId(firstMeta("citation_arxiv_id", "citation_arxiv")) ??
    extractArxivId(doi) ??
    extractArxivId(canonicalHref) ??
    extractArxivId(firstMeta("og:url")) ??
    extractArxivId(pageUrl) ??
    extractArxivId(firstMeta("citation_pdf_url"));

  const pdfCandidate =
    firstMeta("citation_pdf_url", "citation_pdf", "pdf_url") ??
    pdfLinkHref ??
    undefined;
  const oaPdfUrl =
    resolveUrl(pdfCandidate, baseUrl) ??
    (arxivId ? validArxivPdfUrl(arxivId) : undefined);

  const publishedAt = isoDate(
    firstMeta(
      "citation_publication_date",
      "citation_online_date",
      "citation_date",
      "article:published_time",
      "og:published_time",
      "dc.date",
      "date",
    ),
  );
  const year = publishedAt
    ? Number.parseInt(publishedAt.slice(0, 4), 10)
    : undefined;

  return {
    ...(title ? { title } : {}),
    authors: normalizedAuthors,
    ...(abstract ? { abstract } : {}),
    ...(doi ? { doi } : {}),
    ...(arxivId ? { arxivId } : {}),
    ...(oaPdfUrl ? { oaPdfUrl } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(year !== undefined && Number.isInteger(year) ? { year } : {}),
  };
}

function validArxivPdfUrl(arxivId: string): string {
  return `https://arxiv.org/pdf/${arxivId}`;
}

function buildCandidate(
  metadata: ExtractedMetadata,
  pageUrl: string,
): NormalizedPaperCandidate | undefined {
  if (!metadata.title) return undefined;
  const externalUrl = `${
    isSafeHttpUrl(pageUrl) ? pageUrl : metadata.oaPdfUrl ?? pageUrl
  }`.trim();
  if (!externalUrl) return undefined;
  try {
    const uniqueKey = computeUniqueKey({
      doi: metadata.doi,
      arxivId: metadata.arxivId,
      title: metadata.title,
    });
    return normalizedPaperCandidate.parse({
      uniqueKey,
      title: cleanAcademicTitle(metadata.title),
      authors: metadata.authors,
      externalUrl,
      rawSource: "custom_url",
      ...(metadata.abstract ? { abstract: cleanAcademicAbstract(metadata.abstract) } : {}),
      ...(metadata.publishedAt ? { publishedAt: metadata.publishedAt } : {}),
      ...(metadata.year !== undefined ? { year: metadata.year } : {}),
      ...(metadata.doi ? { doi: metadata.doi } : {}),
      ...(metadata.arxivId ? { arxivId: metadata.arxivId } : {}),
      ...(metadata.oaPdfUrl ? { oaPdfUrl: metadata.oaPdfUrl } : {}),
    });
  } catch {
    return undefined;
  }
}

async function fetchCustomUrl(
  config: CustomUrlConfig,
  input: FetchInput,
): Promise<NormalizedPaperCandidate[]> {
  const timeout = AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  try {
    let pageUrl = (config.url ?? config.endpoint)!;
    let html: string | undefined;
    for (let hop = 0; hop <= 5; hop++) {
      const response = await outboundFetch(pageUrl, {
        headers: {
          Accept: "text/html, application/xhtml+xml, application/xml;q=0.9, */*;q=0.5",
          "User-Agent": USER_AGENT,
        },
        signal,
        redirect: "manual",
      });
      if (response.ok) {
        html = (await readBounded(response.body, MAX_HTML_BYTES, signal)).toString("utf8");
        break;
      }
      void response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(response.status) || !location)
        throw new Error(`custom_url 返回 HTTP ${response.status}`);
      pageUrl = new URL(location, pageUrl).href;
    }
    if (html === undefined) throw new Error("custom_url 重定向次数过多");
    const metadata = extractMetadata(html, pageUrl);
    const candidate = buildCandidate(metadata, pageUrl);
    if (!candidate) return [];
    if (
      input.year !== undefined &&
      candidate.year !== undefined &&
      candidate.year !== input.year
    ) {
      return [];
    }
    const since = input.since?.slice(0, 10);
    if (since && candidate.publishedAt && candidate.publishedAt < since) {
      return [];
    }
    return [candidate];
  } catch (error) {
    if (timeout.aborted) throw new Error("custom_url 请求超时");
    throw error;
  }
}

function configIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "custom_url 配置无效";
}

export const customUrlConnector: SourceConnector = {
  type: "custom_url",

  async validate(config: Record<string, unknown>): Promise<ConnectorValidation> {
    const parsed = customUrlConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, message: configIssue(parsed.error) };
    }
    try {
      const sample = await fetchCustomUrl(parsed.data, {
        config: parsed.data,
        limit: 1,
      });
      const targetUrl = (parsed.data.url ?? parsed.data.endpoint)!;
      return {
        ok: sample.length > 0,
        message:
          sample.length > 0
            ? `custom_url ${targetUrl} 连接正常，已提取论文元数据`
            : "custom_url 请求成功，但页面缺少 citation_title / og:title 等论文元数据",
        sampleCount: sample.length,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  },

  fetchCandidates(input: FetchInput): Promise<NormalizedPaperCandidate[]> {
    const parsed = customUrlConfigSchema.safeParse(input.config);
    if (!parsed.success) {
      return Promise.reject(new Error(configIssue(parsed.error)));
    }
    return fetchCustomUrl(parsed.data, input);
  },
};

export default customUrlConnector;
