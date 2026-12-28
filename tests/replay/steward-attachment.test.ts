// Synthetic single-page materials, no external fetches. Record each layer
// before asserting so failed automatic selection cannot hide a wrong task.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import { mainNote } from "@/server/db/note-write";
import { papers } from "@/server/db/schema";
import { librarySession } from "@/server/library-session";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { verifyResearchPdf } from "@/server/pipeline/pdf-identity";
import { inspectPdf } from "@/server/pipeline/pdf-worker";
import { openReadingPlan } from "@/server/research/assistant/reading-plan";
import { locatePhysicalQuote } from "@/server/research/assistant/physical-evidence";
import { material } from "@/server/research/work/evidence";
import { drainWork } from "@/server/research/work/runner";
import { GET as tasks } from "@/app/api/tasks/route";
import { POST as create } from "@/app/api/work-items/route";
import { GET as workItem } from "@/app/api/work-items/[id]/route";
import { GET as csv } from "@/app/api/work-artifacts/[id]/export/route";
import { GET as markdown } from "@/app/api/steward/artifacts/[id]/export/route";
import { POST as saveNote } from "@/app/api/steward/artifacts/[id]/save-note/route";
import { observedOptions } from "../fixtures/observed-pdf";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const title = "Language Transfer and Neural Retrieval";
const doi = "10.5555/numbered",
  other = "10.5555/other-work";
const lab = "[1] Northbridge Research, Boston, USA",
  university = lab.replace("Research", "University");
