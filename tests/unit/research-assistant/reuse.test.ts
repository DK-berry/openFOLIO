import { createSteward } from "@/server/ai/steward";
import { GET as listMatrix } from "@/app/api/matrix/route";
import { GET as exportMatrix } from "@/app/api/matrix/export/route";
import { POST as matrix } from "@/app/api/matrix/extract/route";
import { POST as synthesis } from "@/app/api/synthesis/route";
import * as provider from "@/server/ai/provider";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import * as db from "@/server/db";
import { papers } from "@/server/db/schema";
import { librarySession } from "@/server/library-session";
import { mainNote, writePaperNote } from "@/server/db/note-write";
import { POST as create } from "@/app/api/work-items/route";
import { GET as item } from "@/app/api/work-items/[id]/route";
import { POST as save } from "@/app/api/steward/artifacts/[id]/save-note/route";
import { GET as read } from "@/app/api/papers/[id]/notes/route";
import { drainWork } from "@/server/research/work/runner";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { buildFixturePdf } from "../../fixtures/reader-pdf";
import { observedOptions } from "../../fixtures/observed-pdf";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });
afterAll(() => vi.resetConfig());
let repo: db.Repository, root: string;
const quote = "The sample retained 34 observations.";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (input?: object) =>
  new Request("http://localhost/api/test", {
    method: input ? "POST" : "GET",
    headers: { "X-Library-Session": librarySession, "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
function open() {
  repo = db.openRepository(join(root, "app.db"), { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reuse-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  open();
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
function edit(markdown: string) {
  expect(
    writePaperNote(
      repo,
      "p",
      { markdown, expectedRevision: mainNote(repo.db, "p")?.revision ?? 0 },
      "main",
    ).kind,
  ).toBe("written");
}
function revoke() {
  const p = repo.getPaper("p")!;
  repo.db
    .update(papers)
    .set({ metadata: { ...p.metadata, pdfVersion: Number(p.metadata.pdfVersion) + 1 } })
    .where(eq(papers.id, "p"))
    .run();
}
async function seed() {
  const title = "Longitudinal sample retention analysis";
  repo.db
    .insert(papers)
    .values({
      id: "p",
      title,
      uniqueKey: "title:retention",
      externalUrl: "https://example.org/retention",
    })
    .run();
  const drawing =
    "BT /F1 11 Tf 50 640 Td (Abstract) Tj ET\nBT /F1 11 Tf 50 618 Td (" + quote + ") Tj ET";
  await storeAndParsePaperPdf(
    repo,
    "p",
    buildFixturePdf([title], undefined, { 1: drawing }),
    observedOptions(repo.getPaper("p")!),
  );
  const r = await create(
    req({
      requestId: "job",
      template: "evidence_table",
      title: "Sample",
      intent: "sample",
      paperIds: ["p"],
      doneCriteria: { requirePdfQuotePerPaper: true },
    }),
  );
  const work = (await r.json()).item.id;
  await drainWork(repo);
  const artifact = (await (await item(req(), ctx(work))).json()).artifact;
  expect(artifact.sources[0].quote).toBe(quote);
  expect((await save(req({ paperId: "p" }), ctx(artifact.artifactId))).status).toBe(200);
  return mainNote(repo.db, "p")!.markdown;
}
it("keeps the user's complete note readable on restart and separates its retired PDF evidence", async () => {
  const saved = await seed();
  edit("Manual introduction\n" + saved + "\nManual ending");
  const before = mainNote(repo.db, "p");
  revoke();
  repo.close();
  open();
  const response = await read(req(), ctx("p"));
  const { note } = await response.json();
  expect(note.markdown).toBe(before?.markdown);
  expect(mainNote(repo.db, "p")).toEqual(before);
  expect(note.evidenceStatus).toBe("stale");
});
it("projects only complete rechecked blocks, preserving same-note free text and separate notes", async () => {
  const { sourceView } = await import("@/server/synthesis/source-view");
  const saved = await seed();
  const valid = await sourceView(repo, "p", true);
  expect(valid.passages).toContainEqual({ page: 1, quote });
  expect(valid.snippets).toContainEqual({ page: 1, quote });
  edit("My own copy: " + quote + "\n" + saved + "\nAfterward");
  expect(() => valid.check()).toThrow();
  writePaperNote(repo, "p", { markdown: "Unrelated. " + quote }, "new");
  revoke();
  const retired = await sourceView(repo, "p", true);
  expect(retired.status).toBe("stale");
  expect(retired.notes.find((n) => n.evidenceStatus === "personal")?.markdown).toBe(
    "Unrelated. " + quote,
  );
  const manual = retired.notes.find((n) => n.evidenceStatus === "stale")!.markdown;
  expect(manual).toContain("My own copy: " + quote);
  expect(manual).toContain("Afterward");
  expect(manual).not.toContain("PDF");
  expect(manual.split(quote)).toHaveLength(2);
  expect(retired.passages).toEqual([]);
  expect(retired.snippets).toEqual([]);
});
const cfg = {
  provider: "openai" as const,
  model: "fixture",
  baseUrl: "https://offline.invalid/v1",
  apiKey: "mock-only",
  modelLabel: "offline",
  providerLabel: "offline",
};
function model(reply: (body: string, index: number) => object) {
  const sent: string[] = [];
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.stubEnv("AI_API_KEY", "fixture");
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue(cfg);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      const messages = JSON.parse(String(init.body)).messages;
      const prompt = messages[1].content;
      sent.push(prompt);
      return Response.json({
        choices: [
          { message: { role: "assistant", content: JSON.stringify(reply(prompt, sent.length)) } },
        ],
      });
    }),
  );
  return sent;
}
const review = () => synthesis(req({ paperIds: ["p"], question: "What was measured?" }));
const answer = (page: number) => ({
  answerMd: "Reported " + quote,
  citations: [{ paperId: "p", page }],
});
it("admits only cited pages supported in the outbound packet and rejects a stale model answer", async () => {
  const original = await seed();
  edit("Prefix\n" + original + "\nSuffix");
  const sent = model(() => answer(1));
  const good = await (await review()).json();
  expect(good.citations[0].page).toBe(1);
  expect(sent[0]).toContain(quote);
  revoke();
  const bad = await (await review()).json();
  expect(sent[1]).not.toContain(quote);
  expect(sent[1]).toContain("Prefix");
  expect(sent[1]).toContain("Suffix");
  expect(sent[1]).toContain("stale");
  expect(bad.citations.some((c: { page?: number }) => c.page)).toBe(false);
  expect(bad.answerMd).not.toContain(quote);
});
it("does not accept page numbers without support or late replies after a note change", async () => {
  await seed();
  model((_, i) => {
    if (i === 2) edit("Replaced during request");
    return answer(i === 1 ? 9 : 1);
  });
  const bad = await (await review()).json();
  expect(bad.citations.some((c: { page?: number }) => c.page === 9)).toBe(false);
  expect((await review()).status).toBe(409);
});
const extract = (force = false) =>
  matrix(req({ paperIds: ["p"], customColumns: ["Sample"], force }));
it("binds the cached matrix to the inspected evidence, including custom cells and forced snippets", async () => {
  await seed();
  const sent = model((_, n) => ({
    rows: [
      {
        paperId: "p",
        methodZh: n === 1 ? quote : "Unavailable",
        customValues: { Sample: n === 1 ? quote : "Unavailable" },
      },
    ],
  }));
  const first = await (await extract()).json();
  expect(first.rows[0].methodZh).toBe(quote);
  expect(JSON.parse(sent[0]).papers[0].parsedSnippet).toContain(quote);
  repo.close();
  open();
  expect((await (await extract()).json()).extracted).toBe(0);
  expect(sent).toHaveLength(1);
  revoke();
  const cached = await (await extract()).json();
  expect(JSON.stringify(cached)).not.toContain(quote);
  expect(cached.evidence[0].status).toBe("needs_review");
  expect(await (await listMatrix(req())).text()).not.toContain(quote);
  expect(
    await (
      await exportMatrix(new Request("http://localhost/api/matrix/export?format=markdown"))
    ).text(),
  ).not.toContain(quote);
  const forced = await (await extract(true)).json();
  expect(JSON.stringify(forced)).not.toContain(quote);
  for (const prompt of sent.slice(1)) {
    expect(prompt).not.toContain(quote);
    expect(prompt).toContain("stale");
  }
  expect(sent.length).toBeGreaterThan(1);
});
it("does not publish a late matrix after the supporting source is withdrawn", async () => {
  await seed();
  model(() => {
    repo.client.prepare("DELETE FROM artifact_evidence").run();
    return { rows: [{ paperId: "p", methodZh: quote }] };
  });
  expect((await extract(true)).status).toBe(409);
  expect(repo.client.prepare("SELECT count(*) FROM paper_matrix_rows").pluck().get()).toBe(0);
});

const searchCall = {
  role: "assistant",
  content: null,
  tool_calls: [
    {
      id: "call",
      type: "function",
      function: {
        name: "search_library_deep",
        arguments: JSON.stringify({ query: "observations" }),
      },
    },
  ],
};
async function chat(step: (n: number) => unknown) {
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue(cfg);
  const packets: string[] = [];
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    packets.push(String(init?.body));
    return Response.json({ choices: [{ message: step(packets.length) }] });
  });
  const steward = createSteward(repo, { conversationId: "claims", model: cfg, request });
  const result = await steward.turn("Look for retention findings.");
  return { packets, result, steward };
}
it("uses projected notes for every deep tool message while leaving chat and the original note readable", async () => {
  const markdown = await seed();
  const session = await chat((i) => (i === 1 ? searchCall : { role: "assistant", content: quote }));
  expect(session.packets[1]).toContain(quote);
  expect(session.result.assistantMessage.content).toContain(quote);
  revoke();
  const next = await chat((i) =>
    i <= 2 ? searchCall : { role: "assistant", content: "Nothing verified." },
  );
  expect(next.packets.length).toBe(3);
  for (const packet of next.packets) expect(packet).not.toContain(quote);
  expect(next.packets[1]).toContain("stale");
  expect(next.steward.history().messages.some((m) => m.content.includes(quote))).toBe(true);
  expect(mainNote(repo.db, "p")!.markdown).toBe(markdown);
});
it("stops the model loop when a previously sent deep result is revoked mid-request", async () => {
  await seed();
  const { packets, result } = await chat((i) => {
    if (i === 2) revoke();
    return i <= 2 ? searchCall : { role: "assistant", content: "Late answer." };
  });
  expect(packets).toHaveLength(2);
  expect(result.assistantMessage.content).not.toContain(quote);
  expect(result.assistantMessage.content).not.toContain("Late answer.");
});

it("checks quote and attachment identity on model citations and returns the server's binding", async () => {
  await seed();
  const { pdfSha256, pdfVersion } = repo.getPaper("p")!.metadata;
  const suggestions = [
    { quote: "An invented result." },
    { pdfSha256: "f".repeat(64) },
    { pdfVersion: 404 },
    { quote, pdfSha256, pdfVersion },
  ];
  model((_, i) => ({
    ...answer(1),
    citations: [{ paperId: "p", page: 1, ...suggestions[i - 1] }],
  }));
  for (let attempt = 0; attempt < 3; attempt++) {
    const invalid = await (await review()).json();
    expect(invalid.mode).toBe("rules");
    expect(invalid.citations[0].page).toBeUndefined();
  }
  const current = await (await review()).json();
  expect(current.citations[0]).toMatchObject({
    page: 1,
    quote,
    pdfSha256,
    pdfVersion,
    evidenceStatus: "bound",
  });
});

it("rejects an answer in flight when the same path now points to different bytes", async () => {
  const { writeFileSync } = await import("node:fs");
  await seed();
  const path = realpathSync(repo.getPaper("p")!.pdfPath!);
  expect(path.startsWith(root + "/")).toBe(true);
  model(() => {
    writeFileSync(path, buildFixturePdf(["Different replacement"]));
    return answer(1);
  });
  const response = await review();
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain(quote);
});

it("does not reattach a hidden custom cell to a fresh matrix after revocation", async () => {
  await seed();
  model((_, n) => ({
    rows: [
      { paperId: "p", methodZh: "Method", customValues: { Sample: n === 1 ? quote : "Unknown" } },
    ],
  }));
  const prior = await (await extract()).json();
  expect(prior.customValues.p.Sample).toBe(quote);
  revoke();
  const reset = await matrix(req({ paperIds: ["p"], customColumns: [], force: true }));
  expect(reset.status).toBe(200);
  repo.close();
  open();
  const shown = await (await extract()).json();
  expect(JSON.stringify(shown)).not.toContain(quote);
  expect(await (await listMatrix(req())).text()).not.toContain(quote);
});

it.each(["run_evidence_synthesis", "extract_research_matrix"])(
  "withdraws the nested %s result if its source changes in the assistant follow-up",
  async (name) => {
    await seed();
    const args =
      name === "run_evidence_synthesis"
        ? { mode: "nsfc_critique", paperIds: ["p"] }
        : { paperIds: ["p"] };
    const { packets, result } = await chat((i) => {
      if (i === 1)
        return {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "evidence",
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        };
      revoke();
      return { role: "assistant", content: "Obsolete nested answer." };
    });
    expect(packets).toHaveLength(2);
    expect(packets[1]).toContain(name);
    expect(result.assistantMessage.content).not.toContain("Obsolete nested answer.");
    expect(result.toolCalls[0].toolResult).toMatchObject({ ok: false });
  },
);
