import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { venueCoverageResponse } from "@/shared";
import { venueCoverage } from "@/server/db/schema";
import { seedTestWorkspace as seedPresetData } from "./fixtures/workspace";
import {
  fetchProceedings,
  jmlrVolumeForYear,
  parseAclAnthology,
  parseCvfProceedings,
  parseJedmIssueArticles,
  parseJedmOai,
  parseJedmOaiPage,
  parseJmlrVolume,
  parseNeuripsProceedings,
  proceedingsProvider,
} from "@/server/connectors/proceedings";
import {
  PACMHCI_ISSN,
  fetchCrossrefVenueSweep,
  journalIssns,
  journalIssnsFor,
} from "@/server/connectors/crossref";
import { fetchOpenAlexBySourceId } from "@/server/connectors/openalex";
import {
  SEMANTIC_SCHOLAR_FIELDS,
  fetchSemanticScholarVenue,
  parseSemanticScholarBulk,
  semanticScholarVenueQuery,
} from "@/server/connectors/semantic-scholar";
import { runInline } from "@/server/pipeline/job-runner";
import { venueReport } from "@/server/pipeline/coverage";
import { GET as coverage } from "@/app/api/venues/coverage/route";
import {
  formatCoverageBadge,
  formatProviderDisplay,
} from "@/components/tracking";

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

const jmlrHtml = `<dl>
<dt>Information Retrieval at Scale</dt>
<dd><b><i>Mei Lin, Alex Example</i></b>; (1):1&minus;20, 2026.
<br>[<a href='/papers/v27/22-001.html'>abs</a>][<a target=_blank href='/papers/volume27/22-001/22-001.pdf'>pdf</a>][<a href="/papers/v27/22-001.bib">bib</a>]</dd>
</dl>`;

const jedmRecord = (
  title: string,
  date: string,
  id: string,
  extra = "",
) => `<record><header><identifier>oai:${id}</identifier></header><metadata><oai_dc:dc>
<dc:title xml:lang="en">${title}</dc:title>
<dc:creator xml:lang="en">Taherkhani, Ahmad</dc:creator>
<dc:creator xml:lang="en">Malmi, Lauri</dc:creator>
<dc:description xml:lang="en">We present a method &amp; evaluate it.</dc:description>
<dc:date>${date}</dc:date>
<dc:identifier>https://jedm.educationaldatamining.org/index.php/JEDM/article/view/${id}</dc:identifier>
<dc:identifier>10.5281/zenodo.${id}</dc:identifier>
<dc:relation>https://jedm.educationaldatamining.org/index.php/JEDM/article/view/${id}/pdf</dc:relation>
${extra}
</oai_dc:dc></metadata></record>`;

const jedmXmlPage = (records: string, token?: string) =>
  `<OAI-PMH><ListRecords>${records}${
    token
      ? `<resumptionToken completeListSize="3">${token}</resumptionToken>`
      : ""
  }</ListRecords></OAI-PMH>`;

const cvfHtml = `<dt class="ptitle"><br><a href="/content/CVPR2026/html/Xiao_Test_CVPR_2026_paper.html">Test CVPR Paper</a></dt>
<dd>
<form id="f1" action="/CVPR2026" method="post" class="authsearch">
<input type="hidden" name="query_author" value="Jie Xiao">
<a href="#">Jie Xiao</a>,
</form>
<form id="f2" action="/CVPR2026" method="post" class="authsearch">
<input type="hidden" name="query_author" value="Peiyong Wang">
<a href="#">Peiyong Wang</a>
</form>
</dd>
<dd>[<a href="/content/CVPR2026/papers/Xiao_Test_CVPR_2026_paper.pdf">pdf</a>]
<div class="bibref pre-white-space">@InProceedings{Xiao_2026_CVPR, title={Test CVPR Paper}}</div></dd>`;

const neuripsOldHtml = `<ul class="paper-list"><li class="conference"><a title="paper title" href="/paper_files/paper/2023/hash/abc-Abstract-Conference.html">Sparse Additive Mechanism</a><i>Michael Bereket, Theofanis Karaletsos</i></li></ul>`;
const neuripsNewHtml = `<ul class="paper-list"><li class="conference" data-track="conference"><div class="paper-content"><a title="paper title" href="/paper_files/paper/2025/hash/xyz-Abstract-Conference.html">Gaze to the Stars</a><span class="paper-authors">Behnaz Farahi, Sergio Mutis</span></div></li></ul>`;

it("parses JMLR volumes and maps years deterministically", () => {
  expect(jmlrVolumeForYear(2026)).toBe(27);
  expect(jmlrVolumeForYear(2015)).toBe(16);
  expect(proceedingsProvider("JMLR")).toBe("jmlr");
  expect(parseJmlrVolume(jmlrHtml, 2026)).toMatchObject([
    {
      title: "Information Retrieval at Scale",
      authors: ["Mei Lin", "Alex Example"],
      year: 2026,
      venueAbbr: "JMLR",
      externalUrl: "https://jmlr.org/papers/v27/22-001.html",
      oaPdfUrl: "https://jmlr.org/papers/volume27/22-001/22-001.pdf",
      rawSource: "jmlr",
    },
  ]);
});

it("fetches JMLR official pages and keeps a missing volume unresolved", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return new Response(jmlrHtml, { status: 200 });
  });
  const page = await fetchProceedings(
    "JMLR",
    2026,
    2026,
    new AbortController().signal,
  );
  expect(urls).toEqual(["https://jmlr.org/papers/v27/"]);
  expect(page).toMatchObject({ provider: "jmlr" });
  expect(page.candidates).toHaveLength(1);
  expect(page.missing).toEqual([]);

  vi.stubGlobal(
    "fetch",
    async () => new Response("not found", { status: 404 }),
  );
  const future = await fetchProceedings(
    "JMLR",
    2027,
    2027,
    new AbortController().signal,
  );
  expect(future.candidates).toEqual([]);
  expect(future.missing).toEqual([2027]);
  expect(future.problems.join()).toContain("404");
});

