import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { paperSearchAddInput } from "@/components/library/paper-search-contract";
import { openRepository, type Repository } from "@/server/db";
import { paperCollectionItems, paperCollections } from "@/server/db/schema";
import {
  addSearchedPaper,
  paperSearchQuery,
  searchPapers,
} from "@/server/papers/search";
import { paperInput, radarInput, venueInput } from "@/shared";

const doi = "10.5555/example.2026.0001";
const title = "Index Layouts for Reproducible File Search in Shared Archives";
const venue = "Expert Systems with Applications";
const authors = [{ name: "Alice Green" }, { name: "Rui Chen" }];
const s2Paper = {
  title,
  year: 2026,
  venue,
  authors,
  paperId: "s2-id",
  externalIds: { DOI: doi },
  citationCount: 14,
  openAccessPdf: { url: "https://example.org/article.pdf" },
};
const crossrefPaper = {
  DOI: doi,
  title: [title],
  "container-title": [venue],
  published: { "date-parts": [[2026, 3, 2]] },
  author: [{ given: "Alice", family: "Green" }],
  abstract:
    "<jats:p>A longer, peer-reviewed account of index layouts.</jats:p>",
  "is-referenced-by-count": 11,
};
const openalexPaper = {
  doi: `https://doi.org/${doi}`,
  title,
  id: "https://openalex.org/W100",
  authorships: [{ author: { display_name: "Alice Green" } }],
  publication_year: 2026,
  primary_location: { source: { display_name: venue } },
  abstract_inverted_index: { Short: [0], abstract: [1] },
};

