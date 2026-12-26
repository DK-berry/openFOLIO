import { outboundFetch, readBounded } from "../outbound";
import { z } from "zod";
import { isFrontMatter } from "../ai/scorer";
import {
  normalizedPaperCandidate,
  type ConnectorValidation,
  type FetchInput as BaseFetchInput,
  type NormalizedPaperCandidate,
  type SourceConnector,
} from "./types";
import { arxivRelation } from "@/shared/publication-status";
import { computeUniqueKey, extractArxivId, normalizeDoi } from "./dedupe";

const API_QUERY_URL = "https://export.arxiv.org/api/query";
type FetchInput = BaseFetchInput & {
  query?: string;
  onScanned?: (count: number) => void;
};

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const USER_AGENT = "Folio/1.0";
const CATEGORY_PATTERN = /^[a-z]+(-[a-z]+)?\.[A-Z]{2}$/;

const arxivConfigSchema = z
  .object({
    categories: z
      .array(
        z
          .string()
          .trim()
          .refine((value) => CATEGORY_PATTERN.test(value), {
            message: "arXiv 分类格式无效，应形如 cs.AI",
          }),
      )
      .min(1, "arXiv categories 不能为空")
      .optional(),
    query: z.string().trim().min(1).optional(),
  })
  .refine(
    (config) => (config.categories?.length ?? 0) > 0 || Boolean(config.query),
    { message: "arXiv 配置需要 categories 或 query" },
  );

type ArxivConfig = z.infer<typeof arxivConfigSchema>;

// ---------------------------------------------------------------------------
// Small, defensive XML reader for Atom feeds (no DTD/entity expansion)
// ---------------------------------------------------------------------------

type XmlNode = {
  name: string;
  localName: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  text: string;
};

function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(input: string): string {
  return input.replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g,
    (match, body: string) => {
      if (body[0] !== "#") return NAMED_ENTITIES[body] ?? match;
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
    attributes[name.toLowerCase()] = decodeEntities(value);
  }
  return attributes;
}

function findTagEnd(xml: string, from: number): number {
  let quote: string | undefined;
  for (let index = from; index < xml.length; index++) {
    const char = xml[index]!;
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

function parseXml(xml: string): XmlNode {
  const root: XmlNode = {
    name: "#root",
    localName: "#root",
    attributes: {},
    children: [],
    text: "",
  };
  const stack: XmlNode[] = [root];
  let index = 0;
  while (index < xml.length) {
    const lt = xml.indexOf("<", index);
    if (lt < 0) {
      stack[stack.length - 1]!.text += decodeEntities(xml.slice(index));
      break;
    }
    if (lt > index) {
      stack[stack.length - 1]!.text += decodeEntities(xml.slice(index, lt));
    }
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new Error("arXiv Atom 文档不完整");
      index = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      const content = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      stack[stack.length - 1]!.text += content;
      if (end < 0) throw new Error("arXiv Atom 文档不完整");
      index = end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new Error("arXiv Atom 文档不完整");
      index = end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) throw new Error("arXiv Atom 声明无效");
    const gt = findTagEnd(xml, lt + 1);
    if (gt < 0) throw new Error("arXiv Atom 文档不完整");
    let inner = xml.slice(lt + 1, gt).trim();
    index = gt + 1;
    if (!inner) continue;
    if (inner.startsWith("/")) {
      if (stack.length < 2 || stack.at(-1)?.name !== inner.slice(1).trim())
        throw new Error("arXiv Atom 文档不完整");
      stack.pop();
      continue;
    }
    const selfClosing = inner.endsWith("/");
    if (selfClosing) inner = inner.slice(0, -1).trim();
    const nameMatch = inner.match(/^([^\s/>]+)/);
    if (!nameMatch?.[1]) continue;
    const name = nameMatch[1];
    const attributes = parseAttributes(inner.slice(name.length));
    const node: XmlNode = {
      name,
      localName: localName(name),
      attributes,
      children: [],
      text: "",
    };
    stack[stack.length - 1]!.children.push(node);
    if (stack.length >= 512) throw new Error("arXiv Atom 文档层级过深");
    if (!selfClosing) stack.push(node);
  }
  if (stack.length !== 1 || root.children.length !== 1 || root.children[0]?.localName !== "feed" || root.text.trim())
    throw new Error("arXiv Atom 文档不完整");
  return root;
}

function childElements(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.localName === name);
}

