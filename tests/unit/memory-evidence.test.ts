import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { radarItems } from "@/server/db/schema";
import { directionInput } from "@/shared";
import { addMemory, memoryState, rememberFeedback, suggestMemory } from "@/server/ai/memory";
import { decide, settings } from "@/server/ai/memory-api";
import { librarySession } from "@/server/library-session";

let root: string, repo: db.Repository, direction: string;
const request = (body: object, session = librarySession) =>
  new Request("http://127.0.0.1/test", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Library-Session": session },
    body: JSON.stringify(body),
  });
const accept = (id: string, session = librarySession) =>
  decide(request({ decision: "accept" }, session), { params: Promise.resolve({ id }) });
const mature = () => vi.setSystemTime(Date.now() + 7000);
const state = () => memoryState(repo);
const mark = (subject: string, active = true, group = direction) =>
  rememberFeedback(repo, subject, [group], active ? "dislike" : null, "triage_feedback");
const group = (slug: string) =>
  repo.addDirection(directionInput.parse({ slug, name: "Observations", enabled: true })).id;
const reopen = (name = "first.db") => {
  repo.close();
  repo = db.openRepository(join(root, name), { bare: true });
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pending-evidence-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  repo = db.openRepository(join(root, "first.db"), { bare: true });
  vi.spyOn(db, "repository").mockImplementation(() => repo);
  direction = group("one");
  expect((await settings(request({ autoLearn: true }))).status).toBe(200);
});
afterEach(() => {
  repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it("withdraws pending feedback on late undo, even when accepting from a stale page", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [pending] = state().suggestions;
  expect(pending.sampleCount).toBe(3);
  mark("a", false);
  expect((await accept(pending.id)).status).toBe(404);
  expect(state()).toMatchObject({ items: [], suggestions: [] });
});

it("keeps independent support, renews the count, and never revives a withdrawn ID", async () => {
  for (const id of ["a", "b", "c", "d", "e"]) mark(id);
  mature();
  const [first] = state().suggestions;
  mark("a", false);
  mark("b", false);
  reopen();
  expect(state().suggestions).toMatchObject([{ id: first.id, sampleCount: 3 }]);
  expect(state().suggestions[0].reason).toContain("3");
  mark("c", false);
  mark("c");
  expect(state().suggestions).toEqual([]);
  mature();
  const [again] = state().suggestions;
  expect(again.id).not.toBe(first.id);
  expect((await accept(first.id)).status).toBe(404);
  expect((await accept(again.id)).status).toBe(200);
  for (const id of ["c", "d", "e"]) mark(id, false);
  reopen();
  expect(state()).toMatchObject({
    items: [{ content: first.content, source: "triage_feedback" }],
    suggestions: [],
  });
});

it("does not promote immediate undo or count repeated feedback on one subject twice", () => {
  for (const id of ["a", "b", "a", "c"]) mark(id);
  mark("c", false);
  mature();
  expect(state().suggestions).toEqual([]);
  mark("c");
  expect(state().suggestions).toEqual([]);
  mature();
  expect(state().suggestions).toMatchObject([{ sampleCount: 3 }]);
  for (const id of ["a", "b", "c"]) mark(id, false);
  reopen();
  expect(state().suggestions).toEqual([]);
});

it("does not pool or silently transfer identical direction names", async () => {
  const other = group("other");
  mark("a");
  mark("b");
  mark("x", true, other);
  mature();
  expect(state().suggestions).toEqual([]);
  mark("c");
  mature();
  const [first] = state().suggestions;
  mark("y", true, other);
  mark("z", true, other);
  mature();
  mark("a", false);
  expect((await accept(first.id)).status).toBe(404);
  const [second] = state().suggestions;
  expect(second.content).toBe(first.content);
  expect(second.id).not.toBe(first.id);
  expect(second.sampleCount).toBe(3);
  mark("b", false);
  expect((await accept(second.id)).status).toBe(200);
});

it("keeps a separate source's independent qualification without adopting its namesake", async () => {
  for (const id of ["a", "b", "c"])
    rememberFeedback(repo, id, [direction], "direction", "triage_feedback");
  mature();
  const [first] = state().suggestions;
  for (const id of ["a", "b", "c"])
    rememberFeedback(repo, id, [direction], "direction", "library_rating");
  mature();
  mark("a", false);
  const [next] = state().suggestions;
  expect(next.content).toBe(first.content);
  expect(next.id).not.toBe(first.id);
  expect((await accept(first.id)).status).toBe(404);
  expect((await accept(next.id)).status).toBe(200);
  expect(state().items[0].source).toBe("library_rating");
});

it("turning learning off drops only inferred pending suggestions", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [pending] = state().suggestions;
  const manual = addMemory(repo, { category: "direction", content: "Observations", source: "manual" });
  const chat = suggestMemory(repo, { category: "method", content: "Field study", reason: "Explicit" }, "steward_chat");
  expect((await settings(request({ autoLearn: false }))).status).toBe(200);
  reopen();
  expect((await accept(pending.id)).status).toBe(404);
  expect(state()).toMatchObject({ autoLearn: false, suggestions: [chat], items: [manual] });
  for (const id of ["a", "b", "c"]) mark(id);
  await settings(request({ autoLearn: true }));
  mature();
  expect(state().suggestions).toEqual([chat]);
  expect((await accept(chat.id)).status).toBe(200);
  expect(state().items.map(m => m.source).sort()).toEqual(["manual", "steward_chat"]);
});

