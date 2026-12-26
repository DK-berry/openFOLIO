import { afterEach, expect, it, vi } from "vitest";
import { openRepository } from "@/server/db";
import { paperInput } from "@/shared";
import { pageText, quoteRange } from "@/shared/reader-source";
import { qaStreamEventSchema } from "@/shared/qa-stream";
import { answerPaperQuestion, generatePaperBrief } from "@/server/ai/reader";
import type { ParsedDocument } from "@/server/pipeline/pdf";

const sha256 = "a".repeat(64);
const repo = openRepository(":memory:");
const paper = {
  ...repo.addPaper(
    paperInput.parse({
      uniqueKey: "title:sample",
      title: "A controlled comparison",
      abstract: "Information from the abstract only.",
      authors: [],
      externalUrl: "https://example.test/sample",
    }),
  ),
  pdfStatus: "ready" as const,
  metadata: { pdfSha256: sha256 },
};
repo.close();

const truth = "There was no significant difference.";
const hidden = "Only at the beginning of this long page.";
const unrelated = "This paragraph was not retrieved.";
const document: ParsedDocument = {
  paperId: paper.id,
  sha256,
  parser: "pdftotext",
  extractedAt: new Date().toISOString(),
  pageCount: 5,
  pages: [
    {
      page: 1,
      text:
        hidden +
        " Filler.".repeat(550) +
        " " +
        truth +
        " Independent observations.",
    },
    { page: 2, text: "Repeated phrase. Repeated phrase." },
    { page: 3, text: "Difference: −0.2." },
    { page: 4, text: "Fourth page." },
    { page: 5, text: unrelated },
  ],
};
const base = {
  paper,
  parsed: document,
  question: "significant difference",
  useLlm: false,
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("checks complete proposals against the exact request, never an entire page or the question", async () => {
  vi.stubEnv("AI_API_KEY", "fixture");
  vi.stubEnv("AI_BASE_URL", "https://example.test/v1");
  vi.stubEnv("FOLIO_DISABLE_LLM", "0");
  const proposals = [
    { page: 1, quote: hidden },
    { page: 5, quote: unrelated },
    { page: 2, quote: truth },
    { page: 0, quote: truth },
    { page: 1.1, quote: truth },
    { page: 1, quote: truth + " invented continuation" },
    { page: "1", quote: truth, context: { before: "fake", after: "fake" } },
    { page: 1, quote: truth.replace("was", "was\n") },
  ];
  const fetchMock = vi.fn().mockResolvedValue(
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              answer: "【已证实】差异显著 [p.1]。",
              citations: proposals,
            }),
          },
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const result = await answerPaperQuestion({
    ...base,
    useLlm: true,
    selectedText: "A fabricated selection.",
    selectedPage: 1,
  });
  const body = JSON.parse(fetchMock.mock.calls[0][1].body);
  const prompt = JSON.parse(body.messages.at(-1).content);
  expect(prompt.selected_passage).toBeNull();
  expect(prompt.relevant_pages[0].text).toContain(truth);
  expect(prompt.relevant_pages[0].text).not.toContain(hidden);
  expect(prompt.relevant_pages).toHaveLength(4);
  expect(result).toMatchObject({
    answer: "差异显著 [p.1]。",
    mode: "llm",
    source: { paperId: paper.id, pdfSha256: sha256, pages: [1, 3, 2, 4] },
    omittedCitations: 7,
    citations: [
      {
        page: 1,
        quote: truth,
        context: { after: " Independent observations." },
      },
    ],
  });
  expect(result.citations[0].context?.before).not.toContain("fake");
  expect(
    qaStreamEventSchema.parse({ type: "done", result, turnId: "ok" }),
  ).toMatchObject({ result });
});

it("recovers late selections but never promotes unverified input or guesses the first page", async () => {
  const selected = await answerPaperQuestion({
    ...base,
    selectedText: truth,
    selectedPage: 1,
  });
  expect(selected.selection).toMatchObject({ page: 1, quote: truth });
  expect(selected.citations[0]).toEqual(selected.selection);
  expect(selected.answer).not.toContain("已证实");
  for (const selectedPage of [undefined, 2, 42]) {
    const result = await answerPaperQuestion({
      ...base,
      selectedText: hidden,
      selectedPage,
    });
    expect(result.selection).toBeUndefined();
    expect(result.citations.some((c) => c.quote === hidden)).toBe(false);
  }
  for (const selectedText of ["Repeated phrase.", "phrase"]) {
    const result = await answerPaperQuestion({
      ...base,
      selectedText,
      selectedPage: 2,
    });
    expect(result.selection?.quote).toBe(selectedText);
    expect(result.selection?.context).toBeUndefined();
  }
});

