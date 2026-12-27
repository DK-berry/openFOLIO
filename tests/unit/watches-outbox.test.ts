import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/watches/route";
import { POST as preview } from "@/app/api/watches/preview/route";
import { PATCH } from "@/app/api/watches/[id]/route";
import { GET as delta } from "@/app/api/watches/[id]/delta/route";
import { openRepository, type Repository } from "@/server/db";
import { libraryViews, papers } from "@/server/db/schema";
import { librarySession } from "@/server/library-session";
import { offerChanges, revise } from "@/server/papers/review";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { runRadarSync } from "@/server/pipeline/radar-sync";
import { freezeCopiedWork } from "@/server/research/work/holds";
import { drainWork } from "@/server/research/work/runner";
import { connectWatchWakes } from "@/server/research/work/outbox";
import { createRequest, enqueue, itemById } from "@/server/research/work/store";
import {
  consumeDelta, createWatch, drainWatches, listWatches, patchWatch, previewWatch, readDelta,
} from "@/server/research/work/watches";
import { directionInput } from "@/shared";
import { defaultCriteria } from "@/shared/library-views";
import { buildFixturePdf } from "../fixtures/reader-pdf";

let repo: Repository;
let root: string;
let direction: string;

function open() {
  repo = openRepository(join(root, "test.db"), { bare: true });
  vi.stubGlobal("folioRepository", repo);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "watch-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("offline"); }));
  open();
  direction = repo.addDirection(directionInput.parse({
    slug: "sediment", name: "Sediment", keywords: ["grain size"],
  })).id;
});

afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function add(id: string, directionIds = [direction]) {
  return repo.db.insert(papers).values({
    id, title: "Sample " + id, directionIds, uniqueKey: "title:" + id,
    externalUrl: "https://example.org/" + id,
  }).returning().get();
}
function watch(schedule: "on_change" | "daily" | "weekly" = "on_change") {
  return createWatch(repo, { name: "Samples", sourceType: "direction", sourceId: direction, schedule }).id;
}
const request = (value?: unknown, session = librarySession, origin = "http://localhost") =>
  new Request("http://localhost/api/watches", {
    method: value ? "POST" : "GET",
    headers: { "content-type": "application/json", "X-Library-Session": session, origin },
    body: JSON.stringify(value),
  });
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const eventCount = () => repo.client.prepare(
  "SELECT count(*) FROM work_events WHERE item_id IS NULL",
).pluck().get();
const changes = () => repo.client.prepare("SELECT total_changes()").pluck().get();

it("checks session, origin and strict DTOs and never drains or acknowledges on preview or GET", async () => {
  const spec = { name: "Samples", sourceType: "direction", sourceId: direction };
  add("existing");
  expect((await GET(request(undefined, "stale"))).status).toBe(403);
  expect((await preview(request(spec, librarySession, "https://example.org"))).status).toBe(403);
  expect((await POST(request({ ...spec, schedule: "invalid" }))).status).toBe(400);
  const before = changes();
  expect(await (await preview(request(spec))).json()).toEqual({ valid: true, matchedCount: 1 });
  expect(await (await preview(request({ ...spec, sourceId: "gone" }))).json())
    .toMatchObject({ valid: false, matchedCount: 0 });
  expect(changes()).toBe(before);
  const input = { ...spec, schedule: "on_change" };
  const { watch } = await (await POST(request(input))).json();
  expect(watch).toMatchObject({ ...input, enabled: true, pendingDeltaCount: 0 });
  expect((await POST(request(input))).status).toBe(409);
  expect((await PATCH(request({}), context(watch.id))).status).toBe(400);
  expect((await PATCH(request({ enabled: false }, "stale"), context(watch.id))).status).toBe(403);
  expect((await delta(request(), context("absent"))).status).toBe(404);
  add("fresh");
  const committed = changes();
  const read = async () => (await (await delta(request(), context(watch.id))).json()).delta;
  expect((await read()).items).toEqual([]);
  expect(changes()).toBe(committed);
  drainWatches(repo);
  const checked = changes();
  const value = await read();
  expect(value.items).toMatchObject([{ paperId: "fresh", changeType: "added" }]);
  expect(await read()).toEqual(value);
  expect((await (await GET(request())).json()).watches[0].pendingDeltaCount).toBe(1);
  expect(changes()).toBe(checked);
  expect(await (await PATCH(request({ enabled: false }), context(watch.id))).json())
    .toMatchObject({ watch: { enabled: false } });
  expect(fetch).not.toHaveBeenCalled();
});