it("parses JEDM OAI-PMH records with abstracts, dates, DOIs and filters by year", () => {
  const xml = jedmXmlPage(
    jedmRecord("Beacon-Based Method", "2024-09-01", "5") +
      jedmRecord("Old Editorial", "2013-09-01", "6"),
    "next-token",
  );
  expect(parseJedmOaiPage(xml, 2024, 2026).resumptionToken).toBe("next-token");
  expect(parseJedmOai(xml, 2024, 2026)).toMatchObject([
    {
      title: "Beacon-Based Method",
      authors: ["Taherkhani, Ahmad", "Malmi, Lauri"],
      abstract: "We present a method & evaluate it.",
      publishedAt: "2024-09-01",
      year: 2024,
      doi: "10.5281/zenodo.5",
      externalUrl:
        "https://jedm.educationaldatamining.org/index.php/JEDM/article/view/5",
      oaPdfUrl:
        "https://jedm.educationaldatamining.org/index.php/JEDM/article/view/5/pdf",
      venueAbbr: "JEDM",
      rawSource: "jedm",
    },
  ]);
});

it("fetches JEDM OAI with bounded resumption tokens and falls back to issue archive", async () => {
  const calls: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    calls.push(url);
    if (url.searchParams.get("resumptionToken") === "next-token") {
      return new Response(
        jedmXmlPage(jedmRecord("Second Paper", "2026-03-01", "7")),
      );
    }
    return new Response(
      jedmXmlPage(jedmRecord("First Paper", "2026-01-01", "5"), "next-token"),
    );
  });
  const page = await fetchProceedings(
    "JEDM",
    2026,
    2026,
    new AbortController().signal,
  );
  expect(page.provider).toBe("jedm");
  expect(page.candidates.map((c) => c.title)).toEqual([
    "First Paper",
    "Second Paper",
  ]);
  expect(calls).toHaveLength(2);
  expect(calls[0]!.searchParams.get("metadataPrefix")).toBe("oai_dc");
  expect(calls[0]!.searchParams.get("from")).toBe("2026-01-01");
  expect(calls[0]!.searchParams.get("until")).toBe("2026-12-31");
  expect(calls[1]!.searchParams.get("resumptionToken")).toBe("next-token");

  const archiveCalls: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const href = String(input);
    archiveCalls.push(href);
    if (href.includes("/oai?")) return new Response(jedmXmlPage(""));
    if (href.includes("/issue/archive")) {
      return new Response(
        `<a class="cover" href="https://jedm.educationaldatamining.org/index.php/JEDM/issue/view/48">issue</a>
         <!-- Vol 18 No 2 (2026)<br> -->`,
      );
    }
    return new Response(
      `<div class="article-summary media"><h3 class="media-heading">
       <a href="https://jedm.educationaldatamining.org/index.php/JEDM/article/view/960">Course Workload Models</a>
       </h3><div class="authors">Conrad Borchers, Zachary A. Pardos</div></div>`,
    );
  });
  const fallback = await fetchProceedings(
    "JEDM",
    2026,
    2026,
    new AbortController().signal,
  );
  expect(archiveCalls.some((url) => url.includes("/issue/archive"))).toBe(true);
  expect(fallback.candidates).toMatchObject([
    {
      title: "Course Workload Models",
      authors: ["Conrad Borchers", "Zachary A. Pardos"],
      year: 2026,
      rawSource: "jedm",
    },
  ]);
  expect(
    parseJedmIssueArticles(
      `<h3 class="media-heading"><a href="https://jedm.educationaldatamining.org/index.php/JEDM/article/view/1">One</a></h3><div class="authors">A, B</div>`,
      2026,
      "https://jedm.educationaldatamining.org/index.php/JEDM/issue/view/1",
    ),
  ).toHaveLength(1);
});

it("parses CVF ptitle blocks and keeps 404 editions unresolved", async () => {
  expect(parseCvfProceedings(cvfHtml, 2026)).toMatchObject([
    {
      title: "Test CVPR Paper",
      authors: ["Jie Xiao", "Peiyong Wang"],
      year: 2026,
      venueAbbr: "CVPR",
      externalUrl:
        "https://openaccess.thecvf.com/content/CVPR2026/html/Xiao_Test_CVPR_2026_paper.html",
      oaPdfUrl:
        "https://openaccess.thecvf.com/content/CVPR2026/papers/Xiao_Test_CVPR_2026_paper.pdf",
      rawSource: "cvf",
    },
  ]);
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return new Response(cvfHtml);
  });
  const page = await fetchProceedings(
    "CVPR",
    2026,
    2026,
    new AbortController().signal,
  );
  expect(urls).toEqual(["https://openaccess.thecvf.com/CVPR2026?day=all"]);
  expect(page.provider).toBe("cvf");
  expect(page.candidates).toHaveLength(1);

  vi.stubGlobal("fetch", async () => new Response("missing", { status: 404 }));
  const future = await fetchProceedings(
    "CVPR",
    2027,
    2027,
    new AbortController().signal,
  );
  expect(future.candidates).toEqual([]);
  expect(future.missing).toEqual([2027]);
  expect(future.problems.join()).toContain("404");
});

it("parses NeurIPS old/new markup and keeps a missing 2026 index unresolved", async () => {
  expect(parseNeuripsProceedings(neuripsOldHtml, 2023)).toMatchObject([
    {
      title: "Sparse Additive Mechanism",
      authors: ["Michael Bereket", "Theofanis Karaletsos"],
      year: 2023,
      venueAbbr: "NeurIPS",
      externalUrl:
        "https://proceedings.neurips.cc/paper_files/paper/2023/hash/abc-Abstract-Conference.html",
      rawSource: "neurips",
    },
  ]);
  expect(parseNeuripsProceedings(neuripsNewHtml, 2025)).toMatchObject([
    {
      title: "Gaze to the Stars",
      authors: ["Behnaz Farahi", "Sergio Mutis"],
      externalUrl:
        "https://proceedings.neurips.cc/paper_files/paper/2025/hash/xyz-Abstract-Conference.html",
    },
  ]);

  vi.stubGlobal("fetch", async () => new Response("missing", { status: 404 }));
  const future = await fetchProceedings(
    "NeurIPS",
    2026,
    2026,
    new AbortController().signal,
  );
  expect(future.candidates).toEqual([]);
  expect(future.missing).toEqual([2026]);
  expect(future.problems.join()).toContain("404");

  const requested: string[] = [];
  const archivedTracks = [
    ["datasets_and_benchmarks_track", "Evaluating Benchmarks"],
    ["position_paper_track", "A Position on Learning"],
    ["creative_ai_track", "Creative Work"],
    ["journal_track", "Journal Presentation"],
  ]
    .map(
      ([track, title]) =>
        `<li class="conference" data-track="${track}"><a href="/${track}">${title}</a></li>`,
    )
    .join("");
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requested.push(url.pathname);
    if (url.pathname.endsWith("/vol38-main-conference"))
      return new Response(
        neuripsNewHtml.replace("</ul>", archivedTracks + "</ul>"),
      );
    return new Response(
      `<ul><li class="creative_ai_track">Creative track only</li></ul>
       <a href="/paper_files/paper/2025/vol38-main-conference">Main conference</a>`,
    );
  });
  const page = await fetchProceedings(
    "NeurIPS",
    2025,
    2025,
    new AbortController().signal,
  );
  expect(requested).toEqual([
    "/paper_files/paper/2025",
    "/paper_files/paper/2025/vol38-main-conference",
  ]);
  expect(page.candidates.map((row) => row.title)).toEqual([
    "Gaze to the Stars",
    "Evaluating Benchmarks",
    "A Position on Learning",
  ]);
});