function mockSources(handler: (url: URL) => Response | Promise<Response>) {
  const fetcher = vi.fn((input: string | URL | Request) =>
    Promise.resolve(
      handler(new URL(input instanceof Request ? input.url : input)),
    ),
  );
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

describe("paper search and add", () => {
  let repo: Repository;
  beforeEach(() => {
    repo = openRepository(":memory:");
    for (const name of [
      "FOLIO_PROXY_URL",
      "HTTPS_PROXY",
      "HTTP_PROXY",
      "ALL_PROXY",
      "https_proxy",
      "http_proxy",
      "all_proxy",
    ]) {
      vi.stubEnv(name, "");
    }
  });
  afterEach(() => {
    repo.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("filters each source by journal before deduplication even during outages", async () => {
    repo.addVenue(venueInput.parse({
      abbr: "SCT", fullName: "Systems & Control", kind: "journal",
      connectorType: "openalex", connectorConfig: { issn: "1234-5679" },
    }));
    const urls: URL[] = [];
    const fetcher = mockSources((url) => {
      urls.push(url);
      if (url.host !== "api.openalex.org") throw new Error("timeout");
      return Response.json({ results: [
        ["Book of Systems and Control", "0002-8282"],
        ["Systems & Control", "0002-8282"],
        ["Other book"],
        ["SCT"],
        ["Systems and Control"],
        ["Syst. Control", "12345679"],
        [undefined, "1234-5679"],
      ].map(([display_name, issn], index) => ({
        ...openalexPaper, title: "Index Layouts " + index, doi: "10.5555/record-" + index,
        primary_location: { source: { display_name, issn: issn && [issn] } },
      })) });
    });
    const lookup = (venue?: string) =>
      searchPapers(repo, paperSearchQuery.parse({ q: "Index Layouts", venue, year: "2026" }));
    for (const name of ["SCT", "Systems and Control", "1234-5679"]) {
      const { results, unavailableSources } = await lookup(name);
      const accepted = name === "1234-5679" ? [5, 6] : [3, 4, 5, 6];
      expect(results.map((r) => r.doi).sort()).toEqual(accepted.map((i) => "10.5555/record-" + i));
      expect(results.every((r) => r.venueName === "Systems & Control")).toBe(true);
      expect(unavailableSources).toEqual(["Semantic Scholar", "Crossref"]);
    }
    expect(urls.find((u) => u.host === "api.openalex.org")?.searchParams.get("filter"))
      .toContain("primary_location.source.issn:1234-5679");
    expect(urls.find((u) => u.host === "api.crossref.org")?.searchParams.get("filter"))
      .toContain("issn:1234-5679");
    expect((await lookup()).results).toHaveLength(7);
    expect((await lookup("Machine Learning")).results).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(15);
  });

  it("does not leak a wrong venue through the same DOI, title, or a shared abbreviation", async () => {
    repo.addVenue(venueInput.parse({
      abbr: "ESWA", fullName: "Experimental Systems With Archives", kind: "journal",
      connectorType: "openalex", connectorConfig: { issn: "1234-5679" },
    }));
    const network = mockSources((url) => {
      if (url.host === "api.openalex.org") return Response.json(openalexPaper);
      if (url.host === "api.crossref.org")
        return Response.json({ message: { ...crossrefPaper, ISSN: ["1234-5679"] } });
      return Response.json({ ...s2Paper, venue: "ESWA" });
    });
    const lookup = (venue: string) => searchPapers(repo, paperSearchQuery.parse({ q: doi, venue }));
    expect(await lookup("eswa")).toMatchObject({ results: [], venueStatus: "ambiguous" });
    expect(network).not.toHaveBeenCalled();
    const known = (await lookup(venue)).results;
    expect(known).toHaveLength(1);
    expect(known[0]?.openAccessPdfUrl).toBeUndefined();
    expect((await lookup("Experimental Systems With Archives")).results).toMatchObject([
      { venueName: "Experimental Systems With Archives", doi },
    ]);
    expect((await lookup("Different venue")).results).toEqual([]);
    const { paper } = addSearchedPaper(repo,
      paperSearchAddInput.parse({ title, doi, venueName: known[0]!.venueName }));
    expect(paper.metadata.venueName).toBe(venue);
    expect(paper.metadata.venueId).toBeUndefined();
  });

  it("handles NeurIPS aliases, rejects confusable names and reports missing coverage", async () => {
    mockSources((url) => {
      if (url.host !== "api.openalex.org") return new Response(null, { status: 503 });
      return Response.json({ results: [
        "Advances in Neural Information Processing Systems", "NeurIPS", "NIPS",
        "Journal of Machine Learning Research", "Machine Learning: Applications", "机器学习学报",
      ].map((display_name, i) => ({
        ...openalexPaper, title: "Machine Learning " + i, doi: "10.5555/alias-" + i,
        primary_location: { source: { display_name } },
      })) });
    });
    const lookup = (venue: string) => searchPapers(repo, paperSearchQuery.parse({ q: "机器学习", venue }));
    expect((await lookup("NeurIPS")).results).toHaveLength(3);
    repo.addVenue(venueInput.parse({
      abbr: "NeurIPS", fullName: "Neural Information Processing Systems", kind: "conference",
      connectorType: "openalex", connectorConfig: {},
    }));
    expect((await lookup("NeurIPS")).results).toHaveLength(3);
    expect(await lookup("Machine Learning")).toMatchObject({ results: [], venueStatus: "partial" });
    expect((await lookup("机器学习学报")).results).toHaveLength(1);
    mockSources(() => new Response(null, { status: 429 }));
    expect(await lookup("Machine Learning")).toMatchObject({ results: [], venueStatus: "unavailable" });
  });

  it("keeps the upstream ISSN pair through search, ambiguity, and a local name collision on save", async () => {
    const real = ["0885-6125", "1573-0565"];
    const fullName = "Machine Learning";
    const other = repo.addVenue(venueInput.parse({
      abbr: "OTHERML", fullName, kind: "journal", connectorType: "openalex", connectorConfig: { issn: "1234-5679" },
    }));
    const fetcher = mockSources(url => {
      if (url.host !== "api.crossref.org") return new Response(null, { status: 503 });
      return Response.json({ message: { items: [
        { ...crossrefPaper, ISSN: real },
        { ...crossrefPaper, ISSN: ["1573-0565"] },
        { ...crossrefPaper, ISSN: ["1234-5679"] },
        { ...crossrefPaper, ISSN: undefined },
        { ...crossrefPaper, ISSN: ["0885-6125", "1234-5679"] },
      ].map((row, i) => ({ ...row, DOI: "10.5555/issn-" + i, "container-title": [fullName] })) } });
    });
    const lookup = (venue: string) => searchPapers(repo, paperSearchQuery.parse({ q: "index", venue }));
    expect(await lookup(fullName)).toMatchObject({ results: [], venueStatus: "ambiguous" });
    expect(fetcher).not.toHaveBeenCalled();
    for (const query of ["0885-6125", "15730565", "MLJ"]) {
      const { results } = await lookup(query);
      expect(results.map(r => r.doi).sort()).toEqual(["10.5555/issn-0", "10.5555/issn-1"]);
      expect(results.find(r => r.doi?.endsWith("-0"))).toMatchObject({ venueIssns: real });
    }
    const save = (index: number, venueIssns?: string[]) => addSearchedPaper(repo, paperSearchAddInput.parse({
      title, doi: "10.5555/issn-save-" + index, venueName: fullName, venueIssns,
    })).paper.metadata;
    const first = save(0, real);
    expect(first.venueId).toBeUndefined();
    expect(first.venueIssns).toEqual(real);
    expect(save(1, undefined).venueId).toBeUndefined();
    expect(save(2, ["1234-5679"]).venueId).toBe(other.id);
    expect(save(3, [...real, "1234-5679"]).venueId).toBeUndefined();
    const local = repo.addVenue(venueInput.parse({
      abbr: "LOCALML", fullName, kind: "journal", connectorType: "openalex", connectorConfig: { issn: real[0] },
    }));
    expect(save(4, [real[1]!]).venueId).toBe(local.id);
    expect(save(5, []).venueId).toBeUndefined();
    expect(paperSearchAddInput.safeParse({ title, venueIssns: ["0885-6126"] }).success).toBe(false);
  });

  it("does not infer an ISSN from a name alone or merge conflicting source IDs", async () => {
    const settings = { abbr: "TST", fullName: "Test Journal", kind: "journal", connectorType: "openalex", connectorConfig: { issn: "1234-5679" } };
    repo.addVenue(venueInput.parse(settings));
    mockSources(url => {
      if (url.host === "api.openalex.org") return Response.json({ ...openalexPaper,
        primary_location: { source: { display_name: settings.fullName, issn_l: "1234-5679" } },
      });
      if (url.host === "api.crossref.org") return Response.json({ message: {
        ...crossrefPaper, "container-title": [settings.fullName], ISSN: ["0885-6125"],
      } });
      return new Response(null, { status: 404 });
    });
    const { results } = await searchPapers(repo, paperSearchQuery.parse({ q: doi }));
    expect(results[0]).toMatchObject({ venueIssns: [] });
    const saved = addSearchedPaper(repo, paperSearchAddInput.parse({ title, doi, venueName: settings.fullName }));
    expect(saved.paper.metadata.venueId).toBeUndefined();
  });

  it.each([
    ["机器学习", "machine learning", "Machine Learning"],
    ["市场", "market", "American Economic Review"],
    ["学习", "learning", "Test Journal"],
  ])("uses the same scoped topic equivalent upstream and locally for %s", async (q, term, venue) => {
    const requests: URL[] = [];
    mockSources(url => {
      requests.push(url);
      if (url.host !== "api.crossref.org") return new Response(null, { status: 429 });
      return Response.json({ message: { items: [venue, venue + " Letters"].map((name, i) => ({
        ...crossrefPaper, DOI: doi + i, title: ["The " + term + " study"], "container-title": [name],
      })) } });
    });
    const result = await searchPapers(repo, paperSearchQuery.parse({ q, venue, year: "2026" }));
    expect(requests).toHaveLength(3);
    expect(requests.find(url => url.host === "api.crossref.org")?.searchParams.get("query.bibliographic")).toBe(term);
    expect(result.results.map(row => row.doi)).toEqual([doi + "0"]);
  });

  it("ranks the same English candidates consistently for an exact bilingual topic", async () => {
    const venue = "Test Journal";
    mockSources(url => url.host === "api.crossref.org"
      ? Response.json({ message: { items: ["Adaptive learning in large collections", "Learning systems"].map(
        (name, i) => ({ ...crossrefPaper, DOI: doi + i, title: [name], "container-title": [venue] }),
      ) } }) : new Response(null, { status: 429 }));
    const top = async (q: string) => (await searchPapers(repo, paperSearchQuery.parse({ q, venue, limit: "1" }))).results[0]?.doi;
    expect(await top("学习")).toBe(await top("learning"));
  });

  it("keeps at most two distinct public OA locations for the same DOI from OpenAlex", async () => {
    const primary = "https://journal.example.org/article.pdf";
    const archive = "https://repository.example.org/Document?id=112&dn=";
    const preprint = "https://arxiv.org/pdf/2403.19040";
    mockSources((url) => url.host === "api.openalex.org" ? Response.json({
      ...openalexPaper, best_oa_location: { pdf_url: primary },
      locations: [
        { is_oa: true, pdf_url: primary + "#page=1" },
        { is_oa: false, pdf_url: "https://journal.example.org/restricted.pdf" },
        { is_oa: true, pdf_url: "http://repository.example.org/insecure.pdf" },
        { is_oa: true, pdf_url: "https://user:pass@example.org/secret.pdf" },
        { is_oa: true, pdf_url: "https://example.org/signed?token=secret" },
        { is_oa: true, pdf_url: preprint, version: "submittedVersion" },
        { is_oa: true, pdf_url: preprint + ".pdf", version: "submittedVersion" },
        { is_oa: true, pdf_url: archive, version: "publishedVersion" },
      ],
    }) : new Response(null, { status: 404 }));
    const { results } = await searchPapers(repo, paperSearchQuery.parse({ q: doi }));
    const alternatives = [{ doi, url: archive }, { doi, url: preprint }];
    expect(results).toMatchObject([{ openAccessPdfUrl: primary, openAccessPdfAlternatives: alternatives }]);
    const { paper } = addSearchedPaper(repo, paperSearchAddInput.parse({
      title, doi, openAccessPdfUrl: primary, openAccessPdfAlternatives: alternatives,
    }));
    expect(paper.metadata.openAccessPdfAlternatives).toEqual(alternatives);
    expect(paperSearchAddInput.safeParse({
      title, doi, openAccessPdfUrl: primary, openAccessPdfAlternatives: [...alternatives, alternatives[0]],
    }).success).toBe(false);
  });

  it("preserves a second source's primary PDF and its own version when merging one DOI", async () => {
    const first = "https://example.org/published.pdf";
    mockSources(url => {
      if (url.host === "api.openalex.org") return Response.json({
        ...openalexPaper, best_oa_location: { pdf_url: first, is_oa: true, version: "publishedVersion" },
      });
      if (url.host === "api.semanticscholar.org") return Response.json(s2Paper);
      return new Response(null, { status: 404 });
    });
    const { results } = await searchPapers(repo, paperSearchQuery.parse({ q: doi }));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      openAccessPdfUrl: first, openAccessPdfVersion: "publishedVersion",
      openAccessPdfAlternatives: [{ doi, url: s2Paper.openAccessPdf.url }],
    });
    const { paper } = addSearchedPaper(repo, paperSearchAddInput.parse({
      doi, title, openAccessPdfUrl: first, openAccessPdfVersion: "publishedVersion",
      openAccessPdfAlternatives: results[0]!.openAccessPdfAlternatives,
    }));
    expect(paper.metadata.openAccessPdfAlternatives).toEqual([{ doi, url: s2Paper.openAccessPdf.url }]);
  });

  it("looks up a DOI in parallel and keeps the most complete metadata", async () => {
    const started = Promise.withResolvers<void>();
    const requests: URL[] = [];
    const fetcher = mockSources(async (url) => {
      requests.push(url);
      if (requests.length === 3) started.resolve();
      await started.promise;
      if (url.host === "api.crossref.org")
        return Response.json({ message: crossrefPaper });
      if (url.host === "api.openalex.org") return Response.json(openalexPaper);
      return Response.json({ ...s2Paper, venue: "" });
    });
    const result = await searchPapers(
      repo,
      paperSearchQuery.parse({ q: `https://doi.org/${doi.toUpperCase()}` }),
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(
      requests.map(({ pathname }) => decodeURIComponent(pathname)),
    ).toEqual(
      expect.arrayContaining([
        `/works/${doi}`,
        `/works/https://doi.org/${doi}`,
        `/graph/v1/paper/DOI:${doi}`,
      ]),
    );
    expect(result.unavailableSources).toEqual([]);
    expect(result.results).toEqual([
      expect.objectContaining({
        title,
        doi,
        venueName: venue,
        year: 2026,
        citationCount: 14,
        authors: ["Alice Green", "Rui Chen"],
        abstract: "A longer, peer-reviewed account of index layouts.",
        openAccessPdfUrl: "https://example.org/article.pdf",
        inLibrary: false,
        inRadar: false,
      }),
    ]);
  });

  it("looks up a versioned arXiv ID, tolerating a 404 and a rate-limited source", async () => {
    const fetcher = mockSources((url) => {
      if (url.host === "api.openalex.org")
        return new Response(null, { status: 404 });
      if (url.host === "api.semanticscholar.org")
        return new Response(null, { status: 429 });
      expect(url.searchParams.get("id_list")).toBe("2405.12345");
      return new Response(`<feed xmlns="http://www.w3.org/2005/Atom">
        <entry><title>Calibration &amp; Feedback</title>
        <id>https://arxiv.org/abs/2405.12345v2</id>
        <published>2024-05-01T00:00:00Z</published>
        <author><name>Alice Green</name></author><summary>Open preprint</summary></entry></feed>`);
    });
    const result = await searchPapers(
      repo,
      paperSearchQuery.parse({ q: "arXiv:2405.12345v2" }),
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.unavailableSources).toEqual(["Semantic Scholar"]);
    expect(result.results).toEqual([
      expect.objectContaining({
        title: "Calibration & Feedback",
        arxivId: "2405.12345",
        year: 2024,
        venueName: "arXiv",
        openAccessPdfUrl: "https://arxiv.org/pdf/2405.12345.pdf",
      }),
    ]);
  });

  it("prioritizes venue and year, merges title variants, and tolerates a failed source", async () => {
    const fetcher = mockSources((url) => {
      if (url.host === "api.semanticscholar.org")
        throw new Error("unavailable");
      if (url.host === "api.crossref.org") {
        expect(url.searchParams.get("query.bibliographic")).toBe(
          "Index Layouts",
        );
        expect(
          url.searchParams.get("query.container-title")?.toLowerCase(),
        ).toBe(venue.toLowerCase());
        expect(url.searchParams.get("query.author")).toBe("Alice Green");
        expect(url.searchParams.get("filter")).toBe(
          "from-pub-date:2026-01-01,until-pub-date:2026-12-31,issn:0957-4174",
        );
        return Response.json({ message: { items: [crossrefPaper] } });
      }
      expect(url.searchParams.get("filter")).toBe("publication_year:2026,primary_location.source.issn:0957-4174");
      return Response.json({
        results: [
          {
            ...openalexPaper,
            doi: "https://doi.org/10.1234/different",
            title: "Index Layouts",
            publication_year: 2025,
            primary_location: { source: { display_name: "Different Journal" } },
          },
          {
            ...openalexPaper,
            doi: undefined,
            title: `${title}!`,
            best_oa_location: { pdf_url: "https://example.org/article.pdf" },
          },
        ],
      });
    });
    const result = await searchPapers(
      repo,
      paperSearchQuery.parse({
        q: "Index Layouts",
        venue: "ESWA",
        year: "2026",
        author: "Alice Green",
      }),
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.unavailableSources).toEqual(["Semantic Scholar"]);
    expect(result.results.map((row) => row.doi)).toEqual([doi]);
    expect(result.results[0]?.openAccessPdfUrl).toBe(
      "https://example.org/article.pdf",
    );
  });

  it("marks normalized legacy matches in the library and the radar independently", async () => {
    const saved = repo.addPaper(
      paperInput.parse({
        uniqueKey: "title:legacy",
        doi: `DOI:${doi.toUpperCase()}`,
        title: "Old library title",
        authors: [],
        externalUrl: "https://example.org/library",
      }),
    );
    const radar = repo.addRadar(
      radarInput.parse({
        uniqueKey: "title:radar",
        title: title.toUpperCase(),
        authors: [],
        externalUrl: "https://example.org/radar",
      }),
    );
    mockSources((url) =>
      url.host === "api.crossref.org"
        ? Response.json({ message: { items: [crossrefPaper] } })
        : new Response(null, { status: 503 }),
    );
    const result = await searchPapers(
      repo,
      paperSearchQuery.parse({ q: title }),
    );
    expect(result.results[0]).toMatchObject({
      inLibrary: true,
      existingPaperId: saved.id,
      inRadar: true,
      existingRadarId: radar.id,
    });
  });

  it("reuses a title-keyed radar item's identity when adding its DOI", () => {
    const radar = repo.addRadar(
      radarInput.parse({
        uniqueKey: "title:old-radar-entry",
        title,
        authors: [],
        externalUrl: "https://example.org/radar",
      }),
    );
    const input = paperSearchAddInput.parse({ title, doi });
    const { paper } = addSearchedPaper(repo, input);
    expect(paper).toMatchObject({
      radarItemId: radar.id,
      uniqueKey: radar.uniqueKey,
      doi,
    });
    expect(
      addSearchedPaper(repo, { ...input, title: "Updated title" }),
    ).toMatchObject({
      paper: { id: paper.id },
      alreadyExists: true,
    });
  });

  it("adds a three-star paper and its group atomically, with venue and rule-based direction", () => {
    const group = repo.db
      .insert(paperCollections)
      .values({ name: "必读" })
      .returning()
      .get();
    const direction = repo.addDirection({
      name: "Index Layouts",
      slug: "index-layouts",
      color: "#007aff",
      keywords: ["index layouts"],
      exclude: [],
      rubricPrompt: "",
      weight: 1,
      enabled: true,
    });
    const localVenue =
      repo.listVenues().find(({ abbr }) => abbr === "ESWA") ??
      repo.addVenue(
        venueInput.parse({
          abbr: "ESWA",
          fullName: venue,
          kind: "journal",
          rankSystem: "other",
          rankValue: null,
          connectorType: "openalex",
          connectorConfig: {},
          homeUrl: null,
        }),
      );
    const input = paperSearchAddInput.parse({
      title,
      doi,
      venueName: venue,
      year: 2026,
      importance: 3,
      collectionIds: [group.id],
      downloadOaPdf: false,
    });
    const version = repo.graphVersion();
    const added = addSearchedPaper(repo, input);
    expect(added.alreadyExists).toBe(false);
    expect(added.paper).toMatchObject({
      importance: 3,
      publishedAt: "2026-01-01",
      metadata: { venueId: localVenue.id },
    });
    expect(added.paper.directionIds).toContain(direction.id);
    expect(repo.graphVersion()).toBeGreaterThan(version);
    expect(repo.db.select().from(paperCollectionItems).all()).toEqual([
      { collectionId: group.id, paperId: added.paper.id },
    ]);

    const repeated = addSearchedPaper(repo, {
      ...input,
      title: "Renamed",
      doi: doi.toUpperCase(),
      importance: 1,
    });
    expect(repeated).toMatchObject({
      alreadyExists: true,
      paper: { id: added.paper.id, importance: 3 },
    });
    expect(repo.listPapers()).toHaveLength(1);
    expect(() =>
      addSearchedPaper(repo, {
        ...input,
        doi: "10.1234/other",
        title: "Other paper",
        collectionIds: ["missing"],
      }),
    ).toThrow();
    expect(repo.listPapers()).toHaveLength(1);
  });
});
