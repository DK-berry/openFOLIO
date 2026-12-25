import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { GET as jobsRoute } from "@/app/api/jobs/route";
import { POST as syncRoute } from "@/app/api/radar/sync/route";
import { getConnector, listConnectorTypes } from "@/server/connectors/registry";
import { repository } from "@/server/db";
import { radarItems } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import type { Repository } from "@/server/db";
import { seedTestWorkspace } from "./fixtures/workspace";
import { syncResult } from "@/server/pipeline/radar-sync";
import { job, radarItem, type Venue } from "@/shared";

const dir = mkdtempSync(join(tmpdir(), "folio-sync-integration-"));
process.env.FOLIO_DB_PATH = join(dir, "app.db");

beforeAll(() => {
  seedTestWorkspace();
  const repo = repository();
  const hfPapers = repo.listVenues().find((venue) => venue.abbr === "HF Papers");
  if (hfPapers && !hfPapers.enabled) {
    repo.updateVenue(hfPapers.id, { enabled: true });
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(() => {
  repository().close();
  rmSync(dir, { recursive: true, force: true });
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

type FetchHandler = (
  url: URL,
  init?: RequestInit,
) => Response | Promise<Response>;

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

function syncRequest(body: object): Request {
  return new Request("http://localhost/api/radar/sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ async: false, ...body }),
  });
}

const openAlexMatched = {
  id: "https://openalex.org/W6001",
  display_name: "Information Retrieval with Graph Analysis",
  doi: "https://doi.org/10.5555/openalex.2026",
  publication_date: "2026-03-10",
  publication_year: 2026,
  cited_by_count: 17,
  abstract_inverted_index: {
    We: [0],
    model: [1],
    knowledge: [2],
    state: [3],
    and: [4],
    cognitive: [5],
    structure: [6],
    for: [7],
    "operators.": [8],
  },
  authorships: [{ author: { display_name: "Ada Lovelace" } }],
  primary_location: { landing_page_url: "https://example.org/openalex-kt" },
  best_oa_location: { pdf_url: "https://example.org/openalex-kt.pdf" },
};

const openAlexNoise = {
  id: "https://openalex.org/W6002",
  display_name: "泛化的设备管理平台介绍",
  doi: "https://doi.org/10.5555/openalex.noise",
  publication_date: "2026-03-11",
  publication_year: 2026,
  cited_by_count: 3,
  abstract_inverted_index: {
    Campus: [0],
    platform: [1],
    overview: [2],
    without: [3],
    evaluation: [4],
  },
  authorships: [{ author: { display_name: "Noise Author" } }],
  primary_location: { landing_page_url: "https://example.org/noise" },
};

const dblpPayload = {
  result: {
    hits: {
      hit: {
        info: {
          title: "Index Construction in Document Retrieval.",
          authors: {
            author: [{ text: "Li Wei" }, { text: "Zhang Min" }],
          },
          year: "2026",
          venue: "CLIM",
          ee: "https://doi.org/10.5555/dblp.2026",
          key: "conf/clim/Li2026",
        },
      },
    },
  },
};

const openReviewPayload = {
  notes: [
    {
      id: "or-sub-1",
      forum: "or-sub-1",
      pdate: Date.UTC(2026, 1, 15),
      content: {
        title: {
          value: "Process Reward Model for Agentic Reinforcement Learning",
        },
        authors: { value: ["Grace Hopper", "Alan Kay"] },
        abstract: {
          value:
            "We study test-time compute and process reward model for agentic RL.",
        },
        pdf: { value: "/pdf/or-sub-1.pdf" },
        doi: { value: "10.5555/openreview.2026" },
      },
    },
  ],
};

const arxivFeed = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <id>http://arxiv.org/abs/2602.00001v1</id>
      <published>2026-02-10T00:00:00Z</published>
      <title>
        Dynamic Causal Inference for Search Evaluation
      </title>
      <summary>
        We study AI intervention and counterfactual evaluation
        in climate.
      </summary>
      <author><name>Alex Example</name></author>
      <link href="http://arxiv.org/abs/2602.00001v1" rel="alternate" type="text/html" />
      <link title="pdf" href="http://arxiv.org/pdf/2602.00001v1" rel="related" type="application/pdf" />
    </entry>
  </feed>`;

const hfPayload = [
  {
    publishedAt: "2026-02-20T00:00:00.000Z",
    paper: {
      id: "2602.00002",
      title:
        "Document Retrieval Process Assessment with Evidence-Centered Design",
      authors: [{ name: "Min Zhang" }],
      summary:
        "We design simulation-based assessment with response process evidence.",
      publishedAt: "2026-02-20T00:00:00.000Z",
    },
  },
];

function selectedVenueIds(): {
  repo: Repository;
  byAbbr: Map<string, Venue>;
} {
  const repo = repository();
  const byAbbr = new Map(repo.listVenues().map((venue) => [venue.abbr, venue]));
  return { repo, byAbbr };
}

it("wires real registry connectors through POST /api/radar/sync into radar_items and jobs", async () => {
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  const { repo, byAbbr } = selectedVenueIds();
  expect(listConnectorTypes()).toEqual([
    "openalex",
    "dblp",
    "openreview",
    "arxiv",
    "hf_papers",
    "custom_url",
  ]);
  for (const type of listConnectorTypes()) {
    expect(getConnector(type).type).toBe(type);
  }
  const abbrs = ["NeurIPS", "CLIM", "ICLR", "arXiv", "HF Papers"];
  const selected = abbrs.map((abbr) => {
    const venue = byAbbr.get(abbr);
    expect(venue, abbr).toBeDefined();
    return venue!;
  });
  expect(new Set(selected.map((venue) => venue.connectorType))).toEqual(
    new Set(["openalex", "dblp", "openreview", "arxiv", "hf_papers"]),
  );

  const fetchMock = mockFetch((url) => {
    if (url.hostname === "api.openalex.org") {
      return jsonResponse({ results: [openAlexMatched, openAlexNoise] });
    }
    if (url.hostname === "dblp.org") return jsonResponse(dblpPayload);
    if (url.hostname === "api2.openreview.net") {
      return jsonResponse(openReviewPayload);
    }
    if (url.hostname === "export.arxiv.org") {
      return textResponse(arxivFeed, 200, "application/atom+xml");
    }
    if (url.hostname === "huggingface.co") return jsonResponse(hfPayload);
    throw new Error(`Unexpected HTTP request: ${url.toString()}`);
  });

  const response = await syncRoute(
    syncRequest({
      venueIds: selected.map((venue) => venue.id),
      year: 2026,
      limit: 10,
      useLlm: false,
    }),
  );
  expect(response.status).toBe(200);
  const result = syncResult.parse(await response.json());
  expect(result).toMatchObject({
    fetched: 6,
    filtered: 1,
    inserted: 5,
    updated: 0,
    job: {
      kind: "fetch",
      status: "succeeded",
      attempts: 1,
      lastError: null,
      payload: {
        source: "connectors",
        year: 2026,
        limit: 10,
        useLlm: false,
        fetched: 6,
        filtered: 1,
        inserted: 5,
        updated: 0,
        duplicates: 0,
        failedVenueIds: [],
        scoring: { llmScored: 0, failedBatches: 0 },
      },
    },
  });

  expect(fetchMock).toHaveBeenCalledTimes(5);
  const requested = fetchMock.mock.calls.map((call) => requestedUrl(call));
  expect(requested.map((url) => url.hostname).sort()).toEqual(
    [
      "api.openalex.org",
      "api2.openreview.net",
      "dblp.org",
      "export.arxiv.org",
      "huggingface.co",
    ].sort(),
  );
  const openAlexUrl = requested.find(
    (url) => url.hostname === "api.openalex.org",
  )!;
  expect(openAlexUrl.searchParams.get("filter")).toContain(
    "publication_year:2026",
  );
  expect(openAlexUrl.searchParams.get("search")).toContain(
    '"information retrieval"',
  );
  expect(openAlexUrl.searchParams.get("search")!.split(" OR ").length).toBeLessThanOrEqual(8);
  expect(openAlexUrl.searchParams.get("filter")).not.toContain(
    "from_publication_date",
  );
  const dblpUrl = requested.find((url) => url.hostname === "dblp.org")!;
  expect(dblpUrl.searchParams.get("q")).toContain("streamid:conf/clim:");
  expect(dblpUrl.searchParams.get("q")).toContain("year:2026:");
  const openReviewUrl = requested.find(
    (url) => url.hostname === "api2.openreview.net",
  )!;
  expect(openReviewUrl.searchParams.get("invitation")).toBe(
    "ICLR.cc/2026/Conference/-/Submission",
  );
  const arxivUrl = requested.find(
    (url) => url.hostname === "export.arxiv.org",
  )!;
  expect(arxivUrl.searchParams.get("search_query")).toContain("cat:cs.AI");
  expect(arxivUrl.searchParams.get("search_query")).toContain(
    'ti:"information retrieval" OR abs:"information retrieval"',
  );
  const hfUrl = requested.find((url) => url.hostname === "huggingface.co")!;
  expect(hfUrl.searchParams.get("limit")).toBe("50");

  const radar = repo.listRadar();
  expect(radar).toHaveLength(5);
  const byTitle = new Map(radar.map((item) => [item.title, item]));
  const expected = [
    ["NeurIPS", "Information Retrieval with Graph Analysis"],
    ["CLIM", "Index Construction in Document Retrieval"],
    ["ICLR", "Process Reward Model for Agentic Reinforcement Learning"],
    [
      "arXiv",
      "Dynamic Causal Inference for Search Evaluation",
    ],
    [
      "HF Papers",
      "Document Retrieval Process Assessment with Evidence-Centered Design",
    ],
  ] as const;
  for (const [abbr, title] of expected) {
    const item = byTitle.get(title);
    expect(item, title).toBeDefined();
    expect(item!.venueId).toBe(byAbbr.get(abbr)!.id);
  }
  expect(byTitle.has("泛化的设备管理平台介绍")).toBe(false);
  expect(
    byTitle.get("Information Retrieval with Graph Analysis"),
  ).toMatchObject({
    doi: "10.5555/openalex.2026",
    citationCount: 17,
    publishedAt: "2026-03-10",
    triageStatus: "new",
    authors: ["Ada Lovelace"],
  });
  for (const item of radar) {
    expect(radarItem.parse(item)).toEqual(item);
    expect(item.aiScore).toBeGreaterThan(0);
    expect(item.aiTldr).toBe("");
    expect(item.aiTransferNote).toBe("");
    expect(item.matchedDirectionIds.length).toBeGreaterThan(0);
  }

  const jobs = job.array().parse(await (await jobsRoute()).json());
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({
    kind: "fetch",
    status: "succeeded",
    attempts: 1,
    lastError: null,
    payload: {
      source: "connectors",
      year: 2026,
      limit: 10,
      useLlm: false,
      fetched: 6,
      filtered: 1,
      inserted: 5,
      updated: 0,
      duplicates: 0,
      failedVenueIds: [],
      scoring: {
        model: null,
        tokens: 0,
        llmScored: 0,
        failedBatches: 0,
        heuristic: 5,
      },
    },
  });
  expect(jobs[0].payload.venueIds).toEqual(
    expect.arrayContaining(selected.map((venue) => venue.id)),
  );
});

it("re-syncs through the real registry with LLM scoring, upserts and preserves triage state", async () => {
  const { repo, byAbbr } = selectedVenueIds();
  const neurips = byAbbr.get("NeurIPS")!;
  const cognitive = repo
    .listDirections()
    .find((direction) => direction.slug === "graph-analysis")!;
  const item = repo
    .listRadar()
    .find(
      (entry) => entry.title === "Information Retrieval with Graph Analysis",
    )!;
  repo.triage(item.id, "snoozed");

  vi.stubEnv("AI_API_KEY", "test-key");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("AI_BASE_URL", "https://model.example.test/v1");
  vi.stubEnv("AI_MODEL_FAST", "fast-model");
  vi.stubEnv("AI_MODEL_STRONG", "strong-model");

  const assessment = {
    aiScore: 97,
    aiTldr: "追踪文档的索引状态与图分析。",
    aiTransferNote: "可用于诊断观测过程并生成检索索引。",
    matchedDirectionIds: [cognitive.id],
  };
  let modelCall: { url: URL; body: string } | undefined;
  const fetchMock = mockFetch((url, init) => {
    if (url.hostname === "api.openalex.org") {
      return jsonResponse({
        results: [{ ...openAlexMatched, cited_by_count: 99 }],
      });
    }
    if (url.hostname === "model.example.test") {
      modelCall = {
        url,
        body: typeof init?.body === "string" ? init.body : "",
      };
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                results: [{ index: 0, ...assessment }],
              }),
            },
          },
        ],
        usage: { total_tokens: 77 },
      });
    }
    throw new Error(`Unexpected HTTP request: ${url.toString()}`);
  });

  const response = await syncRoute(
    syncRequest({
      venueIds: [neurips.id],
      since: "2026-03-01",
      limit: 1,
      useLlm: true,
    }),
  );
  expect(response.status).toBe(200);
  const result = syncResult.parse(await response.json());
  expect(result).toMatchObject({
    fetched: 1,
    filtered: 0,
    inserted: 1,
    updated: 0,
    scoringMode: "llm",
    keptHigh: 1,
    job: {
      kind: "fetch",
      status: "succeeded",
      payload: {
        scoring: {
          model: "fast-model",
          tokens: 77,
          llmScored: 1,
          failedBatches: 0,
          heuristic: 0,
        },
      },
    },
  });

  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(modelCall?.url.pathname).toBe("/v1/chat/completions");
  const requestBody = JSON.parse(modelCall?.body ?? "{}") as {
    model?: string;
    messages?: Array<{ role: string; content: string }>;
  };
  expect(requestBody.model).toBe("fast-model");
  const userPrompt = JSON.parse(
    requestBody.messages?.find((message) => message.role === "user")?.content ??
      "{}",
  ) as {
    research_profile?: { markdown: string };
    directions?: Array<{ id: string; rubricPrompt: string }>;
  };
  expect(userPrompt.research_profile?.markdown).toContain("示例研究者");
  expect(
    userPrompt.directions?.find((direction) => direction.id === cognitive.id)
      ?.rubricPrompt,
  ).toBe(cognitive.rubricPrompt);

  const updated = repo.getRadar(item.id)!;
  expect(updated).toMatchObject({
    id: item.id,
    venueId: neurips.id,
    triageStatus: "snoozed",
    citationCount: 99,
    aiScore: 95,
    aiTldr: assessment.aiTldr,
    aiTransferNote: assessment.aiTransferNote,
    matchedDirectionIds: [cognitive.id],
  });
  expect(repo.listRadar()).toHaveLength(5);
});

it("records a failed real connector venue without aborting healthy sources", async () => {
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  const { repo, byAbbr } = selectedVenueIds();
  const clim = byAbbr.get("CLIM")!;
  const arxiv = byAbbr.get("arXiv")!;
  const fetchMock = mockFetch((url) => {
    if (url.hostname === "dblp.org") {
      return textResponse(
        "<html><head><title>Making sure you're not a bot!</title></head><body>Anubis</body></html>",
        202,
        "text/html",
      );
    }
    if (url.hostname === "api.crossref.org")
      return new Response(null, { status: 403 });
    if (url.hostname === "export.arxiv.org") {
      return textResponse(arxivFeed, 200, "application/atom+xml");
    }
    throw new Error(`Unexpected HTTP request: ${url.toString()}`);
  });

  const response = await syncRoute(
    syncRequest({
      venueIds: [clim.id, arxiv.id],
      year: 2026,
      limit: 5,
      useLlm: false,
    }),
  );
  expect(response.status).toBe(200);
  const result = syncResult.parse(await response.json());
  expect(result).toMatchObject({
    fetched: 1,
    filtered: 0,
    inserted: 0,
    updated: 1,
    job: {
      status: "succeeded",
      lastError: null,
      payload: { failedVenueIds: [clim.id] },
    },
  });
  expect(
    fetchMock.mock.calls.map((call) => requestedUrl(call).hostname).sort(),
  ).toEqual(["api.crossref.org", "dblp.org", "export.arxiv.org"]);
  expect(
    repo
      .listRadar()
      .find(
        (entry) =>
          entry.title ===
          "Dynamic Causal Inference for Search Evaluation",
      ),
  ).toBeDefined();
});

it("keeps recent closed M&D articles, accounts for frontmatter, stale and zero-match rows, and supports backfills", async () => {
  const { repo, byAbbr } = selectedVenueIds();
  const venueIds = [byAbbr.get("M&D")!.id];
  const today = new Date().toISOString().slice(0, 10);
  const article = {
    display_name: "Sequencing query expansions in search",
    publication_date: today,
    doi: "https://doi.org/10.5555/query-expansion",
    abstract:
      "We compared independent performance in a randomized experiment.",
    open_access: { is_oa: false },
  };
  const old = {
    ...article,
    publication_date: "2020-01-01",
    publication_year: 2020,
    doi: "https://doi.org/10.5555/archive",
  };
  const fetchMock = mockFetch(() =>
    jsonResponse({
      results: [
        article,
        { ...article, display_name: "Editorial Board" },
        old,
        {
          ...article,
          display_name: "Campus platform",
          abstract: "Overview",
          doi: "https://doi.org/10.5555/noise",
        },
      ],
    }),
  );
  const result = syncResult.parse(
    await (await syncRoute(syncRequest({ venueIds, useLlm: false }))).json(),
  );
  const url = requestedUrl(fetchMock.mock.calls[0]);
  expect(url.searchParams.get("search")).toContain("information retrieval");
  expect(url.searchParams.get("filter")).toContain("from_publication_date:");
  expect(url.searchParams.get("filter")).not.toContain("is_oa");
  const telemetry = {
    scanned: 4,
    filtered: 3,
    keptHigh: 1,
    keptMedium: 0,
    keptLow: 0,
    scoringMode: "rules",
    failedVenues: [],
  };
  expect(result).toMatchObject({ ...telemetry, job: { payload: telemetry } });
  expect(
    repo.listRadar().find((item) => item.doi === "10.5555/query-expansion"),
  ).toMatchObject({ oaPdfUrl: null, abstract: article.abstract });
  expect(repo.listRadar().some((item) => item.doi === "10.5555/archive")).toBe(
    false,
  );
  await syncRoute(syncRequest({ venueIds, year: 2020, useLlm: false }));
  const archived = repo.listRadar().find((item) => item.doi === "10.5555/archive");
  expect(archived).toBeDefined();
  repo.db.update(radarItems)
    .set({ externalUrl: "/legacy", oaPdfUrl: "file:///tmp/paper.pdf" })
    .where(eq(radarItems.id, archived!.id))
    .run();
  await syncRoute(syncRequest({ venueIds, year: 2020, useLlm: false }));
  expect(repo.getRadar(archived!.id)?.externalUrl).toBe("https://doi.org/10.5555/archive");
});

it("checks the HF pool before limiting and distinguishes overflow from noise", async () => {
  const { byAbbr } = selectedVenueIds();
  const venueIds = [byAbbr.get("HF Papers")!.id];
  const makePaper = (id: string, title: string, summary: string) => ({
    paper: { ...hfPayload[0].paper, id, title, summary },
  });
  mockFetch(() =>
    jsonResponse([
      makePaper("2602.22220", "Editorial Board", "Information Retrieval"),
      makePaper("2602.22221", "JADE", "Spatial transcriptomics"),
      makePaper("2602.22222", "Information Retrieval", "A replication experiment"),
      makePaper(
        "2602.22223",
        "Information Retrieval and Diagnosis",
        "A replication experiment",
      ),
    ]),
  );
  const response = await syncRoute(
    syncRequest({ venueIds, year: 2026, limit: 1, useLlm: false }),
  );
  expect(await response.json()).toMatchObject({
    scanned: 4,
    filtered: 2,
    inserted: 1,
    keptHigh: 1,
    job: { payload: { overLimit: 1 } },
  });
});
