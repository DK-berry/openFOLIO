import type { EvidenceRef, QuestionGroups, RecentSelection } from "@/shared/research-assistant-v2";
import { pageText } from "@/shared/reader-source";
import { verifyEvidence, type LocalMaterial } from "./evidence";
import { fingerprintOf } from "./identity";
import { validateGroups } from "./plan";

// A shared subject is insufficient. Require a common research operation and
// an object supported in each excerpt. These are general verbs, not topics.
const goals = [
  [/\b(?:forecast|predict)\w*|预[测报]/iu, "predict", "预测"],
  [/\b(?:detect|diagnos|identif|recogniz|recognis)\w*|检测|识别|诊断/iu, "detect", "识别"],
  [
    /\b(?:mitigat|reduc|prevent|alleviat|suppress|minimi[sz]|avoid)\w*|降低|减少|缓解|预防/iu,
    "reduce",
    "减少",
  ],
  [
    /\b(?:evaluat|measur|estimat|assess|quantif|benchmark)\w*|评估|测量|评测|估计/iu,
    "measure",
    "衡量",
  ],
  [/\b(?:retriev|extract|select|locat)\w*|提取|检索|筛选|定位/iu, "select relevant", "筛选"],
  [
    /\b(?:improv|enhanc|optimi[sz]|increas|boost|maximi[sz])\w*|提升|提高|增强|改进|优化/iu,
    "improve",
    "改进",
  ],
  [
    /\b(?:explain|understand|investigat|analy[sz]|influenc|affect|explor|examin|impact)\w*|解释|探讨|分析|影响/iu,
    "explain",
    "解释",
  ],
] as const;
type Goal = (typeof goals)[number];
const aim =
  /\b(?:we|our|aims?|our objective|this (?:work|paper|study)|research question|to address|whether)\b|本文|我们|研究目的|旨在|如何|[?？]/iu;
const noise = new Set(
  `
  and are been can for from has have how into its more not our that the their these this
  through than during after before while among against around above below within across based using use used via was were what which with without when where whether why
  about new different existing proposed show shows results paper papers work study research
  goal task tasks problem challenge method methods approach approaches technique framework
  algorithm system based model models data dataset datasets learning deep neural network networks
  training train machine large language artificial intelligence transformer transformers
  effective effectiveness analysis experiments case novel various present propose introduce
  provide demonstrate augmented guided driven aware unified general recent survey previous
  能够 方法 模型 数据 研究 学习 本文 我们 通过 发现 采用 一种 基于 进行 以及 目的 如何 结果 问题 技术 系统 任务 算法
`
    .trim()
    .split(/\s+/),
);
// Modifiers and generic experimental dimensions may qualify a more specific
// object. They cannot establish a research question on their own.
const fragment = new Set(
  `
  multi cross non low high pre post full long short open real object generation response
  question performance accuracy level source information feature single multiple domain
  knowledge context important standard supported generalization
`
    .trim()
    .split(/\s+/),
);
const zhWords = new Intl.Segmenter("zh", { granularity: "word" });
// Strip methodological modifiers before matching a research operation.
// For example, an X-assisted instrument need not be a study of X.
function content(text: string) {
  return text
    .replace(
      /\b[\p{L}\p{N}]+[-‐‑](?:assisted|based|augmented|guided|powered|driven|aware|oriented|enabled)\b/giu,
      " ",
    )
    .replace(/\b(?:via|using|by means of)\b[^,.;!?]*/giu, " ")
    .replace(/(?<=\p{L})[-‐‑](?=\p{L})/gu, " ");
}

function words(text: string) {
  const spans = text.match(/[\p{Script=Han}]+|[\p{L}\p{N}]+|[^\s]/gu) ?? [];
  return spans.flatMap((w) =>
    /\p{Script=Han}/u.test(w) ? Array.from(zhWords.segment(w), (s) => s.segment) : [w],
  );
}
function normalize(word: string) {
  const w = word.toLowerCase();
  if (/^[A-Z]{2,8}s?$/.test(word) || noise.has(w) || goals.some(([pattern]) => pattern.test(w)))
    return "";
  if (/\p{Script=Han}/u.test(w)) return w.length >= 2 ? w : "";
  if (!/^[\p{L}]{3,}$/u.test(w)) return "";
  return w.replace(/([^s])s$/, "$1");
}

