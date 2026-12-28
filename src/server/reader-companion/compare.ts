import type { OutputContext } from "@/i18n/core/locale";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { id, type Paper } from "@/shared/domain";
import { parseAbstractStructure } from "@/shared/abstract-structure";
import type {
  ParallelCompareRequestV1, ParallelCompareResponseV1, ParallelCompareRowV1,
} from "@/shared/reader-companion-v1";
import type { Repository } from "@/server/db";
import { paperMatrixRows } from "@/server/db/schema";
import { currentMatrix, matrixContributors } from "@/server/synthesis/matrix-binding";
import { sourceView, type SourceView } from "@/server/synthesis/source-view";
import { fastAnswer, fastModel } from "./fast";
import { firstSentence, section, shortRead, usableBrief } from "./material";

export const comparisonRequest = z.strictObject({ leftPaperId: id, rightPaperId: id })
  .refine((q) => q.leftPaperId !== q.rightPaperId);

const dimensions = ["problem", "method", "findings"] as const;
const english = { problem: "Research question", method: "Method", findings: "Findings" };
const chinese = { problem: "核心问题", method: "核心方法", findings: "关键结论" };
const sentences = {
  "zh-CN": new Intl.Segmenter("zh-CN", { granularity: "sentence" }),
  "en-US": new Intl.Segmenter("en-US", { granularity: "sentence" }),
};
const cell = z.string().trim().min(1).max(240);
const answer = z.object({
  rows: z.array(z.object({
    dimension: z.enum(dimensions), leftSummary: cell, rightSummary: cell, keyDelta: cell,
  })).length(3).refine((rows) => rows.every((r, i) => r.dimension === dimensions[i])),
});

type MatrixRow = typeof paperMatrixRows.$inferSelect;

function material(paper: Paper, matrix: MatrixRow | undefined, output?: OutputContext) {
  const brief = usableBrief(paper, output);
  const abstract = parseAbstractStructure(paper.abstract?.slice(0, 2400));
  const paragraph = (heading: RegExp) =>
    abstract.sections.find((s) => s.label && heading.test(s.label))?.paragraphs[0];
  const lines = [...sentences[output?.locale ?? "zh-CN"].segment(abstract.cleaned)].map(({ segment }) => segment.trim());
  const method = lines.find((s) => /(?:采用|运用|利用|通过|\b(?:using|we (?:use[ds]?|analy[sz]ed|compared|measured|examined))\b)/i.test(s));
  const finding = lines.find((s) => /(?:结果(?:显示|表明)|研究发现|我们发现|结论|\b(?:results? (?:show|indicate|suggest)|we (?:found|find|show)|findings reveal)\b)/i.test(s));
  return {
    title: paper.title, abstract: abstract.cleaned,
    problem: firstSentence(matrix?.problemZh || section(brief, /^(?:Research question|研究问题|核心问题|研究目的)$/)
      || paragraph(/PURPOSE|OBJECTIVE|AIM|QUESTION/) || abstract.cleaned),
    method: firstSentence(matrix?.methodZh || section(brief, /^(?:Methods and modeling|Methods|核心方法|方法与建模|研究方法|方法)$/)
      || paragraph(/METHOD|APPROACH|DESIGN/) || method),
    findings: shortRead(paper, output) || firstSentence(paragraph(/CONCLUSION|FINDING|RESULT/) || finding),
  };
}

function clipPhrase(text: string, max = 48): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const slice = clean.slice(0, max);
  const wordBoundary = slice.lastIndexOf(" ");
  const cut =
    wordBoundary >= Math.floor(max * 0.55) && /[A-Za-z0-9]$/.test(slice)
      ? slice.slice(0, wordBoundary)
      : slice;
  return `${cut.replace(/[，。；、,;:\s]+$/, "")}…`;
}

