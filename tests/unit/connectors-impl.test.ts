import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DblpBlockedError,
  computeUniqueKey,
  dedupeCandidates,
  getConnector,
  listConnectorTypes,
  normalizeArxivId,
  normalizeDoi,
  normalizeTitle,
  reconstructAbstract,
} from "@/server/connectors";
import {
  openAlexRetryDelayMs,
  parseOpenAlexRetryAfterMs,
} from "@/server/connectors/openalex";
import { normalizedPaperCandidate } from "@/server/connectors/types";
import type { ConnectorType } from "@/shared";

vi.mock("node:timers/promises", { spy: true });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function textResponse(
  body: string,
  status = 200,
  contentType = "text/plain; charset=utf-8",
): Response {
  return new Response(body, {
    status,
    headers: { "content-type": contentType },
  });
}

type FetchHandler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

function mockFetch(handler: FetchHandler) {
  const fn = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const raw =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      return handler(new URL(raw), init);
    },
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

function requestedUrl(call: unknown[]): URL {
  const [input] = call;
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : (input as Request).url;
  return new URL(raw);
}

const openAlexWork = {
  id: "https://openalex.org/W100",
  display_name: "Causal Data Analytics",
  doi: "https://doi.org/10.1234/ABC",
  publication_date: "2024-05-17",
  publication_year: 2024,
  cited_by_count: 42,
  abstract_inverted_index: {
    Data: [0],
    analytics: [1],
    improves: [2],
    "causal,": [3],
    "inference.": [4],
  },
  authorships: [
    { author: { display_name: "Sample Author One" } },
    { author: { display_name: "Sample Author Two" } },
    { raw_author_name: "Third Author" },
  ],
  primary_location: {
    landing_page_url: "https://example.org/causal-data-analysis",
    pdf_url: "https://example.org/legacy.pdf",
  },
  best_oa_location: { pdf_url: "https://example.org/paper.pdf" },
  open_access: { oa_url: "https://example.org/oa" },
};

