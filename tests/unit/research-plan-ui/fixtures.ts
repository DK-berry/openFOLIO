// Test-only 30-paper SYNTHETIC SAMPLE fixtures and simulated local controller backed by
// the real server pure functions (`freezeRecent`, `recommend`, `createDraft`, `editDraft`,
// `undoEdit`, `planPreview`, `decide`). Never imported by production routes.
// All titles, grouping labels, dates, hashes, and surrounding contexts below are synthetic
// test samples — only the short anchor quotes & page numbers mirror tests/unit/research-assistant/sample.ts.
import { freezeRecent } from "@/server/research/assistant/selection";
import { recommend } from "@/server/research/assistant/plan";
import { createDraft, editDraft, undoEdit } from "@/server/research/assistant/draft";
import { decide, planPreview } from "@/server/research/assistant/decision";
import { fingerprintOf } from "@/server/research/assistant/identity";
import type { LocalMaterial } from "@/server/research/assistant/evidence";
import type {
  EvidenceRef,
  QuestionGroups,
  ReadingDraft,
} from "@/shared/research-assistant-v2";
import type { ResearchGate } from "@/shared/research-decisions-v2";
import { researchSnapshot } from "@/shared/research-work-v2";
import type {
  EditDraftEvent,
  ReadingPlanActionOutcome,
  ReadingPlanCapabilities,
  ReadingPlanCommitResult,
  ReadingPlanFailureError,
  ReadingPlanPaperMeta,
  ReadingPlanRowDetail,
  ReadingPlanSnapshot,
  ReadingPlanSourceGap,
  RefreshPreviewEvent,
  ReplacePaperEvent,
  SubmitDecisionEvent,
  UndoDraftEvent,
} from "@/components/research-plan";

const BASE_NOW_MS = Date.parse("2025-04-04T09:00:00.000Z");
const GATE_LIFETIME_MS = 300_000;
const LIBRARY_SCOPE = "scope-sample-30-fixture";
const ITEM_ID = "plan-item-sample-30";

type PaperSeed = {
  num: number;
  titleZh: string;
  titleEn: string;
  readStatus: "unread" | "reading" | "read";
  page?: number;
  quote?: string;
  abstractOnly?: boolean;
  gapReason?: ReadingPlanSourceGap["reason"];
};