it("rejects expired evidence on direct acceptance and only regenerates with new support", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [pending] = state().suggestions;
  vi.setSystemTime(Date.now() + 31 * 86400_000);
  reopen();
  expect((await accept(pending.id)).status).toBe(404);
  expect(state()).toMatchObject({ items: [], suggestions: [] });
  for (const id of ["j", "k", "l"]) mark(id);
  mature();
  const [fresh] = state().suggestions;
  expect(fresh.sampleCount).toBe(3);
  expect(fresh.id).not.toBe(pending.id);
});

it("does not bless legacy evidence or pending rows without a durable binding", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [pending] = state().suggestions;
  // Simulate a pre-upgrade file: old observations have only a display name.
  repo.client.exec("DROP TABLE memory_feedback_directions; DROP TABLE memory_suggestion_directions");
  reopen();
  expect((await accept(pending.id)).status).toBe(404);
  expect(state()).toMatchObject({ items: [], suggestions: [] });
  for (const id of ["d", "e", "f"]) mark(id);
  mature();
  const [fresh] = state().suggestions;
  expect(fresh.sampleCount).toBe(3);
  repo.client.prepare("DELETE FROM memory_suggestion_directions WHERE suggestion_id=?").run(fresh.id);
  expect((await accept(fresh.id)).status).toBe(404);
  expect(state().suggestions[0].id).not.toBe(fresh.id);
});

it("checks evidence independently of a forged sample count or a stale edit dialog", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [pending] = state().suggestions;
  repo.client.exec("DELETE FROM memory_feedback; UPDATE memory_suggestion_details SET sample_count=99");
  const stale = await decide(
    request({ decision: "accept", content: "an edited value" }),
    { params: Promise.resolve({ id: pending.id }) },
  );
  expect(stale.status).toBe(404);
  expect(state()).toMatchObject({ suggestions: [], items: [] });
});

it("rejects a wrong session and never reconciles across library files", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [pending] = state().suggestions;
  expect((await accept(pending.id, "wrong-library")).status).toBe(403);
  reopen("second.db");
  const manual = addMemory(repo, { source: "manual", category: "dislike", content: pending.content });
  await settings(request({ autoLearn: true }));
  expect((await accept(pending.id)).status).toBe(404);
  mark("a", false);
  reopen();
  expect(state().suggestions).toEqual([pending]);
  mark("a", false);
  expect(state().suggestions).toEqual([]);
  reopen("second.db");
  expect(state().items).toEqual([manual]);
});

it("does not match a renamed or disabled direction by its previous label", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [pending] = state().suggestions;
  repo.updateDirection(direction, { name: "Changed" });
  expect((await accept(pending.id)).status).toBe(404);
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [fresh] = state().suggestions;
  expect(fresh.content).toContain("Changed");
  repo.updateDirection(direction, { enabled: false });
  expect((await accept(fresh.id)).status).toBe(404);
});

it("rechecks the inferred phrase, not just the number of remaining subjects", async () => {
  for (const [i, title] of [
    "Spectral clustering oceans", "Spectral clustering birds", "Spectral clustering clouds",
    "Forest canopy", "River margins",
  ].entries()) {
    repo.db.insert(radarItems).values({
      id: String(i), title, uniqueKey: "title:" + i,
      externalUrl: "https://example.org/" + i,
      triageStatus: "dismissed",
    }).run();
    mark("triage:" + i);
  }
  mature();
  const [old] = state().suggestions;
  expect(old.content).toContain("spectral clustering");
  mark("triage:0", false);
  expect((await accept(old.id)).status).toBe(404);
  const [next] = state().suggestions;
  expect(next.sampleCount).toBe(4);
  expect(next.content).not.toContain("spectral clustering");
  expect(next.id).not.toBe(old.id);
});

it("keeps an identical manual preference unchanged after full undo", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [old] = state().suggestions;
  const manual = addMemory(repo, { category: old.category, content: old.content, source: "manual" });
  for (const id of ["a", "b", "c"]) mark(id, false);
  expect((await accept(old.id)).status).toBe(404);
  expect(state()).toMatchObject({ items: [manual], suggestions: [] });
});

it("does not revive an expired proposal using still-live replacement observations", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  mature();
  const [old] = state().suggestions;
  vi.setSystemTime(Date.now() + 20 * 86400_000);
  for (const id of ["d", "e", "f"]) mark(id);
  vi.setSystemTime(Date.now() + 11 * 86400_000);
  expect((await accept(old.id)).status).toBe(404);
  const [next] = state().suggestions;
  expect(next.sampleCount).toBe(3);
  expect(next.id).not.toBe(old.id);
});

it("expires an observation at the 30-day boundary even if the proposal is newer", async () => {
  for (const id of ["a", "b", "c"]) mark(id);
  const expires = Date.now() + 6500 + 30 * 86400_000;
  mature();
  const [old] = state().suggestions;
  vi.setSystemTime(expires - 1);
  expect(state().suggestions).toEqual([old]);
  vi.setSystemTime(expires);
  expect((await accept(old.id)).status).toBe(404);
  expect(state()).toMatchObject({ items: [], suggestions: [] });
});

it.each(["missing", "wrong-source"])("does not count a %s underlying item", async (failure) => {
  for (const id of ["a", "b", "c"]) {
    repo.db.insert(radarItems).values({
      id, title: "Example " + id, uniqueKey: "title:" + id,
      externalUrl: "https://example.org/" + id, triageStatus: "dismissed",
    }).run();
    mark("triage:" + id);
  }
  mature();
  const [old] = state().suggestions;
  if (failure === "missing") repo.client.exec("DELETE FROM radar_items WHERE id='a'");
  else repo.client.exec("UPDATE memory_feedback SET source='library_rating'");
  expect((await accept(old.id)).status).toBe(404);
  expect(state()).toMatchObject({ items: [], suggestions: [] });
});
