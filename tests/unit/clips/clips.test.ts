import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as exportPaper } from "@/app/api/papers/[id]/export/route";
import { DELETE as deleteHighlight } from "@/app/api/papers/[id]/highlights/[highlightId]/route";
import { GET as getImage } from "@/app/api/papers/[id]/highlights/[highlightId]/image/route";
import { POST as createArea } from "@/app/api/papers/[id]/highlights/area/route";
import { MAX_CLIP_BYTES, storeClip } from "@/server/clips/storage";
import { storeAndParsePaperPdf } from "@/server/pipeline/pdf";
import { annotationToken } from "@/shared/pdf-access";
import { buildFixturePdf } from "../../fixtures/reader-pdf";
import { repository } from "@/server/db";
import { librarySession } from "@/server/library-session";
import { highlights, notes, papers } from "@/server/db/schema";
import { annotationMarkdown } from "@/components/reader/annotation-format";
import { highlight, paperInput, type Highlight } from "@/shared";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZEAAAAASUVORK5CYII=",
  "base64",
);
const webp = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
);
const rect = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
const origin = "http://localhost:13210";
let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "folio-clip-unit-"));
  vi.stubEnv("FOLIO_DATA_DIR", dataDir);
  vi.stubEnv("FOLIO_DB_PATH", ":memory:");
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function createPaper() {
  const repo = repository();
  const { id } = repo.addPaper(
    paperInput.parse({
      uniqueKey: `doi:10.1000/${randomUUID()}`,
      title: 'Results: "robust" #1',
      authors: ["Li: Mei", "Anne # Lee"],
      externalUrl: "https://example.org/paper",
      publishedAt: "2025-01-10",
      doi: "10.1000/ob",
      metadata: { venueAbbr: "A: B" },
    }),
  );
  return (await storeAndParsePaperPdf(repo, id, buildFixturePdf(["First", "Second"]))).paper;
}

function context(id: string, highlightId: string) {
  return { params: Promise.resolve({ id, highlightId }) };
}

function upload(
  id: string,
  bytes: Buffer,
  fields: Record<string, string> = {},
) {
  const data = new FormData();
  const paper = repository().getPaper(id);
  if (paper) data.set("attachment", annotationToken(paper)!);
  data.set(
    "image",
    new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }),
    "untrusted-name.jpg",
  );
  for (const [key, value] of Object.entries({
    page: "1",
    rects: JSON.stringify([rect]),
    ...fields,
  }))
    data.set(key, value);
  return createArea(
    new Request(`${origin}/upload`, { method: "POST", body: data }),
    { params: Promise.resolve({ id }) },
  );
}

function readImage(highlight: Pick<Highlight, "paperId" | "id">) {
  return getImage(
    new Request(`${origin}/image`, { headers: { "X-Library-Session": librarySession } }),
    context(highlight.paperId, highlight.id),
  );
}

it.each([
  ["png", png],
  ["webp", webp],
] as const)(
  "stores a %s clip atomically and streams its bytes",
  async (extension, bytes) => {
    const paper = await createPaper();
    const response = await upload(paper.id, bytes, { annotation: "解释图例" });
    expect(response.status).toBe(201);
    const created = highlight.parse(await response.json());
    expect(created).toMatchObject({
      kind: "area",
      paperId: paper.id,
      page: 1,
      rects: [rect],
      text: "",
      color: "#93C5FD",
      annotation: "解释图例",
    });
    expect(created.imagePath).toMatch(
      new RegExp(`^clips/${paper.id}/[a-f0-9-]{36}\\.${extension}$`),
    );
    const file = join(dataDir, created.imagePath!);
    expect(readFileSync(file)).toEqual(bytes);
    expect(readdirSync(join(dataDir, "clips", paper.id))).toHaveLength(1);
    const streamed = await readImage(created);
    expect(streamed.status).toBe(200);
    expect(streamed.headers.get("Content-Type")).toBe(`image/${extension}`);
    expect(streamed.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await getImage(
      new Request(`${origin}/image`), context(paper.id, created.id),
    )).status).toBe(403);
    expect(Buffer.from(await streamed.arrayBuffer())).toEqual(bytes);
    expect(
      (await readImage({ ...created, paperId: (await createPaper()).id })).status,
    ).toBe(404);
    const deletion = await deleteHighlight(
      new Request(`${origin}/highlight`, { method: "DELETE" }),
      context(paper.id, created.id),
    );
    expect(deletion.status).toBe(200);
    expect(
      repository()
        .db.select()
        .from(highlights)
        .where(eq(highlights.id, created.id))
        .get(),
    ).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    expect((await readImage(created)).status).toBe(404);
  },
);