// Explicitly labeled synthetic sample entries (30 total) for deterministic UI layout & state testing.
const PAPER_SEEDS: readonly PaperSeed[] = [
  // Group q0: Confirmed same research question (7 sample papers; 178 primary + 58 verified replacement)
  {
    num: 178,
    titleZh: "[示例] 样本 #178 — 检索增强多跳核对中的证据保留长标题布局测试样例",
    titleEn: "[Sample] Fixture #178 — Long synthetic title for retrieval evidence retention layout check",
    readStatus: "unread",
    page: 2,
    quote: "helpful in addressing the user input",
  },
  {
    num: 58,
    titleZh: "[示例] 样本 #58 — 最小充分片段筛选候选替换样例",
    titleEn: "[Sample] Fixture #58 — Verified replacement candidate for passage pruning",
    readStatus: "reading",
    page: 3,
    quote: "retaining minimal sufficient evidence improves precision",
  },
  {
    num: 321,
    titleZh: "[示例] 样本 #321 — 仅摘要依据样例（无页码）",
    titleEn: "[Sample] Fixture #321 — Abstract-only candidate fixture (no page number)",
    readStatus: "unread",
    abstractOnly: true,
    quote: "Sample abstract passage for adaptive retrieval stopping.",
  },
  {
    num: 353,
    titleZh: "[示例] 样本 #353 — 证据过滤对比样例",
    titleEn: "[Sample] Fixture #353 — Evidence filtering sample item",
    readStatus: "unread",
  },
  {
    num: 981,
    titleZh: "[示例] 样本 #981 — 冲突片段重排样例",
    titleEn: "[Sample] Fixture #981 — Conflicting snippet reranking sample",
    readStatus: "read",
  },
  {
    num: 1199,
    titleZh: "[示例] 样本 #1199 — 提示压缩权衡样例",
    titleEn: "[Sample] Fixture #1199 — Prompt compression tradeoff sample",
    readStatus: "unread",
  },
  {
    num: 1236,
    titleZh: "[示例] 样本 #1236 — 稀疏稠密混合筛选样例",
    titleEn: "[Sample] Fixture #1236 — Sparse-dense hybrid selection sample",
    readStatus: "unread",
  },

  // Group q1: Confirmed same research question (6 sample papers; 527 primary + 249 verified replacement)
  {
    num: 527,
    titleZh: "[示例] 样本 #527 — 生成归因误差与语义一致性评测长标题样例",
    titleEn: "[Sample] Fixture #527 — Long synthetic title for attribution and semantic alignment check",
    readStatus: "reading",
    page: 2,
    quote: "context influence, and semantic alignment",
  },
  {
    num: 249,
    titleZh: "[示例] 样本 #249 — 细粒度错误分类候选替换样例",
    titleEn: "[Sample] Fixture #249 — Verified replacement candidate for error taxonomy",
    readStatus: "unread",
    page: 4,
    quote: "entity-level verification separates unsupported claims",
  },
  {
    num: 347,
    titleZh: "[示例] 样本 #347 — 声明拆解稳定性样例",
    titleEn: "[Sample] Fixture #347 — Claim decomposition stability sample",
    readStatus: "unread",
  },
  {
    num: 610,
    titleZh: "[示例] 样本 #610 — 自动评审校准偏差样例",
    titleEn: "[Sample] Fixture #610 — Automated judge calibration sample",
    readStatus: "read",
  },
  {
    num: 813,
    titleZh: "[示例] 样本 #813 — 无参考忠实度探针样例",
    titleEn: "[Sample] Fixture #813 — Reference-free faithfulness sample",
    readStatus: "unread",
  },
  {
    num: 740,
    titleZh: "[示例] 样本 #740 — 成对评测方差控制样例",
    titleEn: "[Sample] Fixture #740 — Pairwise evaluation variance sample",
    readStatus: "unread",
  },

  // Group q2: Confirmed same research question (4 sample papers; 943 primary)
  {
    num: 943,
    titleZh: "[示例] 样本 #943 — 上下文变动对模型参数知识决策影响的测试样例",
    titleEn: "[Sample] Fixture #943 — Long synthetic title for context-change decision analysis",
    readStatus: "unread",
    page: 2,
    quote: "changes in context affect its decisions",
  },
  {
    num: 281,
    titleZh: "[示例] 样本 #281 — 知识编辑副作用样例",
    titleEn: "[Sample] Fixture #281 — Knowledge editing side-effects sample",
    readStatus: "unread",
  },
  {
    num: 751,
    titleZh: "[示例] 样本 #751 — 时间知识截断敏感度样例",
    titleEn: "[Sample] Fixture #751 — Temporal cutoff sensitivity sample",
    readStatus: "read",
  },
  {
    num: 993,
    titleZh: "[示例] 样本 #993 — 预训练与上下文冲突样例",
    titleEn: "[Sample] Fixture #993 — Pretraining vs context conflict sample",
    readStatus: "unread",
  },

  // Group q3: Confirmed same research question (5 sample papers; 924 primary)
  {
    num: 924,
    titleZh: "[示例] 样本 #924 — 长上下文推理最小必要信息量测试样例",
    titleEn: "[Sample] Fixture #924 — Long synthetic title for minimal required context study",
    readStatus: "unread",
    page: 3,
    quote: "the minimal quantity of information",
  },
  {
    num: 1259,
    titleZh: "[示例] 样本 #1259 — 超长窗口位置衰减样例",
    titleEn: "[Sample] Fixture #1259 — Long-window positional decay sample",
    readStatus: "unread",
  },
  {
    num: 322,
    titleZh: "[示例] 样本 #322 — 滑动窗口蒸馏样例",
    titleEn: "[Sample] Fixture #322 — Sliding-window distillation sample",
    readStatus: "reading",
  },
  {
    num: 552,
    titleZh: "[示例] 样本 #552 — 多文档注意力汇聚缓解样例",
    titleEn: "[Sample] Fixture #552 — Attention sink mitigation sample",
    readStatus: "unread",
  },
  {
    num: 948,
    titleZh: "[示例] 样本 #948 — 上下文预算优化样例",
    titleEn: "[Sample] Fixture #948 — Context budgeting sample",
    readStatus: "unread",
  },

  // Group q4: Confirmed same research question (2 sample papers; 159 primary)
  {
    num: 159,
    titleZh: "[示例] 样本 #159 — 视觉对齐信号对多模态目标幻觉影响的测试样例",
    titleEn: "[Sample] Fixture #159 — Long synthetic title for visual grounding hallucination check",
    readStatus: "unread",
    page: 2,
    quote: "little to no effect on object",
  },
  {
    num: 922,
    titleZh: "[示例] 样本 #922 — 跨模态对齐诊断样例",
    titleEn: "[Sample] Fixture #922 — Cross-modal alignment diagnostics sample",
    readStatus: "unread",
  },

  // Group rel-topic: Related topic ONLY (NOT same research question, 3 sample papers)
  {
    num: 255,
    titleZh: "[示例] 样本 #255 — 相关主题：评测集污染检查样例",
    titleEn: "[Sample] Fixture #255 — Related topic: benchmark contamination audit",
    readStatus: "unread",
  },
  {
    num: 583,
    titleZh: "[示例] 样本 #583 — 相关主题：小样本统计功效样例",
    titleEn: "[Sample] Fixture #583 — Related topic: small-set statistical power",
    readStatus: "unread",
  },
  {
    num: 887,
    titleZh: "[示例] 样本 #887 — 相关主题：多语言提示敏感度样例",
    titleEn: "[Sample] Fixture #887 — Related topic: multilingual prompt sensitivity",
    readStatus: "read",
  },

  // Group review: Needs review (NOT verified evidence, NEVER included by default, 3 sample papers)
  {
    num: 1088,
    titleZh: "[示例] 待核样本 #1088 — 缺少本地已解析 PDF 原文",
    titleEn: "[Sample] Needs-review #1088 — Missing local parsed PDF attachment",
    readStatus: "unread",
    gapReason: "no_original",
  },
  {
    num: 105,
    titleZh: "[示例] 待核样本 #105 — 文献标识冲突需人工核对",
    titleEn: "[Sample] Needs-review #105 — Identifier conflict requiring manual check",
    readStatus: "unread",
    gapReason: "identity_conflict",
  },
  {
    num: 439,
    titleZh: "[示例] 待核样本 #439 — 附件更新后页码定位偏移",
    titleEn: "[Sample] Needs-review #439 — Page anchor shifted after attachment update",
    readStatus: "reading",
    gapReason: "page_mismatch",
  },
];

