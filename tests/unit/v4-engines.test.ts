import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { observedOptions } from "../fixtures/observed-pdf";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as database from "@/server/db";
import {
  highlights,
  newsItems,
  notes,
  paperMatrixRows,
  scholars,
} from "@/server/db/schema";
import {
  directionInput,
  paperInput,
  radarInput,
  scholar,
  venueInput,
} from "@/shared";
import {
  matrixRow,
  scholarGraphResponse,
  synthesisResponse,
} from "@/shared/v4";
import { enrichScholarLinks } from "@/server/social";
import { registerRadarHooks } from "@/server/pipeline/ports";
import {
  NEWS_CATEGORIES,
  NEWS_SOURCES,
  newsResponseV6,
  parseHackerNews,
  parseRssOrAtom,
} from "@/server/news";
import { POST as refreshNewsRoute } from "@/app/api/news/refresh/route";
import { GET as getNewsRoute } from "@/app/api/news/route";
import { GET as getGraphRoute, POST as rebuildGraphRoute } from "@/app/api/scholars/graph/route";
import { PATCH as patchLinksRoute } from "@/app/api/scholars/[openAlexId]/links/route";
import { POST as enrichOneRoute } from "@/app/api/scholars/[openAlexId]/enrich/route";
import { POST as enrichAllRoute } from "@/app/api/scholars/enrich-all/route";
import { POST as triageRoute } from "@/app/api/radar/[id]/triage/route";
import { POST as extractMatrixRoute } from "@/app/api/matrix/extract/route";
import { GET as getMatrixRoute } from "@/app/api/matrix/route";
import { PATCH as patchMatrixRoute } from "@/app/api/matrix/[paperId]/route";
import { GET as exportMatrixRoute } from "@/app/api/matrix/export/route";
import { POST as synthesisRoute } from "@/app/api/synthesis/route";

let repo: database.Repository;
const today = "2026-12-22";

const jsonRequest = (body: unknown, method = "POST") =>
  new Request("http://localhost/api/test", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

function insertScholar(
  openAlexId: string,
  displayName: string,
  extras: Partial<typeof scholars.$inferInsert> = {},
) {
  return repo.db
    .insert(scholars)
    .values({ openAlexId, displayName, group: "primary", ...extras })
    .returning()
    .get();
}

beforeEach(() => {
  repo = database.openRepository(":memory:");
  vi.spyOn(database, "repository").mockImplementation(() => repo);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
});

afterEach(() => {
  registerRadarHooks({
    fetchFollowedScholarWorks: undefined,
    upsertScholarEvidence: undefined,
    onPaperSavedHarvestAuthors: undefined,
  });
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("enriches ORCID and OpenAlex links, preserves manual links unless forced, falls back to Wikidata, and counts missing links", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("OPENALEX_MAILTO", "researcher@example.test");
  insertScholar("A1000", "Example Author One", {
    orcid: "https://orcid.org/0000-0000-9999-0021",
  });
  insertScholar("A1002", "Example Author Two", {
    orcid: "https://orcid.org/0000-0000-9999-0022",
    homepageUrl: "https://manual.example.org/ken",
  });
  insertScholar("A1003", "Jane Doe");
  insertScholar("A1004", "Missing Links Scholar");

  const request = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.openalex.org/authors/A1000")) {
      const parsed = new URL(url);
      expect(parsed.searchParams.get("mailto")).toBe(
        "researcher@example.test",
      );
      return Response.json({
        id: "https://openalex.org/A1000",
        orcid: "https://orcid.org/0000-0000-9999-0021",
        ids: {
          openalex: "https://openalex.org/A1000",
          wikipedia: "https://en.wikipedia.org/wiki/Synthetic_Researcher",
        },
        last_known_institutions: [
          { display_name: "Example Institute" },
        ],
        summary_stats: { h_index: 81 },
        works_count: 560,
        cited_by_count: 33000,
      });
    }
    if (url.startsWith("https://api.openalex.org/authors/A1002")) {
      return Response.json({
        id: "https://openalex.org/A1002",
        orcid: "https://orcid.org/0000-0000-9999-0022",
      });
    }
    if (url.startsWith("https://api.openalex.org/authors/A1003")) {
      return Response.json({
        id: "https://openalex.org/A1003",
        orcid: "https://orcid.org/0000-0003-0000-0003",
        ids: { wikipedia: "https://en.wikipedia.org/wiki/Jane_Doe" },
      });
    }
    if (url.startsWith("https://api.openalex.org/authors/A1004")) {
      return Response.json({ id: "https://openalex.org/A1004" });
    }
    if (url.includes("pub.orcid.org/v3.0/0000-0003-0000-0003")) {
      return Response.json({ "researcher-url": [] });
    }
    if (url.startsWith("https://pub.orcid.org/v3.0/")) {
      expect(
        new Headers(init?.headers).get("accept")?.toLowerCase(),
      ).toContain("application/json");
      return Response.json({
        "researcher-url": [
          {
            "url-name": "Personal website",
            url: { value: "https://example.org/researcher/sample" },
          },
          {
            url: {
              value: "https://scholar.google.com/citations?user=abc123",
            },
          },
          { url: { value: "https://dblp.org/pid/12/345.html" } },
        ],
      });
    }
    if (url.includes("wikidata.org")) {
      return Response.json({
        entities: {
          Q42: {
            claims: {
              P856: [
                {
                  mainsnak: {
                    datavalue: { value: "https://janedoe.example.org" },
                  },
                },
              ],
              P1960: [
                {
                  mainsnak: { datavalue: { value: "JANEID" } },
                },
              ],
              P2456: [
                {
                  mainsnak: { datavalue: { value: "99/123" } },
                },
              ],
            },
          },
        },
      });
    }
    return new Response("unexpected " + url, { status: 500 });
  });
  vi.stubGlobal("fetch", request);

  const enriched = await enrichScholarLinks(repo, "A1000");
  expect(enriched).toMatchObject({
    openAlexId: "A1000",
    homepageUrl: "https://example.org/researcher/sample",
    googleScholarUrl: "https://scholar.google.com/citations?user=abc123",
    dblpUrl: "https://dblp.org/pid/12/345.html",
    affiliation: "Example Institute",
    hIndex: 81,
    worksCount: 560,
    citedByCount: 33000,
  });
  expect(scholar.parse(enriched).linksCheckedAt).toBeTruthy();

  // Manual homepage must be preserved without force, then overwritten with force.
  const preserved = await enrichScholarLinks(repo, "A1002");
  expect(preserved).toMatchObject({
    homepageUrl: "https://manual.example.org/ken",
    googleScholarUrl: "https://scholar.google.com/citations?user=abc123",
    dblpUrl: "https://dblp.org/pid/12/345.html",
  });
  const forced = await enrichScholarLinks(repo, "A1002", { force: true });
  expect(forced?.homepageUrl).toBe("https://example.org/researcher/sample");

  // Wikidata fallback fills links when ORCID has none.
  const wikidata = await enrichScholarLinks(repo, "A1003");
  expect(wikidata).toMatchObject({
    orcid: "https://orcid.org/0000-0003-0000-0003",
    homepageUrl: "https://janedoe.example.org",
    googleScholarUrl: "https://scholar.google.com/citations?user=JANEID",
    dblpUrl: "https://dblp.org/pid/99/123.html",
  });

  // Offline mode is graceful and leaves linksCheckedAt untouched.
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  const callsBefore = request.mock.calls.length;
  const offline = await enrichScholarLinks(repo, "A1004");
  expect(offline?.linksCheckedAt).toBeNull();
  expect(request.mock.calls.length).toBe(callsBefore);

  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const graphRes = await getGraphRoute();
  expect(graphRes.status).toBe(200);
  const graph = scholarGraphResponse.parse(await graphRes.json());
  expect(graph.nodes).toHaveLength(4);
  expect(graph.missingLinksCount).toBe(1);
});