it("wakes on direct library edits only after commit without waiting for the minute tick", async () => {
  const key = watch();
  connectWatchWakes(repo);
  expect(() => repo.client.transaction(() => {
    add("aborted");
    throw Error("rollback");
  })()).toThrow("rollback");
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(readDelta(repo, key)?.items).toEqual([]);
  repo.client.transaction(() => {
    add("committed");
    expect(readDelta(repo, key)?.items).toEqual([]);
  })();
  await vi.waitFor(() => expect(readDelta(repo, key)?.items)
    .toMatchObject([{ paperId: "committed", changeType: "added" }]));
  expect(fetch).not.toHaveBeenCalled();
});

it("rolls outbox events back with source writes and replays one pending window after a restart", () => {
  add("existing");
  expect(eventCount()).toBe(0);
  const key = watch();
  expect(() => repo.client.transaction(() => {
    add("rollback");
    expect(eventCount()).toBe(1);
    throw Error("rollback");
  })()).toThrow("rollback");
  expect(eventCount()).toBe(0);
  add("fresh");
  add("elsewhere", []);
  repo.close();
  open();
  drainWatches(repo);
  const first = readDelta(repo, key)!;
  expect(first).toMatchObject({ addedCount: 1, changedCount: 0, removedCount: 0 });
  const idle = changes();
  drainWatches(repo);
  expect(changes()).toBe(idle);
  repo.client.prepare("UPDATE papers SET title=title WHERE id=?").run("fresh");
  drainWatches(repo);
  expect(readDelta(repo, key)).toEqual(first);
  add("later");
  drainWatches(repo);
  expect(() => consumeDelta(repo, key, first.windowEnd)).toThrow();
  const second = readDelta(repo, key)!;
  expect(second.addedCount).toBe(2);
  expect(() => repo.client.transaction(() => {
    consumeDelta(repo, key, second.windowEnd);
    throw Error("artifact failure");
  })()).toThrow("artifact failure");
  expect(readDelta(repo, key)).toEqual(second);
  consumeDelta(repo, key, second.windowEnd);
  expect(() => consumeDelta(repo, key, second.windowEnd)).toThrow();
  drainWatches(repo);
  expect(readDelta(repo, key)!.items).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
});

it("handles a 09:03 committed patrol after a quiet 09:00 daily check with no duplicate notification", async () => {
  const morning = Date.parse("2026-05-01T09:00:00+08:00");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(morning);
  const key = watch("daily");
  drainWatches(repo, morning);
  expect(readDelta(repo, key)!.addedCount).toBe(0);
  const sync = () => runRadarSync({
    candidates: [{
      title: "Grain size in river sediments", abstract: "Grain size in sediment",
      uniqueKey: "title:sediment", authors: ["Research Group"],
      externalUrl: "https://example.org/river", publishedAt: new Date().toISOString().slice(0, 10),
    }], useLlm: false,
  });
  vi.setSystemTime(morning + 3 * 60_000);
  await sync();
  await vi.waitFor(() => expect(readDelta(repo, key)?.addedCount).toBe(1));
  const first = readDelta(repo, key)!;
  expect(first.items[0].title).toContain("Grain size");
  expect(repo.client.prepare("SELECT kind FROM work_events").pluck().all())
    .toEqual(expect.arrayContaining(["radar.published", "job.settled"]));
  await sync();
  drainWatches(repo, morning + 3 * 60_000);
  expect(readDelta(repo, key)).toEqual(first);
  consumeDelta(repo, key, first.windowEnd);
  add("second");
  drainWatches(repo);
  expect(readDelta(repo, key)?.items).toHaveLength(0);
  drainWatches(repo, Date.now() + 86_400_000);
  expect(readDelta(repo, key)?.items).toMatchObject([{ paperId: "second", changeType: "added" }]);
  expect(fetch).not.toHaveBeenCalled();
});

