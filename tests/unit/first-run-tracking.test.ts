import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { bootstrapWorkspace } from "@/server/seed/bootstrap";
import { librarySession } from "@/server/library-session";
import { POST as create } from "@/app/api/directions/route";
import { PATCH, DELETE } from "@/app/api/directions/[id]/route";
import { PUT as replaceVenues } from "@/app/api/venues/route";
import { POST as sync } from "@/app/api/radar/sync/route";
import * as ports from "@/server/pipeline/ports";

let repo: db.Repository;
beforeEach(() => {
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
  bootstrapWorkspace(repo);
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
});

const post = (data: object, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(data),
  });

it("binds browser direction writes before parsing and preserves local clients", async () => {
  const draft = { name: "Marine ecology", slug: "marine-ecology" };
  const stale = { "X-Library-Session": "previous" };
  const before = repo.listDirections();
  expect((await create(post(draft, stale))).status).toBe(403);
  expect((await create(post(draft, { origin: "http://localhost" }))).status).toBe(403);
  const context = { params: Promise.resolve({ id: before[0].id }) };
  expect((await PATCH(post({ enabled: true }, stale), context)).status).toBe(403);
  expect((await DELETE(post({}, stale), context)).status).toBe(403);
  expect((await replaceVenues(post({
    venueIds: [repo.listVenues()[0].id], replaceStarterVenues: true,
  }, stale))).status).toBe(403);
  expect(repo.listDirections()).toEqual(before);
  const current = { "X-Library-Session": librarySession, origin: "http://localhost" };
  expect((await create(post(draft, current))).status).toBe(201);
  expect((await create(post({ name: "Legacy", slug: "legacy" }))).status).toBe(201);
});

it("stops an unconfigured personal patrol before queuing, preserving balanced and scoped sync", async () => {
  const enqueue = vi.spyOn(ports, "enqueueRadarSync").mockReturnValue({
    stream: "latest", jobId: "test-job", status: "pending", deduplicated: false,
  });
  const input = { stream: "latest", async: true };
  expect((await sync(post(input))).status).toBe(202);
  repo.client.exec("UPDATE workspace_state SET discovery_mode='personal'");
  const blocked = await sync(post(input));
  expect(blocked.status).toBe(409);
  expect(blocked.headers.get("X-OpenFOLIO-Reason")).toBe("DIRECTION_REQUIRED");
  expect(enqueue).toHaveBeenCalledTimes(1);
  expect((await sync(post({ ...input, venueIds: [repo.listVenues()[0].id] }))).status).toBe(202);
  repo.updateDirection(repo.listDirections()[0].id, { enabled: true });
  expect((await sync(post(input))).status).toBe(202);
});

it("replays only identical setup directions and never rewrites a manual one", async () => {
  const headers = { "X-OpenFOLIO-Setup": "direction", "X-Library-Session": librarySession };
  const draft = { name: "Coastal ecology", slug: "coastal-ecology", keywords: ["plankton"] };
  const createOnce = () => create(post(draft, headers));
  const [first, retry] = await Promise.all([createOnce(), createOnce()]);
  expect([first.status, retry.status].sort()).toEqual([200, 201]);
  const original = await first.json();
  expect(await retry.json()).toEqual(original);
  const edited = repo.updateDirection(original.id, {
    enabled: false, keywords: ["user"], rubricPrompt: "Custom rule",
  });
  expect((await createOnce()).status).toBe(409);
  expect((await create(post({ ...draft, slug: "other" }, headers))).status).toBe(409);
  expect((await create(post({ ...draft, name: "Another" }, headers))).status).toBe(409);
  expect(repo.getDirection(original.id)).toEqual(edited);
});