it("validates and persists manual scholar link edits via PATCH /api/scholars/[openAlexId]/links", async () => {
  insertScholar("A1010", "Manual Links Scholar");
  const context = { params: Promise.resolve({ openAlexId: "A1010" }) };
  const updated = await patchLinksRoute(
    jsonRequest(
      {
        homepageUrl: "https://example.org/me",
        googleScholarUrl: "",
        orcid: "0000-0001-2345-6789",
        dblpUrl: "https://dblp.org/pid/1/2.html",
      },
      "PATCH",
    ),
    context,
  );
  expect(updated.status).toBe(200);
  const body = await updated.json();
  expect(scholar.parse(body.scholar)).toMatchObject({
    homepageUrl: "https://example.org/me",
    googleScholarUrl: null,
    orcid: "https://orcid.org/0000-0001-2345-6789",
    dblpUrl: "https://dblp.org/pid/1/2.html",
  });
  const stored = repo.db
    .select()
    .from(scholars)
    .where(eq(scholars.openAlexId, "A1010"))
    .get();
  expect(stored?.orcid).toBe("https://orcid.org/0000-0001-2345-6789");

  expect(
    (
      await patchLinksRoute(
        jsonRequest({ homepageUrl: "not-a-url" }, "PATCH"),
        context,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await patchLinksRoute(
        jsonRequest({ orcid: "not-an-orcid" }, "PATCH"),
        context,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await patchLinksRoute(
        jsonRequest({ homepageUrl: "https://example.org" }, "PATCH"),
        { params: Promise.resolve({ openAlexId: "A9999" }) },
      )
    ).status,
  ).toBe(404);

  // Offline enrichment endpoint still returns the stored scholar cleanly.
  const enrichRes = await enrichOneRoute(new Request("http://localhost", { method: "POST" }), context);
  expect(enrichRes.status).toBe(200);
  expect((await enrichRes.json()).scholar.openAlexId).toBe("A1010");
});

it("builds weighted co-authorship edges and sharedWorks locally, then rebuilds on POST /api/scholars/graph", async () => {
  const baker = insertScholar("A1101", "Example Author One");
  const fields = insertScholar("A1102", "Example Author Two");
  const liu = insertScholar("A1103", "Example Author 15");
  const venue = repo.addVenue(
    venueInput.parse({
      abbr: "LANGX",
      fullName: "Language and Knowledge",
      kind: "conference",
      connectorType: "openalex",
    }),
  );
  repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.1000/joint1",
      title: "Joint Information Retrieval",
      authors: ["Example Author One", "Example Author Two"],
      doi: "10.1000/joint1",
      publishedAt: "2025-06-01",
      externalUrl: "https://example.org/joint1",
      venueId: venue.id,
      venueFullName: "LANGX",
      authorProfiles: [
        {
          name: "Example Author One",
          openAlexId: "A1101",
          orcid: null,
          affiliation: null,
          position: "first",
          isCorresponding: false,
        },
        {
          name: "Example Author Two",
          openAlexId: "A1102",
          orcid: null,
          affiliation: null,
          position: "last",
          isCorresponding: true,
        },
      ],
    }),
  );
  repo.addPaper(
    paperInput.parse({
      uniqueKey: "title:joint-two",
      title: "Graph Analysis at Scale",
      authors: ["Example Author Two", "Example Author 15"],
      publishedAt: "2024-03-01",
      externalUrl: "https://example.org/joint2",
    }),
  );

  const response = await getGraphRoute();
  expect(response.status).toBe(200);
  const graph = scholarGraphResponse.parse(await response.json());
  expect(graph.nodes).toHaveLength(3);
  expect(graph.missingLinksCount).toBe(3);
  expect(graph.edges).toHaveLength(2);
  const firstEdge = graph.edges.find(
    (edge) =>
      [edge.sourceScholarId, edge.targetScholarId].includes(baker.id) &&
      [edge.sourceScholarId, edge.targetScholarId].includes(fields.id),
  )!;
  expect(firstEdge.sourceScholarId < firstEdge.targetScholarId).toBe(true);
  expect(firstEdge.weight).toBe(1);
  expect(firstEdge.sharedWorks).toEqual([
    {
      title: "Joint Information Retrieval",
      year: 2025,
      doi: "10.1000/joint1",
      venue: "LANGX",
    },
  ]);
  const secondEdge = graph.edges.find(
    (edge) =>
      [edge.sourceScholarId, edge.targetScholarId].includes(fields.id) &&
      [edge.sourceScholarId, edge.targetScholarId].includes(liu.id),
  )!;
  expect(secondEdge.sharedWorks).toMatchObject([
    { title: "Graph Analysis at Scale", year: 2024, venue: null },
  ]);

  repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.1000/joint3",
      title: "Second Joint Study",
      authors: ["Example Author One", "Example Author Two"],
      doi: "10.1000/joint3",
      publishedAt: "2026-01-15",
      externalUrl: "https://example.org/joint3",
      authorProfiles: [
        {
          name: "Example Author One",
          openAlexId: "A1101",
          orcid: null,
          affiliation: null,
          position: "first",
          isCorresponding: true,
        },
        {
          name: "Example Author Two",
          openAlexId: "A1102",
          orcid: null,
          affiliation: null,
          position: "last",
          isCorresponding: false,
        },
      ],
    }),
  );
  const rebuilt = await rebuildGraphRoute();
  expect(rebuilt.status).toBe(200);
  const after = scholarGraphResponse.parse(await rebuilt.json());
  const updatedEdge = after.edges.find(
    (edge) =>
      [edge.sourceScholarId, edge.targetScholarId].includes(baker.id) &&
      [edge.sourceScholarId, edge.targetScholarId].includes(fields.id),
  )!;
  expect(updatedEdge.weight).toBe(2);
  expect(updatedEdge.sharedWorks).toHaveLength(2);
});

