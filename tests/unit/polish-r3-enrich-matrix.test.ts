import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as enrich } from "@/app/api/radar/[id]/enrich/route";
import { POST as translate } from "@/app/api/radar/[id]/translate/route";
import * as db from "@/server/db";
import { directions, papers, radarItems } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  exportMatrix,
  extractMatrix,
  listMatrix,
  updateMatrixRow,
} from "@/server/synthesis/matrix";
import { formatReaderAbstract } from "@/components/reader/abstract-format";
import {
  abstractTranslationKey,
  parseAbstractStructure,
} from "@/shared/abstract-structure";
import { fetchVenueCoverage } from "@/components/tracking";
import { writeCache } from "@/server/social/cache";

let repo: db.Repository;
beforeEach(() => {
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
  vi.stubEnv("AI_API_KEY", "mock");
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
});

it("keeps unfamiliar JATS headings, inline text and paragraph breaks in the reader", () => {
  expect(
    formatReaderAbstract(
      "<jats:sec><jats:title>Evaluation <i>protocol</i></jats:title>" +
        "<jats:p>Re<i><b>test</b></i> &amp;NotEqualTilde; &#x1f680;.</jats:p>" +
        "<jats:p>Second <b>paragraph</b>.</jats:p></jats:sec>" +
        "<jats:sec><jats:title>Results</jats:title><jats:p>F1 was 0.85.</jats:p></jats:sec>",
    ),
  ).toEqual([
    {
      label: "EVALUATION PROTOCOL",
      paragraphs: ["Retest ≂̸ 🚀.", "Second paragraph."],
    },
    { label: "RESULTS", paragraphs: ["F1 was 0.85."] },
  ]);
});
afterEach(() => {
  repo.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function mockCompletion(content: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        choices: [{ message: { content } }],
      }),
    ),
  );
}

async function enrichPaper() {
  const { id } = repo.db
    .insert(radarItems)
    .values({
      uniqueKey: "doi:10.1000/enrich",
      title: "Trade-offs in assessing participants' science explanations",
      externalUrl: "https://example.org/enrich",
      aiTldr: "论文关注科学解释",
    })
    .returning()
    .get();
  const response = await enrich(
    new Request("http://localhost/api/radar/enrich"),
    {
      params: Promise.resolve({ id }),
    },
  );
  expect(response.status).toBe(200);
  return { result: await response.json(), stored: repo.getRadar(id) };
}

it("writes the recovered story when the assessment fields land inside dimensions", async () => {
  // The Round 2 shape, with the result item's closing brace missing before ']'.
  mockCompletion(
    '{"results":[{"index":0,"dimensions":{"taskFit":30,"methodEvidence":30,"verifiableTransfer":12,"headlineZh":"比较模型评估科学解释的取舍","methodZh":{"text":"在多语种查询上比较九种模型"},"findingZh":"微调编码器表现最佳","transferZh":"用相同题目比较模型准确率与标注成本","matchedDirectionIds":[]}]}',
  );
  const { result, stored } = await enrichPaper();
  expect(result.mode).toBe("llm");
  expect(stored?.aiTldr).toBe(
    "比较模型评估科学解释的取舍\n做法：在多语种查询上比较九种模型\n发现：微调编码器表现最佳",
  );
  expect(stored?.aiTransferNote).toBe("用相同题目比较模型准确率与标注成本");
});

it("recovers an aliased, wrapped assessment from a fenced response with surrounding prose", async () => {
  mockCompletion(
    [
      "以下是结构化结果：",
      "```json",
      "｛“data”：｛“result”：｛“paper”：｛“output”：｛“response”：｛“summary”：｛“ai_tldr”：｛“summary”：｛“text”：“比较三类评分模型在相同作答集上的表现”｝｝，“transfer_note”：｛“text”：“同时记录人工标注成本以评估部署取舍”｝，｝｝｝｝｝｝｝",
      "```",
      "参考上面的要点。",
    ].join("\n"),
  );
  const { result, stored } = await enrichPaper();
  expect(result.mode).toBe("llm");
  expect(stored?.aiTldr).toBe("比较三类评分模型在相同作答集上的表现");
  expect(stored?.aiTransferNote).toBe("同时记录人工标注成本以评估部署取舍");
});