export const FIXTURE_CAPABILITIES_SIMULATED: ReadingPlanCapabilities = {
  inspectSource: "simulated",
  editDraft: "simulated",
  replacePaper: "simulated",
  undoDraft: "simulated",
  refreshPreview: "simulated",
  submitDecision: "simulated",
  undoCommit: "unavailable",
};

function makeStamp(num: number): string {
  return num.toString(16).padStart(64, "0");
}

function makePdfSha(num: number): string {
  return num.toString(16).padStart(64, "f");
}

export function buildThirtyPaperFixture(locale: "zh-CN" | "en-US" = "zh-CN") {
  const titleOf = (seed: PaperSeed) => (locale === "zh-CN" ? seed.titleZh : seed.titleEn);

  const saved = PAPER_SEEDS.map((seed, i) => ({
    id: String(seed.num),
    title: titleOf(seed),
    createdAt: new Date(Date.UTC(2025, 3, 1, 0, 0, 30 - i)).toISOString(),
    stamp: makeStamp(seed.num),
    readStatus: seed.readStatus,
  }));

  const recentSelection = freezeRecent(LIBRARY_SCOPE, saved, BASE_NOW_MS);

  const groups: QuestionGroups = [
    {
      id: "q0",
      relation: "confirmed",
      question:
        locale === "zh-CN"
          ? "检索增强中应保留哪些最小充分证据？（示例问题）"
          : "Which evidence should retrieval retain? (Sample question)",
      paperIds: ["178", "58", "321", "353", "981", "1199", "1236"],
    },
    {
      id: "q1",
      relation: "confirmed",
      question:
        locale === "zh-CN"
          ? "如何拆解并衡量生成模型的归因与语义错误？（示例问题）"
          : "How can generation errors be measured? (Sample question)",
      paperIds: ["527", "249", "347", "610", "813", "740"],
    },
    {
      id: "q2",
      relation: "confirmed",
      question:
        locale === "zh-CN"
          ? "上下文变化如何影响模型对参数知识的使用？（示例问题）"
          : "How do models use knowledge under context changes? (Sample question)",
      paperIds: ["943", "281", "751", "993"],
    },
    {
      id: "q3",
      relation: "confirmed",
      question:
        locale === "zh-CN"
          ? "长上下文推理所需的最小信息量是多少？（示例问题）"
          : "How much context is necessary for reasoning? (Sample question)",
      paperIds: ["924", "1259", "322", "552", "948"],
    },
    {
      id: "q4",
      relation: "confirmed",
      question:
        locale === "zh-CN"
          ? "视觉对齐信号是否真的降低多模态幻觉？（示例问题）"
          : "Does visual grounding reduce object hallucinations? (Sample question)",
      paperIds: ["159", "922"],
    },
    {
      id: "rel-eval",
      relation: "related",
      question:
        locale === "zh-CN"
          ? "相关主题 · 评测基准与统计功效（示例主题）"
          : "Related topic · Benchmark methodology & power (Sample topic)",
      paperIds: ["255", "583", "887"],
    },
    {
      id: "review",
      relation: "needs_review",
      question: locale === "zh-CN" ? "待核" : "Needs review",
      paperIds: ["1088", "105", "439"],
    },
  ];

  const documents: LocalMaterial[] = [];
  const candidates: EvidenceRef[] = [];

  for (const seed of PAPER_SEEDS) {
    const id = String(seed.num);
    if (seed.page && seed.quote) {
      const pdfSha256 = makePdfSha(seed.num);
      documents.push({
        libraryScope: LIBRARY_SCOPE,
        paperId: id,
        stamp: makeStamp(seed.num),
        pdfSha256,
        abstract: `Sample abstract placeholder for #${seed.num}.`,
        pages: [{ page: seed.page, text: `… ${seed.quote} …` }],
      });
      candidates.push({
        sourceKind: "pdf_quote",
        paperId: id,
        pdfSha256,
        page: seed.page,
        quote: seed.quote,
      });
    } else if (seed.abstractOnly && seed.quote) {
      documents.push({
        libraryScope: LIBRARY_SCOPE,
        paperId: id,
        stamp: makeStamp(seed.num),
        abstract: seed.quote,
        pages: [],
      });
      candidates.push({
        sourceKind: "abstract",
        paperId: id,
        quote: seed.quote,
      });
    }
  }

  const verifiedMap = new Map(candidates.map((c) => [c.paperId, c]));

  const papers: ReadingPlanPaperMeta[] = PAPER_SEEDS.map((seed, i) => {
    const id = String(seed.num);
    const verifiedSource = verifiedMap.get(id);
    const inReview = seed.gapReason !== undefined;
    return {
      id,
      title: titleOf(seed),
      readStatus: seed.readStatus,
      createdAt: saved[i].createdAt,
      replacementEligible: Boolean(verifiedSource) && !inReview,
      verifiedSource,
      ineligibleReason: seed.gapReason,
    };
  });

  const gaps: ReadingPlanSourceGap[] = PAPER_SEEDS.filter((s) => s.gapReason).map((s) => ({
    paperId: String(s.num),
    title: titleOf(s),
    reason: s.gapReason!,
  }));

  // Existing open reading task for sample paper 527 so both "create" and "reuse" impacts appear.
  const existingTasks = {
    libraryScope: LIBRARY_SCOPE,
    tasks: [
      {
        id: "task-open-527",
        kind: "reading" as const,
        status: "open" as const,
        paperId: "527",
        revision: 1,
        stamp: fingerprintOf(["task-open-527", "527"]),
      },
    ],
  };

  return {
    baseNowMs: BASE_NOW_MS,
    libraryScope: LIBRARY_SCOPE,
    itemId: ITEM_ID,
    recentSelection,
    groups,
    documents,
    candidates,
    papers,
    gaps,
    existingTasks,
  };
}