it("commits the delivered digest and its window together, even if the first publication fails", async () => {
  const watchId = watch();
  add("sample");
  drainWatches(repo);
  const original = readDelta(repo, watchId)!;
  const submit = () => enqueue(repo, createRequest.parse({
    watchId, paperIds: [], title: "Changes", intent: "Review local findings",
    template: "delta_digest", requestId: randomUUID(),
  })).item.id;
  repo.client.exec(`CREATE TRIGGER fail_delivery BEFORE INSERT ON research_artifacts
    BEGIN SELECT RAISE(ABORT, 'test interruption'); END;`);
  const interrupted = submit();
  await drainWork(repo);
  expect(itemById(repo, interrupted)?.artifact_id).toBeNull();
  expect(readDelta(repo, watchId)).toEqual(original);
  repo.client.exec("DROP TRIGGER fail_delivery");
  const completed = submit();
  await drainWork(repo);
  const item = itemById(repo, completed)!;
  expect(item.state).toBe("delivered");
  expect(repo.client.prepare("SELECT markdown FROM research_artifacts WHERE id=?")
    .pluck().get(item.artifact_id)).toContain("Sample sample");
  expect(readDelta(repo, watchId)).toMatchObject({ items: [], addedCount: 0 });
  expect(listWatches(repo)[0].pendingDeltaCount).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
});

it("coalesces review offers, acceptance, reversals and changes that leave the same scope", () => {
  const paper = add("original");
  const key = watch();
  const offered = offerChanges(repo.db, paper, { title: "Corrected title" }, "巡检");
  drainWatches(repo);
  expect(readDelta(repo, key)).toMatchObject({ awaitingReviewCount: 1, items: [{ changeType: "gap" }] });
  const accepted = repo.db.update(papers).set(revise(offered, { action: "accept", field: "title" }))
    .where(eq(papers.id, paper.id)).returning().get();
  drainWatches(repo);
  expect(readDelta(repo, key)).toMatchObject({
    awaitingReviewCount: 0, changedCount: 1, items: [{ changeType: "field_accepted" }],
  });
  repo.db.update(papers).set(revise(accepted, { action: "undo", field: "title" }))
    .where(eq(papers.id, paper.id)).run();
  const undone = repo.getPaper(paper.id)!;
  repo.db.update(papers).set(revise(undone, { action: "keep", field: "title" }))
    .where(eq(papers.id, paper.id)).run();
  add("transient");
  drainWatches(repo);
  repo.db.delete(papers).where(eq(papers.id, "transient")).run();
  drainWatches(repo);
  expect(readDelta(repo, key)?.items).toEqual([]);
  repo.db.update(papers).set({ directionIds: [] }).where(eq(papers.id, paper.id)).run();
  drainWatches(repo);
  expect(readDelta(repo, key)).toMatchObject({ removedCount: 1, items: [{ changeType: "removed" }] });
});

