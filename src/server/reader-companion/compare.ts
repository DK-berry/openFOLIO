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
import { fastAnswer, fastModel } from "./fast";
import { firstSentence, section, shortRead, usableBrief } from "./material";

export const comparisonRequest = z.strictObject({ leftPaperId: id, rightPaperId: id })
  .refine((q) => q.leftPaperId !== q.rightPaperId);

const dimensions = ["problem", "method", "findings"] as const;
const labels = { problem: "核心问题", method: "核心方法", findings: "关键结论" };
const sentences = new Intl.Segmenter("zh", { granularity: "sentence" });
const cell = z.string().trim().min(1).max(240);
const answer = z.object({
  rows: z.array(z.object({
    dimension: z.enum(dimensions), leftSummary: cell, rightSummary: cell, keyDelta: cell,
  })).length(3).refine((rows) => rows.every((r, i) => r.dimension === dimensions[i])),
});

function material(repo: Repository, paper: Paper) {
  const matrix = repo.db.select().from(paperMatrixRows)
    .where(eq(paperMatrixRows.paperId, paper.id)).get();
  const brief = usableBrief(paper);
  const abstract = parseAbstractStructure(paper.abstract?.slice(0, 2400));
  const paragraph = (heading: RegExp) =>
    abstract.sections.find((s) => s.label && heading.test(s.label))?.paragraphs[0];
  const lines = [...sentences.segment(abstract.cleaned)].map(({ segment }) => segment.trim());
  const method = lines.find((s) => /(?:采用|运用|利用|通过|\b(?:using|we (?:use[ds]?|analy[sz]ed|compared|measured|examined))\b)/i.test(s));
  const finding = lines.find((s) => /(?:结果(?:显示|表明)|研究发现|我们发现|结论|\b(?:results? (?:show|indicate|suggest)|we (?:found|find|show)|findings reveal)\b)/i.test(s));
  return {
    title: paper.title, abstract: abstract.cleaned,
    problem: firstSentence(matrix?.problemZh || section(brief, /^(?:研究问题|核心问题|研究目的)$/)
      || paragraph(/PURPOSE|OBJECTIVE|AIM|QUESTION/) || abstract.cleaned),
    method: firstSentence(matrix?.methodZh || section(brief, /^(?:核心方法|方法与建模|研究方法|方法)$/)
      || paragraph(/METHOD|APPROACH|DESIGN/) || method),
    findings: shortRead(paper) || firstSentence(paragraph(/CONCLUSION|FINDING|RESULT/) || finding),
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
function localRows(left: Material, right: Material): ParallelCompareRowV1[] {
  return dimensions.map((dimension) => {
    const label = labels[dimension];
    const a = left[dimension], b = right[dimension];
    const keyDelta = !a || !b
      ? `${!a && !b ? "两篇" : !a ? "左文" : "右文"}的${label}缺少依据，暂无法对照`
      : a === b ? `两篇对${label}的表述相同`
      : `左文「${clipPhrase(a, 48)}」，右文「${clipPhrase(b, 48)}」`;
    return {
      dimension, label, keyDelta,
      leftSummary: a || (dimension === "problem" ? left.title : "本地材料未说明"),
      rightSummary: b || (dimension === "problem" ? right.title : "本地材料未说明"),
    };
  });
}

// An entry belongs to one open library and one ordered pair of exact inputs.
// Store no credentials, prompts or duplicate article text on disk.
type Entry = { result: ParallelCompareResponseV1; expires: number };
const comparisons = new WeakMap<Repository, Map<string, Entry>>();

export async function compare(
  repo: Repository, q: ParallelCompareRequestV1, signal: AbortSignal,
): Promise<ParallelCompareResponseV1 | undefined> {
  const a = repo.getPaper(q.leftPaperId), b = repo.getPaper(q.rightPaperId);
  if (!a || !b) return;
  const left = material(repo, a), right = material(repo, b);
  const needsModel = [left, right].every((p) => p.abstract || p.method || p.findings)
    && dimensions.some((d) => !left[d] || !right[d]);
  const model = needsModel ? fastModel() : undefined;
  const key = createHash("sha256")
    .update(JSON.stringify([q, left, right, model?.provider, model?.model])).digest("hex");
  const cache = comparisons.get(repo) ?? new Map<string, Entry>();
  comparisons.set(repo, cache);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return { ...cached.result, cached: true };

  const data = model && await fastAnswer(model, signal, answer,
    "仅根据两篇提供的材料用中文对照。返回 rows 数组，按 problem（核心问题）、method（核心方法）、findings（关键结论）固定三行。每行含 dimension、leftSummary、rightSummary、keyDelta，各一句话。缺失处写材料未说明。",
    { left, right },
  );
  const result = {
    ...q, leftTitle: a.title, rightTitle: b.title, cached: false, offlineFallback: !data,
    rows: data?.rows.map((row) => ({ ...row, label: labels[row.dimension] })) ?? localRows(left, right),
  };
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  cache.set(key, { result, expires: Date.now() + (model && !data ? 30_000 : 3_600_000) });
  return result;
}
