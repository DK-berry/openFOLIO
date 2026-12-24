import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import {
  fetchOpenAlexBatchBySources,
  OpenAlexQuotaError,
} from "@/server/connectors/openalex";
import {
  fetchCrossrefConferenceWorks,
  fetchCrossrefJournalWorks,
} from "@/server/connectors/crossref";
import { runInline } from "@/server/pipeline/job-runner";
import { venueInput, directionInput, paperInput, radarInput } from "@/shared";
import { NEWS_SOURCES, finalizeNewsCandidates } from "@/server/news/sources";
import { distillNews } from "@/server/news/distill";

import { POST as extract } from "@/app/api/matrix/extract/route";
import { PATCH as patch } from "@/app/api/matrix/[paperId]/route";
import { GET as matrix } from "@/app/api/matrix/route";
import { POST as synthesis } from "@/app/api/synthesis/route";
import { scholars } from "@/server/db/schema";
import { getScholarGraph, rebuildScholarEdges } from "@/server/social/graph";

import { GET as related } from "@/app/api/papers/[id]/related/route";

let repo: db.Repository;
beforeEach(() => {
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
});
afterEach(() => {
  repo.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const quota = () =>
  new Response("Daily credit budget exhausted", {
    status: 429,
    headers: { "Retry-After": "53044" },
  });
it("uses one keyed request for 15 sources and immediately stops on daily quota", async () => {
  vi.stubEnv("OPENALEX_API_KEY", "test-key");
  const mock = vi.fn<(url: string) => Promise<Response>>(async () => quota());
  vi.stubGlobal("fetch", mock);
  const ids = Array.from({ length: 15 }, (_, i) => "S" + (i + 1));
  await expect(
    fetchOpenAlexBatchBySources(ids, { since: "2026-01-01" }),
  ).rejects.toBeInstanceOf(OpenAlexQuotaError);
  expect(mock).toHaveBeenCalledTimes(1);
  const params = new URL(mock.mock.calls[0]![0]).searchParams;
  expect(params.get("filter")).toBe(
    "primary_location.source.id:" +
      ids.join("|") +
      ",from_publication_date:2026-01-01",
  );
  expect(params.get("per_page")).toBe("100");
  expect(params.get("api_key")).toBe("test-key");
});

const journal = {
  abbr: "C&E",
  fullName: "Computers & Education",
  rankValue: "Q1",
};
function article(day: string, container = journal.fullName) {
  return {
    DOI: "10.5555/KT",
    title: ["Deep information retrieval for query relevance"],
    "container-title": [container],
    abstract:
      "<jats:p>Information retrieval with query relevance and data analysis. Experiments compare accuracy.</jats:p>",
    issued: { "date-parts": [day.split("-").map(Number)] },
    "is-referenced-by-count": 25,
    author: [
      {
        given: "Jane",
        family: "Doe",
        sequence: "first",
        ORCID: "0000-0001-1234-5678",
        affiliation: [{ name: "University" }],
      },
      { given: "John", family: "Smith" },
    ],
  };
}
it("keeps Crossref provenance and rejects off-venue and preprint hits", async () => {
  const options = {
    query: "information retrieval",
    fromDate: "2015-01-01",
    untilDate: "2026-01-01",
  };
  const kdd = {
    abbr: "KDD",
    fullName: "ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
  };
  const good = article(
    "2022-01-02",
    "Proceedings of the 28th ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
  );
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json({
      message: {
        items: [
          url.includes("journals/") ? article("2022-01-02") : good,
          article("2022", "Unknown Conference"),
          article("2022", "KDD Workshop"),
          { ...good, publisher: "Research Square" },
          { ...good, DOI: "10.6084/m9.figshare.123" },
        ],
      },
    }),
  );
  const rows = await fetchCrossrefJournalWorks("0360-1315", journal, options);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    venueTier: "Q1",
    citationCount: 25,
    publishedAt: "2022-01-02",
    externalUrl: "https://doi.org/10.5555/kt",
    abstract:
      "Information retrieval with query relevance and data analysis. Experiments compare accuracy.",
    authorProfiles: [
      {
        name: "Jane Doe",
        position: "first",
        affiliation: "University",
        orcid: "0000-0001-1234-5678",
      },
      { position: "last", isCorresponding: true },
    ],
  });
  expect(
    await fetchCrossrefConferenceWorks(kdd.fullName, kdd, options),
  ).toHaveLength(1);
});