describe("openalex connector", () => {
  it("fetches works by sourceId, reconstructs abstracts and normalizes metadata", async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({
        meta: { count: 3 },
        results: [
          openAlexWork,
          {
            id: "https://openalex.org/W200",
            display_name: "Arxiv Only Work",
            doi: "https://doi.org/10.48550/arXiv.2401.12345",
            publication_date: "2024-02-01",
            cited_by_count: 0,
            authorships: [{ raw_author_name: "Ada Lovelace" }],
            primary_location: {},
            open_access: { oa_url: "https://arxiv.org/pdf/2401.12345" },
          },
          {
            id: "https://openalex.org/W300",
            display_name: "Filtered By Year",
            publication_date: "2023-12-01",
            publication_year: 2023,
          },
        ],
      }),
    );

    const candidates = await getConnector("openalex").fetchCandidates({
      config: { sourceId: "S4363606243" },
      year: 2024,
      since: "2024-01-01",
      limit: 5,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = requestedUrl(fetchMock.mock.calls[0]!);
    expect(`${sent.origin}${sent.pathname}`).toBe("https://api.openalex.org/works");
    expect(sent.searchParams.get("filter")).toContain(
      "primary_location.source.id:S4363606243",
    );
    expect(sent.searchParams.get("filter")).toContain("publication_year:2024");
    expect(sent.searchParams.get("filter")).toContain(
      "from_publication_date:2024-01-01",
    );
    expect(sent.searchParams.get("per-page")).toBe("5");
    expect(sent.searchParams.get("sort")).toBe("publication_date:desc");

    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({
      uniqueKey: "doi:10.1234/abc",
      title: "Causal Data Analytics",
      authors: ["Sample Author One", "Sample Author Two", "Third Author"],
      abstract: "Data analytics improves causal, inference.",
      publishedAt: "2024-05-17",
      year: 2024,
      doi: "10.1234/abc",
      externalUrl: "https://example.org/causal-data-analysis",
      oaPdfUrl: "https://example.org/paper.pdf",
      citationCount: 42,
      rawSource: "openalex",
    });
    expect(candidates[1]).toMatchObject({
      uniqueKey: "doi:10.48550/arxiv.2401.12345",
      arxivId: "2401.12345",
      doi: "10.48550/arxiv.2401.12345",
      oaPdfUrl: "https://arxiv.org/pdf/2401.12345",
      externalUrl: "https://doi.org/10.48550/arXiv.2401.12345",
      citationCount: 0,
    });
    for (const candidate of candidates) {
      expect(normalizedPaperCandidate.parse(candidate)).toEqual(candidate);
    }
  });

  it("validates config shape and reports upstream HTTP failures without throwing", async () => {
    const connector = getConnector("openalex");
    const fetchMock = mockFetch(() =>
      jsonResponse({ results: [openAlexWork] }),
    );
    const ok = await connector.validate({ sourceId: "S4363606243" });
    expect(ok).toMatchObject({ ok: true, sampleCount: 1 });
    expect(ok.message).toContain("S4363606243");

    const invalid = await connector.validate({ sourceId: "not-a-source" });
    expect(invalid.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const limited = mockFetch(() => textResponse("rate limited", 429));
    const failed = await connector.validate({ sourceId: "S4363606243" });
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain("429");
    expect(limited).toHaveBeenCalledTimes(3);
  });

  it("uses the OpenAlex polite pool mailto and clean User-Agent", async () => {
    vi.stubEnv("OPENALEX_MAILTO", "researcher@example.org");
    const fetchMock = mockFetch(() => jsonResponse({ results: [openAlexWork] }));
    await getConnector("openalex").fetchCandidates({
      config: { sourceId: "S4363606243" },
      limit: 1,
    });
    const sent = requestedUrl(fetchMock.mock.calls[0]!);
    expect(sent.searchParams.get("mailto")).toBe("researcher@example.org");
    const init = fetchMock.mock.calls[0]![1] as RequestInit | undefined;
    expect(
      (init?.headers as Record<string, string>)["User-Agent"],
    ).toBe("Folio/2.0 (mailto:researcher@example.org)");

    vi.stubEnv("OPENALEX_MAILTO", "   ");
    const fallback = mockFetch(() =>
      jsonResponse({ results: [openAlexWork] }),
    );
    await getConnector("openalex").fetchCandidates({
      config: { sourceId: "S4363606243" },
      limit: 1,
    });
    const defaultUrl = requestedUrl(fallback.mock.calls[0]!);
    expect(defaultUrl.searchParams.has("mailto")).toBe(false);
  });

  it("retries HTTP 429 and 503 with Retry-After backoff then succeeds", async () => {
    let attempt = 0;
    const fetchMock = mockFetch(() => {
      attempt++;
      if (attempt === 1) {
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": "1" },
        });
      }
      if (attempt === 2) {
        return new Response("busy", {
          status: 503,
          headers: { "retry-after": "2" },
        });
      }
      return jsonResponse({ results: [openAlexWork] });
    });
    vi.mocked(sleep).mockClear();
    const candidates = await getConnector("openalex").fetchCandidates({
      config: { sourceId: "S4363606243" },
      limit: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(candidates).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("computes bounded exponential and Retry-After delays", () => {
    vi.setSystemTime("2026-10-21T07:27:59Z");
    expect(parseOpenAlexRetryAfterMs("Wed, 21 Oct 2026 07:28:00 GMT")).toBe(1_000);
    expect(parseOpenAlexRetryAfterMs("2")).toBe(2_000);
    expect(parseOpenAlexRetryAfterMs("120")).toBe(10_000);
    expect(parseOpenAlexRetryAfterMs("not-a-date")).toBeUndefined();
    expect(
      parseOpenAlexRetryAfterMs("Wed, 21 Oct 2099 07:28:00 GMT"),
    ).toBe(10_000);
    expect(openAlexRetryDelayMs(0, "1", 0)).toBe(1_000);
    expect(openAlexRetryDelayMs(0, "60", 0)).toBe(10_000);
    expect(openAlexRetryDelayMs(2, null, 0)).toBe(2_000);
    expect(openAlexRetryDelayMs(0, "1", 0, true)).toBe(0);
  });

  it("reconstructs inverted indexes defensively", () => {
    expect(reconstructAbstract(undefined)).toBeUndefined();
    expect(reconstructAbstract({})).toBeUndefined();
    expect(
      reconstructAbstract({ Hello: [2], world: [0, 1] }),
    ).toBe("world world Hello");
    expect(reconstructAbstract(" plain   text ")).toBe("plain text");
  });
});

describe("openreview connector", () => {
  it("queries notes by derived venue invitation and parses v2 content values", async () => {
    const fetchMock = mockFetch(() =>
      jsonResponse({
        notes: [
          {
            id: "abc123",
            forum: "abc123",
            pdate: Date.UTC(2025, 9, 2),
            cdate: Date.UTC(2025, 8, 20),
            content: {
              title: { value: "Disentangling Operator Ability" },
              authors: { value: ["A. Author", "B. Author"] },
              abstract: {
                value: "We study causal\n   inference under AI support.",
              },
              pdf: { value: "/pdf/abc123.pdf" },
              doi: { value: "10.5555/ICLR.2026" },
            },
          },
        ],
      }),
    );

    const candidates = await getConnector("openreview").fetchCandidates({
      config: { groupId: "ICLR.cc" },
      year: 2026,
      limit: 10,
    });

    const sent = requestedUrl(fetchMock.mock.calls[0]!);
    expect(`${sent.origin}${sent.pathname}`).toBe(
      "https://api2.openreview.net/notes",
    );
    expect(sent.searchParams.get("invitation")).toBe(
      "ICLR.cc/2026/Conference/-/Submission",
    );
    expect(sent.searchParams.get("limit")).toBe("10");
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      uniqueKey: "doi:10.5555/iclr.2026",
      title: "Disentangling Operator Ability",
      authors: ["A. Author", "B. Author"],
      abstract: "We study causal inference under AI support.",
      doi: "10.5555/iclr.2026",
      publishedAt: "2025-10-02",
      year: 2025,
      oaPdfUrl: "https://openreview.net/pdf/abc123.pdf",
      externalUrl: "https://openreview.net/forum?id=abc123",
      rawSource: "openreview",
    });
    expect(normalizedPaperCandidate.parse(candidates[0])).toEqual(candidates[0]);
  });

  it("validates config and derives invitations from pinned venue groups", async () => {
    const connector = getConnector("openreview");
    const fetchMock = mockFetch(() =>
      jsonResponse({
        notes: [
          {
            id: "note-2",
            content: {
              title: { value: "Pinned Venue Paper" },
              authors: { value: ["Solo Author"] },
            },
          },
        ],
      }),
    );
    const validated = await connector.validate({
      groupId: "ICLR.cc/2025/Conference",
    });
    expect(validated).toMatchObject({ ok: true, sampleCount: 1 });
    const sent = requestedUrl(fetchMock.mock.calls[0]!);
    expect(sent.searchParams.get("invitation")).toBe(
      "ICLR.cc/2025/Conference/-/Submission",
    );
    expect((await connector.validate({ groupId: "  " })).ok).toBe(false);
  });
});

describe("arxiv connector", () => {
  it("parses multiline Atom entries, namespaces and PDF links safely", async () => {
    const feed = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom"
            xmlns:arxiv="http://arxiv.org/schemas/atom">
        <!-- comment -->
        <title>arXiv Query</title>
        <entry>
          <id>http://arxiv.org/abs/2401.12345v1</id>
          <published>2024-01-15T18:00:00Z</published>
          <title>
            Causal &amp; Disentangled
            Operators
          </title>
          <summary>
            First line
            second line &lt;evidence&gt;.
          </summary>
          <author><name>Ada Lovelace</name></author>
          <author><name>Alan Turing</name></author>
          <arxiv:primary_category term="cs.AI" />
          <link href="http://arxiv.org/abs/2401.12345v1" rel="alternate" type="text/html" />
          <link title="pdf" href="http://arxiv.org/pdf/2401.12345v1" rel="related" type="application/pdf" />
        </entry>
        <entry>
          <id>http://arxiv.org/abs/2301.99999v2</id>
          <published>2023-01-01T00:00:00Z</published>
          <title>Old Paper</title>
          <summary>Old summary.</summary>
          <author><name>Old Author</name></author>
        </entry>
      </feed>`;
    const fetchMock = mockFetch(() =>
      textResponse(feed, 200, "application/atom+xml"),
    );

    const candidates = await getConnector("arxiv").fetchCandidates({
      config: { categories: ["cs.AI", "cs.LG"] },
      year: 2024,
      limit: 5,
    });

    const sent = requestedUrl(fetchMock.mock.calls[0]!);
    expect(`${sent.origin}${sent.pathname}`).toBe(
      "https://export.arxiv.org/api/query",
    );
    expect(sent.searchParams.get("search_query")).toContain("cat:cs.AI");
    expect(sent.searchParams.get("search_query")).toContain("cat:cs.LG");
    expect(sent.searchParams.get("max_results")).toBe("5");
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      uniqueKey: "arxiv:2401.12345",
      title: "Causal & Disentangled Operators",
      abstract: "First line second line <evidence>.",
      authors: ["Ada Lovelace", "Alan Turing"],
      arxivId: "2401.12345",
      publishedAt: "2024-01-15",
      year: 2024,
      externalUrl: "https://arxiv.org/abs/2401.12345",
      oaPdfUrl: "https://arxiv.org/pdf/2401.12345",
      rawSource: "arxiv",
    });
    expect(normalizedPaperCandidate.parse(candidates[0])).toEqual(candidates[0]);
  });

  it("supports free-text query config and validates malformed categories", async () => {
    const connector = getConnector("arxiv");
    const feed = `<feed><entry><id>http://arxiv.org/abs/2402.00001</id>
      <published>2024-02-02T00:00:00Z</published><title>Query Paper</title>
      <summary>Summary.</summary></entry></feed>`;
    const fetchMock = mockFetch(() => textResponse(feed, 200, "application/xml"));
    const validated = await connector.validate({
      query: 'all:"climate"',
    });
    expect(validated).toMatchObject({ ok: true, sampleCount: 1 });
    const sent = requestedUrl(fetchMock.mock.calls[0]!);
    expect(sent.searchParams.get("search_query")).toContain('all:"climate"');
    expect(
      (
        await connector.validate({
          config: { categories: ["not-a-category"] },
        })
      ).ok,
    ).toBe(false);
    expect((await connector.validate({ config: {} })).ok).toBe(false);
  });
});

describe("hf papers connector", () => {
  it("maps Daily Papers JSON to arXiv metadata and OA PDF links", async () => {
    const payload = [
      {
        publishedAt: "2025-02-17T00:00:00.000Z",
        paper: {
          id: "2502.12345",
          title: "Agentic Operator Models",
          authors: [{ name: "Grace Hopper" }, { name: "Alan Kay" }],
          summary: "We build an\n  agentic evaluator.",
          publishedAt: "2025-02-17T00:00:00.000Z",
          upvotes: 42,
          githubRepo: "example/repo",
        },
        numComments: 3,
      },
    ];
    const fetchMock = mockFetch(() => jsonResponse(payload));

    const candidates = await getConnector("hf_papers").fetchCandidates({
      config: {
        endpoint: "https://huggingface.co/api/daily_papers",
        limit: 50,
      },
      limit: 2,
    });
    const sent = requestedUrl(fetchMock.mock.calls[0]!);
    expect(`${sent.origin}${sent.pathname}`).toBe(
      "https://huggingface.co/api/daily_papers",
    );
    expect(sent.searchParams.get("limit")).toBe("2");
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      uniqueKey: "arxiv:2502.12345",
      arxivId: "2502.12345",
      title: "Agentic Operator Models",
      authors: ["Grace Hopper", "Alan Kay"],
      abstract: "We build an agentic evaluator.",
      publishedAt: "2025-02-17",
      year: 2025,
      oaPdfUrl: "https://arxiv.org/pdf/2502.12345",
      externalUrl: "https://arxiv.org/abs/2502.12345",
      rawSource: "hf_papers",
    });
    expect(normalizedPaperCandidate.parse(candidates[0])).toEqual(candidates[0]);
  });

  it("rejects non-HuggingFace endpoints and reports invalid responses", async () => {
    const connector = getConnector("hf_papers");
    const fetchMock = mockFetch(() => jsonResponse([]));
    expect(
      (
        await connector.validate({
          endpoint: "https://evil.example/api/daily_papers",
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await connector.validate({
          endpoint: "http://huggingface.co/api/daily_papers",
        })
      ).ok,
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    mockFetch(() => jsonResponse({ unexpected: true }));
    const badShape = await connector.validate({
      endpoint: "https://huggingface.co/api/daily_papers",
    });
    expect(badShape.ok).toBe(false);
    expect(badShape.message).toContain("不是论文数组");
  });
});

describe("dblp connector", () => {
  it("surfaces Anubis HTTP 202 as a clear structured diagnostic error", async () => {
    const anubisHtml = `<!doctype html><html><head><title>Making sure you're not a bot!</title></head><body><h1>Anubis</h1><p>bot verification challenge</p></body></html>`;
    mockFetch(() => textResponse(anubisHtml, 202, "text/html"));
    const connector = getConnector("dblp");
    const validation = await connector.validate({ venueKey: "conf/clim" });
    expect(validation.ok).toBe(false);
    expect(validation.message).toMatch(/Anubis/i);
    expect(validation.message).toMatch(/202/);
    expect(validation.message).toMatch(/BLOCKED/);
    expect(validation.sampleCount).toBeUndefined();

    mockFetch(() => textResponse(anubisHtml, 202, "text/html"));
    try {
      await connector.fetchCandidates({ config: { venueKey: "conf/clim" } });
      expect.unreachable("DBLP Anubis response must throw");
    } catch (error) {
      expect(error).toBeInstanceOf(DblpBlockedError);
      const blocked = error as DblpBlockedError;
      expect(blocked.status).toBe(202);
      expect(blocked.code).toBe("DBLP_ANUBIS_BLOCKED");
      expect(blocked.diagnostic).toMatchObject({
        connector: "dblp",
        code: "DBLP_ANUBIS_CHALLENGE",
        venueKey: "conf/clim",
        httpStatus: 202,
        retryable: true,
      });
      expect(blocked.message).toMatch(/Anubis/i);
    }
  });

  it("never hangs past the configured timeout", async () => {
    vi.useFakeTimers();
    const fetch = mockFetch(() => new Promise<Response>(() => {}));
    const pending = getConnector("dblp").validate({
      venueKey: "conf/clim",
      timeoutMs: 100,
    });
    const signal = fetch.mock.calls[0]![1]!.signal;
    await vi.advanceTimersByTimeAsync(99);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    const validation = await pending;
    expect(validation.ok).toBe(false);
    expect(validation.message).toMatch(/超时/);
  });

  it("queries by venue key and maps successful JSON hits", async () => {
    const payload = {
      result: {
        hits: {
          hit: {
            info: {
              title: "Generative AI in Model Assessment.",
              authors: {
                author: [{ text: "Alice Zhang" }, { text: "Bob Li" }],
              },
              year: "2024",
              venue: "CLIM",
              ee: "https://doi.org/10.1007/978-3-031-00001-1",
              key: "conf/clim/Zhang2024",
            },
          },
        },
      },
    };
    const fetchMock = mockFetch(() => jsonResponse(payload));
    const connector = getConnector("dblp");
    const candidates = await connector.fetchCandidates({
      config: { venueKey: "conf/clim" },
      year: 2024,
      limit: 3,
    });
    const sent = requestedUrl(fetchMock.mock.calls[0]!);
    expect(`${sent.origin}${sent.pathname}`).toBe(
      "https://dblp.org/search/publ/api",
    );
    expect(sent.searchParams.get("q")).toContain("streamid:conf/clim:");
    expect(sent.searchParams.get("q")).toContain("year:2024:");
    expect(sent.searchParams.get("h")).toBe("3");
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      uniqueKey: "doi:10.1007/978-3-031-00001-1",
      title: "Generative AI in Model Assessment",
      authors: ["Alice Zhang", "Bob Li"],
      publishedAt: "2024-01-01",
      year: 2024,
      doi: "10.1007/978-3-031-00001-1",
      externalUrl: "https://doi.org/10.1007/978-3-031-00001-1",
      rawSource: "dblp",
    });

    const validation = await connector.validate({ venueKey: "conf/clim" });
    expect(validation).toMatchObject({ ok: true, sampleCount: 1 });
    expect((await connector.validate({ venueKey: "not-a-key" })).ok).toBe(false);
  });
});