it("discovers remote co-authorships via OpenAlex works when includeRemote is enabled", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const alice = insertScholar("A1201", "Alice One");
  const bob = insertScholar("A1202", "Bob Two");
  const request = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    expect(url.hostname).toBe("api.openalex.org");
    expect(url.pathname).toBe("/works");
    expect(url.searchParams.get("filter")).toContain(
      "authorships.author.id:A1201|A1202",
    );
    expect(url.searchParams.get("filter")).toContain("publication_year:>2014");
    expect(url.searchParams.get("select")).toContain("authorships");
    return Response.json({
      results: [
        {
          id: "https://openalex.org/W123",
          title: "Remote Joint Paper",
          doi: "https://doi.org/10.1000/remote",
          publication_year: 2025,
          primary_location: {
            source: { display_name: "Open Research Series 8" },
          },
          authorships: [
            {
              author: {
                id: "https://openalex.org/A1201",
                display_name: "Alice One",
              },
            },
            {
              author: {
                id: "https://openalex.org/A1202",
                display_name: "Bob Two",
              },
            },
          ],
        },
        {
          id: "https://openalex.org/Wold",
          title: "Old Work",
          publication_year: 2010,
          authorships: [
            { author: { id: "https://openalex.org/A1201" } },
            { author: { id: "https://openalex.org/A1202" } },
          ],
        },
      ],
    });
  });
  vi.stubGlobal("fetch", request);
  const response = await rebuildGraphRoute();
  expect(response.status).toBe(200);
  const graph = scholarGraphResponse.parse(await response.json());
  expect(graph.edges).toHaveLength(1);
  const edge = graph.edges[0]!;
  expect([edge.sourceScholarId, edge.targetScholarId].sort()).toEqual(
    [alice.id, bob.id].sort(),
  );
  expect(edge.weight).toBe(1);
  expect(edge.sharedWorks).toEqual([
    {
      title: "Remote Joint Paper",
      year: 2025,
      doi: "10.1000/remote",
      venue: "Open Research Series 8",
    },
  ]);
});

it("registers the bookmark author harvest hook, inserts missing first/corresponding authors and refreshes edges", async () => {
  const { registerV4SocialHooks } = await import("@/server/social");
  registerV4SocialHooks();
  insertScholar("A1301", "Existing First Author");
  const item = repo.addRadar(
    radarInput.parse({
      uniqueKey: "doi:10.1000/hook-save",
      title: "Harvested Authors Paper",
      authors: ["Existing First Author", "Middle Coauthor", "Corresponding Prof"],
      doi: "10.1000/hook-save",
      publishedAt: "2026-02-01",
      externalUrl: "https://example.org/hook",
      authorProfiles: [
        {
          name: "Existing First Author",
          openAlexId: "A1301",
          orcid: null,
          affiliation: null,
          position: "first",
          isCorresponding: false,
        },
        {
          name: "Middle Coauthor",
          openAlexId: "A1302",
          orcid: null,
          affiliation: null,
          position: "middle",
          isCorresponding: false,
        },
        {
          name: "Corresponding Prof",
          openAlexId: "A1303",
          orcid: null,
          affiliation: "MIT",
          position: "last",
          isCorresponding: true,
        },
      ],
    }),
  );
  const response = await triageRoute(
    jsonRequest({ action: "save" }),
    { params: Promise.resolve({ id: item.id }) },
  );
  expect(response.status).toBe(200);
  const payload = await response.json();
  expect(payload.addedScholars).toHaveLength(1);
  expect(payload.addedScholars[0]).toMatchObject({
    openAlexId: "A1303",
    displayName: "Corresponding Prof",
  });
  expect(
    repo.db
      .select()
      .from(scholars)
      .where(eq(scholars.openAlexId, "A1302"))
      .get(),
  ).toBeUndefined();
  const graphRes = await getGraphRoute();
  const graph = scholarGraphResponse.parse(await graphRes.json());
  expect(graph.edges).toHaveLength(1);
  expect(graph.edges[0]!.sharedWorks[0]!.title).toBe("Harvested Authors Paper");
});

