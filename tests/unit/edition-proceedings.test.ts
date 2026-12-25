import { afterEach, expect, it, vi } from "vitest";
import { fetchProceedings } from "@/server/connectors/proceedings";
import { openRepository } from "@/server/db";
import { venueCoverage } from "@/server/db/schema";
import { venueInput, directionInput } from "@/shared";
import { venueReport } from "@/server/pipeline/coverage";
import { runInline } from "@/server/pipeline/job-runner";

const signal = () => new AbortController().signal;
const html = (body: string) => new Response("<html>" + body + "</html>");
const aaaiArticle = (id: number) => `
  <div class="obj_article_summary">
    <h3 class="title"><a id="article-${id}" href="https://ojs.aaai.org/index.php/ICWSM/article/view/${id}">Study ${id}</a></h3>
    <div class="authors">A. Author, B. Author</div>
    <a class="obj_galley_link pdf" href="https://ojs.aaai.org/index.php/ICWSM/article/view/${id}/50182">PDF</a>
  </div>`;
const aaaiIssue = (articles: string) => `
  <div class="obj_issue_toc"><div class="published"><span class="value">2026-05-25</span></div>
  <div class="sections"><div class="section"><h2>Full Papers</h2>${articles}</div></div><!-- .sections -->
  </div>`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("reads the AAAI main issue and catches missing identities", async () => {
  const ids = Array.from({ length: 186 }, (_, i) => 42622 + i);
  const fetch = vi.fn(async () =>
    html(aaaiIssue(ids.map(aaaiArticle).join(""))),
  );
  vi.stubGlobal("fetch", fetch);
  const complete = await fetchProceedings("ICWSM", 2026, 2026, signal());
  expect(fetch.mock.calls).toEqual([
    ["https://ojs.aaai.org/index.php/ICWSM/issue/view/735", expect.anything()],
  ]);
  expect(complete.problems).toEqual([]);
  expect(complete.candidates).toHaveLength(186);
  expect(complete.candidates[0]).toMatchObject({
    doi: "10.1609/icwsm.v20i1.42622",
    authors: ["A. Author", "B. Author"],
    venueAbbr: "ICWSM",
  });

  fetch.mockImplementation(async () =>
    new Response(
      aaaiIssue([42622, 42701, 42999].map(aaaiArticle).join(""))
        .split("<!-- .sections -->")[0],
    ),
  );
  const partial = await fetchProceedings("ICWSM", 2026, 2026, signal());
  expect(partial.candidates).toHaveLength(2);
  expect(partial.problems).not.toHaveLength(0);
});

const itsChapter = (book: string, n: number) => `
  <li data-test="chapter">
    <h4><a href="/chapter/${book}_${n}">Simulation study ${n}</a></h4>
    <ul class="app-author-list"><li class="app-author-list__item">Sample Author Two, John Doe</li></ul>
  </li>`;

it("reads both BOOKX volumes and their paginated chapters by conference year", async () => {
  const fetch = vi.fn(async (input: string) => {
    const url = new URL(input);
    const book = url.pathname.replace("/book/", "");
    const page = Number(url.searchParams.get("page") ?? 1);
    if (page === 2 && book.endsWith("00002-8"))
      return new Response("", { status: 503 });
    const chapters = Array.from({ length: 18 }, (_, i) =>
      itsChapter(book, (page - 1) * 18 + i + 1),
    );
    return html(`
      <p class="app-book-conference-proceedings">Conference proceedings info: BOOKX 2026.</p>
      <section data-title="Table of contents"><h2>Table of contents (36 papers)</h2>
      ${chapters.join("")}
      <li data-test="chapter"><h4>Back Matter</h4></li>
      ${page === 1 ? `<a href="/book/${book}?page=2#toc" rel="next" data-test="next-page">Next</a>` : ""}
      </section>`);
  });
  vi.stubGlobal("fetch", fetch);
  const result = await fetchProceedings("BOOKX", 2026, 2026, signal());
  expect(result.candidates).toHaveLength(54);
  expect(result.candidates[0]).toMatchObject({
    doi: "10.1007/978-0-000-00001-1_1",
    venueAbbr: "BOOKX",
    year: 2026,
    publishedAt: "2026",
    authors: ["Sample Author Two", "John Doe"],
  });
  expect(result.problems.join()).toContain("00002-8");
});

it("keeps ICDM program entries partial and does not invent publication identifiers", async () => {
  vi.stubEnv("FOLIO_ICDM_2026_PROGRAM_URL", "https://program.example.test/2026");
  vi.stubGlobal("fetch", async () =>
    html(`
    <time datetime="2026-11-13"></time>
    <tr data-paper-id="DM890" id="paper-DM890">
      <td class="sd-paper-title">Robust Estimation with Example Priors</td>
      <td class="sd-authors">Sample Author Two; John Doe</td>
    </tr>
    <tr data-paper-id="WS129" id="paper-WS129">
      <td class="sd-paper-title">Workshop paper</td><td class="sd-authors">John Doe</td>
    </tr>`),
  );
  const result = await fetchProceedings("ICDM", 2026, 2026, signal());
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]).toMatchObject({
    authors: ["Sample Author Two", "John Doe"],
    externalUrl:
      "https://program.example.test/2026#paper-DM890",
    venueAbbr: "ICDM",
  });
  expect(result.candidates[0]?.doi).toBeUndefined();
  expect(result.problems.join()).toContain("正式论文集");
});

it("carries program evidence into the venue ledger without a broad search", async () => {
  const repo = openRepository(":memory:");
  try {
    vi.stubEnv("FOLIO_ICDM_2026_PROGRAM_URL", "https://program.example.test/2026");
    const venue = repo.addVenue(venueInput.parse({
      abbr: "ICDM",
      fullName: "Conference source fixture",
      kind: "conference",
      connectorType: "dblp",
      connectorConfig: { venueKey: "conf/icdm" },
    }));
    repo.addDirection(directionInput.parse({
      slug: "methods",
      name: "研究方法",
      keywords: ["robust estimation"],
    }));
    repo.db
      .insert(venueCoverage)
      .values({
        venueId: venue.id,
        status: "complete",
        providerUsed: "crossref",
        yearsCovered: "2025-2026",
        totalScanned: 3,
      })
      .run();
    const coverage = () =>
      venueReport(repo).items.find((i) => i.venueId === venue.id);
    expect(coverage()).toMatchObject({
      status: "partial",
      providerUsed: "crossref",
    });

    const fetch = vi.fn(async () =>
      html(`
      <time datetime="2026-11-13"></time>
      <tr data-paper-id="DM890" id="paper-DM890">
        <td class="sd-paper-title">Robust Estimation with Example Priors</td>
        <td class="sd-authors">Sample Author Two; John Doe</td>
      </tr>`),
    );
    vi.stubGlobal("fetch", fetch);
    const result = await runInline(repo, {
      stream: "backfill",
      venueIds: [venue.id],
      yearFrom: 2026,
      yearTo: 2026,
      useLlm: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.scanned).toBe(1);
    expect(coverage()).toMatchObject({
      status: "partial",
      totalScanned: 1,
      yearsCovered: "2026",
      providerUsed: "icdm_program",
    });
  } finally {
    repo.close();
  }
});
