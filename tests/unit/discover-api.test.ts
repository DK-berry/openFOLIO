import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import * as db from "@/server/db";
import { highlights, papers } from "@/server/db/schema";
import { resolvePaperPdfPath, storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { storeClip } from "@/server/clips/storage";
import { librarySession } from "@/server/library-session";
import { annotationToken } from "@/shared/pdf-access";
import { POST } from "@/app/api/reader/discover/route";
import { buildFixturePdf } from "../fixtures/reader-pdf";

let repo: db.Repository, root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "discovery-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("No network");
    }),
  );
  repo = db.openRepository(join(root, "app.db"));
  vi.spyOn(db, "repository").mockReturnValue(repo);
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

async function add(id: string, pages: string[], year = 2020, title = id) {
  repo.db
    .insert(papers)
    .values({
      id,
      title,
      uniqueKey: "title:" + id,
      externalUrl: "https://example.org/" + id,
      publishedAt: year + "-02-12",
    })
    .run();
  await storeAndParsePaperPdf(repo, id, buildFixturePdf(pages));
  return annotationToken(repo.getPaper(id)!)!;
}
function request(input: unknown, session = librarySession) {
  return POST(
    new Request("http://127.0.0.1/api/reader/discover", {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Content-Type": "application/json", "X-Library-Session": session },
    }),
  );
}

it("returns only locally supported physical anchors and fences stale tabs and ABA", async () => {
  const query = "时间间隔建模公式和图表";
  const attachment = await add("events", [
    "Page one",
    "Fig. 2: Distribution of interevent times in the sample.",
  ]);
  await add("measure", [
    "The confidence interval is displayed for the mean.",
    "A control.",
    "The elapsed time enters this function. D(t) = exp(-t) (4)",
  ]);
  expect((await request({ query }, "other")).status).toBe(403);
  const result = await request({ query });
  expect(result.status).toBe(200);
  const { items } = await result.json();
  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ paperId: "events", kind: "figure", page: 2, attachment }),
      expect.objectContaining({ paperId: "measure", kind: "formula", page: 3 }),
    ]),
  );
  expect(items).toHaveLength(2);
  const source = { paperId: "events", page: 2, attachment, kind: "figure" };
  const metadata = repo.getPaper("events")!.metadata;
  repo.db
    .update(papers)
    .set({ metadata: { ...metadata, pdfVersion: 3 } })
    .where(eq(papers.id, "events"))
    .run();
  expect((await request({ query, source })).status).toBe(409);
  expect((await request({ action: "check", source })).status).toBe(409);
  expect(fetch).not.toHaveBeenCalled();
});

it("separates earlier candidates from the article actually cited at this selection", async () => {
  const text = "The gated fusion operator follows the original construction [3].";
  const attachment = await add(
    "new",
    [text, "References", "[3] Rivera. Studying seasonal measurements. 2018."],
    2021,
  );
  await add("prior", ["Gated fusion of two sensor readings was used."], 2016);
  await add("cited", ["An archive of environmental measurements."], 2018, "Studying seasonal measurements");
  await add("later", ["The gated fusion architecture was improved."], 2023);
  const source = { paperId: "new", page: 1, attachment, kind: "text", text };
  const res = await (await request({ source, mode: "origin" })).json();
  expect(res.items.map((i: { relation: string }) => i.relation)).toEqual(["cited", "earlier"]);
  expect(res.items[0].citation).toContain("Rivera");
  expect((await (await request({ source, mode: "later" })).json()).items).toMatchObject([
    { paperId: "later", relation: "later" },
  ]);
  const invented = await (
    await request({ source: { ...source, text: "Other methods [3]." }, mode: "origin" })
  ).json();
  expect(invented.references).toEqual([]);
});

