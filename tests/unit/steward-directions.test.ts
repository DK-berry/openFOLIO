import { randomUUID } from "node:crypto";
import * as runs from "@/server/ai/orchestrator";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as database from "@/server/db";
import { librarySession } from "@/server/library-session";
import { directionInput, paperInput, radarInput } from "@/shared";
import * as chat from "@/app/api/steward/chat/route";
import * as artifacts from "@/server/synthesis/artifacts";

const req = (data?: unknown, query = "", origin = "http://localhost") =>
  new Request("http://localhost/api/steward/chat" + query, {
    method: data ? "POST" : "GET",
    headers: {
      "content-type": "application/json",
      accept: "application/x-ndjson",
      origin,
      "X-Library-Session": librarySession,
    },
    body: JSON.stringify(data),
  });
let root: string, repo: database.Repository;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "direction-review-"));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  repo = database.openRepository(join(root, "test.db"));
  vi.spyOn(database, "repository").mockImplementation(() => repo);
});
afterEach(() => {
  if (repo.isOpen()) repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
function fixtures(count = 12) {
  const target = repo.addDirection(
    directionInput.parse({
      slug: "spectra",
      name: "光谱",
      keywords: ["spectrometry"],
    }),
  );
  const manual = repo.addDirection(directionInput.parse({ slug: "manual", name: "复核" }));
  const papers = Array.from({ length: count }, (_, i) =>
    repo.addPaper(
      paperInput.parse({
        title: "Spectrometry sample " + i,
        authors: [],
        uniqueKey: "title:sample-" + i,
        externalUrl: "https://example.org/" + i,
        abstract: "private abstract marker",
        metadata: { custom: "private metadata marker" },
      }),
    ),
  );
  return { papers, target, manual };
}
it("checks browser ownership before reading steward data or request bodies", async () => {
  const routes = [
    ["GET", [chat.GET, runs.status, runs.events, artifacts.list, artifacts.get, artifacts.download]],
    ["POST", [chat.POST, runs.confirm, runs.undo, runs.cancel, artifacts.saveNote]],
    ["DELETE", [chat.DELETE, artifacts.remove]],
    ["PATCH", [artifacts.patch]],
  ] as const;
  for (const [method, handlers] of routes) {
    for (const handler of handlers) {
      const cases: HeadersInit[] = [
        { "sec-fetch-site": "same-origin" },
        { origin: "http://localhost" },
        { "X-Library-Session": randomUUID() },
      ];
      for (const headers of cases) {
        const request = new Request("http://localhost/api/steward/chat?version=7", {
          method,
          headers,
          body: method === "GET" ? undefined : "synthetic",
        });
        const response = await handler(request, ctx("sample"));
        expect(response.status).toBe(403);
        expect(await response.text()).toContain("刷新");
        expect(request.bodyUsed).toBe(false);
      }
    }
  }
  expect(database.repository).not.toHaveBeenCalled();
});

it("never applies directions through the legacy chat or a textual confirmation", async () => {
  fixtures();
  for (const message of ["重校相关性", "把《Spectrometry sample 0》的方向改为复核", "确认"]) {
    const res = await chat.POST(req({ message }));
    expect(res.ok).toBe(true);
    expect(repo.listPapers().filter((p) => p.directionIds.length)).toHaveLength(0);
  }
});

async function waitForGrant(runId: string, review = true) {
  return vi.waitFor(async () => {
    const { grant } = await (await runs.status(req(), ctx(runId))).json();
    expect(grant).toBeTruthy();
    expect(Boolean(grant.review)).toBe(review);
    return grant;
  });
}
function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}
async function start(message = "补齐文献研究方向", conversationId = "local") {
  const stream = await chat.POST(req({ version: 7, message, conversationId }));
  const id = stream.headers.get("x-folio-run-id")!;
  return { id, stream, grant: await waitForGrant(id, message !== "重校相关性") };
}
function binding(grant: {
  grantId: string;
  callId: string;
  review: { planId: string; conversationId: string };
}) {
  return {
    grantId: grant.grantId,
    callId: grant.callId,
    planId: grant.review.planId,
    conversationId: grant.review.conversationId,
  };
}
function selection(
  grant: Parameters<typeof binding>[0] & { review: { rows: { id: string }[] } },
  count: number,
) {
  return {
    ...binding(grant),
    decision: "approve",
    selectedIds: grant.review.rows.slice(0, count).map((r) => r.id),
  };
}
it("keeps the pending grant, history and papers intact when the library changes", async () => {
  const { papers, target } = fixtures(1);
  const { id, grant, stream } = await start();
  const stale = (data?: unknown) => {
    const request = req(data);
    request.headers.set("X-Library-Session", randomUUID());
    return request;
  };
  const history = async () => (await chat.GET(req(undefined, "?version=7"))).json();
  const before = await history();
  const approve = selection(grant, 1);
  expect((await runs.confirm(stale(approve), ctx(id))).status).toBe(403);
  expect((await runs.cancel(stale(), ctx(id))).status).toBe(403);
  expect((await chat.DELETE(stale())).status).toBe(403);
  expect(await history()).toEqual(before);
  expect(repo.getPaper(papers[0].id)?.directionIds).toEqual([]);
  expect(await waitForGrant(id)).toEqual(grant);

  expect((await runs.confirm(req(approve), ctx(id))).status).toBe(200);
  expect(await stream.text()).toContain("写入 1 篇");
  expect((await runs.confirm(req(approve), ctx(id))).status).toBe(409);
  expect((await runs.undo(stale(binding(grant)), ctx(id))).status).toBe(403);
  expect(repo.getPaper(papers[0].id)?.directionIds).toEqual([target.id]);
  expect((await runs.undo(req(binding(grant)), ctx(id))).status).toBe(200);
  expect(repo.getPaper(papers[0].id)?.directionIds).toEqual([]);
});

it("keeps the radar grant separate and only commits the selected, unchanged directions", async () => {
  const { target, manual } = fixtures();
  const { id, stream, grant: radar } = await start("重校相关性");
  expect(
    (await runs.confirm(req({ grantId: radar.grantId, decision: "approve" }), ctx(id))).ok,
  ).toBe(true);
  const grant = await waitForGrant(id);
  expect(grant.review.rows).toHaveLength(12);
  expect(repo.listPapers().every((p) => !p.directionIds.length)).toBe(true);
  const input = selection(grant, 8);
  const paper = (index: number) =>
    repo.listPapers().find((p) => p.title === grant.review.rows[index].title)!;
  repo.updatePaper(paper(2).id, { directionIds: [manual.id] });
  const confirm = () => runs.confirm(req(input), ctx(id));
  expect((await Promise.all([confirm(), confirm()])).map((r) => r.status).sort()).toEqual([
    200, 409,
  ]);
  const events = (await stream.text())
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  expect(
    events.at(-1).turn.directionReviews[0].rows.map((r: { status: string }) => r.status),
  ).toEqual([
    "applied",
    "applied",
    "skipped",
    ...Array(5).fill("applied"),
    ...Array(4).fill("unselected"),
  ]);
  for (let i = 0; i < 12; i++)
    expect(paper(i).directionIds).toEqual(i === 2 ? [manual.id] : i < 8 ? [target.id] : []);
  const receipt = JSON.stringify(repo.client.prepare("SELECT * FROM tool_effects").all());
  expect(receipt).not.toMatch(/private|Spectrometry|光谱|复核|example.org/);
  repo.updatePaper(paper(1).id, { directionIds: [manual.id] });
  // There is no direction revision. A write back to the receipt's value is
  // indistinguishable from an untouched direction, regardless of row time.
  repo.updatePaper(paper(3).id, { directionIds: [manual.id] });
  repo.updatePaper(paper(3).id, { directionIds: [target.id] });
  const edits = {
    readProgress: 63,
    readStatus: "reading" as const,
    importance: 3 as const,
    tags: ["marker"],
  };
  repo.updatePaper(paper(0).id, edits);
  repo.client
    .prepare("UPDATE papers SET pdf_path='example.pdf',pdf_status='ready' WHERE id=?")
    .run(paper(0).id);
  const saved = paper(0);
  repo.close();
  copyFileSync(join(root, "test.db"), join(root, "copy.db"));
  repo = database.openRepository(join(root, "copy.db"));
  const undo = () => runs.undo(req(binding(grant)), ctx(id));
  expect((await undo()).status).toBe(409);
  expect(paper(0).directionIds).toEqual([target.id]);
  repo.close();
  repo = database.openRepository(join(root, "test.db"));
  runs.recoverRuns(repo);
  const history = async () =>
    (await (await chat.GET(req(undefined, "?version=7"))).json()).turns[0].turn;
  expect((await history()).directionReviews[0]).toEqual(
    events.at(-1).turn.directionReviews[0],
  );
  expect((await history()).toolCalls).toEqual([]);
  for (const field of ["conversationId", "planId", "callId", "grantId"]) {
    expect(
      (await runs.undo(req({ ...binding(grant), [field]: randomUUID() }), ctx(id))).status,
    ).toBe(409);
  }
  const response = await (await undo()).json();
  expect(response.rows.filter((r: { status: string }) => r.status === "undone")).toHaveLength(
    6,
  );
  expect(response.rows[1]).toMatchObject({ status: "preserved", conflict: "field" });
  expect(response.rows[2]).toMatchObject({ status: "skipped", conflict: "field" });
  expect(response.rows[3].status).toBe("undone");
  for (let i = 0; i < 12; i++)
    expect(paper(i).directionIds).toEqual([1, 2].includes(i) ? [manual.id] : []);
  expect(paper(0)).toEqual({ ...saved, directionIds: [], updatedAt: expect.any(String) });
  expect((await history()).directionReviews).toEqual([response]);
  const replay = await runs.events(req(undefined, "?after=2"), ctx(id));
  expect(
    JSON.parse((await replay.text()).trim().split("\n").at(-1)!).turn.directionReviews,
  ).toEqual([response]);
  repo.updatePaper(paper(0).id, { directionIds: [target.id] });
  expect(await (await undo()).json()).toEqual(response);
  expect(paper(0).directionIds).toEqual([target.id]);
  await chat.DELETE(req());
  expect((await undo()).status).toBe(409);
});

it("restores a single previous field and rejects stale previews of the same paper", async () => {
  const { target, manual, papers } = fixtures(1);
  repo.updatePaper(papers[0].id, { directionIds: [manual.id] });
  const first = await start("把《Spectrometry sample 0》的方向改为光谱");
  const second = await start("把《Spectrometry sample 0》的方向改为光谱", "other");
  expect(first.grant.review.rows).toMatchObject([
    { from: ["复核"], to: ["光谱"], source: "explicit" },
  ]);
  const good = selection(first.grant, 1);
  for (const wrong of [
    { ...good, selectedIds: [] },
    { ...good, selectedIds: [...good.selectedIds, ...good.selectedIds] },
    { ...good, confirmed: true },
    { ...good, directionIds: [target.id] },
    { ...good, paperId: papers[0].id },
  ])
    expect((await runs.confirm(req(wrong), ctx(first.id))).status).toBe(400);
  for (const wrong of [
    { grantId: good.grantId, decision: "approve" },
    { ...good, selectedIds: selection(second.grant, 1).selectedIds },
    { ...good, callId: randomUUID() },
    { ...good, conversationId: "other" },
    { ...good, grantId: second.grant.grantId },
    { ...good, planId: second.grant.review.planId },
  ])
    expect((await runs.confirm(req(wrong), ctx(first.id))).status).toBe(409);
  expect((await runs.confirm(req(good), ctx(second.id))).status).toBe(409);
  expect(
    (await runs.confirm(req(good, "", "https://other.example"), ctx(first.id))).status,
  ).toBe(403);
  expect(repo.getPaper(papers[0].id)?.directionIds).toEqual([manual.id]);
  for (const run of [first, second]) {
    expect((await runs.confirm(req(selection(run.grant, 1)), ctx(run.id))).status).toBe(200);
    const text = await run.stream.text();
    expect(text).toContain(run === first ? "写入 1 篇" : "跳过 1 篇");
  }
  expect(repo.getPaper(papers[0].id)?.directionIds).toEqual([target.id]);
  expect((await runs.undo(req(binding(first.grant)), ctx(second.id))).status).toBe(409);
  expect((await runs.undo(req(binding(first.grant)), ctx(first.id))).ok).toBe(true);
  expect(repo.getPaper(papers[0].id)?.directionIds).toEqual([manual.id]);
});

it.each(["cancel", "deny", "expired", "altered-spec", "altered-scope", "consumed"])(
  "rejects %s direction grants",
  async (mode) => {
    fixtures(1);
    const { id, stream, grant } = await start();
    if (mode === "deny")
      await runs.confirm(req({ decision: "deny", grantId: grant.grantId }), ctx(id));
    else if (mode === "cancel") await runs.cancel(req(), ctx(id));
    else {
      const field = {
        expired: "expires_at",
        "altered-scope": "scope",
        consumed: "consumed_at",
        "altered-spec": "spec_hash",
      }[mode];
      repo.client
        .prepare("UPDATE action_grants SET " + field + "=? WHERE id=?")
        .run("0", grant.grantId);
    }
    expect((await runs.confirm(req(selection(grant, 1)), ctx(id))).status).toBe(409);
    if (!["deny", "cancel"].includes(mode)) await runs.cancel(req(), ctx(id));
    await stream.text();
    expect(repo.listPapers()[0].directionIds).toEqual([]);
  },
);

it("rechecks matching evidence, disabled targets, and paper identity without expanding the batch", async () => {
  const { target } = fixtures(3);
  const { id, stream, grant } = await start();
  repo.client.exec(
    "UPDATE papers SET abstract='changed' WHERE title LIKE '% 0'; UPDATE papers SET created_at='different' WHERE title LIKE '% 1'",
  );
  repo.updateDirection(target.id, { enabled: false });
  await runs.confirm(req(selection(grant, 3)), ctx(id));
  const text = await stream.text();
  expect(text).toContain("跳过 3 篇");
  expect(text).toContain('"conflict":"identity"');
  expect(text).toContain('"conflict":"proposal"');
  expect(repo.listPapers().every((p) => !p.directionIds.length)).toBe(true);
});

it("rolls back the entire batch on a mid-write failure or a receipt failure", async () => {
  fixtures(3);
  repo.client.exec(`CREATE TRIGGER fail_write BEFORE UPDATE OF direction_ids_json ON papers
    WHEN (SELECT count(*) FROM papers WHERE direction_ids_json != '[]')=1
    BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  for (const phase of ["write", "receipt", "success"]) {
    const { id, stream, grant } = await start();
    await runs.confirm(req(selection(grant, 3)), ctx(id));
    const text = await stream.text();
    if (phase === "success") {
      expect(text).toContain("写入 3 篇");
      repo.client.exec(`CREATE TRIGGER fail_undo BEFORE UPDATE OF receipt_json ON tool_effects
        BEGIN SELECT RAISE(ABORT,'fixture'); END`);
      const undo = () => runs.undo(req(binding(grant)), ctx(id));
      expect((await undo()).ok).toBe(false);
      expect(repo.listPapers().every((p) => p.directionIds.length === 1)).toBe(true);
      repo.client.exec("DROP TRIGGER fail_undo");
      expect((await undo()).ok).toBe(true);
      expect(repo.listPapers().every((p) => !p.directionIds.length)).toBe(true);
      break;
    }
    expect(text).toContain("方向修改失败");
    expect(repo.listPapers().every((p) => !p.directionIds.length)).toBe(true);
    expect(repo.client.prepare("SELECT * FROM tool_effects").all()).toHaveLength(0);
    if (phase === "write")
      repo.client.exec(`DROP TRIGGER fail_write;
      CREATE TRIGGER fail_receipt BEFORE UPDATE OF receipt_json ON tool_effects
      BEGIN SELECT RAISE(ABORT,'fixture'); END`);
    else repo.client.exec("DROP TRIGGER fail_receipt");
  }
});

it("clears a waiting conversation without leaving a usable plan or a replay", async () => {
  fixtures(1);
  const { id, grant, stream } = await start();
  expect((await chat.DELETE(req())).ok).toBe(true);
  await stream.text();
  expect((await runs.confirm(req(selection(grant, 1)), ctx(id))).status).toBe(409);
  expect((await runs.events(req(), ctx(id))).status).toBe(404);
  expect(repo.listPapers()[0].directionIds).toEqual([]);
});

it("detects changed grant bindings between approval and consumption", async () => {
  fixtures(1);
  const { id, grant, stream } = await start();
  repo.client.exec(`CREATE TRIGGER corrupt_grant AFTER UPDATE OF decision ON action_grants
    WHEN NEW.decision='approve' BEGIN
    UPDATE action_grants SET spec_hash=OLD.spec_hash WHERE id=NEW.id; END`);
  expect((await runs.confirm(req(selection(grant, 1)), ctx(id))).ok).toBe(true);
  expect(await stream.text()).toContain("未修改文献");
  expect(repo.listPapers()[0].directionIds).toEqual([]);
});

it("leaves links, radar and direction terms untouched during preview and denial", async () => {
  const { papers, manual } = fixtures(1);
  const radar = repo.addRadar(
    radarInput.parse({
      title: papers[0].title,
      uniqueKey: papers[0].uniqueKey,
      authors: [],
      matchedDirectionIds: [manual.id],
      aiScore: 12,
      externalUrl: papers[0].externalUrl,
    }),
  );
  const legacy = await chat.POST(req({ message: `收藏《${papers[0].title}》` }));
  expect(legacy.ok).toBe(true);
  expect(repo.listPapers()).toMatchObject([{ radarItemId: radar.id, directionIds: [] }]);
  const before = repo.getRadar(radar.id);
  const { id, grant, stream } = await start();
  expect(grant.review.rows).toMatchObject([{ source: "linked", to: ["复核"] }]);
  await runs.confirm(req({ grantId: grant.grantId, decision: "deny" }), ctx(id));
  expect(await stream.text()).toContain("已拒绝");
  expect(repo.getRadar(radar.id)).toEqual(before);
  expect(repo.listPapers()[0].directionIds).toEqual([]);
});

it("keeps a status-only grant and a legacy v7 card usable without a direction receipt", async () => {
  const { papers } = fixtures(1);
  const stream = await chat.POST(
    req({ message: `把《${papers[0].title}》标记为已读`, version: 7 }),
  );
  const id = stream.headers.get("x-folio-run-id")!;
  const grant = await waitForGrant(id, false);
  expect(repo.getPaper(papers[0].id)?.readStatus).toBe("unread");
  expect(
    (await runs.confirm(req({ grantId: grant.grantId, decision: "approve" }), ctx(id))).ok,
  ).toBe(true);
  await stream.text();
  expect(repo.getPaper(papers[0].id)).toMatchObject({ readStatus: "read", directionIds: [] });
  const old = await (await chat.GET(req(undefined, "?version=7"))).json();
  expect(old.turns[0].turn).not.toHaveProperty("directionReviews");
  expect(old.turns[0].turn.toolActivities[0].ok).toBe(true);
  expect(
    (
      await runs.undo(
        req({
          grantId: grant.grantId,
          callId: grant.callId,
          planId: randomUUID(),
          conversationId: "local",
        }),
        ctx(id),
      )
    ).status,
  ).toBe(409);
});

it("recovers the committed receipt if the final assistant message cannot be saved", async () => {
  fixtures(1);
  repo.client.exec(`CREATE TRIGGER interrupt_turn BEFORE INSERT ON steward_messages
    WHEN NEW.role='assistant' BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  const { id, stream, grant } = await start();
  expect((await runs.confirm(req(selection(grant, 1)), ctx(id))).ok).toBe(true);
  expect(await stream.text()).toContain('"type":"error"');
  repo.close();
  repo = database.openRepository(join(root, "test.db"));
  runs.recoverRuns(repo);
  const history = await (await chat.GET(req(undefined, "?version=7"))).json();
  expect(history.recoveredDirections).toMatchObject([
    {
      messageId: history.messages[0].id,
      review: { runId: id, rows: [{ status: "applied" }] },
    },
  ]);
  expect((await runs.undo(req(binding(grant)), ctx(id))).ok).toBe(true);
  expect(repo.listPapers()[0].directionIds).toEqual([]);
});

it("bounds the preview and does not apply a subsequently added match", async () => {
  fixtures(101);
  const { id, stream, grant } = await start();
  expect(grant.review.rows).toHaveLength(100);
  expect(grant.review.more).toBe(true);
  const late = repo.addPaper(paperInput.parse({
    uniqueKey: "title:late", title: "Late spectrometry sample", authors: [],
    externalUrl: "https://example.org/late",
  }));
  expect((await runs.confirm(req(selection(grant, 100)), ctx(id))).ok).toBe(true);
  await stream.text();
  expect(repo.listPapers().filter((p) => p.directionIds.length)).toHaveLength(100);
  expect(repo.getPaper(late.id)?.directionIds).toEqual([]);
});