it.each(["latest", "backfill", "empty"] as const)(
  "recovers %s slices from the scoped Crossref journal",
  async (mode) => {
    repo.addDirection(
      directionInput.parse({
        slug: "information-retrieval",
        name: "KT",
        keywords: ["information retrieval", "query relevance"],
      }),
    );
    const venue = repo.addVenue(
      venueInput.parse({
        ...journal,
        kind: "journal",
        rankSystem: "cas",
        connectorType: "openalex",
        connectorConfig: { sourceId: "S123" },
      }),
    );
    const day = mode === "latest" ? db.shanghaiDay() : "2020-01-01";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url.includes("api.openalex.org"))
        return mode === "empty" ? Response.json({ results: [] }) : quota();
      return Response.json({ message: { items: [article(day)] } });
    });
    const result = await runInline(repo, {
      venueIds: [venue.id],
      stream: mode === "latest" ? "latest" : "backfill",
      useLlm: false,
    });
    expect(calls.some((url) => url.includes("journals/0360-1315/works"))).toBe(
      true,
    );
    expect(result.inserted).toBe(1);
    expect(repo.listRadar()[0]?.venueId).toBe(venue.id);
    if (mode !== "empty")
      expect(
        calls.filter((url) => url.includes("api.openalex.org")),
      ).toHaveLength(1);
  },
);

it("balances all six feeds before distillation and preserves matched punctuation", async () => {
  const input = NEWS_SOURCES.flatMap((source) =>
    Array.from({ length: source.key === "google-news" ? 50 : 2 }, (_, i) => ({
      sourceKey: source.key,
      sourceName: source.name,
      id: source.key + i,
      sourceUrl: "https://news.example/" + source.key + i,
      title: "《量化模型》发布》" + source.key + i,
      snippet: "模型》性能（提高），公开了可复查的实验条件。【",
      publishedAt: new Date(
        Date.now() - (source.key === "google-news" ? 0 : 100000),
      ).toISOString(),
    })),
  );
  const pool = finalizeNewsCandidates(input);
  expect(pool.filter((c) => c.sourceKey === "google-news")).toHaveLength(3);
  expect(new Set(pool.slice(0, 6).map((c) => c.sourceKey)).size).toBe(6);
  const { items } = await distillNews(input);
  expect(items[0]?.headlineZh).toMatch(/^《量化模型》发布[^》]+$/);
  expect(items[0]?.summaryZh).toBe("模型性能（提高），公开了可复查的实验条件。");
});