it("uses local image geometry with a gated annotation even without a generated caption", async ({ skip }) => {
  const codec = await import("@napi-rs/canvas").catch(() => null);
  if (!codec) return skip();
  const { createCanvas } = codec;
  const attachment = await add("clipped", ["First", "A local drawing."]);
  const canvas = createCanvas(180, 100);
  const g = canvas.getContext("2d");
  g.fillStyle = "white";
  g.fillRect(0, 0, 180, 100);
  g.fillStyle = "#1554aa";
  for (const y of [16, 64]) for (const x of [10, 70, 130]) g.fillRect(x, y, 36, 20);
  const imagePath = storeClip("clipped", await canvas.encode("png"));
  repo.db
    .insert(highlights)
    .values({
      id: "clip",
      paperId: "clipped",
      page: 2,
      imagePath,
      kind: "area",
      text: "Figure",
      rects: [{ x: 0.1, y: 0.1, width: 0.6, height: 0.55 }],
      annotation: "gated unit",
      color: "#123456",
    })
    .run();
  const res = await (await request({ query: "两路分支门控", scope: "visual" })).json();
  expect(res.items).toMatchObject([{ attachment, clipId: "clip", page: 2, layout: true, rect: { x: 0.1 } }]);
  const source = await (await request({ action: "clip", paperId: "clipped", clipId: "clip" })).json();
  expect(source).toMatchObject({ attachment, page: 2 });
  expect(
    (await request({ action: "check", source: { ...source, rect: { ...source.rect, x: 0.2 } } })).status,
  ).toBe(409);
  expect(res.items[0].imageUrl).toMatch(/^\/api\/papers\/clipped\/highlights\/clip\/image/);
  expect(fetch).not.toHaveBeenCalled();
});

it("passively matches local passages at different physical pages, suppressing weak overlap", async () => {
  await add("old", ["Summary", "The trial was inconclusive.", "Figure 4: Elapsed time decay by age group."]);
  await add("irrelevant", ["Confidence interval of the average participant age."]);
  const attachment = await add("current", [
    "Unrelated introduction.",
    "The time interval determines exponential decay in the observations.",
  ]);
  const source = { paperId: "current", page: 2, attachment, kind: "text" };
  const result = await (await request({ mode: "echo", source })).json();
  expect(result.source.text).toContain("time interval");
  expect(result.items).toMatchObject([{ paperId: "old", page: 3 }]);
  expect((await (await request({ mode: "echo", source: { ...source, page: 1 } })).json()).items).toHaveLength(
    0,
  );
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects public searches without explicit consent or containing private context", async () => {
  const prompt = { action: "public", query: "event intervals" };
  expect((await request(prompt)).status).toBe(400);
  expect((await request({ ...prompt, consent: true, source: { paperId: "old" } })).status).toBe(400);
  expect((await request({ ...prompt, consent: true }, "other")).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});

it("distinguishes local choices in the same paper and grounds transfer in a different domain", async () => {
  const text = "We model the time interval between successive observations.";
  const a = await add("a", [text, "A map of climate observations."], 2021, "Climate observations");
  await add("b", ["Table 2: Estimated recurrence intervals of events."], 2015, "Seismic events");
  await add("c", ["Table 2: Estimated recurrence intervals of events."], 2018, "Climate models");
  const source = { paperId: "a", attachment: a, kind: "selection", page: 1, text };
  const data = await (await request({ source, mode: "transfer" })).json();
  expect(data.items).toMatchObject([{ paperId: "b", field: "Seismic", relation: "different" }]);
  const other = await (
    await request({
      source: { ...source, page: 2, text: "A map of climate observations." },
      mode: "transfer",
    })
  ).json();
  expect(other.items).toHaveLength(0);
});

it("suppresses cached pages after a same-path attachment change and keeps record-only hits distinct", async () => {
  const attachment = await add("transitions", ["Figure 3: Two branches with gated fusion."]);
  const source = { paperId: "transitions", page: 1, attachment, kind: "figure" };
  expect((await request({ action: "check", source })).status).toBe(200);
  writeFileSync(resolvePaperPdfPath(repo.getPaper("transitions")!)!, buildFixturePdf(["Different subject."]));
  expect((await request({ action: "check", source })).status).toBe(409);
  repo.db
    .insert(papers)
    .values({
      id: "record",
      uniqueKey: "title:a",
      title: "Two branches with gated fusion",
      externalUrl: "https://example.org/record",
    })
    .run();
  const result = await (await request({ query: "双分支门控" })).json();
  expect(result.items).toMatchObject([{ paperId: "record", kind: "abstract" }]);
  expect(result.items[0]).not.toHaveProperty("page");
  expect(result.items[0]).not.toHaveProperty("attachment");
  expect((await (await request({ query: "双分支门控", scope: "visual" })).json()).items).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});