it("enriches all unchecked scholars in bounded batches and reports missing links count", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  insertScholar("A1401", "Scholar One", {
    orcid: "https://orcid.org/0000-0002-0000-0001",
  });
  insertScholar("A1402", "Scholar Two", {
    orcid: "https://orcid.org/0000-0002-0000-0002",
  });
  insertScholar("A1403", "Already Checked", {
    homepageUrl: "https://example.org/checked",
    googleScholarUrl: "https://scholar.google.com/citations?user=checked",
    orcid: "https://orcid.org/0000-0002-0000-0003",
    linksCheckedAt: "2026-12-01T00:00:00.000Z",
  });
  const request = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("https://api.openalex.org/authors/")) {
      return Response.json({ id: url, summary_stats: { h_index: 10 } });
    }
    if (url.startsWith("https://pub.orcid.org/")) {
      return Response.json({
        "researcher-url": [
          { url: { value: "https://scholar.google.com/citations?user=ok" } },
          { url: { value: "https://personal.example.org" } },
        ],
      });
    }
    return new Response("unexpected " + url, { status: 500 });
  });
  vi.stubGlobal("fetch", request);
  const response = await enrichAllRoute();
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({
    enriched: 2,
    edgesBuilt: 0,
    missingLinksCount: 0,
  });
  const rows = repo.db.select().from(scholars).all();
  expect(rows.find((row) => row.openAlexId === "A1401")?.linksCheckedAt).toBeTruthy();
  expect(
    rows.find((row) => row.openAlexId === "A1403")?.linksCheckedAt,
  ).toBe("2026-12-01T00:00:00.000Z");
  // Already-checked scholar must not be fetched again.
  expect(
    request.mock.calls.some((call) =>
      String(call[0]).includes("A1403"),
    ),
  ).toBe(false);
});

const HOUR = 3600_000;

function installNewsFetch(options: {
  mitFail?: boolean;
  chat?: (body: Record<string, unknown>) => unknown;
}) {
  vi.setSystemTime(today + "T12:00:00+08:00");
  const now = Date.now();
  const iso = (hoursAgo: number) => new Date(now - hoursAgo * HOUR).toISOString();
  const rfc = (hoursAgo: number) => new Date(now - hoursAgo * HOUR).toUTCString();
  const rss = (items: Array<{ title: string; link: string; description: string; hoursAgo: number }>) =>
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed</title>${items
      .map(
        (item) =>
          `<item><title><![CDATA[${item.title}]]></title><link>${item.link}</link><description><![CDATA[${item.description}]]></description><pubDate>${rfc(item.hoursAgo)}</pubDate></item>`,
      )
      .join("")}</channel></rss>`;
  const qbitai = rss([
    {
      title: "LeCun 在 X 上激辩 JEPA 世界模型路线",
      link: "https://www.qbitai.com/2026/12/1.html",
      description: "图灵奖得主 LeCun 与研究者就 JEPA 架构展开激烈争论。",
      hoursAgo: 1,
    },
    {
      title: "DeepSeek 发布新一代推理模型架构",
      link: "https://www.qbitai.com/2026/12/2.html",
      description: "新架构在数学推理基准上公开评测。",
      hoursAgo: 2,
    },
    {
      title: "【广告】限时优惠报名 AI 培训",
      link: "https://www.qbitai.com/ad/1.html",
      description: "推广",
      hoursAgo: 2.5,
    },
  ]);
  const techcrunch = rss([
    {
      title: "OpenAI launches new agent platform for enterprises",
      link: "https://techcrunch.com/2026/12/15/openai-agent/",
      description: "OpenAI announced an enterprise agent platform with new safety controls.",
      hoursAgo: 3,
    },
    {
      title: "Anthropic shares new benchmark results for Claude coding agents",
      link: "https://techcrunch.com/2026/12/15/anthropic-bench/",
      description: "Anthropic published benchmark results comparing coding agents.",
      hoursAgo: 4,
    },
    {
      title: "Awesome LLM GitHub repo dump",
      link: "https://github.com/example/awesome-llm",
      description: "A giant list of repos.",
      hoursAgo: 4.5,
    },
    {
      title: "Best AI gadget deals of the week",
      link: "https://techcrunch.com/2026/12/15/deals",
      description: "Sponsored deals.",
      hoursAgo: 4.7,
    },
  ]);
  const journalFeed = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Nature</title>
<entry><title>Anthropic releases Claude coding benchmark</title><link rel="alternate" href="https://www.nature.com/claude-bench"/><published>${iso(5)}</published><summary>Anthropic announced new tooling.</summary></entry>
<entry><title>Universities adopt AI simulation tools across regional research sites</title><link rel="alternate" href="https://www.nature.com/universities-simulation"/><published>${iso(6)}</published><summary>Several universities are piloting AI simulation in field studies.</summary></entry>
</feed>`;
  const google = rss([
    {
      title: "NVIDIA unveils next-gen GPU for AI data centers",
      link: "https://news.google.com/rss/articles/nvidia-gpu",
      description: "NVIDIA announced a new data center GPU for AI training.",
      hoursAgo: 7,
    },
    {
      title: "Researchers debate new world model architecture on social media",
      link: "https://news.google.com/rss/articles/world-model",
      description: "Researchers discussed the architecture on X.",
      hoursAgo: 8,
    },
    {
      title: "AI climate startup raises funding for field study assessment",
      link: "https://news.google.com/rss/articles/edu-funding",
      description: "The startup builds field study assessment tools.",
      hoursAgo: 9,
    },
    {
      title: "Example Institute 28 releases open source model weights",
      link: "https://news.google.com/rss/articles/deepmind-open",
      description: "DeepMind published open weights for a new model.",
      hoursAgo: 10,
    },
  ]);
  const hn = {
    hits: [
      {
        objectID: "1",
        title: "Show HN: JEPA world model research discussion",
        url: "https://research.example.org/jepa",
        story_text: "",
        created_at: iso(11),
        points: 200,
        author: "pg",
      },
      {
        objectID: "2",
        title: "Ask HN: Best coffee brewing method?",
        url: "",
        story_text: "",
        created_at: iso(11.5),
        points: 100,
        author: "someone",
      },
      {
        objectID: "3",
        title: "A new LLM inference paper on arXiv",
        url: "https://arxiv.org/abs/2612.00001",
        story_text: "",
        created_at: iso(11.7),
        points: 90,
        author: "researcher",
      },
      {
        objectID: "4",
        title: "Show HN: Open source LLM toolkit",
        url: "https://github.com/foo/bar",
        story_text: "",
        created_at: iso(11.8),
        points: 80,
        author: "dev",
      },
      {
        objectID: "5",
        title: "OpenAI API outage affects many developers",
        url: "https://status.example.org/outage",
        story_text: "",
        created_at: iso(12),
        points: 120,
        author: "dev2",
      },
    ],
  };
  const chatBodies: Record<string, unknown>[] = [];
  const fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === NEWS_SOURCES[0].url) return new Response(qbitai, { status: 200 });
      if (url === NEWS_SOURCES[1].url) {
        return new Response(techcrunch, { status: 200 });
      }
      if (url === NEWS_SOURCES[2].url) {
        return options.mitFail === false
          ? new Response(rss([]), { status: 200 })
          : new Response("Service Unavailable", { status: 503 });
      }
      if (url === NEWS_SOURCES[3].url) return new Response(journalFeed, { status: 200 });
      if (url === NEWS_SOURCES[4].url) return new Response(google, { status: 200 });
      if (url === NEWS_SOURCES[5].url) return Response.json(hn);
      if (NEWS_SOURCES.slice(6).some((source) => source.url === url)) {
        const source = NEWS_SOURCES.find((item) => item.url === url);
        if (source?.kind === "papers") return Response.json([]);
        return source?.kind === "reddit"
          ? new Response(rss([]))
          : source?.kind === "hn"
            ? Response.json({ hits: [] })
            : new Response(rss([]));
      }
      if (url.includes("/chat/completions") && options.chat) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        chatBodies.push(body);
        const payload = options.chat(body);
        return Response.json({
          choices: [{ message: { content: JSON.stringify(payload) } }],
        });
      }
      return new Response("unexpected " + url, { status: 500 });
    },
  );
  return { fetchMock, chatBodies };
}