it("does not infer missing editions from an ACL 404 or empty page", async () => {
  for (const abbr of ["NAACL", "COLING"]) {
    for (const status of [200, 403, 404]) {
      vi.stubGlobal(
        "fetch",
        async () => new Response("<html>No events</html>", { status }),
      );
      const page = await fetchProceedings(
        abbr,
        2025,
        2025,
        new AbortController().signal,
      );
      expect(page.missing).toEqual([2025]);
      expect(page.problems.join()).toContain(
        status === 200 ? "未解析" : String(status),
      );
    }
  }
});

it("supports TASLP dual ISSN including the 2025+ 2998-4173 identifier", async () => {
  expect(journalIssns.TASLP).toEqual(
    expect.arrayContaining(["2329-9290", "2329-9304", "2998-4173"]),
  );
  expect(journalIssnsFor("TASLP")).toEqual([
    "2329-9290",
    "2329-9304",
    "2998-4173",
  ]);
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "TASLP")!;
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    return Response.json({
      message: {
        "total-results": 2,
        items: [
          {
            DOI: "10.5555/taslp.new",
            title: ["Speech and Language Models for Learners"],
            ISSN: ["2998-4173"],
            type: "journal-article",
            issued: { "date-parts": [[2026]] },
          },
          {
            DOI: "10.5555/offvenue",
            title: ["Off venue paper"],
            ISSN: ["9999-0000"],
            type: "journal-article",
            issued: { "date-parts": [[2026]] },
          },
        ],
      },
    });
  });
  const page = await fetchCrossrefVenueSweep(venue, {
    fromDate: "2026-01-01",
    untilDate: "2026-12-31",
  });
  expect(requests[0]!.pathname).toBe("/works");
  const filter = requests[0]!.searchParams.get("filter")!;
  expect(filter).toContain("issn:2329-9290");
  expect(filter).toContain("issn:2329-9304");
  expect(filter).toContain("issn:2998-4173");
  expect(page.candidates).toMatchObject([
    {
      title: "Speech and Language Models for Learners",
      doi: "10.5555/taslp.new",
    },
  ]);
});

it("rescues CSCW through PACMHCI issue awareness and ACM DOI prefix queries", async () => {
  expect(PACMHCI_ISSN).toBe("2573-0142");
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "CSCW")!;
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    if (requests.length === 1) {
      return Response.json({
        message: { "total-results": 0, items: [] },
      });
    }
    return Response.json({
      message: {
        "total-results": 2,
        items: [
          {
            DOI: "10.1145/cscw.1",
            title: ["Studies of Collaborative Work"],
            ISSN: ["2573-0142"],
            issue: "CSCW1",
            type: "journal-article",
            "container-title": [
              "Proceedings of the ACM on Human-Computer Interaction",
            ],
            issued: { "date-parts": [[2026]] },
          },
          {
            DOI: "10.1145/chi.1",
            title: ["A CHI Paper in the Same Journal"],
            ISSN: ["2573-0142"],
            issue: "CHI1",
            type: "journal-article",
            "container-title": [
              "Proceedings of the ACM on Human-Computer Interaction",
            ],
            issued: { "date-parts": [[2026]] },
          },
        ],
      },
    });
  });
  const page = await fetchCrossrefVenueSweep(venue, {
    fromDate: "2026-01-01",
    untilDate: "2026-12-31",
  });
  expect(requests[1]!.searchParams.get("filter")).toContain("prefix:10.1145");
  expect(requests[1]!.searchParams.get("query.container-title")).toBe("CSCW");
  expect(page.candidates).toMatchObject([
    { doi: "10.1145/cscw.1", title: "Studies of Collaborative Work" },
  ]);
});

it.each([
  [
    "KDD",
    "10.1145",
    "SIGKDD",
    "Proceedings of the 32nd ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
    "proceedings-article",
  ],
  [
    "AIED",
    "10.1007",
    "Artificial Intelligence in Education",
    "Artificial Intelligence in Education",
    "book-chapter",
  ],
  [
    "ICDM",
    "10.1109",
    "International Conference on Data Mining",
    "2026 IEEE International Conference on Data Mining (ICDM)",
    "proceedings-article",
  ],
])(
  "rescues %s via publisher DOI prefix %s query variants",
  async (abbr, prefix, query, container, type) => {
    seedPresetData(repo);
    const venue = repo.listVenues().find((v) => v.abbr === abbr)!;
    const requests: URL[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      requests.push(url);
      if (requests.length === 1) {
        return Response.json({ message: { "total-results": 0, items: [] } });
      }
      return Response.json({
        message: {
          "total-results": 1,
          items: [
            {
              DOI: `${prefix}/paper.1`,
              title: ["Information Retrieval for Students"],
              type,
              "container-title": [container],
              issued: { "date-parts": [[2026]] },
            },
          ],
        },
      });
    });
    const page = await fetchCrossrefVenueSweep(venue, {
      fromDate: "2026-01-01",
      untilDate: "2026-12-31",
    });
    expect(requests.length).toBeGreaterThanOrEqual(2);
    const rescue = requests[1]!;
    expect(rescue.searchParams.get("filter")).toContain(`prefix:${prefix}`);
    expect(rescue.searchParams.get("query.container-title")).toBe(query);
    expect(rescue.searchParams.get("query.bibliographic")).toBe(query);
    expect(page.candidates).toHaveLength(1);
    expect(page.candidates[0]?.title).toBe("Information Retrieval for Students");
  },
);

