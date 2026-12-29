import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { openRepository, type Repository } from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import { papers } from "@/server/db/schema";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { createTask } from "@/server/research/tasks";
import { openReadingPlan } from "@/server/research/assistant/reading-plan";
import { observedOptions } from "../../fixtures/observed-pdf";
import { buildFixturePdf } from "../../fixtures/reader-pdf";

vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });
afterAll(() => vi.resetConfig());

let repo: Repository, root: string, scope: string;
const quote = "We forecast the flow of water through valves.";
const before = "The first study.";
const after = "The experiment used a pump.";
const page = [before, quote, after].join(" ");
const now = () => Date.now();
const active = () => ({ repo, libraryScope: scope });
const tasks = () => repo.client.prepare("select paper_id,title from research_tasks").all();
const paper = (id = "a") => repo.getPaper(id)!;
const ref = (id = "a", n = 2) => ({
  sourceKind: "pdf_quote" as const,
  page: n,
  quote,
  paperId: id,
  pdfSha256: String(paper(id).metadata.pdfSha256),
});
const start = (refs = [ref()]) => openReadingPlan(active, refs, "2026-01-30", now);
async function attach(id = "a", second = page) {
  if (!repo.getPaper(id))
    repo.db
      .insert(papers)
      .values({
        id,
        externalUrl: "https://example.test/" + id,
        title: "Valve discharge study " + id,
        uniqueKey: "title:test-" + id,
      })
      .run();
  await storeAndParsePaperPdf(
    repo,
    id,
    buildFixturePdf(["Valve discharge study " + id, second]),
    observedOptions(paper(id)),
  );
}
function update(id: string, metadata: Record<string, number | string>) {
  repo.db
    .update(papers)
    .set({ metadata: { ...paper(id).metadata, ...metadata } })
    .where(eq(papers.id, id))
    .run();
}
function review(ids: string[]) {
  return ids.map((id) => ({
    question: "How can discharge be predicted?",
    relation: "independent",
    members: [{ id, role: "author_goal", direction: "question" }],
  }));
}
function binding(gate: { gateId: string; previewDigest: string }, requestId: string) {
  return { gateId: gate.gateId, previewDigest: gate.previewDigest, requestId };
}
function submission(gate: unknown) {
  const { gateId, revision, planRev, draftRev, previewDigest } = gate as Record<string, unknown>;
  return {
    gateId,
    revision,
    planRev,
    draftRev,
    previewDigest,
    choice: "apply_selected",
    selectedIds: ["row1"],
    requestId: "apply1",
  };
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reading-test-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_SCHEDULERS", "1");
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubEnv("DOCLING_API_URL", "");
  vi.stubEnv("MINERU_API_URL", "");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  repo = openRepository(join(root, "app.db"), { bare: true });
  scope = noteScope(repo);
});
afterEach(() => {
  repo.close();
  rmSync(root, { recursive: true });
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("runs a source-bound preview, edit, undo and explicit task commit with no client-provided evidence", async () => {
  await attach();
  const plan = start();
  await expect(plan.submit({ choice: "apply_selected", selectedIds: ["row1"] })).rejects.toThrow();
  const list = await plan.inspect();
  expect(list.cards[0]).toMatchObject({
    quote,
    page: 2,
    context: { before: before + " ", after: " " + after },
  });
  const id = list.cards[0].id;
  await expect(plan.preview([{ ...review([id])[0], relation: "related" }])).rejects.toThrow();
  await expect(plan.preview(review(["fake"]))).rejects.toThrow();
  await expect(
    plan.preview([
      { ...review([id])[0], members: [{ id, role: "unknown", direction: "question" }] },
    ]),
  ).rejects.toThrow();
  const p = await plan.preview(review([id]));
  expect(p).toMatchObject({ count: 1, shortfall: 4 });
  expect(tasks()).toEqual([]);
  await expect(plan.submit({ ...submission(p.gate), source: ref("a", 1) })).rejects.toThrow();
  const edited = await plan.edit({
    ...binding(p.gate, "move"),
    planRev: 1,
    expectedDraftRev: 1,
    ops: [{ op: "update", rowId: "row1", note: "check experiment" }],
  });
  expect(edited.draft.rows[0].note).toBe("check experiment");
  await expect(plan.submit(submission(p.gate))).rejects.toThrow();
  const restored = await plan.undo(binding(edited.gate, "undo"));
  expect(restored.draft.rows[0].note).toBe("");
  const accept = submission(restored.gate);
  Object.assign(restored.draft.rows[0].source, { page: 1 });
  await expect(plan.submit(accept)).resolves.toMatchObject({ created: 1 });
  await expect(plan.submit(accept)).rejects.toThrow();
  expect(tasks()).toEqual([{ paper_id: "a", title: "How can discharge be predicted?" }]);
}, 45000);

it("withdraws changed evidence and reports the remaining count rather than using a stale gate", async () => {
  await attach();
  await attach("b");
  const plan = start([ref(), ref("b")]);
  const list = await plan.inspect();
  const p = await plan.preview(review(list.cards.map((c) => c.id)));
  expect(p.count).toBe(2);
  await attach("a", "Another study.");
  await expect(plan.submit(submission(p.gate))).rejects.toThrow();
  const live = await plan.inspect();
  expect(live).toMatchObject({ count: 1, shortfall: 4 });
  expect(live.cards.map((c) => c.paperId)).toEqual(["b"]);
  expect(live.gaps).toHaveLength(1);
  expect(JSON.stringify(live.gaps)).not.toContain(quote);
  expect(tasks()).toEqual([]);
}, 45000);

it("rejects a self-consistent old segment number, swapped text, missing generation, non-files and repetitions", async () => {
  await attach();
  const f = paper().parsedMdPath!;
  const original = JSON.parse(readFileSync(f, "utf8"));
  const rewrite = (rows: string[]) => {
    writeFileSync(
      f,
      JSON.stringify({
        ...original,
        pageCount: rows.length,
        pages: rows.map((text, i) => ({ text, page: i + 1 })),
      }),
    );
    update("a", { pageCount: rows.length });
  };
  rewrite([...Array(10).fill("Other."), page, "End."]);
  expect((await start([ref("a", 11)]).inspect()).cards).toHaveLength(0);
  rewrite([page, "Introduction."]);
  expect((await start([ref("a", 1)]).inspect()).cards).toHaveLength(0);
  rewrite(["Introduction.", page]);
  update("a", { pdfPageIndexVersion: 0 });
  expect((await start().inspect()).cards).toHaveLength(0);
  update("a", { pdfPageIndexVersion: 2 });
  await attach("a", quote + " " + quote);
  rewrite(["Introduction.", quote]);
  expect((await start().inspect()).cards).toHaveLength(0);
  repo.db
    .update(papers)
    .set({ pdfPath: join(root, "pdfs") })
    .run();
  expect((await start().inspect()).cards).toHaveLength(0);
}, 45000);

it("cannot rebind a reviewed source after switching libraries, modifying the attachment or advancing its generation", async () => {
  await attach();
  const plan = start();
  const list = await plan.inspect();
  const p = await plan.preview(review([list.cards[0].id]));
  scope = "other";
  await expect(plan.submit(submission(p.gate))).rejects.toThrow();
  scope = noteScope(repo);
  update("a", { pdfVersion: 3 });
  await expect(plan.submit(submission(p.gate))).rejects.toThrow();
  const next = start();
  const cards = await next.inspect();
  const view = await next.preview(review([cards.cards[0].id]));
  writeFileSync(paper().pdfPath!, buildFixturePdf(["Different.", page]));
  await expect(next.submit(submission(view.gate))).rejects.toThrow();
  expect(tasks()).toEqual([]);
}, 45000);

it("checks again inside the writer lock even after the physical page passed", async () => {
  await attach();
  let race = false;
  const guard = () => {
    if (race && repo.client.inTransaction) {
      race = false;
      update("a", { pdfVersion: 2 });
    }
    return active();
  };
  const plan = openReadingPlan(guard, [ref()], "2026-01-30", now);
  const list = await plan.inspect();
  const view = await plan.preview(review([list.cards[0].id]));
  race = true;
  await expect(plan.submit(submission(view.gate))).rejects.toThrow();
  expect(race).toBe(false);
  expect(tasks()).toEqual([]);
}, 45000);

it("does not accept a matching literal in the wrong paper or in a contents page", async () => {
  await attach("a", "Table of Contents. " + page);
  expect((await start().inspect()).cards).toHaveLength(0);
  await attach("b");
  repo.db
    .update(papers)
    .set({ title: "An unrelated geological report" })
    .where(eq(papers.id, "b"))
    .run();
  expect((await start([ref("b")]).inspect()).cards).toHaveLength(0);
}, 45000);

it("rejects an expired gate, and rolls back both selected writes if a later insert fails", async () => {
  await attach();
  await attach("b");
  let at = Date.now();
  const plan = openReadingPlan(active, [ref(), ref("b")], "2026-01-30", () => at);
  const list = await plan.inspect();
  const accepted = review(list.cards.map((c) => c.id));
  const first = await plan.preview(accepted);
  at += 300000;
  await expect(plan.submit(submission(first.gate))).rejects.toThrow();
  const refreshed = await plan.inspect();
  await expect(plan.preview(accepted)).rejects.toThrow();
  const p = await plan.preview(review(refreshed.cards.map((c) => c.id)));
  repo.client.exec(
    "CREATE TEMP TRIGGER reject_second BEFORE INSERT ON research_tasks WHEN (SELECT count(*) FROM research_tasks)>0 BEGIN SELECT RAISE(ABORT,'second'); END",
  );
  await expect(
    plan.submit({ ...submission(p.gate), selectedIds: ["row1", "row2"] }),
  ).rejects.toThrow("second");
  expect(tasks()).toEqual([]);
}, 45000);

it("reads a title above a footer emitted first, never a mention under a different heading", async () => {
  await attach();
  const planFor = async (heading: string) => {
    await storeAndParsePaperPdf(
      repo,
      "a",
      buildFixturePdf(["", page], undefined, {
        1:
          "BT /F1 9 Tf 50 25 Td (Journal footer) Tj ET\nBT /F1 14 Tf 50 732 Td " +
          heading +
          " ET\n",
      }),
      observedOptions(paper()),
    );
    return start().inspect();
  };
  expect(
    (await planFor("(An unrelated document) Tj 0 -20 Td (Valve discharge study a) Tj")).cards,
  ).toEqual([]);
  const match = await planFor("(Valve discharge study a) Tj");
  expect(match.cards).toHaveLength(1);
  expect(match.count).toBe(0);
}, 30000);

it("counts only surviving preview rows and never silently promotes an unseen sixth source", async () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  for (const id of ids) await attach(id);
  const plan = start(ids.map((id) => ref(id)));
  const list = await plan.inspect();
  const preview = await plan.preview(review(list.cards.map((c) => c.id)));
  const shown = preview.draft.rows.map((r) => r.source.paperId);
  expect(shown).toHaveLength(5);
  await attach(shown[0], "Replacement.");
  const remaining = await plan.inspect();
  expect(remaining.cards).toHaveLength(5);
  expect(remaining).toMatchObject({ count: 4, shortfall: 1, includedPaperIds: shown.slice(1) });
  await expect(plan.submit(submission(preview.gate))).rejects.toThrow();
  expect(tasks()).toEqual([]);
}, 45000);

it("rejects conflicting title-page bylines, labels, publication IDs and alternate source URLs", async () => {
  await attach();
  const title = paper().title;
  const apply = async (line: string) => {
    await storeAndParsePaperPdf(
      repo,
      "a",
      buildFixturePdf([title, page], undefined, {
        1: "BT /F1 11 Tf 50 681 Td (" + line + ") Tj ET",
      }),
      observedOptions(paper()),
    );
    return (await start().inspect()).cards.length;
  };
  repo.db
    .update(papers)
    .set({ authors: ["Alex Green"], doi: "10.1234/alpha", arxivId: "2301.01234" })
    .run();
  expect(await apply("Alex Green")).toBe(1);
  expect.soft(await apply("Blake Green")).toBe(0);
  expect.soft(await apply("arXiv:2401.08910")).toBe(0);
  expect.soft(await apply("doi:10.1234/beta")).toBe(0);
  repo.db.update(papers).set({ oaPdfUrl: "https://arxiv.org/pdf/2401.08910" }).run();
  expect(await apply("Alex Green")).toBe(0);
}, 45000);
it("loses every identity drift after preview even without changing attachment bytes", async () => {
  await attach();
  for (const fields of [
    { authors: ["Other Scientist"] },
    { doi: "10.1234/example" },
    { arxivId: "2501.01234" },
    { uniqueKey: "title:changed" },
    { externalUrl: "https://example.test/revised" },
    { oaPdfUrl: "https://example.test/other.pdf" },
  ]) {
    const plan = start(),
      list = await plan.inspect();
    const p = await plan.preview(review([list.cards[0].id]));
    repo.db.update(papers).set(fields).run();
    await expect(plan.submit(submission(p.gate))).rejects.toThrow("SOURCE_CHANGED");
    expect((await plan.inspect()).count).toBe(0);
  }
  expect(tasks()).toEqual([]);
}, 45000);

it("serializes concurrent aliases and reuses an open task outside the current preview after reopening", async () => {
  await attach();
  await attach("b");
  await attach("c");
  for (const id of ["a", "b"])
    repo.db
      .update(papers)
      .set({ arxivId: id === "a" ? "2301.01234" : "2301.01234v2" })
      .where(eq(papers.id, id))
      .run();
  const other = openRepository(join(root, "app.db"), { bare: true });
  const planFor = async (id: string, db = repo) => {
    const session = openReadingPlan(
      () => ({ repo: db, libraryScope: noteScope(db) }),
      [ref(id)],
      "2026-01-30",
      now,
    );
    const v = await session.inspect();
    const preview = await session.preview(review([v.cards[0].id]));
    return () => session.submit(submission(preview.gate));
  };
  try {
    const a = await planFor("a"),
      b = await planFor("b", other);
    const results = await Promise.allSettled([a(), b()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(tasks()).toHaveLength(1);
  } finally {
    other.close();
  }
  repo.close();
  repo = openRepository(join(root, "app.db"), { bare: true });
  const existing = tasks()[0] as { paper_id: string };
  const reuse = await planFor(existing.paper_id === "a" ? "b" : "a");
  expect(await reuse()).toEqual({ created: 0, reused: 1 });
  const separate = await planFor("c");
  expect(await separate()).toEqual({ created: 1, reused: 0 });
  expect(tasks()).toHaveLength(2);
}, 45000);

it("withdraws a plan when an alias acquires a conflicting DOI, without merging by title", async () => {
  await attach();
  await attach("b");
  repo.db.update(papers).set({ arxivId: "2301.01234", doi: "10.1234/a" }).run();
  const session = start(),
    card = (await session.inspect()).cards[0];
  const view = await session.preview(review([card.id]));
  repo.db.update(papers).set({ doi: "10.1234/b" }).where(eq(papers.id, "b")).run();
  await expect(session.submit(submission(view.gate))).rejects.toThrow();
  const list = await start().inspect();
  expect(list.gaps[0].reason).toBe("identity_conflict");
  expect(tasks()).toEqual([]);
}, 45000);

it("follows older DOI to preprint bridges while leaving a title-only twin separate", async () => {
  await attach();
  repo.db.update(papers).set({ doi: "10.1234/river" }).run();
  const a = paper();
  for (const [id, doi, arxivId] of [
    ["bridge", "10.1234/river", "2401.01234"],
    ["old", null, "2401.01234"],
    ["twin", null, null],
  ]) {
    repo.db
      .insert(papers)
      .values({
        id: id!,
        doi,
        arxivId,
        title: a.title,
        uniqueKey: "title:" + id,
        externalUrl: "https://example.test/" + id,
        createdAt: "2000-01-01T00:00:00.000Z",
      })
      .run();
  }
  for (let i = 0; i < 29; i++)
    repo.db
      .insert(papers)
      .values({
        id: "spacer" + i,
        title: "Unrelated",
        uniqueKey: "title:other" + i,
        externalUrl: "https://example.test/spacer" + i,
        createdAt: "2005-01-01T00:00:00.000Z",
      })
      .run();
  createTask(repo, { paperId: "old", kind: "reading", title: "Old reading" });
  const session = start(),
    list = await session.inspect();
  const gate = (await session.preview(review([list.cards[0].id]))).gate;
  expect(await session.submit(submission(gate))).toEqual({ created: 0, reused: 1 });
  await storeAndParsePaperPdf(repo, "twin", buildFixturePdf([a.title, page]));
  repo.db
    .update(papers)
    .set({ createdAt: new Date().toISOString() })
    .where(eq(papers.id, "twin"))
    .run();
  const twin = start([ref("twin")]);
  const preview = await twin.preview(review([(await twin.inspect()).cards[0].id]));
  expect(await twin.submit(submission(preview.gate))).toEqual({ created: 1, reused: 0 });
  expect(tasks()).toHaveLength(2);
}, 45000);

it("fences edits, replacement previews and undo by generation and one-use request", async () => {
  await attach();
  await attach("b");
  let at = Date.now();
  const session = openReadingPlan(active, [ref(), ref("b")], "2026-01-30", () => at);
  const [a, b] = (await session.inspect()).cards;
  const preview = await session.preview(review([a.id]));
  const change = {
    ...binding(preview.gate, "edit1"),
    planRev: 1,
    expectedDraftRev: 1,
    ops: [{ op: "update", rowId: "row1", note: "from A" }],
  };
  const edited = await session.edit(change);
  await expect(session.edit(change)).rejects.toThrow();
  const revert = binding(edited.gate, "undo1");
  await expect(session.preview(review([b.id]), binding(preview.gate, "stale"))).rejects.toThrow();
  const fresh = await session.preview(review([b.id]), binding(edited.gate, "replace"));
  expect(fresh.draft.planRev).toBeGreaterThan(1);
  expect(fresh.draft.rows[0].source.paperId).toBe("b");
  expect(fresh.draft.rows[0].note).toBe("");
  expect(fresh.draft.rows[0].rowId).not.toBe(preview.draft.rows[0].rowId);
  await expect(session.submit(submission(edited.gate))).rejects.toThrow();
  await expect(session.submit(submission(fresh.gate))).rejects.toThrow();
  await expect(
    session.edit({ ...change, ...binding(fresh.gate, "wrongRow"), planRev: fresh.draft.planRev }),
  ).rejects.toThrow();
  await expect(session.edit(change)).rejects.toThrow();
  const next = {
    ...change,
    ...binding(fresh.gate, "edit2"),
    planRev: fresh.draft.planRev,
    ops: [{ op: "update", rowId: fresh.draft.rows[0].rowId, note: "from B" }],
  };
  await expect(session.edit({ ...next, requestId: "edit1" })).rejects.toThrow();
  const second = await session.edit(next);
  expect(second.draft.rows[0].note).toBe("from B");
  await expect(session.undo(revert)).rejects.toThrow();
  await expect(session.undo()).rejects.toThrow();
  await expect(session.undo(binding(second.gate, "edit1"))).rejects.toThrow();
  at += 300000;
  await expect(session.undo(binding(second.gate, "undo2"))).rejects.toThrow();
  await expect(
    session.edit({ ...next, ...binding(second.gate, "late"), expectedDraftRev: 2 }),
  ).rejects.toThrow();
  expect(tasks()).toEqual([]);
}, 45000);

it("expires a surviving card on its original deadline after the approval was withdrawn", async () => {
  await attach();
  await attach("b");
  let at = Date.now();
  const initial = at;
  const plan = openReadingPlan(active, [ref(), ref("b")], "2026-01-30", () => at);
  const [a, b] = (await plan.inspect()).cards;
  const original = await plan.preview(review([a.id, b.id]));
  writeFileSync(paper(a.paperId).pdfPath!, buildFixturePdf(["Another title"]));
  at += 299999;
  const remaining = await plan.inspect();
  expect(remaining.count).toBe(1);
  expect(remaining.cards[0].id).toBe(b.id);
  await expect(plan.submit(submission(original.gate))).rejects.toThrow("PREVIEW_REQUIRED");
  const crossing = plan.preview(review([b.id]));
  at++;
  await expect(crossing).rejects.toThrow("PREVIEW_REQUIRED");
  await expect(plan.preview(review([b.id]))).rejects.toThrow("PREVIEW_REQUIRED");
  at += 600000;
  const fresh = await plan.inspect();
  expect(fresh.count).toBe(0);
  expect(fresh.cards[0].id).not.toBe(b.id);
  await expect(plan.preview(review([b.id]))).rejects.toThrow("PREVIEW_REQUIRED");
  const replacement = await plan.preview(review([fresh.cards[0].id]));
  expect(replacement.review).toEqual(review([fresh.cards[0].id]));
  expect(Date.parse(replacement.gate.expiresAt)).toBe(initial + 1200000);
  await expect(plan.submit(submission(original.gate))).rejects.toThrow("CONFLICT");
  const rowId = replacement.draft.rows[0].rowId;
  const edited = await plan.edit({
    ...binding(replacement.gate, "freshEdit"),
    planRev: replacement.gate.planRev,
    expectedDraftRev: replacement.gate.draftRev,
    ops: [{ op: "update", rowId, note: "keep this one" }],
  });
  await expect(plan.undo(binding(original.gate, "oldUndo"))).rejects.toThrow("CONFLICT");
  const reverted = await plan.undo(binding(edited.gate, "freshUndo"));
  expect(reverted.draft.rows[0].note).toBe("");
  expect(reverted.gate.expiresAt).toBe(replacement.gate.expiresAt);
  expect(tasks()).toEqual([]);
  expect(await plan.submit({ ...submission(reverted.gate), selectedIds: [rowId] })).toEqual({
    created: 1,
    reused: 0,
  });
  expect(tasks()).toMatchObject([{ paper_id: b.paperId }]);
}, 45000);

it("expires unapproved cards and keeps a later authorized draft independent of card rotation", async () => {
  await attach();
  let at = Date.now();
  const plan = openReadingPlan(active, [ref()], "2026-01-30", () => at);
  const initial = (await plan.inspect()).cards[0];
  at += 300000;
  await expect(plan.preview(review([initial.id]))).rejects.toThrow("PREVIEW_REQUIRED");
  const [card] = (await plan.inspect()).cards;
  expect(card.id).not.toBe(initial.id);
  at += 299999;
  const view = await plan.preview(review([card.id]));
  at++;
  await expect(plan.preview(review([card.id]), binding(view.gate, "late"))).rejects.toThrow(
    "PREVIEW_REQUIRED",
  );
  const next = await plan.inspect();
  expect(next.cards[0].id).not.toBe(card.id);
  await expect(plan.preview(review([card.id]), binding(view.gate, "late"))).rejects.toThrow(
    "PREVIEW_REQUIRED",
  );
  expect(tasks()).toEqual([]);
  const edited = await plan.edit({
    ...binding(view.gate, "newEdit"),
    planRev: 1,
    expectedDraftRev: 1,
    ops: [{ op: "update", rowId: view.draft.rows[0].rowId, note: "check" }],
  });
  const reverted = await plan.undo(binding(edited.gate, "undo"));
  expect(reverted.gate.expiresAt).toBe(view.gate.expiresAt);
  expect(await plan.submit(submission(reverted.gate))).toEqual({ created: 1, reused: 0 });
}, 45000);

it("rolls back a selected task when the approval expires during the write", async () => {
  await attach();
  let at = Date.now();
  const guard = () => {
    if (repo.client.inTransaction && tasks().length) at += 1;
    return active();
  };
  const plan = openReadingPlan(guard, [ref()], "2026-01-30", () => at);
  const inspection = await plan.inspect();
  expect(Date.parse(inspection.cardExpiresAt)).toBe(at + 300000);
  const view = await plan.preview(review([inspection.cards[0].id]));
  at += 299999;
  await expect(plan.submit(submission(view.gate))).rejects.toThrow("CONFLICT");
  expect(at).toBe(Date.parse(view.gate.expiresAt));
  expect(tasks()).toEqual([]);
}, 45000);

it("reconstructs the reviewed generation from private JSON without admitting a changed task", async () => {
  await attach();
  const view = start();
  const inspected = await view.inspect();
  const first = await view.preview(review([inspected.cards[0].id]));
  const frozen = JSON.parse(JSON.stringify(view.checkpoint()));
  const recovered = openReadingPlan(active, [], frozen.today, now, frozen);
  expect((await recovered.inspect(false)).cards).toEqual(inspected.cards);
  expect(recovered.checkpoint().gate).toEqual(first.gate);
  const prepared = await recovered.prepare(submission(first.gate));
  expect(() => prepared.write()).toThrow("CONFLICT");
  createTask(repo, { kind: "reading", paperId: "a", title: "Manual" });
  expect(() => repo.client.transaction(prepared.write).immediate()).toThrow("CONFLICT");
  expect(tasks()).toHaveLength(1);
});

it("keeps the actual failure reason through a private checkpoint and repeat inspection", async () => {
  await attach();
  const plan = start([ref("a", 1)]);
  const first = await plan.inspect();
  expect(first.gaps).toEqual([{ paperId: "a", reason: "cache_mismatch" }]);
  const saved = JSON.parse(JSON.stringify(plan.checkpoint()));
  const restored = openReadingPlan(active, [], "2026-01-30", now, saved);
  expect((await restored.inspect(false)).gaps).toEqual(first.gaps);
});