it("treats missing, cross-paper, outdated or inconsistent page data as metadata only", async () => {
  for (const parsed of [
    null,
    { ...document, paperId: "other" },
    { ...document, sha256: "b".repeat(64) },
    { ...document, pageCount: 1 },
    { ...document, pages: document.pages.map((p) => ({ ...p, page: 1 })) },
    { ...document, pages: document.pages.map((p) => ({ ...p, text: "" })) },
  ]) {
    const result = await answerPaperQuestion({
      ...base,
      parsed,
      selectedText: truth,
      selectedPage: 1,
    });
    expect(result).toMatchObject({ source: null, citations: [] });
    expect(result.answer).not.toMatch(/\[p\.|已证实/);
    const brief = await generatePaperBrief({ ...base, parsed });
    expect(brief).toMatchObject({ source: null, parsedPagesCount: 0 });
  }
});

it("maps PDF layout differences back to raw UTF-16 without losing signs or case", () => {
  const raw = "😀 Before. The ofﬁce ob-\nserved −2.3 units . Next.";
  const quote = "The office observed −2.3 units.";
  const cite = { page: 1, quote, context: { before: "", after: "" } };
  const range = quoteRange(raw, cite)!;
  expect(raw.slice(range.start, range.end)).toBe(
    "The ofﬁce ob-\nserved −2.3 units .",
  );
  expect(pageText("跨\n行文字")).toBe("跨行文字");
  for (const variant of [
    quote.replace("−", ""),
    quote.toLowerCase(),
    quote.replace("office observed", "officeobserved"),
  ])
    expect(quoteRange(raw, { ...cite, quote: variant })).toBeNull();
  expect(quoteRange(raw, { page: 1, quote })).toBeNull();
  expect(quoteRange(raw + raw, cite)).toBeNull();
  const repeated = raw + "Unique context. " + quote;
  expect(
    quoteRange(repeated, {
      ...cite,
      context: { before: "Unique context. ", after: "" },
    })?.start,
  ).toBe(repeated.lastIndexOf(quote));
});

const boundaries =
  "The intervention was ineffective overall. Change: −12% from baseline. Growth: +112.75% over time. 结果显示浓度下降，记录了完整数据。";
it.each(["JSON", "SSE"])(
  "rejects partial words, signs and decimals in %s answers",
  async (format) => {
    vi.stubEnv("AI_API_KEY", "fixture");
    vi.stubEnv("AI_BASE_URL", "https://example.test/v1");
    vi.stubEnv("FOLIO_DISABLE_LLM", "0");
    const valid = [
      "ineffective overall",
      "−12% from baseline",
      "+112.75% over time",
      "显示浓度下降",
    ];
    const invalid = [
      "effective overall",
      "12% from baseline",
      "12.75% over time",
      "75% over time",
    ];
    const content = JSON.stringify({
      answer: "Comparison",
      citations: [...invalid, ...valid].map((quote) => ({ page: 1, quote })),
    });
    const stream = format === "SSE";
    const parts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        stream
          ? new Response(
              "data: " +
                JSON.stringify({ choices: [{ delta: { content } }] }) +
                "\n\ndata: [DONE]\n\n",
              { headers: { "content-type": "text/event-stream" } },
            )
          : Response.json({ choices: [{ message: { content } }] }),
      ),
    );
    const result = await answerPaperQuestion({
      ...base,
      parsed: {
        ...document,
        pageCount: 1,
        pages: [{ page: 1, text: boundaries }],
      },
      useLlm: true,
      onText: stream ? (text) => parts.push(text) : undefined,
    });
    expect(result.mode).toBe("llm");
    if (stream) expect(parts.join("")).toBe("Comparison");
    expect(result.citations.map((c) => c.quote)).toEqual(valid);
    expect(result.omittedCitations).toBe(4);
  },
);

it("checks the same boundaries in PDF text, including old saved context", () => {
  const context = { before: "", after: "" };
  const text = boundaries + " Found - 12.50% fewer. 结果为12%而非其他数值。";
  for (const quote of [
    "effective overall",
    "ineffect",
    "12% from baseline",
    "112.75%",
    "12.75%",
    "75% over time",
    "+112",
    "- 12.5",
    "12.50% fewer",
    "50% fewer",
    ".75% over time",
    "+112.",
    "−12",
  ]) {
    expect(quoteRange(text, { quote, context, page: 1 }), quote).toBeNull();
  }
  for (const quote of [
    "ineffective",
    "−12%",
    "+112.75%",
    "显示浓度",
    "12%而非其他数值",
    "- 12.50%",
  ]) {
    const range = quoteRange(text, { quote, context, page: 1 })!;
    expect(text.slice(range.start, range.end)).toBe(quote);
  }
});

it("retains the selected page and a whole quote when the preview ends inside a word", async () => {
  const selectedText =
    "Unique observation. " +
    "Controlled trials measured sample variation. ".repeat(6).trim() +
    " Final conclusion.";
  const pages = Array.from({ length: 5 }, (_, n) => ({
    page: n + 1,
    text: n < 4 ? truth.repeat(4) : selectedText,
  }));
  const result = await answerPaperQuestion({
    ...base,
    parsed: { ...document, pages },
    selectedPage: 5,
    selectedText,
  });
  expect(result.source?.pages[0]).toBe(5);
  expect(result.selection?.page).toBe(5);
  expect(result.citations[0]).toEqual(result.selection);
  expect(quoteRange(selectedText, result.selection!)).not.toBeNull();
});
