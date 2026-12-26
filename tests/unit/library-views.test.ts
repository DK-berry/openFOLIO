import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/library-views/route";
import { DELETE, PATCH } from "@/app/api/library-views/[id]/route";
import { GET as listPapers } from "@/app/api/papers/route";
import { HEAD } from "@/app/api/collections/route";
import { openRepository, repository } from "@/server/db";
import { defaultCriteria, viewInput, type LibraryCriteria } from "@/shared/library-views";
import { maxYear } from "@/shared/backfill-range";
import { insertPapers } from "../interop/papers";
import {
  computeAvailableYears,
  computeDirectionCounts,
  computeImportanceCounts,
  filterAndSortLibraryPapers,
} from "@/components/library/library-query";
import { listViews, queryView } from "@/app/api/library-views/store";

const root = mkdtempSync(join(tmpdir(), "openfolio-views-"));
const file = join(root, "test.sqlite");
const origin = "http://127.0.0.1:49012";
const session = HEAD().headers.get("X-Library-Session")!;
const input = {
  name: "Samples",
  criteria: { ...defaultCriteria, importanceFilter: "2+" },
} as const;
const context = (id: string) => ({ params: Promise.resolve({ id }) });
function api(
  method: string,
  data?: unknown,
  headers?: Record<string, string>,
  path = "/api/library-views",
) {
  return new Request(origin + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Library-Session": session, ...headers },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
}
beforeAll(() => {
  vi.stubEnv("FOLIO_DB_PATH", file);
  vi.stubEnv("FOLIO_DATA_DIR", root);
});
afterAll(() => {
  repository().close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("rejects unauthorized local writes before reading a body or opening the database", async () => {
  const id = context(randomUUID());
  for (const header of [
    { origin: "https://example.org" },
    { origin: "null" },
    { origin: "http://127.0.0.1:49013" },
    { host: "example.org" },
    { "sec-fetch-site": "same-site" },
    { "sec-fetch-site": "cross-site" },
    { "X-Library-Session": randomUUID() },
    { "X-Library-Session": "" },
  ] as Record<string, string>[]) {
    const create = api("POST", input, header);
    const change = api("PATCH", input, header);
    expect((await POST(create)).status).toBe(403);
    expect((await PATCH(change, id)).status).toBe(403);
    expect((await DELETE(api("DELETE", undefined, header), id)).status).toBe(403);
    expect(create.bodyUsed || change.bodyUsed || existsSync(file)).toBe(false);
  }
});

it("requires bounded, nonempty conditions and strict IDs without broadening corrupt records", async () => {
  const year = String(maxYear());
  for (const criteria of [
    {},
    defaultCriteria,
    { ...input.criteria, importanceFilter: "2" },
    { ...input.criteria, yearFilter: "1999" },
    { ...input.criteria, yearFilter: String(maxYear() + 1) },
    { ...input.criteria, query: "\ud800" },
    { ...input.criteria, query: "x".repeat(201) },
    { ...input.criteria, paperIds: [] },
    { ...input.criteria, sortDir: "sideways" },
    { ...input.criteria, statusFilter: "inbox" },
  ]) {
    expect((await POST(api("POST", { ...input, criteria }))).status).toBe(400);
  }
  for (const name of [" ", "x".repeat(61), "\u0000"]) {
    expect(viewInput.safeParse({ ...input, name }).success).toBe(false);
  }
  expect(
    viewInput.safeParse({ ...input, criteria: { ...input.criteria, yearFilter: year } })
      .success,
  ).toBe(true);
  expect((await POST(api("POST", { name: "x".repeat(9000) }))).status).toBe(413);
  expect((await POST(api("POST", input, { "content-type": "text/plain" }))).status).toBe(415);
  const created = await POST(api("POST", input, { origin, "sec-fetch-site": "same-origin" }));
  expect(created.status).toBe(201);
  const { id } = await created.json();
  expect((await POST(api("POST", input))).status).toBe(409);
  expect((await PATCH(api("PATCH", {}), context(id))).status).toBe(400);
  expect((await PATCH(api("PATCH", { name: "Updated" }), context(id))).status).toBe(200);
  const db = repository().client;
  const bad = [randomUUID(), randomUUID(), randomUUID(), "../unsafe"];
  const add = db.prepare("insert into library_views values (?, ?, ?, ?, ?)");
  const stamp = new Date().toISOString();
  bad.forEach((key, i) =>
    add.run(
      key,
      "Invalid " + i,
      i === 0 ? "{" : i === 1 ? "{}" : JSON.stringify(input.criteria),
      i === 2 ? "invalid" : stamp,
      stamp,
    ),
  );
  expect(await (await GET(api("GET"))).json()).toMatchObject([
    { id, name: "Updated", matchCount: 0 },
  ]);
  for (const key of [...bad, randomUUID()]) {
    const res = await listPapers(api("GET", undefined, {}, "/api/papers?view=" + key));
    expect(res.status).toBe(key === "../unsafe" ? 400 : 404);
  }
  expect((await DELETE(api("DELETE"), context(id))).status).toBe(200);
  expect((await DELETE(api("DELETE"), context(id))).status).toBe(404);
  expect(await (await GET(api("GET"))).json()).toEqual([]);
  expect(db.prepare("select count(*) from library_views").pluck().get()).toBe(4);
});

it("SQL matches the library selector and independent facets across the complete candidate set", () => {
  const repo = openRepository(join(root, "filters.sqlite"));
  try {
    const db = repo.client;
    insertPapers(
      db,
      Array.from({ length: 65 }, (_, i) => (i % 4 ? "Sample " : "Trace ") + i),
    );
    db.exec(`
      update papers set importance = (rowid % 3) + 1,
        pdf_status = case when rowid % 5 = 0 then 'ready' else 'none' end,
        read_status = case when rowid % 7 = 0 then 'read' else 'unread' end,
        direction_ids_json = case when rowid % 2 = 0 then '["other"]' else '[]' end,
        metadata_json = '{"matchedDirectionIds":["sample","sample"]}';
      insert into paper_collections values ('group', 'Group');
      insert into paper_collection_items select 'group', id from papers where rowid % 3 <> 0;
    `);
    const group = new Set(
      repo.client
        .prepare("select paper_id from paper_collection_items")
        .pluck()
        .all() as string[],
    );
    const stamp = new Date().toISOString();
    for (const filter of [
      { query: "Trace", importanceFilter: "2+" },
      { yearFilter: "2000" },
      { yearFilter: String(maxYear()), statusFilter: "read", importanceFilter: 2 },
      { pdfFilter: "ready", importanceFilter: 3 },
      { pdfFilter: "none", importanceFilter: 1 },
      { directionFilter: "sample", collectionFilter: "group", importanceFilter: "2+" },
      { directionFilter: "other" },
      { collectionFilter: "removed" },
      { query: "missing" },
    ] satisfies Partial<LibraryCriteria>[]) {
      const criteria = { ...defaultCriteria, ...filter };
      const id = randomUUID();
      db.prepare("insert into library_views values (?, ?, ?, ?, ?)").run(
        id,
        id,
        JSON.stringify(criteria),
        stamp,
        stamp,
      );
      const result = queryView(repo, id)!;
      const candidates = repo.listPapers(criteria.query);
      const local = {
        ...criteria,
        collectionPaperIds:
          criteria.collectionFilter === "group"
            ? group
            : criteria.collectionFilter
              ? new Set<string>()
              : null,
        explicitlyEditedIds: new Set<string>(),
      };
      const rows = filterAndSortLibraryPapers(candidates, local, "saved", "desc", new Map());
      expect(result.papers.map((p) => p.id)).toEqual(rows.map((p) => p.id));
      expect(result.facets.years).toEqual(computeAvailableYears(candidates, local));
      expect(result.facets.stars).toEqual(computeImportanceCounts(candidates, local));
      expect(new Map(result.facets.directions)).toEqual(
        computeDirectionCounts(candidates, local),
      );
      expect(listViews(repo).find((v) => v.id === id)?.matchCount).toBe(rows.length);
    }
  } finally {
    repo.close();
  }
});

it("reads older sort defaults without changing, trimming or dropping a filter", async () => {
  const db = repository().client;
  const insert = db.prepare("INSERT INTO library_views VALUES(?,?,?,?,?)");
  const stamp = "2026-01-01T00:00:00.000Z";
  const criteria = {
    ...defaultCriteria,
    query: "Restricted",
    collectionFilter: "group",
    directionFilter: "direction",
  };
  const keep = randomUUID();
  const older = { ...criteria, sortField: undefined, sortDir: undefined };
  insert.run(keep, "Earlier", JSON.stringify(older), stamp, stamp);
  const bad: string[] = [];
  const add = (overrides: Record<string, unknown>, created = stamp, updated = stamp) => {
    const id = randomUUID();
    insert.run(id, id, JSON.stringify({ ...criteria, ...overrides }), created, updated);
    bad.push(id);
  };
  for (const field of ["directionFilter", "collectionFilter"]) {
    for (const value of [
      undefined,
      null,
      false,
      123,
      [],
      {},
      " group ",
      "direction\t",
      "a".repeat(129),
      "a".repeat(128) + " ",
    ]) {
      add({ [field]: value });
      if (value !== undefined)
        expect(
          viewInput.safeParse({ name: "Sample", criteria: { ...criteria, [field]: value } })
            .success,
        ).toBe(false);
    }
  }
  add({ query: undefined });
  add({ importanceFilter: undefined });
  add({}, "2026-02-31T10:00:00Z");
  add({}, stamp, "yesterday");
  add({}, stamp, "2026-01-01");
  const result = await GET(api("GET"));
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject([{ id: keep, criteria, matchCount: 0 }]);
  expect(queryView(repository(), keep)?.view.criteria).toEqual(criteria);
  for (const id of bad) {
    const rejected = await listPapers(api("GET", undefined, {}, "/api/papers?view=" + id));
    expect(rejected.status).toBe(404);
    expect((await PATCH(api("PATCH", { name: "Rescued" }), context(id))).status).toBe(404);
  }
  expect(
    db.prepare("select criteria_json from library_views where id=?").pluck().get(keep),
  ).toBe(JSON.stringify(older));
});