describe("custom url connector", () => {
  const html = `<!doctype html>
    <html>
      <head>
        <title>Ignored Title</title>
        <meta property="og:title" content="Fallback Title">
        <meta name="citation_title" content="A &amp; B Study">
        <meta name="citation_author" content="Jane Doe">
        <meta name="citation_author" content="John Roe">
        <meta name="citation_doi" content="https://doi.org/10.1234/XYZ">
        <meta name="citation_pdf_url" content="/pdfs/paper.pdf">
        <meta property="og:description" content="Line one
          line two">
        <meta name="citation_publication_date" content="2024/5/1">
        <link rel="canonical" href="https://example.org/paper">
      </head>
      <body><script>const fake = '<meta name="citation_title" content="Evil">';</script></body>
    </html>`;

  it("extracts citation and OpenGraph metadata with relative PDF resolution", async () => {
    const fetchMock = mockFetch(() =>
      textResponse(html, 200, "text/html; charset=utf-8"),
    );
    const candidates = await getConnector("custom_url").fetchCandidates({
      config: { url: "https://example.org/papers/123" },
      limit: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      uniqueKey: "doi:10.1234/xyz",
      title: "A & B Study",
      authors: ["Jane Doe", "John Roe"],
      abstract: "Line one line two",
      doi: "10.1234/xyz",
      oaPdfUrl: "https://example.org/pdfs/paper.pdf",
      publishedAt: "2024-05-01",
      year: 2024,
      externalUrl: "https://example.org/papers/123",
      rawSource: "custom_url",
    });
    expect(normalizedPaperCandidate.parse(candidates[0])).toEqual(candidates[0]);

    const validation = await getConnector("custom_url").validate({
      url: "https://example.org/papers/123",
    });
    expect(validation).toMatchObject({ ok: true, sampleCount: 1 });
  });

  it("falls back to OpenGraph/link metadata and supports arxiv pages", async () => {
    const page = `<html><head>
      <meta property="og:title" content="OG Paper">
      <meta property="og:description" content="OG abstract">
      <meta property="og:url" content="https://arxiv.org/abs/2401.12345">
      <meta property="article:published_time" content="2024-01-15T10:00:00Z">
      <link rel="alternate" type="application/pdf" href="https://arxiv.org/pdf/2401.12345">
    </head></html>`;
    mockFetch(() => textResponse(page, 200, "text/html"));
    const candidates = await getConnector("custom_url").fetchCandidates({
      config: { url: "https://arxiv.org/abs/2401.12345" },
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      title: "OG Paper",
      abstract: "OG abstract",
      arxivId: "2401.12345",
      uniqueKey: "arxiv:2401.12345",
      oaPdfUrl: "https://arxiv.org/pdf/2401.12345",
      publishedAt: "2024-01-15",
      year: 2024,
    });
  });

  it("rejects unsafe urls and handles HTTP errors, timeouts and empty metadata", async () => {
    const connector = getConnector("custom_url");
    expect(
      (await connector.validate({ url: "javascript:alert(1)" })).ok,
    ).toBe(false);
    expect(
      (await connector.validate({ url: "http://127.0.0.1/private" })).ok,
    ).toBe(false);

    mockFetch(() => textResponse("not found", 404, "text/plain"));
    const missing = await connector.validate({
      url: "https://example.org/missing",
    });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain("404");

    mockFetch(
      () => new Promise<Response>(() => {}),
    );
    const timedOut = await connector.validate({
      url: "https://example.org/slow",
      timeoutMs: 100,
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.message).toMatch(/超时/);

    mockFetch(() =>
      textResponse("<html><head></head><body>No metadata</body></html>", 200, "text/html"),
    );
    const empty = await connector.validate({ url: "https://example.org/plain" });
    expect(empty.ok).toBe(false);
    expect(empty.sampleCount).toBe(0);
    expect(empty.message).toContain("元数据");
  });
});

describe("dedupe utilities", () => {
  it("computes deterministic unique keys with doi > arxiv > title priority", () => {
    expect(normalizeDoi("https://doi.org/10.1000/ABC")).toBe("10.1000/abc");
    expect(normalizeDoi("doi: 10.1000/ABC.")).toBe("10.1000/abc");
    expect(normalizeArxivId("arXiv:2401.12345v2")).toBe("2401.12345");
    expect(normalizeArxivId("https://arxiv.org/pdf/2401.12345v1.pdf")).toBe(
      "2401.12345",
    );
    expect(
      computeUniqueKey({
        doi: "https://doi.org/10.1000/ABC",
        arxivId: "2401.12345",
        title: "Ignored",
      }),
    ).toBe("doi:10.1000/abc");
    expect(
      computeUniqueKey({
        arxivId: "https://arxiv.org/abs/2401.12345v2",
        title: "Ignored",
      }),
    ).toBe("arxiv:2401.12345");
    expect(computeUniqueKey("10.1000/ABC", "2401.12345", "Ignored")).toBe(
      "doi:10.1000/abc",
    );
    expect(computeUniqueKey(undefined, "2401.12345", "Ignored")).toBe(
      "arxiv:2401.12345",
    );
    const first = computeUniqueKey({ title: "  Operator,  Ability: A Study! " });
    const second = computeUniqueKey({ title: "operator ability a study" });
    expect(first).toBe(second);
    expect(first).toMatch(/^title:[0-9a-f]{40}$/);
    expect(normalizeTitle("  Operator,\n Ability! ")).toBe("operator ability");
    expect(() => computeUniqueKey({ title: "   " })).toThrow();
  });

  it("merges duplicates deterministically while preserving the richest metadata", () => {
    const base = {
      uniqueKey: "doi:10.1000/abc",
      title: "Operator Ability",
      externalUrl: "https://example.org/paper",
      doi: "10.1000/abc",
    };
    const withPdf = normalizedPaperCandidate.parse({
      ...base,
      authors: ["A"],
      oaPdfUrl: "https://example.org/paper.pdf",
      citationCount: 5,
      rawSource: "openalex",
    });
    const withAbstract = normalizedPaperCandidate.parse({
      ...base,
      authors: ["A", "B"],
      abstract: "Longer abstract",
      citationCount: 12,
      rawSource: "dblp",
    });
    const withDate = normalizedPaperCandidate.parse({
      ...base,
      authors: [],
      abstract: "Short",
      citationCount: 3,
      publishedAt: "2024-01-15",
      rawSource: "openreview",
    });
    const other = normalizedPaperCandidate.parse({
      uniqueKey: "arxiv:2401.12345",
      title: "Other Paper",
      authors: [],
      arxivId: "2401.12345",
      externalUrl: "https://arxiv.org/abs/2401.12345",
      rawSource: "arxiv",
    });

    const merged = dedupeCandidates([withPdf, withAbstract, withDate, other]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      uniqueKey: "doi:10.1000/abc",
      title: "Operator Ability",
      authors: ["A", "B"],
      abstract: "Longer abstract",
      oaPdfUrl: "https://example.org/paper.pdf",
      citationCount: 12,
      publishedAt: "2024-01-15",
      year: 2024,
      externalUrl: "https://example.org/paper",
      rawSource: "openalex",
    });
    expect(merged[1].uniqueKey).toBe("arxiv:2401.12345");
    expect(normalizedPaperCandidate.parse(merged[0])).toEqual(merged[0]);
    expect(dedupeCandidates(merged)).toEqual(merged);
    expect(dedupeCandidates([])).toEqual([]);
  });
});