export type SimulatedControllerState = {
  snapshot: ReadingPlanSnapshot;
  papers: readonly ReadingPlanPaperMeta[];
  rowDetails: Readonly<Record<string, ReadingPlanRowDetail>>;
  gaps: readonly ReadingPlanSourceGap[];
  cardExpiresAt: string;
  nowMs: number;
  canUndoDraft: boolean;
  failure: ReadingPlanFailureError | null;
  commitResult: ReadingPlanCommitResult | null;
  capabilities: ReadingPlanCapabilities;
  committedWritesCount: number;
  eventLog: Array<{ type: string; detail: unknown }>;
};

export function createSimulatedReadingPlanController(locale: "zh-CN" | "en-US" = "zh-CN") {
  const fixture = buildThirtyPaperFixture(locale);
  let nowMs = fixture.baseNowMs;
  let gateRev = 0;
  let seq = 1;
  const invalidatedPapers = new Set<string>();
  let failNextWithBusy = false;
  let undoReceipt: ReturnType<typeof editDraft>["receipt"] | undefined;
  let committedReceipt: ReturnType<typeof decide>["receipt"] | undefined;
  let commitResult: ReadingPlanCommitResult | null = null;
  let failure: ReadingPlanFailureError | null = null;
  let committedWritesCount = 0;
  const eventLog: Array<{ type: string; detail: unknown }> = [];

  function activeDocuments() {
    return fixture.documents.filter((d) => !invalidatedPapers.has(d.paperId));
  }
  function activeCandidates() {
    return fixture.candidates.filter((c) => !invalidatedPapers.has(c.paperId));
  }
  function currentGroups(): QuestionGroups {
    if (invalidatedPapers.size === 0) return fixture.groups;
    const demoted: string[] = [];
    const next: QuestionGroups = [];
    for (const g of fixture.groups) {
      if (g.id === "review") continue;
      const kept = g.paperIds.filter((pid) => {
        if (invalidatedPapers.has(pid)) {
          demoted.push(pid);
          return false;
        }
        return true;
      });
      if (kept.length > 0) next.push({ ...g, paperIds: kept });
    }
    const baseReview = fixture.groups.find((g) => g.id === "review");
    const reviewIds = [...new Set([...(baseReview?.paperIds ?? []), ...demoted])];
    if (reviewIds.length > 0) {
      next.push({
        id: "review",
        relation: "needs_review",
        question: baseReview?.question ?? (locale === "zh-CN" ? "待核" : "Needs review"),
        paperIds: reviewIds,
      });
    }
    return next;
  }

  let choices = recommend(
    fixture.recentSelection,
    fixture.groups,
    activeDocuments(),
    activeCandidates(),
    { requirePdf: true },
  );
  let draft: ReadingDraft = createDraft(choices, "2025-04-04", 1);
  let gate: ResearchGate | null = null;
  let snapshotState: ReadingPlanSnapshot["state"] = "needs_you";
  let cardExpiresAt = new Date(nowMs + GATE_LIFETIME_MS).toISOString();

  function issueGate(currentDraft: ReadingDraft, keepExpiry = false): {
    impact: ReturnType<typeof planPreview>["impact"];
    gate: ResearchGate;
  } {
    const { impact, binding } = planPreview(
      fixture.recentSelection,
      choices,
      currentDraft,
      fixture.existingTasks,
    );
    const nextGate: ResearchGate = {
      ...binding,
      gateId: `gate-${++gateRev}`,
      revision: gateRev,
      itemId: fixture.itemId,
      state: "open",
      expiresAt:
        keepExpiry && gate ? gate.expiresAt : new Date(nowMs + GATE_LIFETIME_MS).toISOString(),
    };
    return { impact, gate: nextGate };
  }

  const initialIssued = issueGate(draft, false);
  gate = initialIssued.gate;
  let impact = initialIssued.impact;

  function buildRowDetails(): Record<string, ReadingPlanRowDetail> {
    const details: Record<string, ReadingPlanRowDetail> = {};
    for (const row of draft.rows) {
      const seed = PAPER_SEEDS.find((s) => String(s.num) === row.source.paperId);
      const isInv = invalidatedPapers.has(row.source.paperId);
      details[row.rowId] = {
        reasons:
          row.source.sourceKind === "pdf_quote"
            ? [
                "pdf_verified",
                "new_question",
                seed?.readStatus === "reading" ? "reading_priority" : "unread_priority",
              ]
            : ["abstract_fallback", "new_question"],
        context:
          row.source.sourceKind === "pdf_quote"
            ? {
                before: locale === "zh-CN" ? "[示例上下文] … " : "[Sample context] … ",
                after: " …",
              }
            : undefined,
        sourceInvalidated: isInv,
        invalidationReason: isInv ? "attachment_changed" : undefined,
      };
    }
    return details;
  }

  function currentGaps(): ReadingPlanSourceGap[] {
    const extra: ReadingPlanSourceGap[] = [...invalidatedPapers].map((pid) => ({
      paperId: pid,
      title: fixture.papers.find((p) => p.id === pid)?.title,
      reason: "attachment_changed",
    }));
    return [...fixture.gaps, ...extra];
  }

  function getState(): SimulatedControllerState {
    const snap = researchSnapshot.parse({
      v: 2,
      id: fixture.itemId,
      template: "reading_plan",
      state: snapshotState,
      planRev: draft.planRev,
      latestSeq: seq,
      openGates: gate && snapshotState === "needs_you" ? [gate] : [],
      selection: {
        asOf: fixture.recentSelection.asOf,
        count: fixture.recentSelection.papers.length,
        selectionDigest: fixture.recentSelection.selectionDigest,
      },
      draft,
      impact,
    }) as ReadingPlanSnapshot;

    return {
      snapshot: snap,
      papers: fixture.papers,
      rowDetails: buildRowDetails(),
      gaps: currentGaps(),
      cardExpiresAt,
      nowMs,
      canUndoDraft: Boolean(undoReceipt),
      failure,
      commitResult,
      capabilities: FIXTURE_CAPABILITIES_SIMULATED,
      committedWritesCount,
      eventLog,
    };
  }

  function consumeBusy(): ReadingPlanActionOutcome | null {
    if (!failNextWithBusy) return null;
    failNextWithBusy = false;
    return {
      ok: false,
      error: { code: "BUSY", messageKey: "work.busy", retryable: true },
    };
  }

  return {
    getState,
    setFailNextWithBusy(flag: boolean) {
      failNextWithBusy = flag;
    },
    advanceClock(ms: number) {
      nowMs += ms;
    },
    invalidatePaper(paperId: string) {
      invalidatedPapers.add(paperId);
      eventLog.push({ type: "source_invalidated", detail: { paperId } });
    },
    editDraft(event: EditDraftEvent): ReadingPlanActionOutcome {
      eventLog.push({ type: "editDraft", detail: event });
      const busy = consumeBusy();
      if (busy) return busy;
      if (!gate || snapshotState !== "needs_you" || nowMs >= Date.parse(gate.expiresAt)) {
        return { ok: false, error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } };
      }
      if (
        event.gateBinding.gateId !== gate.gateId ||
        event.gateBinding.previewDigest !== gate.previewDigest
      ) {
        return { ok: false, error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } };
      }
      if (draft.rows.some((r) => invalidatedPapers.has(r.source.paperId))) {
        return {
          ok: false,
          error: { code: "SOURCE_CHANGED", messageKey: "work.sourceChanged", retryable: false },
        };
      }
      try {
        const edited = editDraft(fixture.recentSelection, choices, draft, event.command);
        draft = edited.draft;
        undoReceipt = edited.receipt;
        const issued = issueGate(draft, true);
        gate = issued.gate;
        impact = issued.impact;
        seq++;
        failure = null;
        return { ok: true };
      } catch (err) {
        const code = err instanceof Error && err.message === "SOURCE_CHANGED" ? "SOURCE_CHANGED" : "CONFLICT";
        return {
          ok: false,
          error:
            code === "SOURCE_CHANGED"
              ? { code: "SOURCE_CHANGED", messageKey: "work.sourceChanged", retryable: false }
              : { code: "CONFLICT", messageKey: "work.conflict", retryable: false },
        };
      }
    },
    replacePaper(event: ReplacePaperEvent): ReadingPlanActionOutcome {
      eventLog.push({ type: "replacePaper", detail: event });
      const busy = consumeBusy();
      if (busy) return busy;
      if (!gate || snapshotState !== "needs_you" || nowMs >= Date.parse(gate.expiresAt)) {
        return { ok: false, error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } };
      }
      try {
        const edited = editDraft(fixture.recentSelection, choices, draft, event.command);
        draft = { ...edited.draft, planRev: draft.planRev + 1, draftRev: 1 };
        undoReceipt = undefined;
        const issued = issueGate(draft, false);
        gate = issued.gate;
        impact = issued.impact;
        seq++;
        failure = null;
        return { ok: true };
      } catch {
        return {
          ok: false,
          error: { code: "SOURCE_CHANGED", messageKey: "work.sourceChanged", retryable: false },
        };
      }
    },
    undoDraft(event: UndoDraftEvent): ReadingPlanActionOutcome {
      eventLog.push({ type: "undoDraft", detail: event });
      const busy = consumeBusy();
      if (busy) return busy;
      if (!gate || snapshotState !== "needs_you" || !undoReceipt || nowMs >= Date.parse(gate.expiresAt)) {
        return { ok: false, error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } };
      }
      try {
        draft = undoEdit(fixture.recentSelection, choices, draft, undoReceipt);
        undoReceipt = undefined;
        const issued = issueGate(draft, true);
        gate = issued.gate;
        impact = issued.impact;
        seq++;
        failure = null;
        return { ok: true };
      } catch {
        return { ok: false, error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } };
      }
    },
    refreshPreview(event: RefreshPreviewEvent): ReadingPlanActionOutcome {
      eventLog.push({ type: "refreshPreview", detail: event });
      const busy = consumeBusy();
      if (busy) return busy;
      if (snapshotState === "delivered") {
        return { ok: false, error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } };
      }
      const nextGroups = currentGroups();
      choices = recommend(
        fixture.recentSelection,
        nextGroups,
        activeDocuments(),
        activeCandidates(),
        { requirePdf: true },
      );
      const survivingRows = draft.rows.filter((r) => !invalidatedPapers.has(r.source.paperId));
      draft = {
        ...draft,
        planRev: draft.planRev + 1,
        draftRev: 1,
        groups: nextGroups,
        rows: survivingRows,
      };
      undoReceipt = undefined;
      cardExpiresAt = new Date(nowMs + GATE_LIFETIME_MS).toISOString();
      const issued = issueGate(draft, false);
      gate = issued.gate;
      impact = issued.impact;
      snapshotState = "needs_you";
      failure = null;
      seq++;
      return { ok: true };
    },
    submitDecision(event: SubmitDecisionEvent): ReadingPlanActionOutcome {
      eventLog.push({ type: "submitDecision", detail: event });
      const busy = consumeBusy();
      if (busy) return busy;
      if (!gate || snapshotState !== "needs_you") {
        return { ok: false, error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } };
      }
      if (draft.rows.some((r) => invalidatedPapers.has(r.source.paperId))) {
        return {
          ok: false,
          error: { code: "SOURCE_CHANGED", messageKey: "work.sourceChanged", retryable: false },
        };
      }
      try {
        const preview = planPreview(
          fixture.recentSelection,
          choices,
          draft,
          fixture.existingTasks,
        );
        const outcome = decide(
          { ...gate, libraryScope: fixture.libraryScope },
          {
            ...preview.binding,
            libraryScope: fixture.libraryScope,
            itemId: fixture.itemId,
            now: nowMs,
          },
          event.decision,
          committedReceipt,
        );
        if (outcome.action === "discard") {
          gate = { ...gate, state: "resolved" };
          snapshotState = "cancelled";
          seq++;
          return { ok: true };
        }
        if (outcome.action === "apply_selected") {
          committedReceipt = outcome.receipt;
          const selectedSet = new Set<string>(outcome.selectedIds);
          const reused = preview.impact.filter(
            (i) => selectedSet.has(i.rowId) && i.action === "reuse",
          ).length;
          const created = outcome.selectedIds.length - reused;
          committedWritesCount += created;
          gate = { ...gate, state: "resolved" };
          snapshotState = "delivered";
          commitResult = {
            mode: "simulated",
            receiptId: outcome.receipt.requestId,
            created,
            reused,
            committedRowIds: outcome.selectedIds,
            canUndo: false,
          };
          seq++;
        }
        return { ok: true };
      } catch {
        return { ok: false, error: { code: "CONFLICT", messageKey: "work.conflict", retryable: false } };
      }
    },
    replayDecision(event: SubmitDecisionEvent) {
      if (!gate || !committedReceipt) throw Error("NO_COMMIT");
      const preview = planPreview(
        fixture.recentSelection,
        choices,
        draft,
        fixture.existingTasks,
      );
      return decide(
        { ...gate, libraryScope: fixture.libraryScope },
        {
          ...preview.binding,
          libraryScope: fixture.libraryScope,
          itemId: fixture.itemId,
          now: nowMs,
        },
        event.decision,
        committedReceipt,
      );
    },
  };
}