const date = "This article was accepted on May 12, 2025.";
const conflict = "DOI: " + other;
const sentence = "Different experiment.";
const request = (query = "", body?: object) =>
  new Request("http://localhost/api/test" + query, {
    headers: { "X-Library-Session": librarySession, "Content-Type": "application/json" },
    method: body ? "POST" : "GET",
    body: body && JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
let root: string, repo: db.Repository;
function reopen() {
  repo = db.openRepository(join(root, "test.db"), { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "steward-replay-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubEnv("FOLIO_DISABLE_SCHEDULERS", "1");
  vi.stubEnv("DOCLING_API_URL", "");
  vi.stubEnv("MINERU_API_URL", "");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  reopen();
});
afterEach(() => {
  repo.close();
  rmSync(root, { recursive: true });
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Scenario = [string, string[], boolean, string?];
const layouts: Scenario[] = [];
for (const [id, abstract] of [
  ["D", "Abstract"],
  ["E", "Abstract. "],
]) {
  layouts.push(
    [id + "01", [lab, "Article " + conflict, abstract], false],
    [id + "02", [lab.slice(4), "Article " + conflict, abstract], false],
    [id + "03", [university, "Article " + conflict, abstract], false],
    [id + "04", [lab, "Article DOI: " + doi, abstract], true],
    [id + "05", ["Introduction", "[1] Smith et al. 2025. Related DOI: " + other, abstract], true],
  );
}
layouts.push(
  ["F01", [university, "Accepted on May 12, 2025.", conflict, "Abstract"], false],
  ["F02", [university, date, conflict, "Abstract"], false],
  ["F03", [university, date, "Article " + conflict, "Abstract"], false],
  ["F04", [university, date, "DOI: " + doi, "Abstract"], true, "This is the target work."],
  ["F05", [university, date, "DOI: " + doi, "Abstract."], true],
  [
    "G01",
    [
      university,
      date,
      "DOI: " + doi,
      "Introduction",
      "[1] Smith et al. 2025. Related DOI: " + other,
      "Abstract",
    ],
    true,
  ],
  [
    "G02",
    [
      university,
      date,
      conflict,
      "Introduction",
      "[1] Smith et al. 2025. Related DOI: " + doi,
      "Abstract",
    ],
    false,
  ],
  [
    "H01",
    [university, "Cite this article: https://doi.org/" + other, "Abstract"],
    false,
    "Results of this study.",
  ],
  [
    "H02",
    [university, "Cite this article: https://doi.org/" + doi, "Abstract"],
    true,
    "Results of this study.",
  ],
  [
    "H03",
    [university, "Here we cite prior work: https://doi.org/" + other, "Abstract"],
    true,
    "Results of this study.",
  ],
);
it.each(layouts)(
  "%s local attachment to approval, exports and persisted note",
  async (id, header, ok, target = sentence) => {
    const lines = ["Alice Chen [1]", ...header, target];
    const drawing = lines
      .map((s, i) => `BT /F1 11 Tf 50 ${697 - 22 * i} Td (${s}) Tj ET`)
      .join("\n");
    const bytes = buildFixturePdf([title], undefined, { 1: drawing });
    repo.db
      .insert(papers)
      .values({
        id: "p",
        uniqueKey: "doi:" + doi,
        title,
        doi,
        externalUrl: "https://doi.org/" + doi,
        authors: ["Alice Chen"],
      })
      .run();
    await storeAndParsePaperPdf(repo, "p", bytes, observedOptions(repo.getPaper("p")!));
    const paper = repo.getPaper("p")!;
    const page = await inspectPdf(bytes, "source-identity");
    expect(page.identifiers).toHaveLength(0);
    expect(page.printedPage).toContain(target);
    const raw = {
      paperId: paper.id,
      page: 1,
      quote: target,
      sourceKind: "pdf_quote" as const,
      pdfSha256: String(paper.metadata.pdfSha256),
    };
    const identity = await verifyResearchPdf(bytes, paper).then(
      () => true,
      () => false,
    );
    const physical = !!(await locatePhysicalQuote(paper, raw, true));
    const supports = await (await material(paper)).supportsPage(1, target);
    const plan = openReadingPlan(
      () => ({ repo, libraryScope: noteScope(repo) }),
      [raw],
      "2030-02-23",
      () => Date.UTC(2030, 1, 23),
    );
    const { cards } = await plan.inspect();
    let created = 0;
    if (cards.length) {
      expect(cards[0]).toMatchObject({
        paperId: paper.id,
        page: 1,
        quote: target,
        pdfSha256: raw.pdfSha256,
      });
      const { gate } = await plan.preview([
        {
          relation: "independent",
          question: "What was investigated?",
          members: [{ id: cards[0].id, role: "author_goal", direction: "question" }],
        },
      ]);
      const { gateId, revision, planRev, draftRev, previewDigest, selectableIds } = gate;
      created = (
        await plan.submit({
          gateId,
          revision,
          planRev,
          draftRev,
          previewDigest,
          selectedIds: selectableIds,
          choice: "apply_selected",
          requestId: "approve",
        })
      ).created;
    }
    const response = await create(
      request("", {
        requestId: "table",
        template: "evidence_table",
        title: "Evidence",
        intent: target,
        paperIds: ["p"],
        doneCriteria: { requirePdfQuotePerPaper: true },
      }),
    );
    expect(response.status).toBe(201);
    const workId = (await response.json()).item.id;
    await drainWork(repo);
    const { item, artifact } = await (await workItem(request(), ctx(workId))).json();
    const source = artifact.sources[0],
      context = ctx(artifact.artifactId);
    const work = await csv(request("?format=csv"), context);
    const general = await markdown(request("?format=md"), context);
    expect([work.status, general.status]).toEqual([200, 200]);
    const texts = [await work.text(), await general.text()];
    const saved = await saveNote(request("", { paperId: "p" }), context);
    repo.close();
    reopen();
    const listing = await tasks(request());
    expect(listing.status).toBe(200);
    const rows = (await listing.json()).tasks;
    const note = mainNote(repo.db, "p")?.markdown;
    const report = {
      id,
      expected: ok,
      sha256: raw.pdfSha256,
      identity,
      physical,
      supports,
      cards: cards.length,
      created,
      persisted: rows.map((r: { paperId: string }) => r.paperId),
      state: item.state,
      status: source.status,
      quote: source.quote,
      page: source.page,
      paper: source.paperId,
      csv: texts[0].includes(target),
      md: texts[1].includes(target),
      save: saved.status,
      note: !!note,
      noteQuote: !!note?.includes(target),
    };
    console.log("ATTACHMENT", JSON.stringify(report));
    expect
      .soft(report)
      .toMatchObject({
        identity: ok,
        physical: ok,
        supports: ok,
        cards: Number(ok),
        created: Number(ok),
        persisted: ok ? ["p"] : [],
        csv: ok,
        md: ok,
        note: ok,
        noteQuote: ok,
        save: ok ? 200 : 409,
      });
    if (ok) {
      expect
        .soft(source)
        .toMatchObject({
          paperId: "p",
          sourceKind: "pdf_quote",
          quote: target,
          page: 1,
          status: "verified",
        });
      expect.soft(item.state).toBe("delivered");
      for (const text of [...texts, note ?? ""]) {
        expect.soft(text).toMatch(/PDF (?:第 1 页|p\. 1)/);
        expect.soft(text).not.toMatch(/Northbridge|Smith et al|Alice Chen|Article DOI/);
      }
    } else {
      expect.soft(item.state).toBe("needs_you");
      expect.soft(source.status).not.toBe("verified");
      expect.soft(source.quote).toBeUndefined();
      expect.soft(source.page).toBeUndefined();
    }
  },
);
