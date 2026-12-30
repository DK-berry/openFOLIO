import type { Locale } from "@/i18n/core/locale";
import type { Direction, Paper, RadarFeedItem, ResearchProfile } from "@/shared";
import { publicationYearOnly } from "@/shared/paper-review";
import { storedVenueLabel } from "@/shared/venue-badge";
import type { FigureClipItemV1 } from "@/shared/figure-gallery-v1";
import { cleanAcademicAbstract } from "./editorial-abstract";
import { parsePaperStory, type PaperStory } from "./story-parser";
import {
  getVerifiedAttachmentToken,
  mapGalleryClipToFeedRegion,
  type FeedRegion,
} from "./adapters/regions-adapter";
import type { DiscoveryResult } from "./feed-pdf-discovery";

export type FeedMaterialKind =
  | "pdf_with_visuals"
  | "pdf_discovering"
  | "pdf_no_structure"
  | "pdf_error"
  | "gallery_clips"
  | "abstract_only";

export type InspirationTransferView = {
  matchedDirections: string[];
  profileOverlaps: Array<{ category: "line" | "theory" | "tech"; value: string }>;
  basisQuote: string | null;
  transferNote: string | null;
  transferPlanSteps: string[];
  validationHint: string | null;
  hasProfile: boolean;
  hasAiTransfer: boolean;
};

export type PaperPerspectiveBundle = {
  materialKind: FeedMaterialKind;
  pdfState: "missing" | "discovering" | "error" | "checked";
  primaryVisual: FeedRegion | null;
  paperId: string | null;
  attachment?: string;
  pageCount: number | null;
  story: PaperStory;
  modelRegions: FeedRegion[];
  experimentRegions: FeedRegion[];
  formulaRegions: FeedRegion[];
  abstractMethodClues: string[];
  abstractQuantSignals: string[];
  abstractDatasets: string[];
  abstractFormulas: string[];
  briefMethodSection: string | null;
  briefEvidenceSection: string | null;
  inspiration: InspirationTransferView;
  discovery: DiscoveryResult | null;
  counts: {
    model: number;
    experiment: number;
    formula: number;
  };
};

const QUANT_SIGNAL_RE =
  /(\b[Nn]\s*=\s*\d[\d,]*(?:\.\d+)?|\bp\s*(?:<|>|<=|>=|≤|≥|=)\s*0?\.\d+\b|\b(?:AUC|AUROC|F1(?:-score)?|RMSE|MAE|MSE|BLEU|ROUGE|ACC|Accuracy|Precision|Recall|PPL|Kappa|α|η²|R²)\s*(?:=|:|of)?\s*\d+(?:\.\d+)?%?|\b\d+(?:\.\d+)?\s*(?:BLEU|ROUGE|FLOPs|%|x\s+speedup|times\s+faster)\b|[+-]?\d+(?:\.\d+)?%)/gi;

const DATASET_RE =
  /\b(WMT\s*\d{2,4}|ImageNet|CIFAR-?\d+|MNIST|GLUE|SuperGLUE|MMLU|GSM8K|HumanEval|SQuAD(?:\s*v?\d(?:\.\d)?)?|COCO|WikiText-?\d+|newstest\d{2,4}|ERA5|MIMIC-?(?:III|IV)|PubMed|BEIR|MTEB|BERT-large|GPT-2|LongBench)\b/gi;

const ABSTRACT_METHOD_RE =
  /\b(propose|introduce|present|design|formulate|architecture|encoder|decoder|algorithm|tiling|mechanism|framework|coupled|spectral|attention)\b|提出|构建|架构|方法|机制|算法/i;

const ABSTRACT_FORMULA_RE =
  /(?:[A-Za-z0-9)]\s*[=≤≥≈]\s*[^,.;]{3,60})|(?:O\([^)]{1,24}\))|(?:[A-Za-z]+\([A-Za-z0-9,\s^_]+\)\s*=)/g;