const oaWorkFixture = (sourceId: string, title: string, year: number) => ({
  id: `https://openalex.org/W-${year}-${title.length}`,
  display_name: title,
  doi: `https://doi.org/10.5555/${sourceId}.${year}.${title.length}`,
  publication_year: year,
  publication_date: `${year}-06-01`,
  cited_by_count: 12,
  abstract_inverted_index: { Students: [0], master: [1], tracing: [2] },
  authorships: [{ author: { display_name: "Mei Lin" } }],
  primary_location: {
    source: { id: `https://openalex.org/${sourceId}` },
  },
});

it("fetches exact OpenAlex source IDs with cursor pagination and no keyword search", async () => {
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    requests.push(url);
    if (url.searchParams.get("cursor") === "*") {
      return Response.json({
        results: [
          oaWorkFixture("S4306418947", "Intelligent tutoring systems", 2025),
          oaWorkFixture("S999999", "Leaked other source", 2025),
        ],
        meta: { next_cursor: "page-2", count: 3 },
      });
    }
    return Response.json({
      results: [oaWorkFixture("S4306418947", "Learner modeling", 2026)],
      meta: { count: 3 },
    });
  });
  const page = await fetchOpenAlexBySourceId("S4306418947", 2025, 2026);
  expect(requests).toHaveLength(2);
  expect(requests[0]!.searchParams.get("filter")).toBe(
    "primary_location.source.id:S4306418947,publication_year:2025-2026",
  );
  expect(requests[0]!.searchParams.get("per-page")).toBe("200");
  expect(requests[0]!.searchParams.has("search")).toBe(false);
  expect(requests[1]!.searchParams.get("cursor")).toBe("page-2");
  expect(page.scanned).toBe(3);
  expect(page.partial).toBe(false);
  expect(page.candidates.map((c) => c.title)).toEqual([
    "Intelligent tutoring systems",
    "Learner modeling",
  ]);
});

it("retries transient OpenAlex 429 honoring Retry-After for source fetches", async () => {
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls++;
    return calls === 1
      ? new Response("Slow down", {
          status: 429,
          headers: { "Retry-After": "1" },
        })
      : Response.json({
          results: [oaWorkFixture("S4306418947", "Recovered work", 2026)],
        });
  });
  const page = await fetchOpenAlexBySourceId("S4306418947", 2026, 2026);
  expect(calls).toBe(2);
  expect(page.candidates).toHaveLength(1);
  expect(page.partial).toBe(false);
});

it("stops exact OpenAlex source pagination at ten pages", async () => {
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls++;
    return Response.json({
      results: [oaWorkFixture("S4306418947", `Paper ${calls}`, 2026)],
      meta: { next_cursor: `cursor-${calls}` },
    });
  });
  const page = await fetchOpenAlexBySourceId("S4306418947", 2026, 2026);
  expect(calls).toBe(10);
  expect(page.partial).toBe(true);
  expect(page.scanned).toBe(10);
});

it("maps canonical venue aliases and normalizes Semantic Scholar bulk papers", () => {
  expect(semanticScholarVenueQuery("AIED", "AIED")).toBe(
    "Artificial Intelligence in Education",
  );
  expect(semanticScholarVenueQuery("ITS", "ITS")).toBe(
    "Intelligent Tutoring Systems",
  );
  expect(semanticScholarVenueQuery("ECML-PKDD", "x")).toBe("ECML/PKDD");
  expect(semanticScholarVenueQuery("UnknownVenue", "My Conference")).toBe(
    "My Conference",
  );
  const rows = parseSemanticScholarBulk(
    {
      data: [
        {
          paperId: "abc",
          title: "Information Retrieval for Learners",
          abstract: "  A study  of query relevance. ",
          year: 2026,
          venue: "Artificial Intelligence in Education",
          publicationDate: "2026-07-01",
          authors: [{ name: "Mei Lin" }, { name: "Alex Example" }],
          externalIds: { DOI: "10.5555/kt", ArXiv: "2601.12345" },
          openAccessPdf: { url: "https://example.org/kt.pdf" },
          citationCount: 12,
        },
        {
          paperId: "xyz",
          title: "No DOI Paper",
          year: 2025,
          authors: [{ name: "Ada" }],
          externalIds: {},
        },
        {
          paperId: "outside",
          title: "Outside Range",
          year: 2024,
        },
        {
          paperId: "front",
          title: "Editorial Board",
          year: 2026,
        },
      ],
    },
    "AIED",
    "International Conference on Artificial Intelligence in Education",
    2025,
    2026,
  );
  expect(rows).toMatchObject([
    {
      title: "Information Retrieval for Learners",
      authors: ["Mei Lin", "Alex Example"],
      abstract: "A study of query relevance.",
      year: 2026,
      publishedAt: "2026-07-01",
      doi: "10.5555/kt",
      arxivId: "2601.12345",
      oaPdfUrl: "https://example.org/kt.pdf",
      citationCount: 12,
      externalUrl: "https://doi.org/10.5555/kt",
      venueAbbr: "AIED",
      rawSource: "semantic_scholar",
    },
    {
      title: "No DOI Paper",
      authors: ["Ada"],
      year: 2025,
      externalUrl: "https://www.semanticscholar.org/paper/xyz",
    },
  ]);
});

it("fetches Semantic Scholar bulk venue pages with aliases, fields and API key", async () => {
  vi.stubEnv("SEMANTIC_SCHOLAR_API_KEY", "secret-test-key");
  const calls: Array<{ url: URL; headers: Record<string, string> }> = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    if (url.searchParams.get("token") === "next-token") {
      return Response.json({
        data: [
          {
            paperId: "two",
            title: "Information retrieval second page",
            year: 2026,
            publicationDate: "2026-08-01",
            authors: [{ name: "Ada" }],
            externalIds: { DOI: "10.5555/two" },
            citationCount: 1,
          },
        ],
      });
    }
    return Response.json({
      data: [
        {
          paperId: "one",
          title: "Information retrieval first page",
          year: 2025,
          publicationDate: "2025-08-01",
          authors: [{ name: "Mei Lin" }],
          externalIds: { DOI: "10.5555/one" },
          citationCount: 3,
        },
      ],
      token: "next-token",
    });
  });
  const page = await fetchSemanticScholarVenue(
    "ITS",
    "International Conference on Intelligent Tutoring Systems",
    2025,
    2026,
  );
  expect(page.partial).toBe(false);
  expect(page.candidates).toHaveLength(2);
  expect(page.candidates.map((c) => c.title)).toEqual([
    "Information retrieval first page",
    "Information retrieval second page",
  ]);
  expect(calls).toHaveLength(2);
  expect(calls[0]!.url.pathname).toBe("/graph/v1/paper/search/bulk");
  expect(calls[0]!.url.searchParams.get("venue")).toBe(
    "Intelligent Tutoring Systems",
  );
  expect(calls[0]!.url.searchParams.get("year")).toBe("2025-2026");
  expect(calls[0]!.url.searchParams.get("fields")).toBe(
    SEMANTIC_SCHOLAR_FIELDS,
  );
  expect(calls[0]!.headers["x-api-key"]).toBe("secret-test-key");
  expect(calls[1]!.url.searchParams.get("token")).toBe("next-token");
});

