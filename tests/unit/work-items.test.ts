import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { observedOptions } from "../fixtures/observed-pdf";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as db from "@/server/db";
import { papers, notes } from "@/server/db/schema";
import { librarySession } from "@/server/library-session";
import { POST as create, GET as list } from "@/app/api/work-items/route";
import { GET as read } from "@/app/api/work-items/[id]/route";
import { POST as decide } from "@/app/api/work-items/[id]/decision/route";
import { POST as cancel } from "@/app/api/work-items/[id]/cancel/route";
import { GET as events } from "@/app/api/work-items/[id]/events/route";
import { GET as download } from "@/app/api/work-artifacts/[id]/export/route";
import { drainWork, startWorkRunner } from "@/server/research/work/runner";
import { claim, guarded } from "@/server/research/work/lease";
import { revision } from "@/server/research/work/evidence";
import { GET as getSource } from "@/app/api/work-artifacts/[id]/sources/[ordinal]/route";
import { GET as getArtifact } from "@/app/api/work-artifacts/[id]/route";
import { createArtifact, toolSources } from "@/server/synthesis/artifacts";
import * as steward from "@/server/synthesis/artifacts";
import { mainNote } from "@/server/db/note-write";
import * as provider from "@/server/ai/provider";

let repo: db.Repository, root: string;
const req = (data?: unknown, suffix = "") =>
  new Request("http://localhost/api/test" + suffix, {
    method: data ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-Library-Session": librarySession },
    body: JSON.stringify(data),
  });

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const input = {
  requestId: "test-1",
  template: "evidence_table",
  title: "Evidence",
  intent: "Materials",
  paperIds: ["doc"],
  doneCriteria: { requirePdfQuotePerPaper: true },
};
async function result(p: Promise<Response>, status = 200) {
  const r = await p;
  expect(r.status).toBe(status);
  return r.json();
}
function reopen() {
  repo?.close();
  repo = db.openRepository(join(root, "app.db"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "work-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubEnv("FOLIO_DISABLE_SCHEDULERS", "1");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  reopen();
  repo.db
    .insert(papers)
    .values({
      id: "doc",
      title: "=1+1",
      uniqueKey: "title:doc",
      externalUrl: "https://example.org/doc",
      abstract: "Material stability in dry conditions.",
    })
    .run();
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

it("binds every request to the loopback session and validates identifiers before enqueue", async () => {
  for (const [key, value] of [
    ["X-Library-Session", "stale"],
    ["host", "example.org"],
    ["origin", "http://example.org"],
    ["sec-fetch-site", "cross-site"],
  ]) {
    const r = req(input);
    r.headers.set(key, value);
    await result(create(r), 403);
  }
  for (const bad of [
    { paperIds: ["doc", "doc"] },
    { paperIds: [] },
    { columns: [{ id: "__proto__", label: "unsafe" }] },
    { doneCriteria: { requiredColumnIds: ["none"] } },
    { budget: { maxCalls: -1 } },
    { state: "delivered" },
  ])
    await result(create(req({ ...input, ...bad })), 400);
  expect((await result(list(req()))).items).toEqual([]);
});
it("persists a gate across restart, fences stale revisions and deduplicates receipts", async () => {
  const { item } = await result(create(req(input)), 201);
  const c = ctx(item.id);
  expect((await result(create(req(input)))).deduplicated).toBe(true);
  await result(create(req({ ...input, title: "Other" })), 409);
  await result(create(req({ ...input, budget: { maxCalls: 0 } })), 409);
  await drainWork(repo);
  reopen();
  await drainWork(repo);
  const snapshot = await result(read(req(), c));
  expect(snapshot.item.state).toBe("needs_you");
  expect(snapshot.artifact.sources[0]).toMatchObject({
    sourceKind: "abstract",
    pdfAvailable: false,
  });
  expect((await result(list(req()))).openGateCount).toBe(1);
  const { gateId, revision, planRev } = snapshot.item.openGates[0];
  const decision = {
    gateId,
    revision,
    planRev,
    choice: "deliver_with_gaps",
    requestId: "answer",
  };
  expect(
    await result(decide(req({ ...decision, planRev: planRev + 1 }), c), 409),
  ).toMatchObject({ currentRevision: revision, currentPlanRev: planRev });
  await result(decide(req({ ...decision, choice: "auto_approve" }), c), 400);
  const answer = await result(decide(req(decision), c));
  expect(answer.item.state).toBe("delivered");
  reopen();
  expect((await result(decide(req(decision), c))).deduplicated).toBe(true);
  await result(decide(req({ ...decision, choice: "cancel" }), c), 409);
  await result(decide(req({ ...decision, requestId: "second" }), c), 409);
  const journal = await result(events(req(), c));
  expect(journal.events.length).toBeGreaterThan(2);
  expect((await result(events(req(undefined, "?after=999999"), c))).resetRequired).toBe(true);
  await result(events(req(undefined, "?after=-1"), c), 400);
  expect(
    (await result(events(req(undefined, "?after=" + journal.latestSeq), c))).events,
  ).toEqual([]);
  const csv = await download(req(undefined, "?format=csv"), ctx(snapshot.artifact.artifactId));
  expect(await csv.text()).toContain("'=1+1");
  expect(fetch).not.toHaveBeenCalled();
});
it("wakes a queued item after a cold restart without a page or polling client", async () => {
  const { item } = await result(create(req(input)), 201);
  reopen();
  vi.stubEnv("VITEST", "");
  vi.stubEnv("FOLIO_DISABLE_SCHEDULERS", "0");
  const before = new Set(getEventListeners(process, "openfolio-resumed"));
  try {
    startWorkRunner(repo);
    startWorkRunner(repo);
    await vi.waitFor(() =>
      expect(
        repo.client.prepare("SELECT state FROM work_items WHERE id=?").pluck().get(item.id),
      ).toBe("needs_you"),
    );
    expect(repo.client.prepare("SELECT count(*) FROM work_gates").pluck().get()).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    repo.close();
    for (const resume of getEventListeners(process, "openfolio-resumed"))
      if (!before.has(resume)) resume();
    repo = db.openRepository(join(root, "app.db"));
  }
});
it("does not disclose local file paths in the selection prompt, receipt, or artifact", async () => {
  const chat = configure().mockResolvedValue({ data: { choices: [] }, tokens: 72 });
  const { item } = await result(
    create(
      req({
        ...input,
        budget,
        intent: "Read " + root + "/data.pdf and https://example.org/reference",
      }),
    ),
    201,
  );
  await drainWork(repo);
  expect(chat).toHaveBeenCalledOnce();
  const prompt = chat.mock.calls[0][0].prompt;
  expect(JSON.parse(prompt).intent).toContain("https://example.org/reference");
  expect(prompt).not.toContain(root);
  expect(JSON.stringify(item)).not.toContain(root);
  expect(JSON.stringify(await result(read(req(), ctx(item.id))))).not.toContain(root);
});
it("makes cancellation terminal and prevents a held step from running", async () => {
  const { item } = await result(create(req(input)), 201);
  repo.client.prepare("INSERT INTO work_holds VALUES('item',?,'copied')").run(item.id);
  await drainWork(repo);
  expect((await result(read(req(), ctx(item.id)))).item).toMatchObject({
    state: "queued",
    holdReason: "copied",
  });
  await result(cancel(req({}), ctx(item.id)));
  await drainWork(repo);
  expect((await result(read(req(), ctx(item.id)))).item.state).toBe("cancelled");
});

function attachment(actualPage = "Materials maintain stability under dry conditions.", generation = 2) {
  for (const dir of ["pdfs", "parsed"]) mkdirSync(join(root, dir), { recursive: true });
  const pdfPath = join(root, "pdfs", "doc.pdf"),
    parsedMdPath = join(root, "parsed", "doc.json");
  const title = "A study of material stability";
  const bytes = buildFixturePdf([title, actualPage]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(pdfPath, bytes);
  writeFileSync(
    parsedMdPath,
    JSON.stringify({
      paperId: "doc",
      sha256,
      pageCount: 2,
      parser: "builtin",
      extractedAt: new Date().toISOString(),
      pages: [
        { page: 1, text: "Introduction." },
        { page: 2, text: "Materials maintain stability under dry conditions." },
      ],
    }),
  );
  repo.db
    .update(papers)
    .set({
      pdfStatus: "ready",
      pdfPath,
      parsedMdPath,
      title,
      metadata: { pdfSha256: sha256, pageCount: 2, pdfVersion: 1, pdfPageIndexVersion: generation },
    })
    .run();
  return { pdfPath, parsedMdPath, sha256 };
}
it("rejects a decision on changed inputs and retains both editions after a human recheck", async () => {
  const { item } = await result(create(req(input)), 201);
  await drainWork(repo);
  const c = ctx(item.id);
  const original = await result(read(req(), c));
  const { gateId, revision, planRev } = original.item.openGates[0];
  const decision = {
    gateId,
    revision,
    planRev,
    choice: "deliver_with_gaps",
    requestId: "submit",
  };
  const { pdfPath } = attachment();
  await result(decide(req(decision), c), 409);
  await result(decide(req({ ...decision, choice: "retry" }), c));
  await drainWork(repo);
  const next = await result(read(req(), c));
  expect(next.item.state).toBe("delivered");
  expect(next.artifact.edition).toBe(2);
  const id = next.artifact.artifactId;
  const locate = () =>
    result(getSource(req(), { params: Promise.resolve({ id, ordinal: "0" }) }));
  expect(await locate()).toMatchObject({
    source: { page: 2, status: "verified", pdfAvailable: true },
    excerpt: "Materials maintain stability under dry conditions.",
  });
  expect(
    (await result(getArtifact(req(), ctx(original.artifact.artifactId)))).artifact.sources[0]
      .status,
  ).toBe("stale");
  writeFileSync(pdfPath, "%PDF-1.7\nA different copy");
  const stale = await locate();
  expect(stale.source).toMatchObject({ pdfAvailable: false, status: "stale" });
  expect(stale.source.page).toBeUndefined();
  expect(stale.excerpt).toBeUndefined();
  const staleExport = await download(req(undefined, "?format=markdown"), ctx(id));
  expect(await staleExport.text()).not.toContain("Materials maintain stability");
  repo.db.delete(papers).run();
  expect((await locate()).source.status).toBe("source_removed");
});
it("fences expired epochs and recovers a crashed lease once even under parallel pumps", async () => {
  const { item } = await result(create(req({ ...input, doneCriteria: {} })), 201);
  const stale = claim(repo)!;
  expect(stale.kind).toBe("plan");
  expect(claim(repo)).toBeUndefined();
  repo.client.exec("UPDATE work_steps SET lease_until=0 WHERE state='running'");
  reopen();
  const callback = vi.fn();
  guarded(repo, stale, callback);
  expect(callback).not.toHaveBeenCalled();
  await Promise.all([drainWork(repo), drainWork(repo)]);
  const snapshot = await result(read(req(), ctx(item.id)));
  expect(snapshot.item.steps[0].attempt).toBe(2);
  expect(snapshot.item.state).toBe("delivered");
  expect(repo.client.prepare("SELECT COUNT(*) FROM artifact_editions").pluck().get()).toBe(1);
});
const budget = { maxCalls: 2, maxTokens: 8000, allowExternalModel: true };
const model = {
  provider: "ollama" as const,
  apiKey: undefined,
  baseUrl: "http://localhost",
  model: "local",
  modelLabel: "local",
  providerLabel: "local",
};
function configure() {
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  vi.spyOn(provider, "resolveAiConfig").mockReturnValue(model);
  return vi.spyOn(provider, "chatJson");
}
it("reserves before the call, settles reported usage and never grants the model a decision", async () => {
  const chat = configure().mockImplementation(async (options) => {
    expect(options.signal).toBeDefined();
    expect(options.maxTokens).toBeLessThan(500);
    expect(repo.client.prepare("SELECT state FROM work_usage").pluck().get()).toBe("reserved");
    return {
      data: { choices: [{ columnId: "evidence", index: 0 }], choice: "deliver_with_gaps" },
      tokens: 23,
    };
  });
  const { item } = await result(create(req({ ...input, budget })), 201);
  await drainWork(repo);
  const current = await result(read(req(), ctx(item.id)));
  expect(current.item.usage).toMatchObject({
    callsUsed: 1,
    tokensUsed: 23,
    meteringConfidence: "exact",
  });
  expect(current.item.state).toBe("needs_you");
  expect(chat).toHaveBeenCalledTimes(1);
});
it("does not retry an ambiguous call, even on restart with available budget", async () => {
  const chat = configure();
  const { item } = await result(create(req({ ...input, budget })), 201);
  repo.client
    .prepare("UPDATE work_steps SET state='succeeded',output_json=? WHERE position<2")
    .run(JSON.stringify([revision(repo.getPaper("doc"))]));
  repo.client.exec(`
 UPDATE work_items SET state='running';
 UPDATE work_steps SET state='running',lease_until=0,lease_epoch=1,attempt=1 WHERE kind='extract';
 INSERT INTO work_usage SELECT item_id,step_key,lease_epoch,'reserved',2000 FROM work_steps WHERE kind='extract'`);
  expect(claim(repo)?.uncertain).toBe(true);
  // A second process can die while preparing its local fallback.
  repo.client.exec("UPDATE work_steps SET lease_until=0 WHERE state='running'");
  reopen();
  await drainWork(repo);
  expect(chat).not.toHaveBeenCalled();
  const snapshot = await result(read(req(), ctx(item.id)));
  expect(snapshot.item.usage).toMatchObject({
    callsUsed: 1,
    tokensUsed: 2000,
    meteringConfidence: "unknown",
  });
  expect(snapshot.artifact.rows[0].pdfStatus).toBe("abstract_only");
});
it("uses no provider by default, on model drift, with too few tokens or after cancellation", async () => {
  const chat = configure();
  for (const [i, config] of [
    undefined,
    { ...budget, maxTokens: 1 },
    { ...budget, allowExternalModel: false },
    budget,
  ].entries()) {
    await result(create(req({ ...input, requestId: "case-" + i, budget: config })), 201);
    if (i === 3)
      vi.mocked(provider.resolveAiConfig).mockReturnValue({ ...model, model: "changed" });
    await drainWork(repo);
  }
  expect(chat).not.toHaveBeenCalled();
  const { item } = await result(create(req({ ...input, requestId: "cancel", budget })), 201);
  chat.mockImplementationOnce(async () => {
    await result(cancel(req({}), ctx(item.id)));
    return { data: { choices: [] }, tokens: 55 };
  });
  await drainWork(repo);
  const outcome = await result(read(req(), ctx(item.id)));
  expect(outcome.item.state).toBe("cancelled");
  expect(outcome.artifact).toBeUndefined();
  expect(outcome.item.usage.meteringConfidence).toBe("unknown");
});
it("retains structured sources beyond display limits and validates synthesis page provenance", async () => {
  const { sha256 } = attachment();
  const ids = ["doc"];
  for (let i = 1; i <= 22; i++) {
    const id = "p" + i;
    ids.push(id);
    repo.db
      .insert(papers)
      .values({
        id,
        title: id,
        uniqueKey: "title:" + id,
        externalUrl: "https://example.org/" + id,
      })
      .run();
  }
  expect(
    toolSources(repo, "extract_research_matrix", { paperIds: [...ids, "gone"] }).map(
      (s) => s.paperId,
    ),
  ).toEqual(ids);
  expect(
    toolSources(repo, "compare_papers", { items: ids.map((id) => ({ id })) }).map(
      (s) => s.paperId,
    ),
  ).toEqual(ids);
  const sources = toolSources(repo, "run_evidence_synthesis", {
    citations: [{ paperId: "doc", page: 2 }, { paperId: "doc", page: 77 }, { paperId: "gone" }],
  });
  expect(sources).toEqual([{ paperId: "doc", page: 2, version: sha256 }, { paperId: "doc" }]);
  const legacy = createArtifact(
    repo,
    {
      title: "Report",
      kind: "literature_brief",
      summary: "Summary",
      markdown: "private draft",
      paperIds: ["doc"],
    },
    {},
    sources,
  );
  const artifact = (await result(getArtifact(req(), ctx(legacy.id)))).artifact;
  expect(artifact.sources[0]).toMatchObject({
    page: 2,
    status: "needs_review",
    sourceKind: "pdf_quote",
  });
  const r = await download(req(undefined, "?format=markdown"), ctx(legacy.id));
  expect(await r.text()).not.toContain("private draft");
});
it("keeps formula prefixes, paths, embedded delimiters and private notes out of executable exports", async () => {
  repo.db
    .update(papers)
    .set({ title: "\t@SUM(1,2) | <x> " + root + "/doc.pdf" })
    .run();
  repo.db
    .insert(notes)
    .values({ id: "private", paperId: "doc", title: "note", markdown: "do not disclose" })
    .run();
  const { item } = await result(create(req({ ...input, doneCriteria: {} })), 201);
  await drainWork(repo);
  const { artifact } = await result(read(req(), ctx(item.id)));
  for (const format of ["csv", "markdown"]) {
    const r = await download(req(undefined, "?format=" + format), ctx(artifact.artifactId));
    const text = await r.text();
    expect(text).not.toContain(root);
    expect(text).not.toContain("do not disclose");
    expect(text).toContain("'@SUM");
    if (format === "markdown") expect(text).not.toContain("<x>");
  }
});
it("does not certify a requested column on a match to the shared intent alone", async () => {
  const columns = [
    { id: "conditions", label: "Conditions" },
    { id: "temperature", label: "Temperature" },
  ];
  const { item } = await result(
    create(req({ ...input, intent: "Stability", columns, doneCriteria: {} })),
    201,
  );
  await drainWork(repo);
  const data = await result(read(req(), ctx(item.id)));
  expect(data.artifact.rows[0].cells.conditions.status).toBe("verified");
  expect(data.artifact.rows[0].cells.temperature.status).toBe("needs_review");
  expect(data.item.state).toBe("needs_you");
});
it("limits the largest table and rechecks only the selected source on a page jump", async () => {
  const paperIds = ["doc"];
  for (let i = 1; i < 13; i++) {
    const id = "p" + i;
    paperIds.push(id);
    repo.db
      .insert(papers)
      .values({
        id,
        title: id,
        uniqueKey: "title:" + id,
        externalUrl: "https://example.org/" + id,
        abstract: "Conditions in dry materials.",
      })
      .run();
  }
  const columns = ["a", "b", "c"].map((id) => ({ id, label: "Conditions" }));
  await result(create(req({ ...input, paperIds, columns })), 400);
  paperIds.pop();
  await result(
    create(req({ ...input, paperIds, columns: [...columns, { id: "d", label: "extra" }] })),
    400,
  );
  const { item } = await result(
    create(req({ ...input, paperIds, columns, doneCriteria: {} })),
    201,
  );
  await drainWork(repo);
  const { artifact } = await result(read(req(), ctx(item.id)));
  expect(artifact.sources).toHaveLength(36);
  const spy = vi.spyOn(repo, "getPaper");
  const location = await result(
    getSource(req(), { params: Promise.resolve({ id: artifact.artifactId, ordinal: "35" }) }),
  );
  expect(location.source.paperId).toBe("p11");
  expect([...new Set(spy.mock.calls.map((v) => v[0]))]).toEqual(["p11"]);
});
it("abstains on unconfigured budgets and keeps a failed reservation charged", async () => {
  const chat = configure().mockRejectedValueOnce(Error("provider unavailable"));
  const { item } = await result(create(req({ ...input, budget })), 201);
  await drainWork(repo);
  reopen();
  await drainWork(repo);
  const data = await result(read(req(), ctx(item.id)));
  expect(chat).toHaveBeenCalledTimes(1);
  expect(data.item.usage.tokensUsed).toBeGreaterThan(300);
  expect(data.item.usage.meteringConfidence).toBe("unknown");
  expect(data.artifact.sources[0].sourceKind).toBe("abstract");
  expect(JSON.stringify(data)).not.toContain("provider unavailable");
});

it.each([
  ["A completely different physical page.", 2],
  [
    "Materials maintain stability under dry conditions. Materials maintain stability under dry conditions.",
    2,
  ],
  ["Materials maintain stability under dry conditions.", 0],
] as const)(
  "will not publish an unverified cached PDF cell (%s, format %i)",
  async (page, generation) => {
    attachment(page, generation);
    const { item } = await result(create(req(input)), 201);
    await drainWork(repo);
    const view = await result(read(req(), ctx(item.id)));
    expect(view.item.state).toBe("needs_you");
    expect(view.artifact.sources[0].status).not.toBe("verified");
    expect(view.artifact.sources[0].page).toBeUndefined();
    expect(view.artifact.markdown).not.toContain("Materials maintain stability");
  },
  20000,
);
async function publishedTable() {
  const { item } = await result(create(req(input)), 201);
  await drainWork(repo);
  return (await result(read(req(), ctx(item.id)))).artifact.artifactId as string;
}
it("rechecks every public projection and refuses a stale note after restart", async () => {
  const { pdfPath } = attachment();
  const id = await publishedTable(),
    c = ctx(id);
  const phrase = "Materials maintain stability";
  const readAll = () => [
    () => steward.get(req(), c),
    () => steward.list(req()),
    () => steward.download(req(undefined, "?format=csv"), c),
    () => steward.download(req(undefined, "?format=md"), c),
    () => steward.patch(req({ pinned: true }), c),
    () => getArtifact(req(), c),
    () => download(req(undefined, "?format=markdown"), c),
  ];
  for (const readOne of readAll()) {
    const response = await readOne();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(phrase);
  }
  // A snapshot from an old release is not a fallback.
  repo.client.prepare("UPDATE research_artifacts SET markdown=? WHERE id=?").run(phrase, id);
  writeFileSync(pdfPath, buildFixturePdf(["A study of material stability", "Another result."]));
  reopen();
  for (const readOne of readAll()) {
    const response = await readOne();
    expect(response.status).toBe(200);
    expect.soft(await response.text()).not.toContain(phrase);
  }
  await result(steward.saveNote(req({ paperId: "doc", expectedRevision: 0 }), c), 409);
  expect(mainNote(repo.db, "doc")).toBeFalsy();
}, 45000);
it("does not rebind page, link or unbound evidence after delivery", async () => {
  attachment();
  const id = await publishedTable();
  const locate = async () =>
    (await result(getSource(req(), { params: Promise.resolve({ id, ordinal: "0" }) }))).source;
  expect((await locate()).status).toBe("verified");
  repo.client.prepare("update research_artifact_sources set page=1 where artifact_id=?").run(id);
  expect.soft((await locate()).status).toBe("stale");
  repo.client.prepare("update research_artifact_sources set page=2 where artifact_id=?").run(id);
  repo.client
    .prepare("update artifact_evidence set input_digest='legacy' where artifact_id=?")
    .run(id);
  expect((await locate()).quote).toBeUndefined();
});

it("checks both the note and live evidence inside the write transaction", async () => {
  attachment();
  const id = await publishedTable(),
    c = ctx(id);
  const save = (expectedRevision: number) =>
    steward.saveNote(req({ paperId: "doc", expectedRevision }), c);
  await result(save(2), 409);
  repo.client.exec(
    "CREATE TEMP TRIGGER change_source AFTER INSERT ON artifact_note_receipts BEGIN UPDATE research_artifact_sources SET page=1; END",
  );
  await result(save(0), 409);
  expect(mainNote(repo.db, "doc")).toBeFalsy();
  repo.client.exec("DROP TRIGGER change_source");
  const receipt = await result(save(0));
  expect(await result(save(0))).toEqual(receipt);
  expect(mainNote(repo.db, "doc")?.markdown).toContain("Materials maintain stability");
});

it.each([
  { authors: ["Updated Author"] },
  { arxivId: "2301.00123" },
  { externalUrl: "https://example.org/revised" },
  { doi: "10.1234/beta" },
  { oaPdfUrl: "https://example.org/revised.pdf" },
])("withdraws both views on identity drift %j", async (fields) => {
  attachment();
  const id = await publishedTable(),
    c = ctx(id);
  repo.db.update(papers).set(fields).run();
  expect((await result(getArtifact(req(), c))).artifact.sources[0].status).toBe("stale");
  expect(await (await steward.get(req(), c)).text()).not.toContain("Materials maintain stability");
  await result(steward.saveNote(req({ paperId: "doc" }), c), 409);
});

it("does not promote a conflicting bibliographic record via the abstract fallback", async () => {
  repo.db
    .update(papers)
    .set({ doi: "10.1234/alpha", externalUrl: "https://doi.org/10.1234/beta" })
    .run();
  const id = await publishedTable();
  const table = (await result(getArtifact(req(), ctx(id)))).artifact;
  expect(table.sources[0].status).toBe("needs_review");
  expect(table.sources[0].quote).toBeUndefined();
  expect(table.markdown).not.toContain("Material stability");
});

it("does not save a pending evidence gap before the user chooses delivery with gaps", async () => {
  const { item } = await result(create(req(input)), 201);
  await drainWork(repo);
  const view = await result(read(req(), ctx(item.id)));
  const id = view.artifact.artifactId;
  const save = () => steward.saveNote(req({ paperId: "doc" }), ctx(id));
  expect(view.item.state).toBe("needs_you");
  await result(save(), 409);
  expect(mainNote(repo.db, "doc")).toBeFalsy();
  expect(repo.client.prepare("SELECT count(*) FROM artifact_note_receipts").pluck().get()).toBe(0);
  const { gateId, revision, planRev } = view.item.openGates[0];
  await result(
    decide(
      req({ gateId, revision, planRev, choice: "deliver_with_gaps", requestId: "approveGaps" }),
      ctx(item.id),
    ),
  );
  expect((await save()).status).toBe(200);
  expect(mainNote(repo.db, "doc")?.markdown).toContain("Material stability");
});

async function tableForBody(lines: string[], intent: string) {
  const title = "A study of material stability";
  repo.db.update(papers).set({ title }).run();
  const layout = lines
    .map((line, i) => `BT /F1 10 Tf 50 ${697 - 22 * i} Td (${line}) Tj ET`)
    .join("\n");
  await storeAndParsePaperPdf(
    repo,
    "doc",
    buildFixturePdf([title, ""], undefined, { 2: layout }),
    observedOptions(repo.getPaper("doc")!),
  );
  const { item } = await result(create(req({ ...input, intent })), 201);
  await drainWork(repo);
  return result(read(req(), ctx(item.id)));
}

it("uses the complete body observation including decimals and the DOI on the correct page in both exports", async () => {
  const sentence = "We measured a 2.75% reduction using dataset 10.5555/data.v1.2.";
  const view = await tableForBody(
    [
      "Results",
      sentence,
      "References",
      "[1] Citation: We measured a reduction using dataset 10.5555/other.",
    ],
    "dataset reduction",
  );
  expect(view.item.state).toBe("delivered");
  expect(view.artifact.sources[0]).toMatchObject({
    paperId: "doc",
    quote: sentence,
    page: 2,
    status: "verified",
  });
  const id = ctx(view.artifact.artifactId);
  for (const response of [
    await download(req(undefined, "?format=csv"), id),
    await steward.download(req(undefined, "?format=md"), id),
  ]) {
    const rendered = await response.text();
    expect(rendered).toContain(sentence);
    expect(rendered).toMatch(/PDF (?:第 2 页|p\. 2)/);
    expect(rendered).not.toContain("10.5555/other");
  }
});

it.each([
  ["References", "[1] Author. Materials reduce bias."],
  ["Results", "We counted the participants.", "Bibliography", "[1] Materials reduce bias."],
  ["[4] Smith et al. Materials reduce bias. DOI: 10.5555/study."],
  ["Previous studies found that materials reduce bias."],
  ["Results", "We measured a change in velocity."],
  ["Materials reduce bias by 1.2% in this incomplete sentence"],
])(
  "requires review when the only match is absent, truncated or attributed to others: %s",
  async (...lines) => {
    const view = await tableForBody(lines, "Materials reduce bias");
    const source = view.artifact.sources[0];
    expect(view.item.state).toBe("needs_you");
    expect(source.status).not.toBe("verified");
    expect(source.quote).toBeUndefined();
    expect(source.page).toBeUndefined();
    expect(view.artifact.markdown).not.toContain("reduce bias");
  },
);

it.each([
  "According to Rivera (2022), retention fell by 2.75%.",
  "Patel and Wang (2021) measured retention and found no effect.",
])("distinguishes a located passage from authorship in both exports: %s", async (quote) => {
  const view = await tableForBody([quote], "retention");
  expect(view.item.state).toBe("needs_you");
  expect(view.artifact.sources[0]).toMatchObject({
    page: 2,
    quote,
    status: "needs_review",
    reason: expect.stringMatching(/他文|cited/i),
  });
  const id = ctx(view.artifact.artifactId);
  for (const r of [
    await download(req(undefined, "?format=csv"), id),
    await steward.download(req(undefined, "?format=md"), id),
  ]) {
    const rendered = await r.text();
    expect(rendered).toContain(quote);
    expect(rendered).toMatch(/他文|cited/i);
  }
});