const request = (body: unknown) =>
  new Request("http://localhost", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
function paper(n: number) {
  return repo.addPaper(
    paperInput.parse({
      uniqueKey: "doi:10.5555/" + n,
      doi: "10.5555/" + n,
      title: "Information retrieval " + n,
      authors: ["Jane Doe"],
      publishedAt: "2020-01-01",
      abstract: "We measured AUC on Corpus-B. Sample size was 120 students.",
      externalUrl: "https://doi.org/10.5555/" + n,
    }),
  );
}
it("extracts custom values for all targets, preserves manual cells, and validates the column limit", async () => {
  const paperIds = Array.from({ length: 16 }, (_, i) => paper(i).id);
  const paperId = paperIds[0]!;
  const customColumns = ["Dataset", "Sample size", "样本量与被试"];
  const extracted = await extract(request({ paperIds, customColumns }));
  expect(extracted.status).toBe(200);
  expect(
    (await extracted.json()).customValues[paperId]["样本量与被试"],
  ).toContain("120 students");
  expect(
    (
      await patch(request({ customValues: { Dataset: "Revised" } }), {
        params: Promise.resolve({ paperId }),
      })
    ).status,
  ).toBe(200);
  await extract(
    request({ paperIds, customColumns: [...customColumns, "Metric"] }),
  );
  const data = await (await matrix(new Request("http://localhost"))).json();
  expect(data.customColumns).toEqual([...customColumns, "Metric"]);
  expect(data.customValues[paperId].Dataset).toBe("Revised");
  expect(data.customValues[paperIds[15]!].Dataset).toContain("AUC");
  expect(data.customValues[paperId]["Sample size"]).toContain("120");
  expect(
    (
      await extract(
        request({ customColumns: ["1", "2", "3", "4", "5", "6", "7"] }),
      )
    ).status,
  ).toBe(400);
});
it("switches from related work with citations to a four-question NSFC review", async () => {
  const paperIds = [paper(1).id];
  const ask = async (style: string) =>
    (
      await synthesis(request({ question: "信息检索", paperIds, style }))
    ).json();
  const related = await ask("related_work");
  expect(related.answerMd).toContain("[Doe, 2020]");
  expect(related.reviewerCritiques).toEqual([]);
  const review = await ask("nsfc_review");
  expect(review.answerMd).toContain("科研问题与证据审查");
  expect(review.reviewerCritiques).toHaveLength(4);
  expect(review.reviewerCritiques.join("")).toContain("可识别");
});

it("keeps Crossref coauthors and sees new local edges even when a graph exists", async () => {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  for (const [i, displayName] of [
    "Jane Doe",
    "John Smith",
    "Alice Lee",
  ].entries())
    repo.db
      .insert(scholars)
      .values({ openAlexId: "A" + (i + 1), displayName, group: "primary" })
      .run();
  vi.stubGlobal("fetch", async (url: string) =>
    url.includes("openalex.org")
      ? quota()
      : Response.json({ message: { items: [article("2020-01-02")] } }),
  );
  await rebuildScholarEdges(repo, { includeRemote: true });
  expect((await getScholarGraph(repo)).edges).toHaveLength(1);
  repo.addRadar(
    radarInput.parse({
      uniqueKey: "title:test",
      title: "Other work",
      authors: ["Jane Doe", "Alice Lee"],
      externalUrl: "https://example.com",
    }),
  );
  expect((await getScholarGraph(repo)).edges).toHaveLength(2);
});

it("returns offline neighbors, then caches only DOI references and verified citing works", async () => {
  const a = paper(1),
    b = paper(2);
  const get = async () =>
    (
      await related(new Request("http://localhost"), {
        params: Promise.resolve({ id: a.id }),
      })
    ).json();
  const item = article("2024-02-02");
  const mock = vi.fn(async (url: string) => {
    if (url.includes("openalex")) return quota();
    if (url.includes("works?"))
      return Response.json({
        message: {
          items: [
            { ...item, reference: [{ DOI: a.doi }] },
            { ...item, DOI: "10.5555/unrelated" },
          ],
        },
      });
    return Response.json({
      message: {
        reference: [
          {
            DOI: "10.5555/3",
            "article-title": "Prior",
            year: "2018",
            author: "Ann",
          },
        ],
      },
    });
  });
  vi.stubGlobal("fetch", mock);
  expect(await get()).toMatchObject({
    paperId: a.id,
    earlierWorks: [],
    laterWorks: [],
    similarInFolio: [{ inFolioPaperId: b.id }],
  });
  expect(mock).not.toHaveBeenCalled();
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const result = await get();
  expect(result).toMatchObject({
    earlierWorks: [{ year: 2018, title: "Prior" }],
    laterWorks: [{ doi: "10.5555/kt" }],
  });
  const count = mock.mock.calls.length;
  expect(await get()).toEqual(result);
  expect(mock).toHaveBeenCalledTimes(count);
});

it("recovers an empty ITS slice with exact proceedings aliases and preserves year-only dates", async () => {
  const venue = repo.addVenue(
    venueInput.parse({
      abbr: "ITS",
      fullName: "International Conference on Intelligent Tutoring Systems",
      kind: "conference",
      connectorType: "openalex",
      connectorConfig: { sourceId: "S8" },
    }),
  );
  repo.addDirection(
    directionInput.parse({
      slug: "information-retrieval",
      name: "KT",
      keywords: ["information retrieval"],
    }),
  );
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("openalex.org")) return Response.json({ results: [] });
    requests.push(new URL(url));
    return Response.json({
      message: {
        items: [
          article("2022", "Intelligent Tutoring Systems"),
          {
            ...article(
              "2022",
              "International Journal of Intelligent Tutoring Systems",
            ),
            DOI: "10.5555/offvenue",
          },
        ],
      },
    });
  });
  const result = await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearTo: 2025,
    useLlm: false,
  });
  expect(requests[0]?.searchParams.get("filter")).toContain(
    "from-pub-date:2015-01-01",
  );
  expect(result.inserted).toBe(1);
  expect(repo.listRadar()[0]).toMatchObject({
    venueId: venue.id,
    publishedAt: null,
  });
});