describe("connector registry", () => {
  it("exposes all six connectors through a deterministic registry", () => {
    const types = listConnectorTypes();
    expect(types).toEqual([
      "openalex",
      "dblp",
      "openreview",
      "arxiv",
      "hf_papers",
      "custom_url",
    ]);
    for (const type of types) {
      const connector = getConnector(type);
      expect(connector.type).toBe(type);
      expect(getConnector(type)).toBe(connector);
      expect(typeof connector.validate).toBe("function");
      expect(typeof connector.fetchCandidates).toBe("function");
    }
    expect(() => getConnector("unknown" as ConnectorType)).toThrow(
      /未知连接器类型/,
    );
  });

  it("rejects invalid configs without any network request", async () => {
    const fetchMock = mockFetch(() => {
      throw new Error("network should not be called");
    });
    const invalidConfigs: Array<[ConnectorType, Record<string, unknown>]> = [
      ["openalex", {}],
      ["openalex", { sourceId: "12345" }],
      ["openreview", {}],
      ["arxiv", {}],
      ["arxiv", { categories: ["cs.ai"] }],
      ["hf_papers", { endpoint: "https://example.org/api/daily_papers" }],
      ["hf_papers", { endpoint: "https://huggingface.co/api/daily_papers", limit: 0 }],
      ["dblp", {}],
      ["dblp", { venueKey: "clim" }],
      ["custom_url", {}],
      ["custom_url", { url: "javascript:alert(1)" }],
    ];
    for (const [type, config] of invalidConfigs) {
      const result = await getConnector(type).validate(config);
      expect(result.ok, `${type} ${JSON.stringify(config)}`).toBe(false);
      expect(result.message.length).toBeGreaterThan(0);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