function concepts(text: string) {
  const tokens = words(text);
  const stems = tokens.map(normalize);
  const phrases = new Map<string, string>();
  for (let i = 0; i < tokens.length; i++) {
    for (let j = i; j < Math.min(i + 3, tokens.length) && stems[j]; j++) {
      const key = stems.slice(i, j + 1).join(" ");
      const label = tokens
        .slice(i, j + 1)
        .join(" ")
        .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");
      if (label.length <= 72) phrases.set(key, label);
    }
  }
  return phrases;
}

function nearGoal(text: string, goal: Goal, label: string) {
  const at = text.indexOf(label);
  if (at < 0) return false;
  for (const match of text.matchAll(new RegExp(goal[0].source, "giu"))) {
    const between =
      match.index < at
        ? text.slice(match.index + match[0].length, at)
        : text.slice(at + label.length, match.index);
    if (
      between.length < 50 &&
      !(match.index > at && /\b(?:that|which|who)\b/iu.test(between)) &&
      !/[,;:]|\b(?:on|with|via|among|for|from|during|by|in|through)\b/iu.test(between)
    )
      return true;
  }
  return false;
}

type Clue = { source: EvidenceRef; score: number; goal: Goal; label: string };
type Paper = RecentSelection["papers"][number];
const sentenceBoundary = /(?<=[.!?])\s+|(?<=[。！？])/u;

// Short, contiguous sentences only. Limit body search to the opening pages,
// excluding reference lists and repeated page headers where possible.
function clues(snapshot: RecentSelection, paper: Paper, doc?: LocalMaterial) {
  const matches = new Map<string, Clue>();
  let fallback: EvidenceRef | null = null;
  if (!doc || doc.libraryScope !== snapshot.libraryScope || doc.stamp !== paper.stamp)
    return { matches, fallback };
  const subject = content(paper.title);
  const title = concepts(subject);
  const titleGoal = goals.find(([pattern]) => pattern.test(subject));
  const candidates: EvidenceRef[] = [];
  function collect(text: string, page?: number) {
    // pdftotext -layout can join two columns on a single line. Never
    // manufacture a sentence across a layout gap or a page boundary.
    const raw = text.slice(0, 12000);
    const blocks =
      page === undefined
        ? [raw]
        : /\S[ \t]{3,}\S/u.test(raw)
          ? raw.split(/\n|[ \t]{3,}/)
          : raw.split(/\n\s*\n/);
    const sentences = blocks.flatMap((block) => pageText(block).split(sentenceBoundary));
    for (const sentence of sentences) {
      const quote = sentence.trim();
      if (quote.length < 16 || quote.length > 300 || !aim.test(quote)) continue;
      if (
        /\b(?:cannot|not|never|no evidence|prior work|previous work|(?:other|some|existing) (?:approaches|methods) aim)\b|不(?:能|会|是)|并非/iu.test(
          quote,
        )
      )
        continue;
      if (
        page !== undefined &&
        (!/[.!?。！？]$/u.test(quote) ||
          paper.title.includes(quote) ||
          quote.includes(paper.title) ||
          /^(?:\d+ |Proceedings of |References\b|Related Work\b)/iu.test(quote))
      )
        continue;
      if (page === undefined) candidates.push({ sourceKind: "abstract", paperId: paper.id, quote });
      else if (doc?.pdfSha256)
        candidates.push({
          sourceKind: "pdf_quote",
          paperId: paper.id,
          quote,
          page,
          pdfSha256: doc.pdfSha256,
        });
    }
  }
  if (doc.abstract) collect(doc.abstract);
  for (const { page, text } of doc.pages.slice(0, 3))
    if (page > 0 && page <= 3) collect(text, page);
  for (const candidate of candidates.slice(0, 48)) {
    const { quote } = candidate;
    const claim = content(quote);
    const goal =
      titleGoal && titleGoal[0].test(claim)
        ? titleGoal
        : goals.find(([pattern]) => pattern.test(claim));
    const source = verifyEvidence(snapshot, doc, candidate);
    if (!source) continue;
    fallback ??= source;
    if (!goal) continue;
    for (const [phrase, label] of concepts(claim)) {
      const length = phrase.split(" ").length;
      if (
        length === 1 &&
        (fragment.has(phrase) || !title.has(phrase) || (titleGoal && titleGoal !== goal))
      )
        continue;
      if (!nearGoal(claim, goal, label)) continue;
      if (!title.has(phrase) && !phrase.split(" ").some((term) => title.has(term))) continue;
      const score =
        (title.has(phrase) ? 2 : 0) +
        length * 4 +
        Number(candidate.sourceKind === "abstract") +
        Number(goal === titleGoal);
      const key = goal[1] + "|" + phrase;
      if ((matches.get(key)?.score ?? -1) < score) matches.set(key, { source, score, goal, label });
    }
  }
  return { matches, fallback };
}