it("rejects malformed multipart submissions, invalid normalized rects, and traversal", async () => {
  const { id } = await createPaper();
  expect((await upload(id, Buffer.from("GIF89a"))).status).toBe(400);
  expect(
    (await upload(id, Buffer.concat([png, Buffer.alloc(MAX_CLIP_BYTES)])))
      .status,
  ).toBe(400);
  expect((await upload(id, png, { page: "0" })).status).toBe(400);
  expect((await upload(id, png, { page: "1.5" })).status).toBe(400);
  for (const invalid of [
    { ...rect, x: -0.1 },
    { ...rect, y: 0.9 },
    { ...rect, width: 0 },
  ]) {
    expect(
      (await upload(id, png, { rects: JSON.stringify([invalid]) })).status,
    ).toBe(400);
  }
  expect((await upload(id, png, { rects: "[oops" })).status).toBe(400);
  expect((await upload("../escape", png)).status).toBe(400);
  expect((await upload(randomUUID(), png)).status).toBe(404);
  expect(() => storeClip("/tmp", png)).toThrow();
  expect(existsSync(join(dataDir, "clips"))).toBe(false);
});

it("blocks unsafe stored paths and symlink targets when serving clips", async () => {
  const { id } = await createPaper();
  const created = highlight.parse(await (await upload(id, png)).json());
  const updatePath = (imagePath: string) =>
    repository()
      .db.update(highlights)
      .set({ imagePath })
      .where(eq(highlights.id, created.id))
      .run();
  for (const unsafe of [
    "../external.png",
    "/tmp/external.png",
    "clips/../external.png",
  ]) {
    updatePath(unsafe);
    expect((await readImage(created)).status).toBe(404);
  }
  const external = join(dataDir, "external.png");
  writeFileSync(external, png);
  const symlinkPath = `clips/${id}/${randomUUID()}.png`;
  symlinkSync(external, join(dataDir, symlinkPath));
  updatePath(symlinkPath);
  expect((await readImage(created)).status).toBe(404);
});

it("removes the stored image when inserting its database row fails", async () => {
  const { id } = await createPaper();
  const db = repository().db;
  db.run(
    sql.raw(
      "CREATE TRIGGER reject_area_clip BEFORE INSERT ON highlights WHEN NEW.kind = 'area' BEGIN SELECT RAISE(ABORT, 'reject area'); END",
    ),
  );
  try {
    expect((await upload(id, png)).status).toBe(409);
    expect(readdirSync(join(dataDir, "clips", id))).toEqual([]);
    expect(
      db.select().from(highlights).where(eq(highlights.paperId, id)).all(),
    ).toEqual([]);
  } finally {
    db.run(sql.raw("DROP TRIGGER reject_area_clip"));
  }
});

it("exports Obsidian frontmatter, structured notes, AI brief and semantic clips", async () => {
  const { id } = await createPaper();
  const db = repository().db;
  db.update(papers)
    .set({ briefMd: "AI 简报正文", transferMd: "迁移视角正文" })
    .where(eq(papers.id, id))
    .run();
  const created = highlight.parse(
    await (
      await upload(id, webp, {
        page: "2",
        label: "图 1",
        annotation: "图表批注",
      })
    ).json(),
  );
  db.insert(notes)
    .values({
      paperId: id,
      title: "研究笔记",
      markdown: `### 研究问题\n\n${annotationMarkdown(created)}`,
    })
    .run();
  for (const color of ["#FDE047", "#86EFAC", "#93C5FD", "#FCA5A5"]) {
    db.insert(highlights)
      .values({
        paperId: id,
        page: 1,
        rects: [rect],
        text: `高亮 ${color}`,
        color,
      })
      .run();
  }
  const response = await exportPaper(
    new Request(`${origin}/export?format=obsidian`),
    { params: Promise.resolve({ id }) },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toMatch(/\.md"$/);
  const markdown = await response.text();
  const header = /^---\n([\s\S]+?)\n---\n/.exec(markdown)?.[1];
  const yaml = createRequire(import.meta.url)("js-yaml") as {
    load: (yaml: string) => unknown;
  };
  expect(yaml.load(header ?? "")).toEqual({
    title: 'Results: "robust" #1',
    authors: ["Li: Mei", "Anne # Lee"],
    venue: "A: B",
    year: 2025,
    citekey: expect.any(String),
    doi: "10.1000/ob",
    tags: ["folio", "paper"],
  });
  for (const section of [
    "核心结论",
    "方法设计",
    "实验数据",
    "局限与疑问",
    "图表与公式剪藏",
  ]) {
    expect(markdown).toContain(`## ${section}\n`);
  }
  expect(markdown).toContain("### 研究问题");
  expect(markdown).toContain("AI 简报正文");
  expect(markdown).toContain("迁移视角正文");
  expect(markdown).toContain("[p.2] 图 1");
  expect(markdown).toContain("图表批注");
  expect(markdown).toContain(
    `![图表剪藏 p.2](${origin}/api/papers/${id}/highlights/${created.id}/image)`,
  );
});