type Material = ReturnType<typeof material>;
function localRows(left: Material, right: Material, en: boolean): ParallelCompareRowV1[] {
  const labels = en ? english : chinese;
  return dimensions.map((dimension) => {
    const label = labels[dimension];
    const a = left[dimension], b = right[dimension];
    const missing = en ? "Not stated in the available material" : "本地材料未说明";
    const keyDelta = en
      ? !a || !b
        ? `${label}: insufficient evidence in ${!a && !b ? "both papers" : !a ? "the left paper" : "the right paper"}.`
        : a === b ? `${label}: both papers use the same wording.`
        : `Left: “${clipPhrase(a)}”. Right: “${clipPhrase(b)}”.`
      : !a || !b
      ? `${!a && !b ? "两篇" : !a ? "左文" : "右文"}的${label}缺少依据，暂无法对照`
      : a === b ? `两篇对${label}的表述相同`
      : `左文「${clipPhrase(a, 48)}」，右文「${clipPhrase(b, 48)}」`;
    return {
      dimension, label, keyDelta,
      leftSummary: a || (dimension === "problem" ? left.title : missing),
      rightSummary: b || (dimension === "problem" ? right.title : missing),
    };
  });
}

// An entry belongs to one open library and one ordered pair of exact inputs.
// Store no credentials, prompts or duplicate article text on disk.
type Entry = { result: ParallelCompareResponseV1; expires: number };
const comparisons = new WeakMap<Repository, Map<string, Entry>>();

export async function compare(
  repo: Repository, q: ParallelCompareRequestV1, signal: AbortSignal, output?: OutputContext,
): Promise<ParallelCompareResponseV1 | undefined> {
  const en = output?.locale === "en-US";
  const labels = en ? english : chinese;
  const a = repo.getPaper(q.leftPaperId), b = repo.getPaper(q.rightPaperId);
  if (!a || !b) return;
  const rawLeft = repo.db.select().from(paperMatrixRows)
    .where(eq(paperMatrixRows.paperId, a.id)).get();
  const rawRight = repo.db.select().from(paperMatrixRows)
    .where(eq(paperMatrixRows.paperId, b.id)).get();
  const includeText = new Set<string>();
  const needed = new Set<string>([a.id, b.id]);
  for (const row of [rawLeft, rawRight]) {
    if (!row) continue;
    includeText.add(row.paperId);
    for (const contributor of matrixContributors(repo, row)) {
      needed.add(contributor);
      includeText.add(contributor);
    }
  }
  const views = new Map<string, SourceView>();
  for (const paperId of needed) {
    views.set(paperId, await sourceView(repo, paperId, includeText.has(paperId)));
  }
  const check = () => {
    for (const view of views.values()) view.check();
  };
  check();
  const leftMatrix = rawLeft && currentMatrix(repo, rawLeft, views) ? rawLeft : undefined;
  const rightMatrix = rawRight && currentMatrix(repo, rawRight, views) ? rawRight : undefined;
  const left = material(a, leftMatrix, output), right = material(b, rightMatrix, output);
  const needsModel = [left, right].every((p) => p.abstract || p.method || p.findings)
    && dimensions.some((d) => !left[d] || !right[d]);
  const model = needsModel ? fastModel() : undefined;
  const stamps = [...views.entries()]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([paperId, view]) => [paperId, view.stamp, view.status]);
  const key = createHash("sha256")
    .update(JSON.stringify([
      q, output?.locale ?? "zh-CN", output?.promptVersion ?? 1,
      stamps, left, right, model?.provider, model?.model,
    ])).digest("hex");
  const cache = comparisons.get(repo) ?? new Map<string, Entry>();
  comparisons.set(repo, cache);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) {
    check();
    return { ...cached.result, cached: true };
  }

  const data = model && await fastAnswer(model, signal, answer,
    en
    ? "Compare only the two supplied sources, in English. Return rows in this exact order: problem, method, findings. Each contains dimension, leftSummary, rightSummary, keyDelta. Write one sentence per summary and difference. Say when information is absent."
    : "仅根据两篇提供的材料用中文对照。返回 rows 数组，按 problem（核心问题）、method（核心方法）、findings（关键结论）固定三行。每行含 dimension、leftSummary、rightSummary、keyDelta，各一句话。缺失处写材料未说明。",
    { left, right }, output,
  );
  check();
  const result = {
    ...q, leftTitle: a.title, rightTitle: b.title, cached: false, offlineFallback: !data,
    rows: data?.rows.map((row) => ({ ...row, label: labels[row.dimension] })) ?? localRows(left, right, en),
  };
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  cache.set(key, { result, expires: Date.now() + (model && !data ? 30_000 : 3_600_000) });
  return result;
}