type Assignment = {
  paperId: string;
  groupId: string;
  source: EvidenceRef | null;
  focus: { operation: string; object: string } | null;
  reason: "shared_objective" | "no_peer" | "unclear_objective" | "no_supported_objective";
};

// Compare whole keys across the batch, never a chain of pairwise neighbours.
// A high-specificity shared objective wins before broader overlaps. IDs are
// used only to bind source records and to construct the final partition.
export function groupQuestions(
  snapshot: RecentSelection,
  documents: readonly LocalMaterial[],
  locale: "zh-CN" | "en-US" = "en-US",
) {
  const docs = new Map(documents.map((d) => [d.paperId, d]));
  if (docs.size !== documents.length) throw Error("AMBIGUOUS_SOURCE");
  const index = new Map<string, Map<string, Clue>>();
  const assigned = new Map<string, Assignment>();
  for (const paper of snapshot.papers) {
    const { matches: options, fallback } = clues(snapshot, paper, docs.get(paper.id));
    const first = [...options.values()].sort((a, b) => b.score - a.score)[0];
    assigned.set(paper.id, {
      paperId: paper.id,
      groupId: "review",
      source: first?.source ?? fallback,
      focus: first ? { operation: first.goal[1], object: first.label } : null,
      reason: first ? "no_peer" : fallback ? "unclear_objective" : "no_supported_objective",
    });
    for (const [key, clue] of options) {
      if (!index.has(key)) index.set(key, new Map());
      index.get(key)!.set(paper.id, clue);
    }
  }
  const ranked = [...index]
    .filter(([, members]) => members.size >= 2)
    .map(([key, members]) => ({
      key,
      members,
      score: [...members.values()].reduce((total, c) => total + c.score, 0) / members.size,
    }))
    .sort(
      (a, b) => b.score - a.score || b.members.size - a.members.size || (a.key < b.key ? -1 : 1),
    );
  const groups: QuestionGroups = [];
  for (const { key, members } of ranked) {
    const free = [...members].filter(([id]) => assigned.get(id)!.groupId === "review");
    if (free.length < 2) continue;
    const id = "q-" + fingerprintOf([key]).slice(0, 16);
    const { goal } = free[0][1];
    const label = free.map(([, c]) => c.label).sort()[0];
    const question =
      locale === "zh-CN"
        ? "如何" + goal[2] + "「" + label + "」？"
        : "How can we " + goal[1] + " “" + label + "”?";
    groups.push({ id, question, paperIds: free.map(([id]) => id) });
    for (const [paperId, { source, label: object }] of free)
      assigned.set(paperId, {
        paperId,
        groupId: id,
        source,
        focus: { operation: goal[1], object },
        reason: "shared_objective",
      });
  }
  const assignments = [...assigned.values()];
  const pending = assignments.filter((a) => a.groupId === "review").map((a) => a.paperId);
  if (pending.length)
    groups.push({
      id: "review",
      question: locale === "zh-CN" ? "待核" : "Needs review",
      paperIds: pending,
    });
  return { groups: validateGroups(snapshot, groups), assignments };
}