it("parses RSS, Atom and Hacker News fixtures defensively while rejecting paper dumps", () => {
  const qbitai = NEWS_SOURCES[0];
  const rssItems = parseRssOrAtom(
    `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title><![CDATA[量子位测试标题]]></title><link>https://www.qbitai.com/1</link><description>中文摘要</description><pubDate>${new Date().toUTCString()}</pubDate></item>
<item><title>Awesome LLM repo dump</title><link>https://github.com/example/repo</link><description>dump</description></item>
</channel></rss>`,
    qbitai,
  );
  expect(rssItems).toHaveLength(1);
  expect(rssItems[0]).toMatchObject({
    title: "量子位测试标题",
    sourceName: "量子位",
  });
  const atomItems = parseRssOrAtom(
    `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>AI Atom Title</title><link rel="alternate" href="https://example.org/atom"/><published>${new Date().toISOString()}</published><summary>Summary</summary></entry></feed>`,
    NEWS_SOURCES[3],
  );
  expect(atomItems[0]).toMatchObject({
    title: "AI Atom Title",
    sourceUrl: "https://example.org/atom",
  });
  expect(() => parseRssOrAtom("<html>blocked</html>", qbitai)).toThrow();
  const hn = parseHackerNews(
    {
      hits: [
        {
          objectID: "1",
          title: "NVIDIA GPU demand surges",
          url: "https://example.org/gpu",
          created_at: new Date().toISOString(),
        },
        {
          objectID: "2",
          title: "Coffee recipes",
          url: "https://example.org/coffee",
          created_at: new Date().toISOString(),
        },
      ],
    },
    NEWS_SOURCES[5],
  );
  expect(hn).toHaveLength(1);
  expect(hn[0]!.title).toContain("NVIDIA");
});

it("refreshes at most ten factual AI briefings, isolating failed sources and excluding dumps", async () => {
  const { fetchMock } = installNewsFetch({ mitFail: true });
  vi.stubGlobal("fetch", fetchMock);
  const response = await refreshNewsRoute(
    new Request("http://localhost/api/news/refresh", { method: "POST" }),
  );
  expect(response.status).toBe(200);
  const data = newsResponseV6.parse(await response.json());
  expect(data.day).toBe(today);
  expect(data.items).toHaveLength(2);
  expect(data.sourcesChecked).toHaveLength(NEWS_SOURCES.length);
  expect(data.failedSources).toEqual(["MIT Technology Review AI"]);
  expect(new Set(data.items.map((item) => item.category)).size).toBeGreaterThan(1);
  for (const item of data.items) {
    expect(item.day).toBe(today);
    expect(NEWS_CATEGORIES).toContain(item.category);
    expect(Array.from(item.headlineZh).length).toBeLessThanOrEqual(48);
    expect(item.summaryZh).toBeTruthy();
    expect(Array.from(item.summaryZh ?? "").length).toBeLessThanOrEqual(60);
    expect(item.sourceUrl).not.toMatch(
      /github\.com|arxiv\.org|huggingface\.co/i,
    );
    expect(item.headlineZh).not.toMatch(/awesome|repo dump|daily papers/i);
  }
  expect(data.items.map((item) => item.rank)).toEqual(
    [1, 2],
  );
  expect(
    repo.db.select().from(scholars).all(),
  ).toHaveLength(0);
  expect(repo.db.select().from(newsItems).all()).toHaveLength(2);

  const callsAfterRefresh = fetchMock.mock.calls.length;
  const cachedRes = await getNewsRoute(
    new Request(`http://localhost/api/news?day=${today}&cachedOnly=1`),
  );
  expect(cachedRes.status).toBe(200);
  const cached = newsResponseV6.parse(await cachedRes.json());
  expect(cached.items.map((item) => item.id)).toEqual(
    data.items.map((item) => item.id),
  );
  expect(fetchMock.mock.calls.length).toBe(callsAfterRefresh);
});