it("extracts a plain object between leading and trailing prose", async () => {
  mockCompletion(
    'Here is the assessment: {"tldr":{"text":"评估三种模型的评分精度"},"inspiration":"用人工评分作为校准基准"} Done.',
  );
  const { result, stored } = await enrichPaper();
  expect(result.mode).toBe("llm");
  expect(stored?.aiTldr).toBe("评估三种模型的评分精度");
});

it.each([
  '{"result":{"ai_tldr":{"text":"图分析定位网络中的关键节点"},"ai_transfer_note":{"summary":"与当前研究无直接关联"}}}',
  '{"results":[{"index":0,"ai_tldr":"比较三种模型的评分',
])("falls back to rules without persisting rejected copy", async (content) => {
  mockCompletion(content);
  const { result, stored } = await enrichPaper();
  expect(result.mode).toBe("rules");
  expect(stored?.aiTldr).toBe("");
  expect(stored?.aiTransferNote ?? "").toBe("");
});

it("keeps HTML block boundaries and plain-text paragraphs with LaTeX fallback", () => {
  expect(
    parseAbstractStructure(
      "<div>First <b>block</b> &amp;#233;.<br>Second block &#x2264; 4.</div><p>Last paragraph.</p>",
    ).sections,
  ).toEqual([
    { paragraphs: ["First block é.", "Second block ≤ 4.", "Last paragraph."] },
  ]);
  expect(
    parseAbstractStructure(
      "Abstract:\n\nFirst \\emph{paragraph}。\n\nSecond paragraph reports 3\\%.",
    ).sections,
  ).toEqual([
    { paragraphs: ["First paragraph。", "Second paragraph reports 3%."] },
  ]);
});

it("uses a different translation key when the abstract is completed or edited", () => {
  const original = abstractTranslationKey("paper-1", "Study A");
  expect(abstractTranslationKey("paper-1", "Study A")).toBe(original);
  expect(abstractTranslationKey("paper-1", "Study B")).not.toBe(original);
  expect(abstractTranslationKey("paper-1", "")).not.toBe(original);
  expect(abstractTranslationKey("paper-2", "Study A")).not.toBe(original);
});

