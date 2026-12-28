import { replacementToken } from "@/shared/pdf-access";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as db from "@/server/db";
import { papers, radarItems } from "@/server/db/schema";
import { contextFor, editDesk, snapshot } from "@/server/db/desk";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { librarySession } from "@/server/library-session";
import * as position from "@/app/api/papers/[id]/position/route";
import * as desk from "@/app/api/desk/route";
import { deskMutation, type DeskChange } from "@/shared/desk";
import { buildFixturePdf } from "../fixtures/reader-pdf";

let repo: db.Repository, root: string;
const title = "Two pages";
const sample = {
  id: "one",
  uniqueKey: "title:example",
  title,
  externalUrl: "https://example.org/article",
  abstract: "A summary for this article.",
};
const ctx = { params: Promise.resolve({ id: "one" }) };
const rects = [{ x: 0.21, y: 0.3, width: 0.5, height: 0.05 }];
const text = "Measurements repeated";
const settings = {
  zoom: 1.2,
  horizontal: 0,
  left: false,
  right: true,
  drawer: "outline",
  inspector: "qa",
  studio: "ai",
};
const headers = {
  "X-Library-Session": librarySession,
  "Content-Type": "application/json",
};
const get = (version: string) =>
  position.GET(
    new Request("http://localhost/position?pdfVersion=" + version, { headers }),
    ctx,
  );
const put = (info: object) =>
  position.PUT(
    new Request("http://localhost/position", {
      method: "PUT",
      headers,
      body: JSON.stringify(info),
    }),
    ctx,
  );
const apply = (change: DeskChange) =>
  editDesk(repo, snapshot(repo).revision, change);