it("distills LLM news with server-side candidate verification, category whitelist, hallucination checks and a hard <=10 cap", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "mock-key");
  const { fetchMock, chatBodies } = installNewsFetch({
    mitFail: true,
    chat: (body) => {
      const messages = body.messages as Array<{ content: string }>;
      const prompt = JSON.parse(messages[1]!.content) as {
        candidates: Array<{ id: string }>;
      };
      const items = prompt.candidates.map((candidate, index) => ({
        candidateId: candidate.id,
        category: index === 0 ? "随便写的类别" : "模型与架构",
        headlineZh:
          index === 0 ? "AI 圈今日重要事件" : "AI 领域新动态速览",
        summaryZh:
          index === 0
            ? "该事件引发广泛关注，相关讨论增长 999%"
            : "基于候选摘要的背景信息",
      }));
      items.push({
        candidateId: "fake-id-999",
        category: "大厂与产业",
        headlineZh: "编造事件不应存在",
        summaryZh: "编造摘要",
      });
      return { items };
    },
  });
  vi.stubGlobal("fetch", fetchMock);
  const response = await refreshNewsRoute(
    jsonRequest({ useLlm: true }),
  );
  expect(response.status).toBe(200);
  const data = newsResponseV6.parse(await response.json());
  expect(data.items).toHaveLength(2);
  expect(chatBodies).toHaveLength(1);
  expect(chatBodies[0]!.response_format).toEqual({ type: "json_object" });
  const messages = chatBodies[0]!.messages as Array<{ content: string }>;
  const prompt = JSON.parse(messages[1]!.content) as {
    candidates: Array<{ id: string; sourceName: string }>;
  };
  expect(prompt.candidates.length).toBeGreaterThan(10);
  const verifiedNames = new Set(prompt.candidates.map((c) => c.sourceName));
  expect(
    data.items.every((item) => verifiedNames.has(item.sourceName)),
  ).toBe(true);
  expect(data.items.some((item) => item.headlineZh.includes("编造"))).toBe(
    false,
  );
  expect(data.items.some((item) => item.summaryZh?.includes("999"))).toBe(
    false,
  );
  for (const item of data.items) {
    expect(item.headlineZh).not.toMatch(/今日重要事件|新动态速览/);
    expect(item.summaryZh).toBeTruthy();
    expect(NEWS_CATEGORIES).toContain(item.category);
  }
});

it("auto-refreshes GET /api/news when the day is empty and LLM is enabled, then serves cached rows", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  const { fetchMock } = installNewsFetch({ mitFail: true });
  vi.stubGlobal("fetch", fetchMock);
  const response = await getNewsRoute(
    new Request(`http://localhost/api/news?day=${today}`),
  );
  expect(response.status).toBe(200);
  const data = newsResponseV6.parse(await response.json());
  expect(data.items).toHaveLength(2);
  const calls = fetchMock.mock.calls.length;
  const cached = await getNewsRoute(
    new Request(`http://localhost/api/news?day=${today}`),
  );
  expect(newsResponseV6.parse(await cached.json()).items).toHaveLength(2);
  expect(fetchMock.mock.calls.length).toBe(calls);
});

it("extracts, edits and exports the AI-era research matrix in Markdown and LaTeX", async () => {
  const venue = repo.addVenue(
    venueInput.parse({
      abbr: "M&D",
      fullName: "Open Research Series 8",
      kind: "journal",
      connectorType: "openalex",
    }),
  );
  const direction = repo.addDirection(
    directionInput.parse({
      slug: "information-retrieval-matrix",
      name: "信息检索与图分析",
      keywords: ["information retrieval", "graph analysis"],
    }),
  );
  const paper = repo.addPaper(
    paperInput.parse({
      uniqueKey: "doi:10.1000/matrix1",
      title: "Information Retrieval & Assessment in Real Laboratories",
      authors: ["Wei Chen", "Sample Author Two"],
      doi: "10.1000/matrix1",
      publishedAt: "2025-05-10",
      externalUrl: "https://example.org/matrix1",
      abstract:
        "We study information retrieval with Bloom and IRT on Corpus-A and Corpus-B, reporting AUC and ACC. Limitation: only two mathematics datasets. Future work should test long-term transfer.",
      metadata: {
        matchedDirectionIds: [direction.id],
        venueId: venue.id,
      },
    }),
  );
  repo.db
    .insert(highlights)
    .values({
      paperId: paper.id,
      page: 2,
      rects: [{ x: 0, y: 0, width: 1, height: 1 }],
      text: "Bloom taxonomy and IRT anchor the tracing model",
      color: "#ffff00",
    })
    .run();
  repo.db
    .insert(notes)
    .values({
      paperId: paper.id,
      title: "阅读笔记",
      markdown: "双状态耦合模型在 Corpus-A 与 Corpus-B 上报告 AUC。",
    })
    .run();

  const extractRes = await extractMatrixRoute(
    jsonRequest({ paperIds: [paper.id], directionId: direction.id }),
  );
  expect(extractRes.status).toBe(200);
  const extracted = await extractRes.json();
  expect(extracted.extracted).toBe(1);
  expect(extracted.rows).toHaveLength(1);
  const row = matrixRow.parse(extracted.rows[0]);
  expect(row.directionId).toBe(direction.id);
  expect(row.mode).toBe("rules");
  expect(row.problemZh).toContain("Information Retrieval");
  expect(row.theoryAnchor).toContain("无显式理论锚点");
  expect(row.methodZh).toBeTruthy();
  expect(row.datasetEval).toContain("AUC");
  expect(row.limitationZh).toBeTruthy();
  expect(row.researchGapZh).toBeTruthy();
  for (const value of [
    row.problemZh,
    row.theoryAnchor,
    row.methodZh,
    row.datasetEval,
    row.limitationZh,
    row.researchGapZh,
  ]) {
    expect(value.trim().length).toBeGreaterThan(0);
  }

  const skippedRes = await extractMatrixRoute(
    jsonRequest({ paperIds: [paper.id] }),
  );
  expect((await skippedRes.json()).extracted).toBe(0);

  const patchRes = await patchMatrixRoute(
    jsonRequest(
      {
        researchGapZh: "可结合示例任务过程数据验证长期迁移",
        theoryAnchor: "Bloom + IRT + ECD",
      },
      "PATCH",
    ),
    { params: Promise.resolve({ paperId: paper.id }) },
  );
  expect(patchRes.status).toBe(200);
  const patched = matrixRow.parse(await patchRes.json());
  expect(patched).toMatchObject({
    paperId: paper.id,
    directionId: direction.id,
    theoryAnchor: "Bloom + IRT + ECD",
    researchGapZh: "可结合示例任务过程数据验证长期迁移",
  });
  expect(patched.methodZh).toBe(row.methodZh);

  const listRes = await getMatrixRoute(
    new Request(`http://localhost/api/matrix?directionId=${direction.id}`),
  );
  expect(listRes.status).toBe(200);
  const listed = await listRes.json();
  expect(listed.rows).toHaveLength(1);
  expect(listed.paperMeta[paper.id]).toMatchObject({
    title: "Information Retrieval & Assessment in Real Laboratories",
    authors: ["Wei Chen", "Sample Author Two"],
    year: 2025,
    venue: "M&D",
  });

  const markdownRes = await exportMatrixRoute(
    new Request(
      `http://localhost/api/matrix/export?format=markdown&directionId=${direction.id}`,
    ),
  );
  expect(markdownRes.status).toBe(200);
  expect(markdownRes.headers.get("content-type")).toContain("text/markdown");
  const markdown = await markdownRes.text();
  expect(markdown).toContain("| 论文 | 核心研究问题 |");
  expect(markdown).toContain("Information Retrieval & Assessment in Real Laboratories");
  expect(markdown).toContain("可结合示例任务过程数据验证长期迁移");

  const latexRes = await exportMatrixRoute(
    new Request(
      `http://localhost/api/matrix/export?format=latex&directionId=${direction.id}`,
    ),
  );
  expect(latexRes.status).toBe(200);
  expect(latexRes.headers.get("content-type")).toContain("application/x-latex");
  const latex = await latexRes.text();
  expect(latex).toContain("\\begin{tabular}");
  expect(latex).toContain("\\toprule");
  expect(latex).toContain("\\midrule");
  expect(latex).toContain("\\bottomrule");
  expect(latex).toContain("\\end{tabular}");
  expect(latex).toContain("Information Retrieval \\& Assessment");
  expect(latex).toContain("可结合示例任务过程数据验证长期迁移");

  expect(
    (
      await exportMatrixRoute(
        new Request("http://localhost/api/matrix/export?format=csv"),
      )
    ).status,
  ).toBe(400);

  // LLM extraction verifies paperId and ignores hallucinated rows.
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "mock-key");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                rows: [
                  {
                    paperId: paper.id,
                    problemZh: "LLM 生成的核心研究问题",
                    theoryAnchor: "SOLO 分类",
                    methodZh: "LLM 生成的方法",
                    datasetEval: "Corpus-A；AUC",
                    limitationZh: "LLM 生成的局限",
                    researchGapZh: "LLM 生成的 Gap",
                  },
                  {
                    paperId: "hallucinated-paper",
                    problemZh: "不应写入",
                  },
                ],
              }),
            },
          },
        ],
      }),
    ),
  );
  const llmRes = await extractMatrixRoute(
    jsonRequest({ paperIds: [paper.id], force: true }),
  );
  expect(llmRes.status).toBe(200);
  const llmBody = await llmRes.json();
  expect(llmBody.extracted).toBe(1);
  expect(matrixRow.parse(llmBody.rows[0])).toMatchObject({
    paperId: paper.id,
    problemZh: "LLM 生成的核心研究问题",
    theoryAnchor: "SOLO 分类",
    mode: "llm",
  });
});