it("returns a fresh persisted translation when the original abstract changes", async () => {
  const { id } = repo.db
    .insert(radarItems)
    .values({
      uniqueKey: "doi:10.1000/translation",
      title: "Study of feedback in the field study",
      externalUrl: "https://example.org/translation",
      abstract: "We studied field study feedback.",
    })
    .returning()
    .get();
  writeCache(repo, "abstract_zh:" + id, "已过时的译文。", 100_000);
  const run = async () => {
    const response = await translate(
      new Request("http://localhost/api/radar/translate", { method: "POST" }),
      { params: Promise.resolve({ id }) },
    );
    expect(response.status).toBe(200);
    return response.json();
  };

  mockCompletion("我们研究了检索反馈。");
  await expect(run()).resolves.toEqual({
    translationZh: "我们研究了检索反馈。",
    cached: false,
    mode: "llm",
  });
  await expect(run()).resolves.toEqual({
    translationZh: "我们研究了检索反馈。",
    cached: true,
  });
  expect(fetch).toHaveBeenCalledTimes(1);

  repo.db
    .update(radarItems)
    .set({ abstract: "We measured delayed retention." })
    .where(eq(radarItems.id, id))
    .run();
  mockCompletion("我们测量了延迟保持效果。");
  await expect(run()).resolves.toEqual({
    translationZh: "我们测量了延迟保持效果。",
    cached: false,
    mode: "llm",
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("reuses a matrix snapshot and updates it after paper and custom column writes", async () => {
  const empty = listMatrix(repo);
  const selects = vi.spyOn(repo.db, "select");
  expect(listMatrix(repo)).toEqual(empty);
  expect(selects).not.toHaveBeenCalled();

  const direction = repo.db
    .insert(directions)
    .values({
      name: "Evidence",
      slug: "evidence",
      color: "#445566",
      rubricPrompt: "Evaluate empirical evidence",
      weight: 1,
    })
    .returning()
    .get();
  const paper = repo.db
    .insert(papers)
    .values({
      title: "Original title",
      uniqueKey: "doi:10.1000/matrix",
      externalUrl: "https://example.org/matrix",
    })
    .returning()
    .get();
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
  await extractMatrix(repo, {
    paperIds: [paper.id],
    customColumns: ["Sample"],
  });
  expect(listMatrix(repo).customColumns).toEqual(["Sample"]);
  expect(listMatrix(repo).paperMeta[paper.id]?.title).toBe("Original title");
  expect(listMatrix(repo, direction.id).rows).toEqual([]);

  updateMatrixRow(repo, paper.id, {
    directionId: direction.id,
    methodZh: "手动编辑的方法",
    customValues: { Sample: "45 participants" },
  });
  const filtered = listMatrix(repo, direction.id);
  expect(filtered.rows).toMatchObject([
    { paperId: paper.id, methodZh: "手动编辑的方法" },
  ]);
  expect(filtered.customValues).toEqual({
    [paper.id]: { Sample: "45 participants" },
  });
  await extractMatrix(repo, { paperIds: [paper.id], customColumns: [] });
  expect(listMatrix(repo, direction.id)).toMatchObject({
    customColumns: [],
    customValues: { [paper.id]: {} },
  });

  repo.db
    .update(papers)
    .set({ title: "Updated title" })
    .where(eq(papers.id, paper.id))
    .run();
  expect(exportMatrix(repo, "markdown", direction.id)).toContain(
    "Updated title",
  );
  repo.db.delete(papers).where(eq(papers.id, paper.id)).run();
  expect(listMatrix(repo).rows).toEqual([]);
});

it("invalidates matrix reads after another SQLite connection commits", () => {
  const dir = mkdtempSync(join(tmpdir(), "folio-matrix-cache-"));
  const path = join(dir, "test.sqlite");
  const reader = db.openRepository(path);
  const writer = db.openRepository(path);
  try {
    expect(listMatrix(reader).rows).toEqual([]);
    const paper = writer.db
      .insert(papers)
      .values({
        title: "Added externally",
        uniqueKey: "doi:10.1000/external",
        externalUrl: "https://example.org/external",
      })
      .returning()
      .get();
    updateMatrixRow(writer, paper.id, { problemZh: "研究问题" });
    expect(listMatrix(reader).paperMeta[paper.id]?.title).toBe(
      "Added externally",
    );
    expect(() =>
      reader.db.transaction(() => {
        reader.db
          .update(papers)
          .set({ title: "Rolled back" })
          .where(eq(papers.id, paper.id))
          .run();
        expect(listMatrix(reader).paperMeta[paper.id]?.title).toBe(
          "Rolled back",
        );
        throw new Error("Rollback");
      }),
    ).toThrow("Rollback");
    expect(listMatrix(reader).paperMeta[paper.id]?.title).toBe(
      "Added externally",
    );
  } finally {
    writer.close();
    reader.close();
    rmSync(dir, { force: true, recursive: true });
  }
});

it("keeps coverage loading errors distinct from a successful empty response on retry", async () => {
  const emptyCoverage = {
    items: [],
    summary: {
      totalVenues: 0,
      totalAllVenues: 0,
      coveredVenues: 0,
      unavailableVenues: 0,
      totalMatched: 0,
      missingVenues: 0,
    },
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response("Server error", { status: 500 }))
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json(emptyCoverage)),
  );
  for (let i = 0; i < 3; i++) {
    await expect(
      fetchVenueCoverage("/api/venues/coverage"),
    ).rejects.toBeInstanceOf(Error);
  }
  await expect(fetchVenueCoverage("/api/venues/coverage")).resolves.toEqual(
    emptyCoverage,
  );
});
