import type { OutputContext } from "@/i18n/core/locale";
import { z } from "zod";
import { id, type Paper } from "@/shared/domain";
import type { QuickExplainRequestV1, QuickExplainResponseV1 } from "@/shared/reader-companion-v1";
import { abstractTranslationKey, cleanLatex } from "@/shared/abstract-structure";
import type { Repository } from "@/server/db";
import { readCache } from "@/server/social/cache";
import { fastAnswer, fastModel } from "./fast";
import { parsedPages } from "./material";

export const explainRequest = z.strictObject({
  paperId: id, page: z.int().positive().max(999_999).optional(),
  selectedText: z.string().trim().min(1).max(4096),
  surroundingContext: z.string().trim().max(8192).optional(),
  mode: z.enum(["auto", "term", "formula", "translate"]).optional(),
});

const segmenters = {
  "zh-CN": new Intl.Segmenter("zh-CN", { granularity: "sentence" }),
  "en-US": new Intl.Segmenter("en-US", { granularity: "sentence" }),
};
const answer = (sentences: Intl.Segmenter) => z.object({
  headline: z.string().trim().min(1).max(40),
  explanation: z.string().trim().max(640).refine((text) => {
    const count = [...sentences.segment(text)].length;
    return count === 2 || count === 3;
  }),
  formulaBreakdown: z.array(z.object({
    symbol: z.string().trim().min(1).max(48),
    meaning: z.string().trim().min(1).max(120),
  })).max(12).optional(),
});

function chooseMode(q: QuickExplainRequestV1): QuickExplainResponseV1["mode"] {
  if (q.mode && q.mode !== "auto") return q.mode;
  if (/[=≈∫∑∏≤≥√^]|\\(?:frac|sqrt|sum|int)\b/.test(q.selectedText)) return "formula";
  return q.selectedText.length <= 36 && !/[.!?。！？]/.test(q.selectedText) ? "term" : "passage";
}

const symbols = {
  "en-US": {
    "=": "the two sides are equal", "≈": "the two sides are approximately equal",
    "≤": "the left side is at most the right side", "≥": "the left side is at least the right side",
    "+": "addition", "−": "subtraction", "×": "multiplication", "÷": "division",
    "∑": "a sum over a specified range", "∫": "integration over a specified range",
    "√": "a square root", "∏": "a product over a specified range", "∞": "infinity",
  },
  "zh-CN": {
  "=": "等号左右表示同一个量", "≈": "两边的量近似相等", "≤": "左边不大于右边",
  "≥": "左边不小于右边", "+": "相加", "−": "相减", "×": "相乘",
  "÷": "相除", "∑": "在指定范围逐项求和", "∫": "在指定范围做积分",
  "√": "取平方根", "∏": "在指定范围逐项相乘", "∞": "无穷大",
  },
} as const;