async function addSource() {
  const { paper } = await storeAndParsePaperPdf(
    repo,
    "one",
    buildFixturePdf(["A different page.", "Before. " + text + " twice."]),
  );
  const version = String(paper.metadata.pdfSha256);
  return {
    version,
    path: paper.pdfPath!,
    source: {
      paperId: paper.id,
      anchor: { page: 2, version, selection: { text, rects } },
    },
  };
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "desk-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  repo = db.openRepository(join(root, "test.sqlite"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
  repo.db.insert(papers).values(sample).run();
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("pins reads and edits to the current library, rejects cross-origin and oversized payloads", async () => {
  const url = "http://localhost/api/desk";
  for (const invalid of [
    {},
    { "X-Library-Session": "other" },
    { ...headers, origin: "https://example.org" },
    { ...headers, "sec-fetch-site": "cross-site" },
  ]) {
    const request = new Request(url, { headers: invalid as HeadersInit });
    expect((await desk.GET(request)).status).toBe(403);
    expect((await desk.PATCH(request)).status).toBe(403);
    expect((await desk.POST(request)).status).toBe(403);
  }
  expect((await desk.GET(new Request(url, { headers }))).status).toBe(200);
  const input = {
    revision: 0,
    change: {
      action: "add",
      source: {
        paperId: "one",
        anchor: {
          version: "a".repeat(64),
          page: 2,
          selection: { text: "x".repeat(2001), rects },
        },
      },
    },
  };
  expect(deskMutation.safeParse(input).success).toBe(false);
  expect(
    (
      await desk.PATCH(
        new Request(url, {
          method: "PATCH",
          headers,
          body: JSON.stringify(input),
        }),
      )
    ).status,
  ).toBe(400);
  await expect(
    apply({ action: "add", source: { paperId: "missing" } }),
  ).rejects.toThrow();
  expect(snapshot(repo).items).toHaveLength(0);
});

it("keeps stable identities across moves, removal before the current item, undo, stale edits and deletion", async () => {
  repo.db
    .insert(radarItems)
    .values({ ...sample, id: "r", uniqueKey: "title:radar" })
    .run();
  const a = await apply({ action: "add", source: { radarId: "r" } });
  const b = await apply({ action: "add", source: { paperId: "one" } });
  expect(await apply({ action: "add", source: { paperId: "one" } })).toEqual(b);
  const [first, second] = b.items;
  await expect(
    editDesk(repo, a.revision, { action: "remove", id: first.id }),
  ).rejects.toThrow();
  await apply({ action: "focus", id: second.id });
  expect((await apply({ action: "remove", id: first.id })).focus).toBe(
    second.id,
  );
  expect((await apply({ action: "undo", id: first.id })).items).toEqual(
    b.items,
  );
  expect(
    (await apply({ action: "move", by: -1, id: second.id })).items,
  ).toEqual([second, first]);
  expect(
    repo.client.prepare("SELECT triage_status FROM radar_items").pluck().get(),
  ).toBe("new");
  expect(repo.listPapers()).toHaveLength(1);
  await apply({ action: "remove", id: first.id });
  repo.client.exec("DELETE FROM radar_items; DELETE FROM papers;");
  expect(
    repo.client.prepare("SELECT COUNT(*) FROM desk_entries").pluck().get(),
  ).toBe(0);
  expect(snapshot(repo).focus).toBeNull();
});

it("verifies the actual page and version, returns bounded context and purges stale excerpts on replacement", async () => {
  const { source, version } = await addSource();
  const add = (anchor: typeof source.anchor) =>
    apply({ action: "add", source: { ...source, anchor } });
  for (const change of [
    { page: 1 },
    { page: 3 },
    { version: "b".repeat(64) },
    { selection: { rects, text: "private draft" } },
  ]) {
    await expect(add({ ...source.anchor, ...change })).rejects.toThrow();
  }
  const state = await add(source.anchor);
  const item = state.items[0];
  expect(item.anchor?.selection?.text).toBe(text);
  expect(contextFor(repo, item.id)).toEqual({
    before: "Before. ",
    after: " twice.",
  });
  expect(await add(source.anchor)).toEqual(state);
  expect(JSON.stringify(state)).not.toMatch(
    /pdfPath|abstract|identity|externalUrl|metadata/,
  );
  await apply({
    action: "add",
    source: { paperId: "one", anchor: { version, page: 1 } },
  });
  const replacement = buildFixturePdf(["Replacement"]);
  await expect(storeAndParsePaperPdf(repo, "one", replacement)).rejects.toThrow();
  expect(contextFor(repo, item.id)).toEqual({ before: "Before. ", after: " twice." });
  await storeAndParsePaperPdf(repo, "one", replacement, {
    replacePdf: replacementToken(repo.getPaper("one")!),
  });
  expect(snapshot(repo).items.every((e) => e.changed && !e.anchor)).toBe(true);
  expect(
    repo.client
      .prepare("SELECT COUNT(anchor_json) FROM desk_entries")
      .pluck()
      .get(),
  ).toBe(0);
  expect(() => contextFor(repo, item.id)).toThrow();
});
it("redacts sources after a physical replacement or removal, including undo", async () => {
  const { source, path } = await addSource();
  const id = (await apply({ action: "add", source })).items[0].id;
  await apply({ action: "remove", id });
  writeFileSync(path, "%PDF-1.7\nbroken\n%%EOF");
  await expect(apply({ action: "undo", id })).rejects.toThrow();
  await expect(apply({ action: "add", source })).rejects.toThrow();
  unlinkSync(path);
  await expect(apply({ action: "add", source })).rejects.toThrow();
});
it("only promotes active reading, rejects delayed writes and starts a new PDF without an old location", async () => {
  const { version } = await addSource();
  const { epoch } = await (await get(version)).json();
  const payload = {
    settings,
    epoch,
    page: 2,
    pdfVersion: version,
    offset: 0.5,
    sequence: 1,
    preferencesOnly: true,
  };
  expect((await put(payload)).ok).toBe(true);
  expect(snapshot(repo).recent).toBeNull();
  const active = { ...payload, sequence: 3, preferencesOnly: false };
  expect((await put(active)).ok).toBe(true);
  expect((await put({ ...active, sequence: 2, page: 1 })).status).toBe(409);
  const saved = await (await get(version)).json();
  expect(saved).toMatchObject({ position: { page: 2, offset: 0.5 }, settings });
  expect((await put({ ...payload, epoch: saved.epoch })).ok).toBe(true);
  expect((await put({ ...active, sequence: 4 })).status).toBe(409);
  const { paper } = await storeAndParsePaperPdf(
    repo,
    "one",
    buildFixturePdf(["Revised"]),
    { replacePdf: replacementToken(repo.getPaper("one")!) },
  );
  expect((await put(active)).status).toBe(409);
  expect(snapshot(repo).recent?.changed).toBe(true);
  expect(
    await (await get(String(paper.metadata.pdfSha256))).json(),
  ).toMatchObject({ changed: true, position: null, settings: null });
  repo.client.exec("DELETE FROM papers");
  expect(snapshot(repo).recent).toBeNull();
});

it("only supplies the requested current entry to a presentation", async () => {
  const { source } = await addSource();
  const [paper] = (await apply({ action: "add", source: { paperId: "one" } }))
    .items;
  await apply({ action: "add", source });
  const show = () =>
    desk.GET(
      new Request("http://localhost/api/desk", {
        headers: { ...headers, "X-Folio-Audience": paper.id },
      }),
    );
  const response = await show();
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual(paper);
  await apply({ action: "remove", id: paper.id });
  expect((await show()).status).toBe(404);
});

it("pins two different clips beside a paper and derives the live caption and audience image from the bound highlight", async () => {
  const url = "http://localhost/api/desk";
  const add = (source: object) =>
    desk.PATCH(new Request(url, {
      method: "PATCH", headers,
      body: JSON.stringify({
        revision: snapshot(repo).revision,
        change: { action: "add", source },
      }),
    }));
  repo.db.insert(papers).values({ ...sample, id: "other", uniqueKey: "title:other" }).run();
  repo.client.exec(`
    INSERT INTO highlights(id,paper_id,page,rects_json,text,color,created_at,updated_at,kind,image_path)
      VALUES ('first','one',2,'[]','area','#fff','','','area','clips/one/11111111-1111-4111-8111-111111111111.png'),
             ('second','one',3,'[]','area','#fff','','','area','clips/one/22222222-2222-4222-8222-222222222222.webp'),
             ('text','one',1,'[]','text','#fff','','','text',NULL);
    INSERT INTO figure_clip_meta(highlight_id,caption_zh,caption_status,updated_at)
      VALUES ('second','分组结果','manual','');
  `);
  await apply({ action: "add", source: { paperId: "one" } });
  for (const source of [
    { paperId: "one", clipId: "missing" },
    { paperId: "other", clipId: "first" },
    { paperId: "one", clipId: "text" },
  ]) expect((await add(source)).status).toBe(400);
  const first = { paperId: "one", clipId: "first" };
  expect((await add(first)).status).toBe(200);
  const next = await (await add({ paperId: "one", clipId: "second" })).json();
  expect(next.items).toHaveLength(3);
  expect(next.items[1]).toMatchObject({ ...first, page: 2, captionZh: "", anchor: null });
  expect(next.items[2]).toMatchObject({
    paperId: "one", page: 3, clipId: "second", captionZh: "分组结果",
    imageUrl: expect.stringMatching(/^\/api\/papers\/one\/highlights\/second\/image\?/),
  });
  expect(JSON.stringify(next)).not.toContain(librarySession);
  expect(await (await add(first)).json()).toEqual(next);
  repo.client.exec("UPDATE figure_clip_meta SET caption_zh='新图注'");
  const audience = await desk.GET(new Request(url, {
    headers: { ...headers, "X-Folio-Audience": next.items[2].id },
  }));
  expect(await audience.json()).toMatchObject({ captionZh: "新图注", clipId: "second" });
  await apply({ action: "remove", id: next.items[1].id });
  expect((await apply({ action: "undo", id: next.items[1].id })).items).toHaveLength(3);
  repo.client.exec("DELETE FROM highlights WHERE id='second'");
  expect(snapshot(repo).items).toHaveLength(2);
  expect(snapshot(repo).revision).toBeGreaterThan(next.revision);
});