it("publishes PDF readiness once and stores no local paths in events", async () => {
  add("local");
  const key = watch();
  const bytes = buildFixturePdf(["The sediment sample was stable."]);
  await storeAndParsePaperPdf(repo, "local", bytes);
  drainWatches(repo);
  const value = readDelta(repo, key)!;
  expect(value.items).toMatchObject([{ paperId: "local", changeType: "pdf_ready" }]);
  consumeDelta(repo, key, value.windowEnd);
  await storeAndParsePaperPdf(repo, "local", bytes);
  drainWatches(repo);
  expect(readDelta(repo, key)?.items).toEqual([]);
  const records = repo.client.prepare("SELECT * FROM work_events").all();
  expect(JSON.stringify(records)).toContain("paper.pdf_ready");
  expect(JSON.stringify(records)).not.toContain(root);
  expect(fetch).not.toHaveBeenCalled();
});

it("uses the real saved-view predicates for collection and star changes, then pauses on scope drift", () => {
  const sourceId = randomUUID();
  const criteria = { ...defaultCriteria, collectionFilter: "set", importanceFilter: 3 };
  repo.client.prepare("INSERT INTO paper_collections(id,name) VALUES('set','Set')").run();
  repo.db.insert(libraryViews).values({ id: sourceId, name: "Stars", criteriaJson: JSON.stringify(criteria) }).run();
  add("star");
  const spec = { name: "Stars", sourceType: "library_view", sourceId, schedule: "on_change" } as const;
  const key = createWatch(repo, spec).id;
  repo.client.prepare("UPDATE papers SET importance=3 WHERE id='star'").run();
  drainWatches(repo);
  expect(readDelta(repo, key)?.items).toEqual([]);
  repo.client.prepare("INSERT INTO paper_collection_items VALUES('set','star')").run();
  drainWatches(repo);
  expect(previewWatch(repo, spec).matchedCount).toBe(1);
  expect(readDelta(repo, key)?.addedCount).toBe(1);
  repo.db.update(libraryViews).set({ criteriaJson: JSON.stringify({ ...criteria, query: "clay" }) }).run();
  drainWatches(repo);
  expect(listWatches(repo)[0]).toMatchObject({ enabled: false, pausedReason: expect.any(String) });
  expect(patchWatch(repo, key, { enabled: true })).toMatchObject({ enabled: true, pendingDeltaCount: 0 });
  repo.db.update(libraryViews).set({ criteriaJson: "{}" }).run();
  drainWatches(repo);
  expect(previewWatch(repo, spec).valid).toBe(false);
  expect(listWatches(repo)[0].enabled).toBe(false);
});

it("tracks only referenced artifact papers and requires explicit re-baseline after a copy", () => {
  add("included");
  add("outside");
  repo.client.prepare(`INSERT INTO research_artifacts
    (id,kind,title,summary,markdown,paper_ids_json,created_at,updated_at)
    VALUES ('artifact','evidence','Sources','','','["included"]',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`).run();
  const spec = { name: "Artifact", sourceType: "work_artifact", sourceId: "artifact", schedule: "weekly" } as const;
  expect(previewWatch(repo, spec).matchedCount).toBe(1);
  const key = createWatch(repo, spec).id;
  repo.client.prepare("UPDATE papers SET title=title||' changed'").run();
  drainWatches(repo);
  expect(readDelta(repo, key)?.items).toMatchObject([{ paperId: "included" }]);
  freezeCopiedWork(repo.client);
  expect(patchWatch(repo, key, { schedule: "daily" })?.enabled).toBe(false);
  repo.client.prepare("UPDATE workspace_state SET jobs_paused=0").run();
  repo.client.prepare("UPDATE papers SET title='In copied library'").run();
  drainWatches(repo);
  expect(readDelta(repo, key)?.items).toEqual([]);
  expect(eventCount()).toBe(0);
  expect(patchWatch(repo, key, { enabled: true })?.pendingDeltaCount).toBe(0);
  expect(repo.client.prepare("SELECT 1 FROM work_holds WHERE kind='watch'").get()).toBeUndefined();
  repo.client.prepare("UPDATE papers SET title='Updated'").run();
  drainWatches(repo);
  expect(readDelta(repo, key)?.items).toMatchObject([{ paperId: "included" }]);
});