function localAnswer(
  repo: Repository, paper: Paper, q: QuickExplainRequestV1, mode: QuickExplainResponseV1["mode"],
  { locale = "zh-CN" }: Partial<OutputContext> = {},
): QuickExplainResponseV1 {
  const en = locale === "en-US";
  const sentences = segmenters[locale];
  const text = q.selectedText.replace(/\s+/g, " ");
  const base = { mode, headline: text.slice(0, 40).trimEnd(), offlineFallback: true };
  if (mode === "formula") {
    const formula = cleanLatex(text.replace(/\\sum\b/g, "∑").replace(/\\int\b/g, "∫"));
    const formulaBreakdown: NonNullable<QuickExplainResponseV1["formulaBreakdown"]> = Object.entries(symbols[locale])
      .filter(([symbol]) => formula.includes(symbol))
      .map(([symbol, meaning]) => ({ symbol, meaning }));
    const fraction = text.match(/\\frac\s*\{([^{}]{1,40})\}\s*\{([^{}]{1,40})\}/);
    if (fraction) formulaBreakdown.push({
      symbol: "\\frac", meaning: en ? `divide the numerator “${fraction[1]}” by the denominator “${fraction[2]}”` : "用分子「" + fraction[1] + "」除以分母「" + fraction[2] + "」",
    });
    const relation = formula.match(/^([^=]{1,56})=([^=]{1,80})$/);
    if (en) {
      const meaning = relation && !fraction
        ? `The expressions “${relation[1].trim()}” and “${relation[2].trim()}” are equal`
        : formulaBreakdown.map((s) => `${s.symbol} means ${s.meaning}`).join(", ");
      return {
        ...base, formulaBreakdown,
        explanation: (meaning || "Only some mathematical symbols can be explained offline") +
          ". Check the paper for definitions and units.",
      };
    }
    const meaning = relation && !fraction
      ? `等号表示「${relation[1].trim()}」与「${relation[2].trim()}」的值相同`
      : formulaBreakdown.map((s) => `${s.symbol} 表示${s.meaning}`).join("，");
    return {
      ...base, formulaBreakdown,
      explanation: (meaning || "本地只能识别部分数学符号") + "。各个字母代表的量和单位需以原文定义为准。",
    };
  }
  if (mode === "translate") {
    if (en) return {
      ...base, headline: "Original text",
      explanation: "There is no English translation of this passage available offline. Try again when a model is available.",
    };
    if (paper.radarItemId && paper.abstract?.trim() === q.selectedText) {
      const key = "abstract_zh:" + abstractTranslationKey(paper.radarItemId, q.selectedText);
      const cached = readCache<string>(repo, key);
      if (typeof cached === "string" && cached.trim()) {
        const excerpt = [...sentences.segment(cached)].slice(0, 2).map((s) => s.segment).join("");
        return { ...base, headline: "本地译文摘录", explanation: "以下摘自已保存的摘要译文。" + excerpt };
      }
    }
    return {
      ...base, headline: "保留原文",
      explanation: "本地没有这段文字的对应译文。模型可用后可重新选择翻译。",
    };
  }
  const page = q.page && !q.surroundingContext
    ? parsedPages(paper).find((p) => p.page === q.page)?.text : undefined;
  const context = (q.surroundingContext || page || paper.abstract || "").replace(/\s+/g, " ");
  const at = context.indexOf(text);
  const nearby = at === -1 ? "" : context.slice(Math.max(0, at - 180), at + text.length + 240);
  const match = [...sentences.segment(nearby)]
    .find(({ segment }) => segment.includes(text) && segment.trim() !== text);
  const definition = match?.segment.split(text)[1]?.trim().match(
    /^(?:是指|指的是|定义为|意为|即|means |is defined as |refers to )(.{2,180})/i,
  );
  if (definition) return {
    ...base,
    explanation: en ? `In this paper, the term means “${definition[1].replace(/[。！？.!?]+$/, "")}”. This definition applies only in the context of this paper.` : "按原文定义，这里指“" + definition[1].replace(/[。！？.!?]+$/, "") + "”。此处的解释限于这篇文献的用法。",
  };
  return {
    ...base,
    explanation: en
      ? match
        ? `The paper uses the expression here. “${match.segment.trim().slice(0, 210).replace(/[。！？.!?]+$/, "")}.”`
        : "There is too little context to explain this reliably. Check the first definition or the surrounding paragraphs."
      : match
      ? "原文在这句话中使用该表述。“" + match.segment.trim().slice(0, 210).replace(/[。！？.!?]+$/, "") + "”。"
      : "现有上下文不足以可靠解释这段文字。请对照原文中首次出现的定义或前后段落。",
  };
}

export async function explain(
  repo: Repository, q: QuickExplainRequestV1, signal: AbortSignal, output?: OutputContext,
): Promise<QuickExplainResponseV1 | undefined> {
  const paper = repo.getPaper(q.paperId);
  if (!paper) return;
  const mode = chooseMode(q);
  const model = fastModel();
  if (model) {
    const data = await fastAnswer(model, signal, answer(segmenters[output?.locale ?? "zh-CN"]),
      output?.locale === "en-US"
      ? "Answer in concise English. Return headline (max 40 characters) and explanation (2–3 sentences, max 640 characters). For term, explain its local meaning. For passage, explain the idea. For translate, translate into English preserving terms and numbers, then give one sentence of context. For formula, include formulaBreakdown entries with symbol and meaning."
      : "用简明中文直答，返回 headline（40字内）和 explanation（2至3句）。term 解释术语在此处的含义，passage 解释段意，translate 先给保留术语和数字的忠实译文，再用一句话说明语境，formula 拆解公式并返回 formulaBreakdown 数组，每项含 symbol 和 meaning。",
      { mode, selectedText: q.selectedText, surroundingContext: q.surroundingContext?.slice(0, 1400) }, output,
    );
    if (data && (mode !== "formula" || data.formulaBreakdown?.length))
      return { ...data, mode, offlineFallback: false, modelUsed: model.model };
  }
  return localAnswer(repo, paper, q, mode, output);
}
