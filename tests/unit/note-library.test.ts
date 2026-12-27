import { copyFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { paperInput } from "@/shared";
import { GET, PATCH, PUT } from "@/app/api/papers/[id]/notes/route";

it("keeps the same note scope on reopening, but rejects stale and unbound clients on a copied database", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "note-scope-"));
  const file = join(dir, "app.db");
  const copy = join(dir, "copy.db");
  let repo = db.openRepository(file);
  const spy = vi.spyOn(db, "repository").mockImplementation(() => repo);
  try {
    const { id } = repo.addPaper(paperInput.parse({
      title: "Sample", uniqueKey: "title:sample", authors: [], externalUrl: "https://example.org/",
    }));
    const context = { params: Promise.resolve({ id }) };
    const url = "http://localhost/api/papers/" + id + "/notes";
    const get = () => GET(new Request(url), context);
    const write = (libraryScope?: string, expectedRevision?: number) =>
      new Request(url, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ markdown: "draft", libraryScope, expectedRevision }),
      });
    const first = await get();
    const scope = first.headers.get("X-Note-Library")!;
    expect(scope).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.headers.get("cache-control")).toContain("no-store");
    expect(await first.json()).toEqual({ note: null });
    repo.close();
    copyFileSync(file, copy);
    repo = db.openRepository(file);
    expect((await get()).headers.get("X-Note-Library")).toBe(scope);
    expect((await PUT(write(scope, 0), context)).status).toBe(200);
    repo.close();
    repo = db.openRepository(copy);
    for (const handler of [PUT, PATCH]) {
      expect((await handler(write(), context)).status).toBe(428);
      expect((await handler(write(undefined, 0), context)).status).toBe(428);
      const stale = await handler(write(scope, 0), context);
      expect(stale.status).toBe(412);
      expect(await stale.json()).not.toHaveProperty("note");
    }
    const current = await get();
    const next = current.headers.get("X-Note-Library")!;
    expect(next).not.toBe(scope);
    expect(await current.json()).toEqual({ note: null });
    const oldRead = await GET(new Request(url, { headers: { "X-Note-Library": scope } }), context);
    expect(oldRead.status).toBe(412);
    expect((await PUT(write(scope, 0), context)).status).toBe(412);
    expect((await PATCH(write(next), context)).status).toBe(428);
    expect((await PATCH(write(next, 0), context)).status).toBe(200);
    expect((await PUT(write(next, 0), context)).status).toBe(409);
  } finally {
    spy.mockRestore();
    repo.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