it("handles Semantic Scholar 429 retry, persistent 429 and timeouts gracefully", async () => {
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls++;
    if (calls === 1) return new Response("rate limited", { status: 429 });
    return Response.json({
      data: [
        {
          paperId: "ok",
          title: "Recovered after retry",
          year: 2026,
          authors: [{ name: "Ada" }],
          externalIds: { DOI: "10.5555/ok" },
        },
      ],
    });
  });
  const retried = await fetchSemanticScholarVenue("AIED", "AIED", 2026, 2026);
  expect(calls).toBe(2);
  expect(retried.error).toBeUndefined();
  expect(retried.candidates).toHaveLength(1);

  calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls++;
    return new Response("rate limited", { status: 429 });
  });
  const limited = await fetchSemanticScholarVenue("AIED", "AIED", 2026, 2026);
  expect(calls).toBe(2);
  expect(limited.candidates).toEqual([]);
  expect(limited.error).toBeInstanceOf(Error);
  expect(limited.error?.message).toContain("429");

  vi.stubGlobal("fetch", async () => {
    throw new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
  });
  const timedOut = await fetchSemanticScholarVenue("AIED", "AIED", 2026, 2026);
  expect(timedOut.candidates).toEqual([]);
  expect(timedOut.error).toBeInstanceOf(Error);
  expect(timedOut.error?.message).toContain("超时");
});

it("rescues an OpenAlex venue through the exact source ID tier when Crossref is empty", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "ITS")!;
  const hosts: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    hosts.push(url.hostname);
    if (url.hostname === "api.crossref.org")
      return Response.json({ message: { "total-results": 0, items: [] } });
    const work = oaWorkFixture(
      "S4306418947",
      "Information retrieval and graph analysis in intelligent tutoring systems",
      2025,
    );
    return Response.json({ results: [work] });
  });
  const result = await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearFrom: 2025,
    yearTo: 2025,
    useLlm: false,
  });
  expect(result.inserted).toBe(1);
  expect(hosts).toContain("api.openalex.org");
  expect(repo.listRadar()).toMatchObject([
    {
      venueId: venue.id,
      title:
        "Information retrieval and graph analysis in intelligent tutoring systems",
    },
  ]);
  const coverage = venueCoverageResponse.parse(venueReport(repo));
  expect(coverage.items.find((i) => i.venueId === venue.id)).toMatchObject({
    status: "complete",
    providerUsed: "openalex",
    matchedCount: 1,
    lastError: null,
  });
});

it("rescues a DBLP Anubis-blocked venue through Semantic Scholar Tier 4", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "AIED")!;
  const hosts: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    hosts.push(url.hostname);
    if (url.hostname === "api.crossref.org")
      return Response.json({ message: { "total-results": 0, items: [] } });
    if (url.hostname === "dblp.org") {
      return new Response(
        "<html><head><title>Making sure you're not a bot!</title></head><body>Anubis</body></html>",
        { status: 202 },
      );
    }
    if (url.hostname === "api.semanticscholar.org") {
      return Response.json({
        data: [
          {
            paperId: "aied-2026",
            venue: "Artificial Intelligence in Education",
            title: "Information retrieval for AI education",
            abstract: "We evaluate query relevance and graph analysis.",
            year: 2026,
            publicationDate: "2026-07-01",
            authors: [{ name: "Mei Lin" }],
            externalIds: { DOI: "10.5555/aied.2026" },
            citationCount: 4,
          },
        ],
      });
    }
    throw new Error(`Unexpected HTTP request: ${url.toString()}`);
  });
  const result = await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearFrom: 2026,
    yearTo: 2026,
    useLlm: false,
  });
  expect(result.inserted).toBe(1);
  expect(hosts).toContain("dblp.org");
  expect(hosts).toContain("api.semanticscholar.org");
  expect(repo.listRadar()).toMatchObject([
    { venueId: venue.id, title: "Information retrieval for AI education" },
  ]);
  const report = venueCoverageResponse.parse(venueReport(repo));
  expect(report.items.find((i) => i.venueId === venue.id)).toMatchObject({
    providerUsed: "semantic_scholar",
    matchedCount: 1,
    totalScanned: 1,
  });
  expect(report.items.find((i) => i.venueId === venue.id)?.status).not.toBe(
    "failed",
  );
});

it.each(["NAACL", "COLING"])(
  "records %s 2026 separately with schedule evidence",
  async (abbr) => {
    seedPresetData(repo);
    const venue = repo.listVenues().find((v) => v.abbr === abbr)!;
    const hosts: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      hosts.push(url.hostname);
      return new Response(null, { status: 404 });
    });
    await runInline(repo, {
      stream: "backfill",
      venueIds: [venue.id],
      yearFrom: 2026,
      yearTo: 2026,
      useLlm: false,
    });
    expect(hosts).toEqual([]);
    const { items, summary } = venueCoverageResponse.parse(
      await (await coverage()).json(),
    );
    const item = items.find((i) => i.venueId === venue.id)!;
    expect(item).toMatchObject({
      status: "unavailable",
      totalScanned: 0,
      matchedCount: 0,
      yearsCovered: "",
      lastError: expect.stringContaining("https://"),
    });
    expect(summary).toMatchObject({
      coveredVenues: 0,
      unavailableVenues: 1,
      missingVenues: summary.totalVenues - 1,
    });
    expect(formatCoverageBadge(item)).toMatchObject({
      text: "2026 无独立届次",
      tone: "neutral",
    });
    expect(formatProviderDisplay("semantic_scholar")).toBe("Semantic Scholar");
    expect(formatProviderDisplay("jmlr")).toBe("JMLR");
    expect(formatProviderDisplay("jedm")).toBe("JEDM OAI");
    expect(formatProviderDisplay("cvf")).toBe("CVF");
    expect(formatProviderDisplay("neurips")).toBe("NeurIPS");
  },
);