// A highlight alone no longer establishes the existence of a physical page.
async function pageThree(id: string, text: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "review-source-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  const paper = repo.getPaper(id)!;
  await storeAndParsePaperPdf(
    repo, id, buildFixturePdf([paper.title, "", text]), observedOptions(paper),
  );
}

it("synthesizes evidence-grounded related work with verified citations and reviewer critiques offline", async () => {
  const direction = repo.addDirection(
    directionInput.parse({
      slug: "synthesis-direction",
      name: "观测过程理解",
      keywords: ["information retrieval", "graph analysis"],
    }),
  );
  const p1 = repo.addPaper(
    paperInput.parse({
      uniqueKey: "title:synthesis-paper-one",
      title: "Dual-State Information Retrieval for Long-Term Transfer",
      authors: ["Wei Chen", "Sample Author Two"],
      publishedAt: "2025-05-10",
      externalUrl: "https://example.org/s1",
      abstract:
        "We compare retrieval accuracy across independent test collections.",
      metadata: { matchedDirectionIds: [direction.id] },
    }),
  );
  const p2 = repo.addPaper(
    paperInput.parse({
      uniqueKey: "title:synthesis-paper-two",
      title: "Graph Analysis with Evidence-Centered Design",
      authors: ["Hana Sato"],
      publishedAt: "2024-08-01",
      externalUrl: "https://example.org/s2",
      abstract:
        "Evidence-centered design calibrates graph analysis with annotator labels.",
    }),
  );
  await pageThree(p1.id, "Independent evaluation showed 8.4% improvement.");
  repo.db
    .insert(highlights)
    .values([
      {
        paperId: p1.id,
        page: 3,
        rects: [{ x: 0, y: 0, width: 1, height: 1 }],
        text: "Independent evaluation showed 8.4% improvement.",
        color: "#ffff00",
      },
      {
        paperId: p2.id,
        page: 7,
        rects: [{ x: 0, y: 0, width: 1, height: 1 }],
        text: "Expert criteria reduced diagnosis variance.",
        color: "#00ff00",
      },
    ])
    .run();
  repo.db
    .insert(notes)
    .values({
      paperId: p1.id,
      title: "长期迁移笔记",
      markdown: "独立测试集有助于识别数据泄漏。",
    })
    .run();
  repo.db
    .insert(paperMatrixRows)
    .values([
      {
        paperId: p1.id,
        directionId: direction.id,
        problemZh: "区分 检索召回与排序质量",
        theoryAnchor: "Bloom + IRT",
        methodZh: "双状态信息检索",
        datasetEval: "Corpus-A；AUC",
        limitationZh: "仅两所高中样本，缺少长期追踪",
        researchGapZh: "可结合模拟实验过程数据",
        mode: "rules",
      },
      {
        paperId: p2.id,
        problemZh: "基于证据中心设计的图分析",
        theoryAnchor: "ECD",
        methodZh: "人工标注校准排序",
        datasetEval: "查询评分；一致性系数",
        limitationZh: "样本规模有限",
        researchGapZh: "可迁移到模型质量评价",
        mode: "rules",
      },
    ])
    .run();

  const response = await synthesisRoute(
    jsonRequest({
      question: "信息检索长期迁移与图分析的证据",
      paperIds: [p1.id, p2.id],
    }),
  );
  expect(response.status).toBe(200);
  const data = synthesisResponse.parse(await response.json());
  expect(data.mode).toBe("rules");
  expect(data.answerMd).toContain("Dual-State Information Retrieval");
  expect(data.answerMd).toContain("Graph Analysis");
  expect(data.answerMd).toContain("[Chen, 2025]");
  expect(data.answerMd).toContain("p.3");
  expect(data.citations).toHaveLength(2);
  expect(data.citations.find(c => c.paperId === p2.id)?.page).toBeUndefined();
  expect(new Set(data.citations.map((citation) => citation.paperId))).toEqual(
    new Set([p1.id, p2.id]),
  );
  const citation1 = data.citations.find((c) => c.paperId === p1.id)!;
  expect(citation1).toMatchObject({
    title: "Dual-State Information Retrieval for Long-Term Transfer",
    authors: ["Wei Chen", "Sample Author Two"],
    year: 2025,
    page: 3,
  });
  expect(data.reviewerCritiques).toHaveLength(3);
  expect(data.reviewerCritiques.every((critique) => critique.length > 10)).toBe(
    true,
  );

  const directionResponse = await synthesisRoute(
    jsonRequest({
      question: "长期迁移证据",
      directionId: direction.id,
    }),
  );
  const directionData = synthesisResponse.parse(
    await directionResponse.json(),
  );
  expect(directionData.citations.map((citation) => citation.paperId)).toEqual([
    p1.id,
  ]);
});