function extractMarkdownSection(
  md: string | null | undefined,
  headingPattern: RegExp,
): string | null {
  if (!md) return null;
  const sections = md.split(/^##\s+/m).slice(1);
  for (const sec of sections) {
    const newline = sec.indexOf("\n");
    if (newline < 0) continue;
    const title = sec.slice(0, newline).trim();
    if (!headingPattern.test(title)) continue;
    const body = sec
      .slice(newline + 1)
      .replace(/^[-*]\s+/gm, "")
      .trim();
    if (body) return body;
  }
  return null;
}

function deduplicateRegions(regions: FeedRegion[]): FeedRegion[] {
  const seen = new Set<string>();
  const out: FeedRegion[] = [];
  for (const r of regions) {
    const key = r.clipId
      ? `clip:${r.clipId}`
      : `${r.kind}:p${r.page}:${r.rect ? JSON.stringify(r.rect) : r.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

function extractSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20);
}

function extractAbstractSignals(abstract: string | null | undefined) {
  const cleaned = abstract ? cleanAcademicAbstract(abstract) : "";
  if (!cleaned) {
    return {
      methodClues: [] as string[],
      quantSignals: [] as string[],
      datasets: [] as string[],
      formulas: [] as string[],
    };
  }
  const sentences = extractSentences(cleaned);
  const methodClues = sentences
    .filter((s) => ABSTRACT_METHOD_RE.test(s))
    .slice(0, 3);

  const quantSet = new Set<string>();
  for (const m of cleaned.matchAll(QUANT_SIGNAL_RE)) {
    if (m[0]) quantSet.add(m[0].trim());
    if (quantSet.size >= 8) break;
  }

  const datasetSet = new Set<string>();
  for (const m of cleaned.matchAll(DATASET_RE)) {
    if (m[0]) datasetSet.add(m[0].replace(/\s+/g, " ").trim());
    if (datasetSet.size >= 6) break;
  }

  const formulaSet = new Set<string>();
  for (const m of cleaned.matchAll(ABSTRACT_FORMULA_RE)) {
    const token = m[0]?.trim();
    if (token && token.length >= 5) formulaSet.add(token);
    if (formulaSet.size >= 4) break;
  }

  return {
    methodClues,
    quantSignals: [...quantSet],
    datasets: [...datasetSet],
    formulas: [...formulaSet],
  };
}

function computeProfileOverlaps(
  item: Pick<RadarFeedItem, "title" | "abstract" | "aiTldr" | "aiTransferNote">,
  profile: ResearchProfile | undefined,
): Array<{ category: "line" | "theory" | "tech"; value: string }> {
  if (!profile) return [];
  const haystack = [
    item.title,
    item.abstract ?? "",
    item.aiTldr ?? "",
    item.aiTransferNote ?? "",
  ]
    .join(" ")
    .toLowerCase();

  const matches: Array<{ category: "line" | "theory" | "tech"; value: string }> =
    [];

  const testList = (
    values: readonly string[],
    category: "line" | "theory" | "tech",
  ) => {
    for (const raw of values) {
      const value = raw.trim();
      if (!value) continue;
      const tokens = value
        .toLowerCase()
        .split(/[\s,，、/·\-()（）]+/)
        .filter((t) => t.length >= 2);
      const matched =
        haystack.includes(value.toLowerCase()) ||
        tokens.some((tok) => tok.length >= 3 && haystack.includes(tok));
      if (matched) {
        matches.push({ category, value });
      }
      if (matches.length >= 6) return;
    }
  };

  testList(profile.details.researchLines, "line");
  testList(profile.details.theories, "theory");
  testList(profile.details.technologies, "tech");
  return matches;
}

/**
 * Converts a local library `Paper` (including newly imported unclipped PDFs)
 * into a Feed item compatible with the 5-perspective swipe stage.
 */
export function libraryPaperToFeedItem(
  paper: Paper,
): RadarFeedItem & { arrivalTag?: string; _libraryOnly?: true } {
  const meta = paper.metadata ?? {};
  const venueAbbr = storedVenueLabel(meta);
  const venueFullName =
    typeof meta.venueFullName === "string" ? meta.venueFullName : null;
  const venueTier =
    typeof meta.venueTier === "string" ? meta.venueTier : null;
  const venueId = typeof meta.venueId === "string" ? meta.venueId : null;

  const briefOneLiner = extractMarkdownSection(
    paper.briefMd,
    /一句话结论|key\s+takeaway/i,
  );
  const transferPlan = extractMarkdownSection(
    paper.transferMd,
    /可计算迁移方案|replication\s+plan|迁移锚点/i,
  );

  return {
    id: `lib:${paper.id}`,
    uniqueKey: paper.uniqueKey,
    title: paper.title,
    authors: paper.authors,
    abstract: paper.abstract,
    publishedAt: paper.publishedAt,
    publicationDate: publicationYearOnly(paper),
    doi: paper.doi,
    arxivId: paper.arxivId,
    externalUrl: paper.externalUrl,
    oaPdfUrl: paper.oaPdfUrl,
    citationCount: paper.citationCount,
    venueId,
    editionId: null,
    aiScore: null,
    aiTldr: briefOneLiner,
    aiTransferNote: transferPlan,
    matchedDirectionIds: paper.directionIds ?? [],
    authorProfiles: [],
    venueFullName,
    venueTier,
    venueAbbr,
    triageStatus: "saved",
    fetchedAt: paper.createdAt,
    savedPaper: { id: paper.id, importance: paper.importance },
    _libraryOnly: true,
  };
}

export function buildPaperPerspectiveBundle(params: {
  item: RadarFeedItem;
  linkedPaper?: Paper;
  clips?: readonly FigureClipItemV1[];
  discovery?: DiscoveryResult | null;
  discovering?: boolean;
  profile?: ResearchProfile;
  directions?: readonly Direction[];
  directionNames: string[];
  locale: Locale;
}): PaperPerspectiveBundle {
  const {
    item,
    linkedPaper,
    clips = [],
    discovery = null,
    discovering = false,
    profile,
    directionNames,
    locale,
  } = params;

  const story = parsePaperStory(item, locale);
  const paperId = linkedPaper?.id ?? item.savedPaper?.id ?? null;
  const attachment = getVerifiedAttachmentToken(linkedPaper);
  const pageCount =
    typeof linkedPaper?.metadata?.pageCount === "number"
      ? linkedPaper.metadata.pageCount
      : discovery?.totalPages || null;

  const clipRegions = clips.map((clip) =>
    mapGalleryClipToFeedRegion(clip, attachment),
  );
  const discoveredRegions = discovery?.regions ?? [];
  const combined = deduplicateRegions([...clipRegions, ...discoveredRegions]);

  const modelRegions = combined.filter((r) => r.bucket === "model");
  const experimentRegions = combined.filter((r) => r.bucket === "experiment");
  const formulaRegions = combined.filter((r) => r.bucket === "formula");

  // If a paper has figures that all got classified as experiment, or none in model
  // while clips of type "other" exist, keep strict classification without faking.
  const absSignals = extractAbstractSignals(
    linkedPaper?.abstract ?? item.abstract,
  );

  const briefMethodSection = extractMarkdownSection(
    linkedPaper?.briefMd,
    /方法与建模|methods?\s+and\s+modeling/i,
  );
  const briefEvidenceSection = extractMarkdownSection(
    linkedPaper?.briefMd,
    /证据强度|evidence\s+and\s+limitations/i,
  );
  const transferPlanSection = extractMarkdownSection(
    linkedPaper?.transferMd,
    /可计算迁移方案|replication\s+plan/i,
  );
  const transferAnchorSection = extractMarkdownSection(
    linkedPaper?.transferMd,
    /迁移锚点|starting\s+points/i,
  );
  const validationSection = extractMarkdownSection(
    linkedPaper?.transferMd,
    /边界条件|scope\s+and\s+validation/i,
  );

  const hasProfile = Boolean(
    profile &&
      (profile.details.researchLines.length > 0 ||
        profile.details.theories.length > 0 ||
        profile.details.technologies.length > 0 ||
        profile.markdown.trim().length > 20),
  );

  const profileOverlaps = computeProfileOverlaps(item, profile);
  const transferPlanSteps = [
    ...(transferAnchorSection ? [transferAnchorSection] : []),
    ...(transferPlanSection ? [transferPlanSection] : []),
  ];

  const transferNote = story.transfer ?? transferPlanSection ?? null;
  const basisQuote =
    story.finding ??
    story.method ??
    absSignals.methodClues[0] ??
    discovery?.textEvidence.methodExcerpts[0]?.text ??
    null;

  // A clip in one perspective says nothing about discovery in the other two.
  let pdfState: PaperPerspectiveBundle["pdfState"];
  if (linkedPaper?.pdfStatus !== "ready") pdfState = "missing";
  else if (!attachment) pdfState = "error";
  else if (discovering || !discovery) pdfState = "discovering";
  else pdfState = discovery.status === "error" ? "error" : "checked";

  let materialKind: FeedMaterialKind;
  if (pdfState === "missing") {
    materialKind = clipRegions.length ? "gallery_clips" : "abstract_only";
  } else if (combined.length) materialKind = "pdf_with_visuals";
  else if (pdfState === "discovering") materialKind = "pdf_discovering";
  else if (pdfState === "error") materialKind = "pdf_error";
  else materialKind = "pdf_no_structure";

  const datasets = new Map<string, string>();
  for (const raw of [...absSignals.datasets, ...(discovery?.textEvidence.datasets ?? [])]) {
    const label = raw.trim().replace(/\s+/g, " ");
    const key = label.toLowerCase();
    if (key && !datasets.has(key)) datasets.set(key, label);
  }

  return {
    materialKind,
    pdfState,
    primaryVisual: [...modelRegions, ...experimentRegions, ...formulaRegions]
      .find((r) => r.clipImageUrl || r.cropImageUrl) ?? null,
    paperId,
    attachment,
    pageCount,
    story,
    modelRegions,
    experimentRegions,
    formulaRegions,
    abstractMethodClues: absSignals.methodClues,
    abstractQuantSignals: absSignals.quantSignals,
    abstractDatasets: [...datasets.values()],
    abstractFormulas: absSignals.formulas,
    briefMethodSection,
    briefEvidenceSection,
    inspiration: {
      matchedDirections: directionNames,
      profileOverlaps,
      basisQuote,
      transferNote,
      transferPlanSteps,
      validationHint: validationSection,
      hasProfile,
      hasAiTransfer: Boolean(transferNote || transferPlanSteps.length > 0),
    },
    discovery,
    counts: {
      model: modelRegions.length,
      experiment: experimentRegions.length,
      formula: formulaRegions.length,
    },
  };
}
