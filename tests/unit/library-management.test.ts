import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  GET as listGroups,
  POST as createGroup,
} from "@/app/api/collections/route";
import {
  DELETE as deleteGroup,
  PATCH as renameGroup,
} from "@/app/api/collections/[id]/route";
import { DELETE as removePaper } from "@/app/api/papers/[id]/route";
import { PATCH as updateBatch } from "@/app/api/papers/batch/route";
import { POST as exportCitations } from "@/app/api/papers/batch/export/route";
import { openRepository, repository, type Repository } from "@/server/db";
import { paperInput, radarInput, type Direction, type Paper } from "@/shared";
import { addCollection, listCollections } from "@/app/api/collections/store";
import { updatePaperBatch } from "@/app/api/papers/batch/store";
import {
  computeAvailableYears,
  computeDirectionCounts,
  computeImportanceCounts,
  filterAndSortLibraryPapers,
  paperYearOf,
  toggleTableSort,
  type LibraryFilterCriteria,
} from "@/components/library/library-query";

const dir = mkdtempSync(join(tmpdir(), "folio-library-unit-"));
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const url = "http://localhost/api";
const json = (method: string, body: unknown) =>
  new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const deletion = () => new Request(url, { method: "DELETE" });

beforeAll(() => {
  vi.stubEnv("FOLIO_DB_PATH", join(dir, "api.sqlite"));
  vi.stubEnv("FOLIO_DATA_DIR", dir);
});
afterAll(() => {
  repository().close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function addPaper(
  repo: Repository,
  key: string,
  title = `Learning Study ${key}`,
) {
  return repo.addPaper(
    paperInput.parse({
      title,
      uniqueKey: `title:${key}`,
      authors: ["Ada Lovelace", "Grace Hopper"],
      publishedAt: "2024-09-14",
      doi: `10.5555/${key}`,
      externalUrl: `https://example.org/${key}`,
      metadata: { venueAbbr: "LANGX" },
    }),
  );
}

it("upgrades a pre-collections database with four saved papers on repeated opens", () => {
  const filename = join(dir, "legacy.sqlite");
  const fixture = openRepository(filename);
  const originals = Array.from({ length: 4 }, (_, index) =>
    addPaper(fixture, `legacy-${index}`),
  );
  fixture.db.$client.exec(
    "DROP TABLE paper_collection_items; DROP TABLE paper_collections;",
  );
  fixture.close();

  const firstOpen = openRepository(filename);
  try {
    expect(listCollections(firstOpen)).toEqual([]);
    expect(firstOpen.listPapers()).toHaveLength(4);
    const group = addCollection(firstOpen, "迁移后创建");
    updatePaperBatch(firstOpen, {
      paperIds: [originals[0].id],
      collection: { id: group.id, action: "add" },
    });
  } finally {
    firstOpen.close();
  }
  const secondOpen = openRepository(filename);
  try {
    expect(secondOpen.listPapers()).toHaveLength(4);
    for (const original of originals)
      expect(secondOpen.getPaper(original.id)).toEqual({
        ...original,
        updatedAt: expect.any(String),
      });
    expect(listCollections(secondOpen)).toEqual([
      {
        id: expect.any(String),
        name: "迁移后创建",
        paperIds: [originals[0].id],
      },
    ]);
    expect(
      secondOpen.db.$client.pragma("integrity_check", { simple: true }),
    ).toBe("ok");
    expect(secondOpen.db.$client.pragma("foreign_key_check")).toEqual([]);
  } finally {
    secondOpen.close();
  }
});

it("creates, renames and deletes groups and updates many-to-many memberships atomically", async () => {
  const repo = repository();
  const a = addPaper(repo, "batch-a");
  const b = addPaper(repo, "batch-b");
  const created = await createGroup(json("POST", { name: " 复现项目 " }));
  expect(created.status).toBe(201);
  const first = await created.json();
  expect(first).toEqual({
    id: expect.any(String),
    name: "复现项目",
    paperIds: [],
  });
  expect((await createGroup(json("POST", { name: " " }))).status).toBe(400);
  expect((await createGroup(json("POST", { name: "复现项目" }))).status).toBe(
    409,
  );
  const second = await (
    await createGroup(json("POST", { name: "待引用" }))
  ).json();
  const renamed = await renameGroup(
    json("PATCH", { name: "已纳入" }),
    context(second.id),
  );
  expect(await renamed.json()).toEqual({ id: second.id, name: "已纳入" });

  const changes = {
    paperIds: [a.id, b.id, a.id],
    readStatus: "reading",
    importance: 3,
    collection: { id: first.id, action: "add" },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const updated = await updateBatch(json("PATCH", changes));
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual(
      expect.arrayContaining(
        [a, b].map(({ id }) =>
          expect.objectContaining({ id, readStatus: "reading", importance: 3 }),
        ),
      ),
    );
  }
  expect(
    (
      await updateBatch(
        json("PATCH", {
          ...changes,
          paperIds: [a.id, "missing"],
          importance: 1,
        }),
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await updateBatch(
        json("PATCH", {
          ...changes,
          importance: 1,
          collection: { id: "missing", action: "remove" },
        }),
      )
    ).status,
  ).toBe(404);
  expect(
    (await updateBatch(json("PATCH", { paperIds: [a.id], importance: 4 })))
      .status,
  ).toBe(400);
  expect(repo.getPaper(a.id)?.importance).toBe(3);

  const addSecond = await updateBatch(
    json("PATCH", {
      paperIds: [a.id],
      collection: { id: second.id, action: "add" },
    }),
  );
  expect(addSecond.status).toBe(200);
  expect(await (await listGroups()).json()).toEqual(
    expect.arrayContaining([
      { id: first.id, name: "复现项目", paperIds: [a.id, b.id].sort() },
      { id: second.id, name: "已纳入", paperIds: [a.id] },
    ]),
  );
  const unlink = await updateBatch(
    json("PATCH", {
      paperIds: [a.id],
      collection: { id: first.id, action: "remove" },
    }),
  );
  expect(unlink.status).toBe(200);
  expect(
    listCollections(repo).find(({ id }) => id === first.id)?.paperIds,
  ).toEqual([b.id]);
  expect((await deleteGroup(deletion(), context(second.id))).status).toBe(200);
  expect((await deleteGroup(deletion(), context(second.id))).status).toBe(404);
  expect(listCollections(repo)).toEqual([
    { id: first.id, name: "复现项目", paperIds: [b.id] },
  ]);
  expect(repo.getPaper(a.id)?.readStatus).toBe("reading");
  expect(repo.getPaper(b.id)?.importance).toBe(3);
  expect(repo.db.$client.pragma("foreign_key_check")).toEqual([]);
});

it("removes a saved paper and its memberships and returns its source to triage", async () => {
  const repo = repository();
  const radar = repo.addRadar(
    radarInput.parse({
      title: "Bookmark to remove",
      uniqueKey: "title:remove-fixture",
      authors: [],
      externalUrl: "https://example.org/remove-fixture",
    }),
  );
  repo.triage(radar.id, "saved");
  const paper = repo.listPapers().find((row) => row.radarItemId === radar.id)!;
  const group = addCollection(repo, "移出收藏测试");
  updatePaperBatch(repo, {
    paperIds: [paper.id],
    collection: { id: group.id, action: "add" },
  });
  expect((await removePaper(deletion(), context(paper.id))).status).toBe(200);
  expect(repo.getPaper(paper.id)).toBeUndefined();
  expect(repo.getRadar(radar.id)?.triageStatus).toBe("new");
  expect(
    listCollections(repo).find(({ id }) => id === group.id)?.paperIds,
  ).toEqual([]);
});

it("exports selected papers in order with distinct BibTeX keys and a Markdown citation list", async () => {
  const repo = repository();
  const a = addPaper(repo, "cites-a", "Learning with {Feedback}");
  const b = addPaper(repo, "cites-b", "Learning in Context");
  const response = await exportCitations(
    json("POST", { paperIds: [b.id, a.id, a.id], format: "bibtex" }),
  );
  expect(response.status).toBe(200);
  const { content } = await response.json();
  expect(content).toMatch(/^@article\{lovelace2024learning,/);
  expect(content).toContain("@article{lovelace2024learning-2,");
  expect(content).toContain("title = {{Learning with \\{Feedback\\}}}");
  expect(content).toContain("author = {Ada Lovelace and Grace Hopper}");
  expect(content).toContain("year = {2024}");
  expect(content).toContain("journal = {LANGX}");
  expect(content).toContain("doi = {10.5555/cites-a}");
  expect(content.match(/^@article/gm)).toHaveLength(2);
  const markdown = await exportCitations(
    json("POST", { paperIds: [b.id], format: "markdown" }),
  );
  expect(await markdown.json()).toEqual({
    content:
      "- **Learning in Context** · Ada Lovelace, Grace Hopper · 2024 · DOI 10.5555/cites-b\n",
  });
  expect(
    (
      await exportCitations(
        json("POST", { paperIds: ["missing"], format: "bibtex" }),
      )
    ).status,
  ).toBe(404);
});

it("filters, facets, and sorts library papers by year, direction, importance, and title", () => {
  const directions: Direction[] = [
    {
      id: "dir-cd",
      slug: "cd",
      name: "图分析 (GA)",
      color: "#0066cc",
      keywords: [],
      exclude: [],
      rubricPrompt: "",
      weight: 1,
      enabled: true,
    },
    {
      id: "dir-kt",
      slug: "kt",
      name: "信息检索 (IR)",
      color: "#4f46e5",
      keywords: [],
      exclude: [],
      rubricPrompt: "",
      weight: 1,
      enabled: true,
    },
    {
      id: "dir-ai",
      slug: "ai",
      name: "大模型推理与智能体",
      color: "#15803d",
      keywords: [],
      exclude: [],
      rubricPrompt: "",
      weight: 1,
      enabled: true,
    },
  ];
  const directionMap = new Map(directions.map((d) => [d.id, d]));

  const makePaper = (overrides: Partial<Paper> & { id: string }): Paper => ({
    id: overrides.id,
    radarItemId: null,
    uniqueKey: `key:${overrides.id}`,
    title: overrides.title ?? `Paper ${overrides.id}`,
    authors: ["Ada Lovelace"],
    abstract: "",
    publishedAt:
      overrides.publishedAt === undefined
        ? "2025-01-01"
        : overrides.publishedAt,
    doi: null,
    arxivId: null,
    externalUrl: null,
    oaPdfUrl: null,
    pdfStatus: overrides.pdfStatus ?? "none",
    pdfPath: null,
    parsedMdPath: null,
    briefMd: null,
    transferMd: null,
    citationCount: null,
    readStatus: overrides.readStatus ?? "unread",
    readProgress: 0,
    importance: overrides.importance ?? 2,
    directionIds: overrides.directionIds ?? [],
    metadata: overrides.metadata ?? {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  const sample: Paper[] = [
    makePaper({
      id: "p1",
      title: "Beta Graph Analysis",
      publishedAt: "2024-06-01",
      importance: 1,
      directionIds: ["dir-cd"],
      pdfStatus: "ready",
      readStatus: "unread",
    }),
    makePaper({
      id: "p2",
      title: "Alpha Information Retrieval",
      publishedAt: "2026-02-15",
      importance: 3,
      directionIds: ["dir-kt"],
      pdfStatus: "none",
      readStatus: "reading",
    }),
    makePaper({
      id: "p3",
      title: "Gamma Agentic Reasoning",
      publishedAt: "2025-11-10",
      importance: 2,
      directionIds: ["dir-ai"],
      pdfStatus: "failed",
      readStatus: "unread",
    }),
    makePaper({
      id: "p4",
      title: "Delta Unclassified Undated",
      publishedAt: null,
      importance: 3,
      directionIds: [],
      pdfStatus: "ready",
      readStatus: "read",
    }),
  ];

  const baseCriteria: LibraryFilterCriteria = {
    statusFilter: "all",
    collectionPaperIds: null,
    directionFilter: "",
    importanceFilter: "all",
    yearFilter: "all",
    pdfFilter: "all",
    explicitlyEditedIds: new Set(),
  };

  expect(paperYearOf(sample[1]!)).toBe("2026");
  expect(paperYearOf(sample[3]!)).toBeNull();

  // Year sort: desc puts newest first, missing years last; asc puts oldest first, missing years still last
  expect(
    filterAndSortLibraryPapers(
      sample,
      baseCriteria,
      "year",
      "desc",
      directionMap,
    ).map((p) => p.id),
  ).toEqual(["p2", "p3", "p1", "p4"]);
  expect(
    filterAndSortLibraryPapers(
      sample,
      baseCriteria,
      "year",
      "asc",
      directionMap,
    ).map((p) => p.id),
  ).toEqual(["p1", "p3", "p2", "p4"]);

  // Importance sort: desc 3 -> 1 (tie-break year desc), asc 1 -> 3
  expect(
    filterAndSortLibraryPapers(
      sample,
      baseCriteria,
      "importance",
      "desc",
      directionMap,
    ).map((p) => p.id),
  ).toEqual(["p2", "p4", "p3", "p1"]);
  expect(
    filterAndSortLibraryPapers(
      sample,
      baseCriteria,
      "importance",
      "asc",
      directionMap,
    ).map((p) => p.id),
  ).toEqual(["p1", "p3", "p2", "p4"]);

  // Direction sort: unassigned paper stays last in both directions
  const dirAsc = filterAndSortLibraryPapers(
    sample,
    baseCriteria,
    "direction",
    "asc",
    directionMap,
  ).map((p) => p.id);
  const dirDesc = filterAndSortLibraryPapers(
    sample,
    baseCriteria,
    "direction",
    "desc",
    directionMap,
  ).map((p) => p.id);
  expect(dirAsc[3]).toBe("p4");
  expect(dirDesc[3]).toBe("p4");
  expect(dirAsc.slice(0, 3)).toEqual([...dirDesc.slice(0, 3)].reverse());

  // Title sort
  expect(
    filterAndSortLibraryPapers(
      sample,
      baseCriteria,
      "title",
      "asc",
      directionMap,
    ).map((p) => p.id),
  ).toEqual(["p2", "p1", "p4", "p3"]);

  // Faceted counts keep sibling options visible when filtering by one dimension
  const years = computeAvailableYears(sample, {
    ...baseCriteria,
    yearFilter: "2026",
  });
  expect(years).toEqual([
    { year: "2026", count: 1 },
    { year: "2025", count: 1 },
    { year: "2024", count: 1 },
  ]);
  expect(computeImportanceCounts(sample, baseCriteria)).toEqual({
    1: 1,
    2: 1,
    3: 2,
  });
  expect(computeDirectionCounts(sample, baseCriteria).get("dir-cd")).toBe(1);

  // Combined multi-dimensional filter
  expect(
    filterAndSortLibraryPapers(
      sample,
      {
        ...baseCriteria,
        statusFilter: "unread",
        yearFilter: "2025",
        pdfFilter: "none",
      },
      "saved",
      "desc",
      directionMap,
    ).map((p) => p.id),
  ).toEqual(["p3"]);

  // Table header sort toggle behavior
  expect(toggleTableSort("saved", "desc", "year")).toEqual({
    field: "year",
    dir: "desc",
  });
  expect(toggleTableSort("year", "desc", "year")).toEqual({
    field: "year",
    dir: "asc",
  });
  expect(toggleTableSort("year", "asc", "direction")).toEqual({
    field: "direction",
    dir: "asc",
  });
});
