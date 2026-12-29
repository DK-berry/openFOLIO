import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as db from "@/server/db";
import { papers } from "@/server/db/schema";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { librarySession } from "@/server/library-session";
import { annotationToken } from "@/shared/pdf-access";
import { POST } from "@/app/api/reader/regions/route";
import { POST as interpret, GET as settings } from "@/app/api/reader/regions/interpret/route";
import { visualResult, projectInsight } from "@/server/reader-regions/interpret";
import * as captions from "@/server/gallery/captions";
import { POST as storeClip } from "@/app/api/papers/[id]/highlights/area/route";
import { buildFixturePdf } from "../fixtures/reader-pdf";

let repo: db.Repository, root: string;
const origin = "http://127.0.0.1/api/reader/regions";
const headers = { "X-Library-Session": librarySession, "Content-Type": "application/json" };
const rect = { x: 0.05, y: 0.05, width: 0.75, height: 0.24 };
const request = (input: unknown, tail = "") =>
  new Request(origin + tail, { method: "POST", headers, body: JSON.stringify(input) });
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "region-pages-")));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("offline");
    }),
  );
  repo = db.openRepository(join(root, "app.db"), { bare: true });
  vi.spyOn(db, "repository").mockReturnValue(repo);
  repo.db
    .insert(papers)
    .values({
      id: "one",
      uniqueKey: "title:one",
      title: "Physical material",
      externalUrl: "https://example.org/one",
    })
    .run();
});
afterEach(() => {
  repo.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { force: true, recursive: true });
});

it("checks library, bounds and version before returning physical material", async () => {
  const { paper } = await storeAndParsePaperPdf(
    repo,
    "one",
    buildFixturePdf(["A different page", "Equation section"], undefined, {
      2: "BT /F1 13 Tf 201 675 Td (h = m + b) Tj ET",
    }),
  );
  const q = { paperId: "one", page: 2, attachment: annotationToken(paper), rect, kind: "formula" };
  expect((await POST(new Request(origin, { method: "POST" }))).status).toBe(403);
  expect((await POST(request({ ...q, page: 3 }))).status).toBe(409);
  expect((await POST(request({ ...q, rect: { ...rect, height: 3 } }))).status).toBe(400);
  const response = await POST(request(q));
  expect(response.headers.get("cache-control")).toBe("no-store");
  const result = await response.json();
  expect(result.regions[0].text).toContain("h = m + b");
  expect(result.regions[0].text).not.toContain("A different page");
  expect(result.regions[0].symbols.some((s: { text: string }) => s.text === "h")).toBe(true);
  expect((await POST(request(q, "?verify"))).status).toBe(200);
  repo.db
    .update(papers)
    .set({ metadata: { ...paper.metadata, pdfVersion: Number(paper.metadata.pdfVersion) + 2 } })
    .where(eq(papers.id, "one"))
    .run();
  for (const suffix of ["", "?verify"]) expect((await POST(request(q, suffix))).status).toBe(409);
  expect(fetch).not.toHaveBeenCalled();
});
it("accepts large files and rejects replacement bytes after a cache hit", async () => {
  const pdf = buildFixturePdf(["Physical data"], undefined, {
    1: "%" + " ".repeat(8 * 1024 * 1024) + "\n",
  });
  const { paper } = await storeAndParsePaperPdf(repo, "one", pdf);
  const q = { paperId: "one", page: 1, attachment: annotationToken(paper), rect };
  expect((await POST(request(q))).status).toBe(200);
  expect((await POST(request(q))).status).toBe(200);
  writeFileSync(paper.pdfPath!, buildFixturePdf(["Different data"]));
  expect((await POST(request(q))).status).toBe(409);
  expect((await POST(request(q, "?verify"))).status).toBe(409);
}, 15000);
it("requires explicit consent, and does not use the network in offline mode", async () => {
  const { paper } = await storeAndParsePaperPdf(repo, "one", buildFixturePdf(["Physical data"]));
  const q = {
    paperId: "one",
    page: 1,
    attachment: annotationToken(paper),
    kind: "figure",
    rect,
    recipient: "f".repeat(64),
    depth: "intro",
    image: readFileSync("extensions/folio-connector/icons/folio-32.png").toString("base64"),
  };
  expect(await (await settings(new Request(origin, { headers }))).json()).toEqual({ recipient: null });
  expect((await interpret(request(q))).status).toBe(400);
  expect((await interpret(request({ ...q, consent: true, image: "a".repeat(90) }))).status).toBe(400);
  expect(await (await interpret(request({ ...q, consent: true }))).json()).toEqual({ unavailable: true });
  expect(fetch).not.toHaveBeenCalled();
});
it("rejects unsupported edges, coordinates and ragged vision output", () => {
  const c = { text: "a", rect };
  expect(visualResult.safeParse({ intuition: "", edges: [{ from: 1, to: 99 }] }).success).toBe(false);
  expect(
    visualResult.safeParse({
      intuition: "",
      grid: [
        [c, c],
        [c, c, c],
      ],
    }).success,
  ).toBe(false);
  expect(
    visualResult.safeParse({ intuition: "", grid: [[c, { ...c, rect: { ...rect, y: 1 } }]] }).success,
  ).toBe(false);
  const parsed = visualResult.parse({
    intuition: "",
    grid: [
      [c, c],
      [c, { text: "—", rect }],
    ],
  });
  const projection = projectInsight(parsed, rect);
  expect(projection.transcription?.rows[0][1].value).toBeNull();
  expect(projection.transcription?.rows[0][1].rect?.x).toBeCloseTo(rect.x + rect.width * rect.x);
});

it("stores a checked original in the gallery without queuing a caption request", async () => {
  const { paper } = await storeAndParsePaperPdf(repo, "one", buildFixturePdf(["Measurements"]));
  const schedule = vi.spyOn(captions, "scheduleCaption").mockImplementation(() => {});
  const form = new FormData();
  form.set(
    "image",
    new Blob([new Uint8Array(readFileSync("extensions/folio-connector/icons/folio-32.png"))]),
    "clip.png",
  );
  form.set("attachment", annotationToken(paper)!);
  form.set("page", "1");
  form.set("rects", JSON.stringify([rect]));
  form.set("label", "A printed caption");
  form.set("localOnly", "1");
  const response = await storeClip(
    new Request(origin, { method: "POST", headers: { "X-Library-Session": librarySession }, body: form }),
    { params: Promise.resolve({ id: "one" }) },
  );
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ text: "A printed caption", page: 1, rects: [rect] });
  expect(schedule).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