const sweep2026 = { fromDate: "2026-01-01", untilDate: "2026-12-31" };

it.each(["ACL", "EMNLP"])(
  "keeps %s main and Findings volumes in scope",
  (abbr) => {
    const venue = abbr.toLowerCase();
    const series = [
      venue + "-main",
      "findings-" + venue,
      venue + "-demo",
      venue + "-industry",
      venue + "-tutorials",
      venue + "-workshop",
      venue + "-srw",
      venue + "-system-demonstrations",
      "semeval-1",
      "tacl-1",
    ];
    const html = series
      .map((name) => `<a href=/2026.${name}.1/>Study for ${name}</a>`)
      .join("");
    expect(parseAclAnthology(html, abbr, 2026).map((row) => row.title)).toEqual(
      ["Study for " + venue + "-main", "Study for findings-" + venue],
    );
  },
);

it("sweeps the IEDMS archive when a stored EDM venue still points to the wrong index", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((row) => row.abbr === "EDM")!;
  repo.updateVenue(venue.id, {
    connectorType: "openalex",
    connectorConfig: { sourceId: "S4306418235" },
  });
  const id = "2026.EDM.full-papers.85";
  const html = `<html><ul><li><a class="doi-link" href="https://doi.org/10.5281/zenodo.21039738">doi</a>
    <a class="title-link" href="./${id}/index.html">Information retrieval for query relevance</a>
    <div class="author-list"></div>Lin, Mei | Zhang, Li</li>
    <li><a class="title-link" href="./2026.EDM.workshop-tutorial-abstracts.1/index.html">Information retrieval workshop</a></li>
    <li><a class="title-link" href="https://ieeexplore.ieee.org/2026.EDM.full-papers.2/index.html">Electron Devices and Materials</a></li>
    </ul></html>`;
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    requests.push(new URL(input).hostname);
    return new Response(html);
  });
  await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearFrom: 2026,
    yearTo: 2026,
    useLlm: false,
  });
  expect(requests).toEqual(["educationaldatamining.org"]);
  expect(repo.listRadar()).toMatchObject([
    {
      title: "Information retrieval for query relevance",
      doi: "10.5281/zenodo.21039738",
    },
  ]);
  expect(
    venueReport(repo).items.find((row) => row.venueId === venue.id),
  ).toMatchObject({
    status: "complete",
    providerUsed: "edm",
    totalScanned: 1,
  });
});

it.each([false, true])(
  "requires independent journal DOI agreement (agree: %s)",
  async (agree) => {
    seedPresetData(repo);
    const venue = repo.listVenues().find((row) => row.abbr === "IJAIED")!;
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      if (url.hostname === "api.crossref.org") {
        expect(url.searchParams.get("filter")).toContain(
          "issn:1560-4292,issn:1560-4306",
        );
        return Response.json({
          message: {
            "total-results": 1,
            items: [
              {
                DOI: "10.5555/ijaied",
                title: ["Information retrieval for query relevance"],
                type: "journal-article",
                ISSN: ["1560-4306"],
                issued: { "date-parts": [[2026, 1, 1]] },
              },
            ],
          },
        });
      }
      return Response.json({
        results: [
          {
            ...oaWorkFixture(
              "S171267539",
              "Graph analysis for query relevance",
              2026,
            ),
            doi: agree ? "10.5555/ijaied" : "10.5555/other",
          },
        ],
        meta: { count: 1, next_cursor: null },
      });
    });
    await runInline(repo, {
      stream: "backfill",
      venueIds: [venue.id],
      yearFrom: 2026,
      yearTo: 2026,
      useLlm: false,
    });
    expect(
      venueReport(repo).items.find((row) => row.venueId === venue.id),
    ).toMatchObject({
      status: agree ? "complete" : "partial",
      providerUsed: agree ? "crossref_openalex" : "crossref",
      matchedCount: agree ? 1 : 2,
      lastError: agree
        ? null
        : expect.stringContaining("Crossref 1 条，OpenAlex 1 条"),
    });
  },
);

it("reuses an existing TACL title-key item when the Anthology later provides its DOI", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((row) => row.abbr === "TACL")!;
  const url = "https://aclanthology.org/2026.tacl-1.44/";
  const title = "Information retrieval and graph analysis for query relevance";
  await runInline(repo, {
    stream: "backfill",
    useLlm: false,
    candidates: [
      {
        uniqueKey: "title:test",
        title,
        authors: ["Mei Lin"],
        rawSource: "acl_anthology",
        venueId: venue.id,
        venueAbbr: "TACL",
        externalUrl: url,
        year: 2026,
      },
    ],
  });
  const original = repo.listRadar()[0]!;
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(`<modsCollection><mods ID="test">
    <titleInfo><title>${title}</title></titleInfo>
    <identifier type="doi">10.1162/tacl.a.693</identifier><location><url>${url}</url></location>
    </mods></modsCollection>`),
  );
  await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearFrom: 2026,
    yearTo: 2026,
    useLlm: false,
  });
  expect(repo.listRadar()).toMatchObject([
    { id: original.id, doi: "10.1162/tacl.a.693" },
  ]);
});

it("checks both TASLP OpenAlex sources in the 2024 early-online overlap", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((row) => row.abbr === "TASLP")!;
  const filters: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    if (url.hostname === "api.crossref.org")
      return Response.json({ message: { "total-results": 0, items: [] } });
    filters.push(url.searchParams.get("filter")!);
    return Response.json({
      results: [],
      meta: { count: 0, next_cursor: null },
    });
  });
  await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearFrom: 2024,
    yearTo: 2026,
    useLlm: false,
  });
  expect(filters).toEqual([
    "primary_location.source.id:S4210169297,publication_year:2024-2024",
    "primary_location.source.id:S5407042752,publication_year:2024-2024",
    "primary_location.source.id:S5407042752,publication_year:2025-2025",
    "primary_location.source.id:S5407042752,publication_year:2026-2026",
  ]);
});