it("returns a polite bookmark-first message when no saved papers match a synthesis question", async () => {
  const response = await synthesisRoute(
    jsonRequest({ question: "完全不存在的文献问题", paperIds: ["missing"] }),
  );
  expect(response.status).toBe(200);
  const data = synthesisResponse.parse(await response.json());
  expect(data.answerMd).toContain("我的文献");
  expect(data.citations).toEqual([]);
  expect(data.reviewerCritiques).toEqual([]);
  expect(data.mode).toBe("rules");
});

it("verifies LLM synthesis citations against real saved papers and keeps three reviewer critiques", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "mock-key");
  const p1 = repo.addPaper(
    paperInput.parse({
      uniqueKey: "title:llm-synthesis-one",
      title: "Verified Evidence Paper",
      authors: ["Wei Chen"],
      publishedAt: "2025-05-10",
      externalUrl: "https://example.org/llm-s1",
      abstract: "Evidence about long-term transfer.",
    }),
  );
  const p2 = repo.addPaper(
    paperInput.parse({
      uniqueKey: "title:llm-synthesis-two",
      title: "Second Evidence Paper",
      authors: ["Hana Sato"],
      publishedAt: "2024-08-01",
      externalUrl: "https://example.org/llm-s2",
    }),
  );
  await pageThree(p1.id, "Delayed transfer evidence.");
  repo.db
    .insert(highlights)
    .values({
      paperId: p1.id,
      page: 3,
      rects: [{ x: 0, y: 0, width: 1, height: 1 }],
      text: "Delayed transfer evidence.",
      color: "#ffff00",
    })
    .run();
  let forged = true;
  const request = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toContain("/chat/completions");
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      response_format?: { type?: string };
      messages: Array<{ content: string }>;
    };
    expect(body.response_format).toEqual({ type: "json_object" });
    const prompt = JSON.parse(body.messages[1]!.content) as {
      evidence: Array<{ paperId: string }>;
    };
    expect(prompt.evidence.map((item) => item.paperId)).toEqual(
      expect.arrayContaining([p1.id, p2.id]),
    );
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              answerMd:
                forged ? "## 证据综述\n已有研究表明 [Chen, 2025, p.3] 与 [Fake, 2024] 值得关注。" : "研究结果 [Chen, 2025, p.3]。",
              citations: [
                { paperId: p1.id, page: 3 },
                ...(forged ? [{ paperId: "fake-paper-id", page: 9 }] : []),
                { paperId: p2.id },
              ],
              reviewerCritiques: [
                "质疑一：样本代表性不足",
                "质疑二：缺少强基线对比",
                "质疑三：外部效度待检验",
              ],
            }),
          },
        },
      ],
    });
  });
  vi.stubGlobal("fetch", request);
  const rejected = await synthesisRoute(jsonRequest({question:"检查来源", paperIds:[p1.id,p2.id]}));
  const fallback = synthesisResponse.parse(await rejected.json());
  expect(fallback.mode).toBe("rules");
  expect(fallback.answerMd).not.toContain("Fake");
  forged = false;
  const response = await synthesisRoute(
    jsonRequest({
      question: "长期迁移的证据",
      paperIds: [p1.id, p2.id],
    }),
  );
  expect(response.status).toBe(200);
  const data = synthesisResponse.parse(await response.json());
  expect(data.mode).toBe("llm");
  expect(data.citations.every((c) => [p1.id, p2.id].includes(c.paperId))).toBe(
    true,
  );
  expect(
    data.citations.some((c) => c.paperId === ("fake-paper-id" as string)),
  ).toBe(false);
  const first = data.citations.find((c) => c.paperId === p1.id)!;
  expect(first).toMatchObject({
    title: "Verified Evidence Paper",
    authors: ["Wei Chen"],
    year: 2025,
    page: 3,
  });
  expect(data.reviewerCritiques).toEqual([
    "质疑一：样本代表性不足",
    "质疑二：缺少强基线对比",
    "质疑三：外部效度待检验",
  ]);
});

// These fixtures test parsing and publication with no wall-clock delays.
// The hostname queue is exercised separately with a virtual clock.
vi.mock("@/server/news/fetch", async (original) => {
  const transport = await original<typeof import("@/server/news/fetch")>();
  return { ...transport, createNewsFeedFetcher: transport.createFeedFetcher };
});
