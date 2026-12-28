import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { openRepository } from "@/server/db";
import { papers } from "@/server/db/schema";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { observedOptions } from "../fixtures/observed-pdf";
import { createTask } from "@/server/research/tasks";
import { planList, planView, type PlanView } from "@/shared/plan-http-v2";
import { researchFailure } from "@/shared/research-work-v2";

const at = Date.UTC(2031, 0, 5);
const base = "/api/reading-plans";
const children = new Set<ChildProcess>();
async function serve(root: string) {
  const child = fork(join(process.cwd(), "tests/replay/plan-server.ts"), [], {
    execArgv: [
      "--disable-warning=ExperimentalWarning",
      "--import",
      join(process.cwd(), "scripts/register-source.mjs"),
    ],
    env: { ...process.env, FOLIO_DATA_DIR: root, PLAN_AT: String(at) },
  });
  children.add(child);
  const [info] = await Promise.race([
    once(child, "message"),
    once(child, "exit").then(() => {
      throw Error("child startup");
    }),
  ]);
  const control = async (op: string, value = 0) => {
    child.send({ op, value });
    await once(child, "message");
  };
  const stop = async (hard = false) => {
    if (hard) child.kill("SIGKILL");
    else child.send({ op: "stop" });
    await once(child, "exit");
    children.delete(child);
  };
  let scope = "";
  async function http(
    path: string,
    body?: unknown,
    code = 200,
    headers: Record<string, string> = {},
  ) {
    const response = await fetch(info.url + path, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "X-Library-Session": info.session,
        "Content-Type": "application/json",
        ...(scope && { "X-Plan-Scope": scope }),
        ...headers,
      },
    });
    const data = await response.json();
    assert.equal(
      response.status,
      code,
      JSON.stringify([
        path,
        code,
        response.status,
        data?.error,
        response.headers.get("X-OpenFOLIO-Reason"),
      ]),
    );
    if (code === 200 && path === base && !body) scope = response.headers.get("X-Plan-Scope")!;
    if (code !== 200) {
      researchFailure.parse(data);
      console.log("denied", code, data.error.code, response.headers.get("X-OpenFOLIO-Reason"));
    }
    return data;
  }
  planList.parse(await http(base));
  const open = async () =>
    planView.parse(
      await http(base, {
        v: 2,
        template: "reading_plan",
        requestId: randomUUID(),
        spec: { limit: 30, order: "saved_desc", groupBy: "question", recommendCount: 5 },
      }),
    );
  const read = async (id: string) => planView.parse(await http(base + "/" + id));
  const run = async (v: PlanView, a: object) =>
    planView.parse(await http(base + "/" + v.snapshot.id, a));
  const reject = async (v: PlanView, a: object, code = 409) =>
    http(base + "/" + v.snapshot.id, a, code);
  return { control, stop, http, scope, open, read, run, reject, session: info.session as string };
}
function change(v: PlanView, kind: string, fields: object = {}) {
  return { v: 2, expectedSeq: v.snapshot.latestSeq, kind, requestId: randomUUID(), ...fields };
}
function binding(v: PlanView) {
  const { gateId, previewDigest, planRev, draftRev, revision } = v.snapshot.openGates[0];
  return { gateId, previewDigest, planRev, draftRev, revision };
}
function preview(v: PlanView, ids: string[][]) {
  return change(v, "preview", {
    groups: ids.map((g) => ({
      relation: g.length === 1 ? "independent" : "confirmed",
      question: "Can we forecast flow?",
      members: g.map((p) => ({
        id: v.cards.find((c) => c.paperId === p)!.id,
        role: "author_goal",
        direction: "question",
      })),
    })),
    ...(v.snapshot.openGates.length && { supersede: binding(v) }),
  });
}
function select(v: PlanView, ...selectedIds: string[]) {
  return change(v, "select", { binding: binding(v), selectedIds });
}
function submit(v: PlanView) {
  const permit = v.permit!;
  return {
    v: 2,
    kind: "submit",
    expectedSeq: v.snapshot.latestSeq,
    permitId: permit.permitId,
    decision: {
      ...binding(v),
      choice: "apply_selected",
      selectedIds: permit.selectedIds,
      requestId: permit.submitRequestId,
    },
  };
}
function edit(v: PlanView, note: string) {
  const g = binding(v);
  return {
    v: 2,
    kind: "edit",
    expectedSeq: v.snapshot.latestSeq,
    binding: g,
    command: {
      requestId: randomUUID(),
      planRev: g.planRev,
      expectedDraftRev: g.draftRev,
      ops: [{ op: "update", rowId: "row1", note }],
    },
  };
}
function report(tag: string, v: PlanView) {
  console.log(
    tag,
    JSON.stringify({
      seq: v.snapshot.latestSeq,
      state: v.previewState,
      count: v.count,
      cards: v.cards.length,
      eligible: v.eligibility.filter((e) => e.selectable).map((e) => e.rowId),
      result: v.commitResult?.rows.map((r) => [r.paperId, r.action, r.outcome]),
    }),
  );
}
async function main() {
  assert.equal(process.env.FOLIO_DISABLE_LLM, "1");
  assert.equal(process.env.FOLIO_DISABLE_SCHEDULERS, "1");
  assert(process.env.TMPDIR && process.env.HOME && process.env.FOLIO_DATA_DIR);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plan-http-")));
  process.env.FOLIO_DATA_DIR = root;
  writeFileSync(join(root, "fixture"), "synthetic");
  const dbFile = join(root, "test.sqlite");
  const repo = openRepository(dbFile, { bare: true });
  const db = repo.client;
  const n = (table = "research_tasks") =>
    Number(
      db
        .prepare("SELECT count(*) FROM " + table)
        .pluck()
        .get(),
    );
  try {
    const ids = ["a", "b", "c", "d", "e", "f", "doi", "wrong_doi", "bad"];
    for (const [i, id] of ids.entries()) {
      const title = "Measurement of valve flow series " + id;
      repo.db
        .insert(papers)
        .values({
          id,
          uniqueKey: "title:" + id,
          title,
          externalUrl: "https://example.org/" + id,
          createdAt: new Date(at - 5000 - i).toISOString(),
          ...(id === "doi" && { doi: "10.5555/numbered" }),
          ...(id === "wrong_doi" && { doi: "10.5555/expected-work", authors: ["Alice Chen"] }),
        })
        .run();
      if (id === "wrong_doi") {
        await storeAndParsePaperPdf(
          repo,
          id,
          buildFixturePdf(
            [title, "Run started. We forecast valve flow for series " + id + ". Run finished."],
            undefined,
            {
              1: [
                "Alice Chen [1]",
                "[1] Northbridge University, Boston, USA",
                "Cite this article: https://doi.org/10.5555/other-work",
                "Abstract",
              ]
                .map((s, idx) => `BT /F1 11 Tf 50 ${697 - 22 * idx} Td (${s}) Tj ET`)
                .join("\n"),
            },
          ),
          observedOptions(repo.getPaper(id)!),
        );
      } else if (id !== "bad") {
        await storeAndParsePaperPdf(
          repo,
          id,
          buildFixturePdf([
            title,
            "Run started. We forecast valve flow for series " + id + ". Run finished.",
          ]),
          observedOptions(repo.getPaper(id)!),
        );
      }
    }
    createTask(repo, {
      kind: "reading",
      paperId: "b",
      title: "Manual",
      note: "Manual note",
      dueDate: "2031-01-15",
    });
    let s = await serve(root);
    await s.http(base, undefined, 403, { "X-Library-Session": "" });
    await s.http(base, undefined, 403, { Origin: "https://example.org" });
    await s.http(base, undefined, 412, { "X-Plan-Scope": randomUUID() });
    let v = await s.open();
    report("first", v);
    console.log("gaps", JSON.stringify(v.gaps));
    assert.equal(v.cards.length, 7);
    assert(v.cards.some((c) => c.paperId === "doi"));
    assert(v.gaps.some((g) => g.paperId === "wrong_doi" && g.reason === "identity_conflict"));
    assert(v.gaps.some((g) => g.paperId === "bad" && g.reason === "no_original"));
    const a = preview(v, [["a"], ["b"], ["c"], ["d"], ["e"], ["f"]]);
    await s.reject(v, {
      ...a,
      groups: [
        {
          question: "Fake",
          relation: "independent",
          members: [{ id: randomUUID(), role: "author_goal", direction: "question" }],
        },
      ],
    });
    v = await s.run(v, a);
    report("preview", v);
    assert.equal(v.count, 5);
    const prev = v;
    v = await s.run(v, select(v, "row1", "row2"));
    const commit = submit(v);
    await s.reject(v, { ...commit, decision: { ...commit.decision, selectedIds: ["row3"] } });
    await s.reject(prev, edit(prev, "late window"));
    db.exec("BEGIN IMMEDIATE");
    try {
      await s.reject(v, commit, 503);
    } finally {
      db.exec("ROLLBACK");
    }
    assert.equal(n(), 1);
    v = await s.run(v, select(v, "row3"));
    await s.reject(v, { ...commit, expectedSeq: v.snapshot.latestSeq });
    const held = submit(v);
    v = await s.run(v, edit(v, "My new note"));
    await s.reject(v, { ...held, expectedSeq: v.snapshot.latestSeq });
    assert.equal(v.permit, null);
    assert(v.canUndoDraft);
    v = await s.run(v, change(v, "undo_draft", { binding: binding(v) }));
    assert(!v.canUndoDraft);
    assert.equal(n(), 1);
    report("draft-undo", v);
    // No automatic promotion. Losing an approved off-screen member also
    // removes the gate when every currently displayed row still has a file.
    const bump = (id: string) =>
      db
        .prepare(
          "UPDATE papers SET metadata_json=json_set(metadata_json,'$.pdfVersion',json_extract(metadata_json,'$.pdfVersion')+1) WHERE id=?",
        )
        .run(id);
    bump("f");
    const retired = await s.read(v.snapshot.id);
    report("non-row-revoked", retired);
    assert.equal(retired.count, 5);
    assert.equal(retired.previewState, "source_changed");
    assert.equal(retired.snapshot.openGates.length, 0);
    await s.reject(v, select(v, "row2"));
    const inspected = await s.run(retired, change(retired, "refresh"));
    assert.equal(inspected.snapshot.openGates.length, 0);
    const abandoned = await s.run(inspected, change(inspected, "discard"));
    assert.equal(abandoned.snapshot.state, "cancelled");
    await s.reject(abandoned, change(abandoned, "refresh"));
    assert.equal(n(), 1);

    let pair = await s.open();
    pair = await s.run(pair, preview(pair, [["a", "b"], ["c"]]));
    const pairPick = await s.run(pair, select(pair, "row3"));
    bump("a");
    await s.reject(pairPick, submit(pairPick));
    pair = await s.read(pair.snapshot.id);
    assert.deepEqual(pair.includedPaperIds, ["c"]);
    assert.equal(pair.eligibility.find((r) => r.paperId === "b")?.reason, "group_changed");
    assert.equal(pair.eligibility.find((r) => r.paperId === "b")?.originalValid, true);
    assert(!pair.snapshot.openGates.length);
    report("pair", pair);
    pair = await s.run(pair, change(pair, "refresh"));
    assert(pair.eligibility.every((e) => !e.selectable));
    const renewed = await s.run(pair, preview(pair, [["b"], ["c"]]));
    assert.equal(renewed.count, 2);
    const picked = await s.run(renewed, select(renewed, "row2"));
    const replacement = await s.run(picked, preview(picked, [["b"], ["e"]]));
    assert.equal(replacement.permit, null);
    assert.equal(replacement.snapshot.planRev, 3);
    await s.reject(replacement, { ...submit(picked), expectedSeq: replacement.snapshot.latestSeq });
    report("replacement", replacement);
    assert.equal(n(), 1);

    // Card and gate clocks are independent. Crossing expiry inside the SQL
    // transaction rolls back both task rows and delivery metadata.
    let clock = await s.open();
    const firstCard = clock.cards[0];
    await s.control("clock", at + 299999);
    clock = await s.run(clock, preview(clock, [["a"]]));
    await s.control("clock", at + 300000);
    clock = await s.read(clock.snapshot.id);
    assert(!clock.cardsValid);
    assert.equal(clock.previewState, "open");
    const stale = preview(clock, [["a"]]);
    await s.reject(clock, stale);
    clock = await s.run(clock, change(clock, "refresh"));
    assert.notEqual(clock.cards[0].id, firstCard.id);
    assert.equal(Date.parse(clock.snapshot.openGates[0].expiresAt), at + 599999);
    await s.reject(clock, {
      ...stale,
      expectedSeq: clock.snapshot.latestSeq,
      requestId: randomUUID(),
    });
    clock = await s.run(clock, select(clock, "row1"));
    await s.control("expire", at + 599999);
    await s.reject(clock, submit(clock));
    await s.control("clear");
    assert.equal(n(), 1);
    assert.equal(n("reading_plan_receipts_v2"), 0);
    clock = await s.read(clock.snapshot.id);
    assert.equal(clock.previewState, "expired");
    assert.equal(clock.permit, null);
    report("expiry-at-insert", clock);
    await s.control("clock", at + 600001);

    let live = await s.open();
    live = await s.run(live, preview(live, [["a"], ["b"], ["c"], ["d"], ["e"]]));
    const sel = await s.run(live, select(live, "row1", "row2", "row3", "row4"));
    const send = submit(sel);
    await s.control("reject");
    await s.reject(sel, send);
    await s.control("clear");
    assert.equal(n(), 1);
    assert.equal(n("reading_plan_receipts_v2"), 0);
    await s.control("lose");
    await assert.rejects(s.run(sel, send), /fetch failed/);
    assert.equal(n(), 4);
    assert.equal(n("reading_plan_rows_v2"), 4);
    const old = s;
    await s.stop(true);
    s = await serve(root);
    await s.control("clock", at + 700000);
    assert.equal(old.scope, s.scope);
    await s.http(base + "/" + sel.snapshot.id, undefined, 403, {
      "X-Library-Session": old.session,
    });
    const recovered = planView.parse(await s.http(base + "?requestId=" + send.decision.requestId));
    assert.equal(recovered.commitResult!.created, 3);
    assert.equal(recovered.commitResult!.reused, 1);
    assert.deepEqual(recovered.commitResult!.committedRowIds, ["row1", "row2", "row3", "row4"]);
    assert.deepEqual((await s.run(sel, send)).commitResult, recovered.commitResult);
    await s.reject(sel, { ...send, decision: { ...send.decision, selectedIds: ["row1"] } });
    report("lost-restart-retry", recovered);
    assert.equal(n(), 4);
    db.exec(
      "UPDATE research_tasks SET note='human' WHERE paper_id='c';UPDATE research_tasks SET status='done',revision=revision+1 WHERE paper_id='d'",
    );
    const undo = change(recovered, "undo_commit", { receiptId: recovered.commitResult!.receiptId });
    const done = await s.run(recovered, undo);
    assert.deepEqual(
      done.commitResult!.rows.map((r) => r.outcome),
      ["removed", "reused", "changed", "done"],
    );
    assert.deepEqual((await s.run(recovered, undo)).commitResult, done.commitResult);
    await s.reject(done, {
      ...undo,
      requestId: randomUUID(),
      expectedSeq: done.snapshot.latestSeq,
    });
    assert.equal(n(), 3);
    assert.equal(
      db.prepare("SELECT note FROM research_tasks WHERE paper_id='b'").pluck().get(),
      "Manual note",
    );
    assert.equal(
      db.prepare("SELECT note FROM research_tasks WHERE paper_id='c'").pluck().get(),
      "human",
    );
    assert.equal(
      db.prepare("SELECT status FROM research_tasks WHERE paper_id='d'").pluck().get(),
      "done",
    );
    assert.equal(
      db.prepare("SELECT count(*) FROM research_tasks WHERE paper_id='e'").pluck().get(),
      0,
    );
    report("undo", done);
    const other = await serve(root);
    await other.control("clock", at + 700000);
    assert.deepEqual((await other.read(done.snapshot.id)).commitResult, done.commitResult);
    let race = await s.open();
    race = await s.run(race, preview(race, [["e"]]));
    race = await s.run(race, select(race, "row1"));
    const exact = submit(race);
    const both = await Promise.all([s.run(race, exact), other.run(race, exact)]);
    assert.deepEqual(both[0].commitResult, both[1].commitResult);
    assert.equal(n(), 4);
    assert.equal(n("reading_plan_receipts_v2"), 2);
    report("cross-process-same-request", both[1]);
    let first = await s.open();
    let second = await other.open();
    first = await s.run(first, preview(first, [["f"]]));
    second = await other.run(second, preview(second, [["f"]]));
    first = await s.run(first, select(first, "row1"));
    second = await other.run(second, select(second, "row1"));
    const attempts = await Promise.allSettled([
      s.run(first, submit(first)),
      other.run(second, submit(second)),
    ]);
    assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
    const failed = attempts.find((r) => r.status === "rejected");
    assert(failed?.status === "rejected" && String(failed.reason).includes("409"));
    assert.equal(n(), 5);
    assert.equal(n("reading_plan_receipts_v2"), 3);
    assert.equal(n("reading_plan_rows_v2"), 6);
    const list = await s.http("/api/tasks");
    assert(Array.isArray(list.tasks) && list.tasks.length === 5);
    console.log(
      "concurrent-plans",
      JSON.stringify({
        tasks: n(),
        receipts: n("reading_plan_receipts_v2"),
        rows: n("reading_plan_rows_v2"),
      }),
    );
    await other.stop();
    await s.stop();
    console.log("HTTP_SQLITE_OK");
  } finally {
    for (const child of children) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
    repo.close();
    rmSync(root, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