// https://api.crossref.org/works/10.1145/3816900, projected to search fields.
const cscwPaper = {
  DOI: "10.1145/3816900",
  title: [
    "Artful Reconfiguration: Decoupling Novelty and Design in a Computer-Saturated World",
  ],
  ISSN: ["2573-0142"],
  volume: "10",
  issue: "6",
  type: "journal-article",
  "container-title": ["Proceedings of the ACM on Human-Computer Interaction"],
  issued: { "date-parts": [[2026, 9, 23]] },
};
it("accepts only verified numeric CSCW issues and legacy markers, never a title hint", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "CSCW")!;
  const items = [
    cscwPaper,
    ...["2", "5", "CSCW2", "1", "3", "4", "7", "CHI1", ""].map((issue) => ({
      ...cscwPaper,
      issue,
      DOI: "10.1145/i" + issue,
      title: ["Research on CSCW"],
    })),
    { ...cscwPaper, volume: "9" },
    {
      ...cscwPaper,
      DOI: "10.1145/3785651.3831486",
      type: "proceedings-article",
      ISSN: [],
      "container-title": [
        "Proceedings of the 2026 Companion of the Computer-Supported Cooperative Work and Social Computing",
      ],
    },
    {
      ...cscwPaper,
      DOI: "10.1145/3816892",
      title: ["PACMHCI V10, N6, October 2026 Editorial"],
    },
    { ...cscwPaper, ISSN: ["1234-5678"], "container-title": ["Other"] },
  ];
  vi.stubGlobal("fetch", async () => Response.json({ message: { items } }));
  const page = await fetchCrossrefVenueSweep(venue, sweep2026);
  expect(page.candidates.map((c) => c.doi)).toEqual([
    "10.1145/3816900",
    "10.1145/i2",
    "10.1145/icscw2",
  ]);
});
it("follows raw Crossref offsets through unrelated pages before and after hits", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "CSCW")!;
  const offsets: number[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const n = Number(new URL(input).searchParams.get("offset"));
    offsets.push(n);
    return Response.json({
      message: {
        "total-results": 4,
        items: [
          {
            ...cscwPaper,
            DOI: "10.1145/test" + n,
            issue: n % 2 ? "CSCW1" : "CHI1",
          },
        ],
      },
    });
  });
  const page = await fetchCrossrefVenueSweep(venue, { ...sweep2026, rows: 1 });
  expect(offsets).toEqual([0, 1, 2, 3]);
  expect(page.candidates).toHaveLength(2);
  expect(page.partial).toBe(false);
});
it("preserves results on a repeated OpenAlex cursor", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      results: [oaWorkFixture("S42", "Information retrieval", 2026)],
      meta: { count: 4, next_cursor: "*" },
    }),
  );
  const page = await fetchOpenAlexBySourceId("S42", 2026, 2026);
  expect(page.candidates).toHaveLength(1);
  expect(page.partial).toBe(true);
  expect(String(page.error)).toContain("游标");
});
it("retains S2 results with a missing continuation", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      data: [{ paperId: "1", title: "Research in education", year: 2026 }],
      total: 3,
    }),
  );
  const page = await fetchSemanticScholarVenue("AIED", "AIED", 2026, 2026);
  expect(page.candidates).toHaveLength(1);
  expect(page.partial).toBe(true);
});
it("uses official NeurIPS virtual track metadata when the volume 404s", async () => {
  const poster = {
    name: "MVPISplat: Multi-View Photometric Inconsistency for Defending 3D Gaussian Splatting Attacks",
    authors: [{ fullname: "Nicole Meng" }],
    eventtype: "Poster",
    decision: "Accept (poster)",
    virtualsite_url: "/virtual/2026/poster/153526",
    sourceurl: "https://openreview.net/group?id=NeurIPS.cc/2026/Conference",
    paper_url: "https://openreview.net/forum?id=Kfprdb9Erf",
  };
  const results = [
    poster,
    {
      ...poster,
      decision: "Accept (oral)",
      virtualsite_url: "/virtual/2026/oral/181156",
      paper_url: "",
    },
    {
      ...poster,
      name: "Systematic Time-Series Segmentation Benchmark",
      virtualsite_url: "/virtual/2026/poster/139716",
      sourceurl: poster.sourceurl.replace(
        "Conference",
        "Evaluations_and_Datasets_Track",
      ),
    },
    {
      ...poster,
      name: "Position on Benchmarks",
      decision: "Accept (Spotlight)",
      virtualsite_url: "/virtual/2026/poster/160000",
      sourceurl: poster.sourceurl.replace("Conference", "Position_Paper_Track"),
    },
    ...["Workshop", "Conference/Workshop"].map((track) => ({
      ...poster,
      name: track,
      sourceurl: poster.sourceurl.replace("Conference", track),
    })),
    { ...poster, name: "Rejected paper", decision: "Reject" },
    { ...poster, name: "Hidden paper", visible: false },
    {
      ...poster,
      name: "Journal presentation",
      sourceurl: "journal-track/NeurIPS_2026-Posters_TMLR.xlsx",
    },
  ];
  vi.stubGlobal("fetch", async (input: string) =>
    input.endsWith("papers.html")
      ? new Response(
          'start("/static/virtual/data/neurips-2026-orals-posters.json", true)',
        )
      : input.endsWith("orals-posters.json")
        ? Response.json({ results, count: results.length, next: null })
        : new Response(null, { status: 404 }),
  );
  const page = await fetchProceedings(
    "NeurIPS",
    2026,
    2026,
    new AbortController().signal,
  );
  expect(page.candidates).toMatchObject([
    {
      title: poster.name,
      externalUrl: "https://neurips.cc" + poster.virtualsite_url,
      authors: ["Nicole Meng"],
    },
    { title: "Systematic Time-Series Segmentation Benchmark" },
    { title: "Position on Benchmarks" },
  ]);
  expect(page.virtualYears).toEqual([2026]);
  expect(page.problems.join()).toContain("404");
});