function firstChild(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((child) => child.localName === name);
}

function deepText(node: XmlNode | undefined): string {
  if (!node) return "";
  const parts = [node.text];
  for (const child of node.children) parts.push(deepText(child));
  return parts.join(" ");
}

function entriesOf(root: XmlNode): XmlNode[] {
  const entries: XmlNode[] = [];
  const visit = (node: XmlNode) => {
    if (node.localName === "entry") {
      entries.push(node);
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return entries;
}

// ---------------------------------------------------------------------------
// Mapping & fetching
// ---------------------------------------------------------------------------

function validHttpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:"
      ? trimmed
      : undefined;
  } catch {
    return undefined;
  }
}

function isoDateFrom(value: string): string | undefined {
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
  if (!match?.[1]) return undefined;
  const date = match[1];
  const parsed = new Date(`${date}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    return undefined;
  }
  return date;
}

function mapEntry(entry: XmlNode): NormalizedPaperCandidate | undefined {
  const title = collapse(deepText(firstChild(entry, "title")));
  if (!title) return undefined;
  const abstract =
    collapse(deepText(firstChild(entry, "summary"))) ||
    collapse(deepText(firstChild(entry, "abstract"))) ||
    undefined;

  const authorNodes = childElements(entry, "author");
  let authors = authorNodes
    .map((author) => collapse(deepText(firstChild(author, "name"))))
    .filter(Boolean);
  if (authors.length === 0) {
    authors = childElements(entry, "creator")
      .map((creator) => collapse(deepText(creator)))
      .filter(Boolean);
  }

  const idText = collapse(deepText(firstChild(entry, "id")));
  const links = childElements(entry, "link");
  const alternateLink = links.find((link) => {
    const href = link.attributes.href ?? "";
    return (
      link.attributes.rel === "alternate" ||
      (!link.attributes.rel && /\/abs\//.test(href))
    );
  });
  const pdfLink = links.find((link) => {
    const href = link.attributes.href ?? "";
    return (
      link.attributes.title?.toLowerCase() === "pdf" ||
      link.attributes.type?.toLowerCase() === "application/pdf" ||
      /\/pdf\//.test(href)
    );
  });

  const arxivId =
    extractArxivId(idText) ??
    extractArxivId(alternateLink?.attributes.href) ??
    extractArxivId(pdfLink?.attributes.href);

  const externalUrl = arxivId
    ? `https://arxiv.org/abs/${arxivId}`
    : (validHttpUrl(alternateLink?.attributes.href) ?? validHttpUrl(idText));
  if (!externalUrl) return undefined;

  const oaPdfUrl = arxivId
    ? `https://arxiv.org/pdf/${arxivId}`
    : validHttpUrl(pdfLink?.attributes.href);

  const publishedAt =
    isoDateFrom(deepText(firstChild(entry, "published"))) ??
    isoDateFrom(deepText(firstChild(entry, "updated")));
  const year = publishedAt
    ? Number.parseInt(publishedAt.slice(0, 4), 10)
    : undefined;

  try {
    const uniqueKey = computeUniqueKey({ arxivId, title });
    const journalDoi = normalizeDoi(deepText(firstChild(entry, "doi")));
    return normalizedPaperCandidate.parse({
      uniqueKey,
      title,
      authors,
      externalUrl,
      rawSource: "arxiv",
      ...(arxivId && journalDoi && { evidence: [arxivRelation(arxivId, journalDoi)] }),
      ...(abstract ? { abstract } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(year !== undefined && Number.isInteger(year) ? { year } : {}),
      ...(arxivId ? { arxivId } : {}),
      ...(oaPdfUrl ? { oaPdfUrl } : {}),
    });
  } catch {
    return undefined;
  }
}

function normalizeLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (!Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(value)));
}