export function buildEmptySelectionSnapshot(): ReadingPlanSnapshot {
  const emptySelection = freezeRecent(LIBRARY_SCOPE, [], BASE_NOW_MS);
  return researchSnapshot.parse({
    v: 2,
    id: "plan-empty-selection",
    template: "reading_plan",
    state: "needs_you",
    planRev: 1,
    latestSeq: 1,
    openGates: [],
    selection: {
      asOf: emptySelection.asOf,
      count: 0,
      selectionDigest: emptySelection.selectionDigest,
    },
  }) as ReadingPlanSnapshot;
}

export function buildEmptyDraftSnapshot(): {
  snapshot: ReadingPlanSnapshot;
  papers: readonly ReadingPlanPaperMeta[];
  gaps: readonly ReadingPlanSourceGap[];
} {
  const fixture = buildThirtyPaperFixture("en-US");
  const allReviewGroup: QuestionGroups = [
    {
      id: "review",
      relation: "needs_review",
      question: "Needs review",
      paperIds: fixture.papers.map((p) => p.id),
    },
  ];
  const draft: ReadingDraft = {
    v: 2,
    selectionDigest: fixture.recentSelection.selectionDigest,
    planRev: 1,
    draftRev: 1,
    groups: allReviewGroup,
    rows: [],
  };
  const snap = researchSnapshot.parse({
    v: 2,
    id: "plan-empty-draft",
    template: "reading_plan",
    state: "partial",
    planRev: 1,
    latestSeq: 2,
    openGates: [],
    selection: {
      asOf: fixture.recentSelection.asOf,
      count: fixture.papers.length,
      selectionDigest: fixture.recentSelection.selectionDigest,
    },
    draft,
    impact: [],
  }) as ReadingPlanSnapshot;
  const gaps: ReadingPlanSourceGap[] = fixture.papers.map((p) => ({
    paperId: p.id,
    title: p.title,
    reason: p.ineligibleReason ?? "no_original",
  }));
  return { snapshot: snap, papers: fixture.papers, gaps };
}