it("downgrades old zero scans without guessing publication status or rewriting the database", () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "NAACL")!;
  repo.db
    .insert(venueCoverage)
    .values({
      venueId: venue.id,
      status: "complete",
      yearsCovered: "2026",
      lastError: "该届暂无官方论文集（当年未举办或尚未出卷）",
    })
    .run();
  const report = venueReport(repo);
  expect(report.summary).toMatchObject({
    coveredVenues: 0,
    unavailableVenues: 0,
  });
  const item = report.items.find((v) => v.venueId === venue.id)!;
  expect(item).toMatchObject({
    status: "failed",
    yearsCovered: "",
    lastError: expect.stringContaining("未知"),
  });
  expect(formatCoverageBadge(item).text).toContain("未知");
  expect(repo.db.select().from(venueCoverage).get()?.status).toBe("complete");
});
it("keeps a validated scan with no relevant matches complete", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "JMLR")!;
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        jmlrHtml
          .replace(
            "Information Retrieval at Scale",
            "Tidal resonance in rocky exoplanets",
          )
          .replace("Alex Example", "Ada Smith"),
      ),
  );
  await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearFrom: 2026,
    yearTo: 2026,
    useLlm: false,
  });
  expect(
    venueReport(repo).items.find((i) => i.venueId === venue.id),
  ).toMatchObject({ status: "complete", totalScanned: 1, matchedCount: 0 });
});
it("continues after a real-edition 404 and retains the cause", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "NAACL")!;
  const hosts: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const host = new URL(input).hostname;
    hosts.push(host);
    if (host === "api.openalex.org")
      return Response.json({
        results: [
          {
            ...oaWorkFixture(
              String(venue.connectorConfig.sourceId),
              "Information retrieval for query relevance",
              2025,
            ),
            doi: "https://doi.org/10.18653/v1/2025.naacl-long.1",
          },
        ],
      });
    return new Response(null, { status: 404 });
  });
  await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearFrom: 2025,
    yearTo: 2025,
    useLlm: false,
  });
  expect(hosts).toContain("api.crossref.org");
  expect(
    venueReport(repo).items.find((i) => i.venueId === venue.id),
  ).toMatchObject({
    status: "partial",
    totalScanned: 1,
    matchedCount: 1,
    providerUsed: "openalex",
    lastError: expect.stringContaining("404"),
  });
});

it.each(["missing", "401", "malformed"])(
  "keeps OpenAlex evidence when a later page is %s",
  async (kind) => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      if (calls === 1)
        return Response.json({
          results: [],
          meta: { count: 2, next_cursor: "two" },
        });
      if (calls === 2)
        return Response.json({
          results: [oaWorkFixture("S42", "Graph analysis", 2026)],
          meta: { next_cursor: "three" },
        });
      return kind === "401"
        ? new Response(null, { status: 401 })
        : Response.json(kind === "malformed" ? {} : { results: [] });
    });
    const page = await fetchOpenAlexBySourceId("S42", 2026, 2026);
    expect(calls).toBe(3);
    expect(page.candidates).toHaveLength(1);
    expect(page.partial).toBe(true);
    expect(String(page.error)).toContain(
      kind === "401" ? "401" : kind === "missing" ? "游标" : "results",
    );
  },
);
it.each(["401", "empty", "cap"])(
  "reports a Crossref %s after valid rows",
  async (kind) => {
    seedPresetData(repo);
    const venue = repo.listVenues().find((v) => v.abbr === "CSCW")!;
    let calls = 0;
    vi.stubGlobal("fetch", async (input: string) => {
      calls++;
      expect(new URL(input).searchParams.get("filter")).toContain(
        "issn:2573-0142",
      );
      if (calls > 1 && kind === "401")
        return new Response(null, { status: 401 });
      return Response.json({
        message: {
          "total-results": 500,
          items: calls > 1 && kind === "empty" ? [] : [cscwPaper],
        },
      });
    });
    const page = await fetchCrossrefVenueSweep(venue, {
      ...sweep2026,
      rows: 1,
    });
    expect(page.partial).toBe(true);
    expect(page.candidates[0]?.doi).toBe("10.1145/3816900");
    expect(String(page.error)).toContain(
      kind === "401" ? "401" : kind === "empty" ? "中断" : "上限",
    );
    expect(calls).toBe(kind === "cap" ? 100 : 2);
  },
);
it("supplements a partial sweep only with verified venue and year, preserving 401 and deduplicating", async () => {
  seedPresetData(repo);
  const venue = repo.listVenues().find((v) => v.abbr === "KDD")!;
  const paper = oaWorkFixture(
    String(venue.connectorConfig.sourceId),
    "Information retrieval",
    2026,
  );
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    calls.push(url.hostname);
    if (url.hostname === "api.crossref.org")
      return Response.json({ message: { items: [] } });
    if (url.hostname === "api.openalex.org")
      return url.searchParams.get("cursor") === "*"
        ? Response.json({ results: [paper], meta: { next_cursor: "two" } })
        : new Response(null, { status: 401 });
    const record = {
      paperId: "s2",
      venue: "KDD",
      year: 2026,
      abstract: "Information retrieval for query relevance",
      title: "Graph analysis for query relevance",
    };
    return Response.json({
      data: [
        record,
        {
          ...record,
          title: paper.display_name,
          externalIds: { DOI: paper.doi },
        },
        { ...record, venue: "KDD Workshop", title: "Information retrieval one" },
        { ...record, venue: undefined, title: "Information retrieval two" },
        { ...record, year: undefined, title: "Information retrieval three" },
      ],
    });
  });
  await runInline(repo, {
    stream: "backfill",
    venueIds: [venue.id],
    yearFrom: 2026,
    yearTo: 2026,
    useLlm: false,
  });
  expect(calls.filter((c) => c === "api.semanticscholar.org")).toHaveLength(1);
  expect(
    repo
      .listRadar()
      .map((r) => r.title)
      .sort(),
  ).toEqual(["Graph analysis for query relevance", "Information retrieval"]);
  const item = venueReport(repo).items.find((i) => i.venueId === venue.id)!;
  expect(item).toMatchObject({
    status: "partial",
    matchedCount: 2,
    lastError: expect.stringContaining("401"),
  });
  expect(formatCoverageBadge(item).title).toContain("401");
});
it.each(["repeated", "cap", "401"])(
  "reports S2 truncation on %s",
  async (kind) => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      if (calls === 2 && kind === "401")
        return new Response(null, { status: 401 });
      return Response.json({
        data: [
          {
            paperId: String(calls),
            title: "Information retrieval " + calls,
            year: 2026,
          },
        ],
        token: kind === "repeated" ? "two" : String(calls),
      });
    });
    const page = await fetchSemanticScholarVenue("AIED", "AIED", 2026, 2026);
    expect(page.partial).toBe(true);
    expect(page.candidates.length).toBeGreaterThan(0);
    expect(String(page.error)).toContain(
      kind === "401" ? "401" : kind === "cap" ? "上限" : "重复",
    );
    expect(calls).toBe(kind === "cap" ? 3 : 2);
  },
);