function buildQuery(config: ArxivConfig, input: FetchInput): string {
  const clauses: string[] = [];
  if (config.categories?.length === 1) {
    clauses.push(`cat:${config.categories[0]}`);
  } else if (config.categories && config.categories.length > 1) {
    clauses.push(
      `(${config.categories.map((category) => `cat:${category}`).join(" OR ")})`,
    );
  }
  if (config.query) clauses.push(`(${config.query})`);
  if (input.query?.trim()) clauses.push(`(${input.query.trim()})`);
  if (input.since || input.year) {
    const from =
      input.since?.slice(0, 10).replaceAll("-", "") ?? `${input.year}0101`;
    const to = input.year
      ? `${input.year}1231`
      : new Date().toISOString().slice(0, 10).replaceAll("-", "");
    clauses.push(`submittedDate:[${from}0000 TO ${to}2359]`);
  }
  return clauses.join(" AND ");
}

function buildQueryUrl(
  config: ArxivConfig,
  input: FetchInput,
  limit: number,
): string {
  const url = new URL(API_QUERY_URL);
  url.searchParams.set("search_query", buildQuery(config, input));
  url.searchParams.set("start", "0");
  url.searchParams.set("max_results", String(limit));
  url.searchParams.set("sortBy", "submittedDate");
  url.searchParams.set("sortOrder", "descending");
  return url.toString();
}

async function fetchArxiv(
  config: ArxivConfig,
  input: FetchInput,
): Promise<NormalizedPaperCandidate[]> {
  const limit = normalizeLimit(input.limit);
  const url = buildQueryUrl(config, input, limit);
  const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const response = await outboundFetch(url, {
    headers: {
      Accept: "application/atom+xml, application/xml, text/xml, */*",
      "User-Agent": USER_AGENT,
    },
    signal,
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`arXiv 返回 HTTP ${response.status}`);
  }
  const xml = (await readBounded(response.body, 16 * 1024 * 1024, signal)).toString("utf8");
  const root = parseXml(xml);
  const entries = entriesOf(root);
  input.onScanned?.(entries.length);
  const candidates: NormalizedPaperCandidate[] = [];
  const since = input.since?.slice(0, 10);
  for (const entry of entries) {
    const candidate = mapEntry(entry);
    if (!candidate || isFrontMatter(candidate.title)) continue;
    if (
      input.year !== undefined &&
      candidate.year !== undefined &&
      candidate.year !== input.year
    ) {
      continue;
    }
    if (since && candidate.publishedAt && candidate.publishedAt < since) {
      continue;
    }
    candidates.push(candidate);
  }
  return candidates.slice(0, input.limit ?? candidates.length);
}

function configIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "arXiv 配置无效";
}

export const arxivConnector = {
  type: "arxiv",

  async validate(
    config: Record<string, unknown>,
  ): Promise<ConnectorValidation> {
    const parsed = arxivConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, message: configIssue(parsed.error) };
    }
    try {
      const sample = await fetchArxiv(parsed.data, {
        config: parsed.data,
        limit: 1,
      });
      return {
        ok: sample.length > 0,
        message:
          sample.length > 0
            ? `arXiv 数据源连接正常，返回 ${sample.length} 条样例`
            : "arXiv 请求成功但未返回论文样例",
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
    const parsed = arxivConfigSchema.safeParse(
      input.query && !input.config.categories && !input.config.query
        ? { ...input.config, query: input.query }
        : input.config,
    );
    if (!parsed.success) {
      return Promise.reject(new Error(configIssue(parsed.error)));
    }
    return fetchArxiv(parsed.data, {
      ...input,
      query: parsed.data.query === input.query ? undefined : input.query,
    });
  },
} satisfies SourceConnector;

export default arxivConnector;
