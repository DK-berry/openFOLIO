"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Compass,
  FileUp,
  Images,
  LoaderCircle,
  MessageCircle,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { useT } from "@/i18n/client/use-t";
import type { RadarFeedItem } from "@/shared";
import { pdfAccess } from "@/shared/pdf-access";
import { LibraryClipImage } from "../clip-image";
import { BusyIcon, BusyLabel } from "../ui/timing";
import { EditorialAbstract } from "./editorial-abstract";
import { HorizontalDeck } from "./horizontal-deck";
import { canContinueDiscovery } from "./feed-pdf-discovery";
import { useFeedT, type FeedPerspective } from "./feed-i18n";
import type { PaperPerspectiveBundle } from "./feed-perspective-model";
import {
  dispatchFeedExplore,
} from "./adapters/explore-adapter";
import styles from "./perspective-panels.module.css";

export type PerspectivePanelsProps = {
  item: RadarFeedItem;
  perspective: FeedPerspective;
  bundle: PaperPerspectiveBundle;
  deckIndices: Record<"model" | "experiment" | "formula", number>;
  onDeckIndexChange: (
    bucket: "model" | "experiment" | "formula",
    next: number,
  ) => void;
  onSelectPerspective: (next: FeedPerspective) => void;
  sourceSurface: "feed_card" | "library";
  libraryVisualCount: number;
  onSwitchToLibraryVisuals?: () => void;
  isEnriching: boolean;
  actionsDisabled: boolean;
  onEnrich: (item: RadarFeedItem) => void;
  onDownloadAndRead: (item: RadarFeedItem) => void;
  onTriggerUpload: (item: RadarFeedItem) => void;
  onOpenReader: (item: RadarFeedItem) => void;
  onAskPaper: (item: RadarFeedItem) => void;
  onRetryDiscovery: () => void;
  onBeforeReaderJump?: () => void;
};

export function PerspectivePanels({
  item,
  perspective,
  bundle,
  deckIndices,
  onDeckIndexChange,
  onSelectPerspective,
  sourceSurface,
  libraryVisualCount,
  onSwitchToLibraryVisuals,
  isEnriching,
  actionsDisabled,
  onEnrich,
  onDownloadAndRead,
  onTriggerUpload,
  onOpenReader,
  onAskPaper,
  onRetryDiscovery,
  onBeforeReaderJump,
}: PerspectivePanelsProps) {
  const t = useT("triage");
  const { locale, t: tFeed } = useFeedT();
  const [explainBilingual, setExplainBilingual] = useState(false);

  const access = pdfAccess(item);
  const { primaryVisual, pdfState } = bundle;
  const hasAiDigest = Boolean(bundle.story.oneLineZh || bundle.story.transfer);

  function renderPdfUnlockActions() {
    return (
      <div className={styles.honestActions}>
        {pdfState !== "missing" || item.savedPaper ? (
          <button
            type="button"
            className="secondary"
            disabled={actionsDisabled}
            onClick={() => onOpenReader(item)}
          >
            <BookOpen />
            {tFeed(pdfState === "missing" ? "openReaderGetPdf" : "openReaderManualCrop")}
          </button>
        ) : access ? (
          <button
            type="button"
            className="secondary"
            disabled={actionsDisabled}
            onClick={() => onDownloadAndRead(item)}
          >
            <BookOpen />
            {t("downloadAndRead")}
          </button>
        ) : (
          <button
            type="button"
            className="secondary"
            disabled={actionsDisabled}
            onClick={() => onTriggerUpload(item)}
          >
            <FileUp />
            {t("uploadAndRead")}
          </button>
        )}

        {sourceSurface === "feed_card" &&
          libraryVisualCount > 0 &&
          onSwitchToLibraryVisuals && (
            <button
              type="button"
              className="secondary"
              data-switch-library-visuals="true"
              onClick={onSwitchToLibraryVisuals}
            >
              <Images />
              {tFeed("switchToLibraryVisuals", { count: libraryVisualCount })}
            </button>
          )}
      </div>
    );
  }

  const resume = pdfState === "checked" && canContinueDiscovery(bundle.discovery) && (
    <button type="button" className="secondary" onClick={onRetryDiscovery}>
      <RotateCcw />
      {tFeed("resumeDiscovery")}
    </button>
  );

  function renderLocalNotice(bucket: "model" | "experiment" | "formula") {
    if (pdfState === "discovering") {
      return (
        <div className={styles.discoveringRow} role="status">
          <LoaderCircle className="animate-spin" size={16} />
          <span>{tFeed("materialPdfDiscovering")}</span>
        </div>
      );
    }
    const { discovery } = bundle;
    const error = pdfState === "error" || !discovery;
    const keys = {
      model: ["modelNoStructureTitle", "modelNoStructureBody"],
      experiment: ["expNoStructureTitle", "expNoStructureBody"],
      formula: ["formulaNoStructureTitle", "formulaNoStructureBody"],
    } as const;
    const [title, body] = keys[bucket];
    return (
      <div
        className={styles.honestNotice}
        data-local-pdf-notice={pdfState}
        role={error ? "alert" : undefined}
      >
        <div className={styles.honestTitleRow}>
          <AlertCircle />
          <span>{tFeed(error ? "modelErrorTitle" : title)}</span>
        </div>
        <p className={styles.honestBody}>
          {error
            ? tFeed(bundle.attachment ? "modelErrorBody" : "materialAttachmentUnverified")
            : tFeed(body, { scanned: discovery.scannedPages })}
        </p>
        {resume}
        {error && bundle.attachment && (
          <div className={styles.honestActions}>
            <button type="button" className="secondary" onClick={onRetryDiscovery}>
              <RotateCcw />
              {tFeed("modelRetryDiscovery")}
            </button>
          </div>
        )}
        {renderPdfUnlockActions()}
      </div>
    );
  }

  function handleExploreClue(
    cue: string,
    kind: "model" | "experiment" | "formula" | "text",
  ) {
    dispatchFeedExplore({
      paperId: bundle.paperId ?? item.id,
      kind,
      text: cue,
    });
  }

  // ── 1. OVERVIEW (Default) ────────────────────────────────────────────────
  if (perspective === "overview") {
    const preview = primaryVisual && {
      model: { label: tFeed("overviewModelPreview"), jump: tFeed("overviewJumpModel") },
      experiment: {
        label: tFeed(primaryVisual.kind === "table" ? "overviewTablePreview" : "overviewChartPreview"),
        jump: tFeed("overviewJumpExperiment"),
      },
      formula: { label: tFeed("overviewFormulaPreview"), jump: tFeed("overviewJumpFormula") },
    }[primaryVisual.bucket];
    const abstractSection = item.abstract ? (
      <EditorialAbstract
        key={item.id}
        itemId={item.id}
        abstract={item.abstract}
        defaultExpanded={false}
        collapsedLines={hasAiDigest ? 4 : "none"}
        prioritizeFindings={!hasAiDigest}
        layout={!primaryVisual && !hasAiDigest ? "ledger" : "stack"}
        headerAction={
          !hasAiDigest && sourceSurface === "feed_card" ? (
            <button
              type="button"
              className={styles.enrichPill}
              data-ai-enrich-prompt="true"
              disabled={isEnriching || actionsDisabled}
              onClick={() => onEnrich(item)}
            >
              <BusyIcon pending={isEnriching}>
                <Sparkles size={12} />
              </BusyIcon>
              <BusyLabel
                pending={isEnriching}
                idle={t("generateAiDigest")}
                busy={t("generating")}
              />
            </button>
          ) : undefined
        }
        emptyFallback={!hasAiDigest ? t("emptyAbstractCard") : undefined}
        variant="card"
      />
    ) : bundle.discovery &&
      bundle.discovery.textEvidence.openingExcerpts.length > 0 ? (
      <div className={styles.clueList} data-pdf-opening-excerpts="true">
        <span className={styles.clueEyebrow}>
          {tFeed("overviewPdfOpeningLabel")} ·{" "}
          {tFeed("provenanceOriginalText")}
        </span>
        {bundle.discovery.textEvidence.openingExcerpts.map((ex, i) => (
          <div key={i} className={styles.clueRow}>
            <p className={styles.clueText}>{ex.text}</p>
            <div className={styles.clueRowFooter}>
              <span className={styles.cluePageRef}>
                {tFeed("pageTag", { page: ex.page })}
              </span>
            </div>
          </div>
        ))}
      </div>
    ) : (
      <EditorialAbstract
        key={item.id}
        itemId={item.id}
        abstract={item.abstract}
        defaultExpanded={false}
        collapsedLines={hasAiDigest ? 4 : "none"}
        headerAction={
          !hasAiDigest && sourceSurface === "feed_card" ? (
            <button
              type="button"
              className={styles.enrichPill}
              data-ai-enrich-prompt="true"
              disabled={isEnriching || actionsDisabled}
              onClick={() => onEnrich(item)}
            >
              <BusyIcon pending={isEnriching}>
                <Sparkles size={12} />
              </BusyIcon>
              <BusyLabel
                pending={isEnriching}
                idle={t("generateAiDigest")}
                busy={t("generating")}
              />
            </button>
          ) : undefined
        }
        emptyFallback={!hasAiDigest ? t("emptyAbstractCard") : undefined}
        variant="card"
      />
    );

    const digestSection = hasAiDigest && (
      <section
        className={styles.digestEditorial}
        aria-label={t("aiDigestAria")}
        data-ai-digest="true"
      >
        {bundle.story.oneLineZh && (
          <div className={styles.digestItem}>
            <span className={styles.digestEyebrow}>
              {t("oneLineLabel")} · {tFeed("overviewContributionLabel")}
            </span>
            <p className={styles.digestLead}>{bundle.story.oneLineZh}</p>
          </div>
        )}
        {bundle.story.finding && (
          <div className={styles.digestItem}>
            <span className={styles.digestEyebrow}>
              {tFeed("overviewFindingLabel")}
            </span>
            <p className={styles.digestBody}>{bundle.story.finding}</p>
          </div>
        )}
        {bundle.story.method && (
          <div className={styles.digestItem}>
            <span className={styles.digestEyebrow}>
              {tFeed("overviewApproachLabel")}
            </span>
            <p className={styles.digestBody}>{bundle.story.method}</p>
          </div>
        )}
        {bundle.story.transfer && (
          <div className={styles.digestItem}>
            <span className={styles.digestEyebrow} data-accent="true">
              <Sparkles />
              {t("transferLabel")}
            </span>
            <p className={styles.digestBody}>{bundle.story.transfer}</p>
          </div>
        )}
      </section>
    );

    const visualShowcase = primaryVisual && preview && (
      <aside
        className={styles.visualShowcase}
        data-overview-visual-preview="true"
      >
        <div className={styles.visualShowcaseHead}>
          <span className={styles.digestEyebrow}>
            {preview.label} · {tFeed("pageTag", { page: primaryVisual.page })}
          </span>
          {bundle.discovery && (
            <span className={styles.discoverMetaNote}>
              {tFeed("discoverElapsedNote", {
                pages: bundle.discovery.scannedPages,
                ms: bundle.discovery.elapsedMs,
              })}
            </span>
          )}
        </div>
        <button
          type="button"
          className={styles.visualShowcaseThumb}
          onClick={() => onSelectPerspective(primaryVisual.bucket)}
          aria-label={preview.jump}
        >
          {primaryVisual.clipImageUrl ? (
            <LibraryClipImage
              src={primaryVisual.clipImageUrl}
              alt={primaryVisual.caption || preview.label}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={primaryVisual.cropImageUrl}
              alt={primaryVisual.caption || preview.label}
            />
          )}
        </button>
        {primaryVisual.caption && (
          <p className={styles.visualShowcaseCaption}>{primaryVisual.caption}</p>
        )}
        <div className={styles.previewActions}>
          <button
            type="button"
            className={styles.inlineLinkBtn}
            onClick={() => onSelectPerspective(primaryVisual.bucket)}
          >
            {preview.jump}
            <ArrowRight />
          </button>
        </div>
      </aside>
    );

    return (
      <div
        className={styles.panelRoot}
        data-perspective-panel="overview"
        data-material-kind={bundle.materialKind}
        data-has-visual-showcase={visualShowcase ? "true" : "false"}
      >
        {visualShowcase ? (
          <div className={styles.overviewVisualSplit}>
            <div className={styles.overviewMainCol}>
              {digestSection}
              {abstractSection}
            </div>
            {visualShowcase}
          </div>
        ) : (
          <>
            {digestSection}
            {abstractSection}
          </>
        )}
      </div>
    );
  }

  // Never clamp a restored position to a different source image. The
  // requested item may lie just beyond this pass's time budget.
  if (perspective !== "inspiration") {
    const requested = deckIndices[perspective];
    const count = bundle[`${perspective}Regions`].length;
    if (requested > 0 && requested >= count && pdfState !== "missing") {
      return (
        <div className={styles.panelRoot} data-perspective-panel={perspective} data-material-kind={bundle.materialKind}>
          {pdfState !== "checked" ? renderLocalNotice(perspective) : (
            <div className={styles.honestNotice} role="status">
              <p className={styles.honestBody}>
                {tFeed("slideNotFound", { index: requested + 1, scanned: bundle.discovery?.scannedPages ?? 0 })}
              </p>
              <div className={styles.honestActions}>
                {resume}
                {count > 0 && (
                  <button type="button" className="secondary" onClick={() => onDeckIndexChange(perspective, 0)}>
                    {tFeed("showFirstSlide")}
                  </button>
                )}
              </div>
              {renderPdfUnlockActions()}
            </div>
          )}
        </div>
      );
    }
  }

  // ── 2. MODEL PERSPECTIVE ─────────────────────────────────────────────────
  if (perspective === "model") {
    const modelExplainZh =
      bundle.story.method ||
      bundle.briefMethodSection ||
      bundle.story.oneLineZh ||
      null;
    const modelExplainEn =
      bundle.abstractMethodClues[0] ||
      bundle.discovery?.textEvidence.methodExcerpts[0]?.text ||
      null;

    return (
      <div
        className={styles.panelRoot}
        data-perspective-panel="model"
        data-material-kind={bundle.materialKind}
      >
        <div className={styles.panelHeadingRow}>
          <h3 className={styles.panelTitle}>{tFeed("modelSectionTitle")}</h3>
          {bundle.modelRegions.length > 0 && modelExplainZh && modelExplainEn && (
            <div
              className={styles.langToggle}
              role="group"
              aria-label={tFeed("modelExplainLangAria")}
            >
              <button
                type="button"
                aria-pressed={!explainBilingual}
                onClick={() => setExplainBilingual(false)}
              >
                {tFeed("modelExplainOriginal")}
              </button>
              <button
                type="button"
                aria-pressed={explainBilingual}
                onClick={() => setExplainBilingual(true)}
              >
                {tFeed("modelExplainBilingual")}
              </button>
            </div>
          )}
        </div>

        {bundle.modelRegions.length > 0 && resume}
        {bundle.modelRegions.length > 0 ? (
          <HorizontalDeck
            items={bundle.modelRegions}
            perspective="model"
            activeIndex={deckIndices.model}
            onIndexChange={(next) => onDeckIndexChange("model", next)}
            radarItemId={sourceSurface === "feed_card" ? item.id : undefined}
            sourceSurface={sourceSurface}
            onBeforeReaderJump={onBeforeReaderJump}
            renderSupplement={() => {
              // The deck already shows the source caption. Abstract and PDF
              // excerpts alone do not constitute an explanation of this figure.
              if (!modelExplainZh) return null;
              return (
                <div className={styles.inferenceBlock} data-explanation-block="model">
                  <span className={styles.inferenceTag}>
                    <Sparkles />
                    {tFeed("provenanceAiExplanation")}
                  </span>
                  {explainBilingual && modelExplainEn ? (
                    <div className={styles.bilingualColumns}>
                      <div className={styles.explainColumn}>
                        <span className={styles.explainSubLabel}>
                          {tFeed("modelExplainZhLabel")}
                        </span>
                        <p className={styles.digestBody}>{modelExplainZh}</p>
                      </div>
                      <div className={styles.explainColumn}>
                        <span className={styles.explainSubLabel}>
                          {tFeed("modelExplainEnLabel")}
                        </span>
                        <p className={styles.digestBody}>{modelExplainEn}</p>
                      </div>
                    </div>
                  ) : (
                    <p className={styles.digestBody}>{modelExplainZh}</p>
                  )}
                </div>
              );
            }}
          />
        ) : pdfState !== "missing" ? (
          renderLocalNotice("model")
        ) : (
          <div className={styles.honestNotice} data-abstract-only-notice="model">
            <div className={styles.honestTitleRow}>
              <AlertCircle />
              <span>{tFeed("modelAbstractOnlyTitle")}</span>
            </div>
            <p className={styles.honestBody}>{tFeed("modelAbstractOnlyBody")}</p>
            {renderPdfUnlockActions()}
          </div>
        )}

        {/* Abstract / PDF method clues (always clearly labeled as text clues, never pretending to be a figure) */}
        {bundle.modelRegions.length === 0 &&
          (modelExplainZh || bundle.abstractMethodClues.length > 0) && (
            <div className={styles.panelRoot}>
              {modelExplainZh && (
                <div className={styles.inferenceBlock}>
                  <span className={styles.inferenceTag}>
                    <Sparkles />
                    {tFeed("overviewApproachLabel")} · {tFeed("provenanceAiExplanation")}
                  </span>
                  <p className={styles.digestBody}>{modelExplainZh}</p>
                </div>
              )}
              {bundle.abstractMethodClues.length > 0 && (
                <div className={styles.digestItem}>
                  <span className={styles.digestEyebrow}>
                    {tFeed("modelAbstractClueLabel")} · {tFeed("provenanceRuleClue")}
                  </span>
                  <ul className={styles.clueList}>
                    {bundle.abstractMethodClues.map((clue, idx) => (
                      <li key={idx} className={styles.clueRow}>
                        <p className={styles.clueText}>{clue}</p>
                        <div className={styles.clueMeta}>
                          <button
                            type="button"
                            className={styles.inlineLinkBtn}
                            onClick={() => handleExploreClue(clue, "model")}
                          >
                            <Compass />
                            {tFeed("exploreThisClue")}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
      </div>
    );
  }

  // ── 3. EXPERIMENT PERSPECTIVE ────────────────────────────────────────────
  if (perspective === "experiment") {
    return (
      <div
        className={styles.panelRoot}
        data-perspective-panel="experiment"
        data-material-kind={bundle.materialKind}
      >
        <div className={styles.panelHeadingRow}>
          <h3 className={styles.panelTitle}>{tFeed("expSectionTitle")}</h3>
        </div>

        {/* Datasets & Verbatim Quantitative Metrics */}
        {(bundle.abstractDatasets.length > 0 ||
          bundle.abstractQuantSignals.length > 0) && (
          <div className={styles.panelRoot}>
            {bundle.abstractDatasets.length > 0 && (
              <div className={styles.digestItem}>
                <span className={styles.digestEyebrow}>
                  {tFeed("expDatasetsLabel")} · {tFeed("provenanceOriginalText")}
                </span>
                <div className={styles.chipRow}>
                  {bundle.abstractDatasets.map((ds) => (
                    <span key={ds} className={styles.datasetChip}>
                      {ds}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {bundle.abstractQuantSignals.length > 0 && (
              <div className={styles.digestItem}>
                <span className={styles.digestEyebrow}>
                  {tFeed("expMetricsLabel")} · {tFeed("provenanceOriginalText")}
                </span>
                <div className={styles.chipRow}>
                  {bundle.abstractQuantSignals.map((sig) => (
                    <span key={sig} className={styles.metricChip}>
                      {sig}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Real Tables & Result Charts Horizontal Deck */}
        {bundle.experimentRegions.length > 0 && resume}
        {bundle.experimentRegions.length > 0 ? (
          <HorizontalDeck
            items={bundle.experimentRegions}
            perspective="experiment"
            activeIndex={deckIndices.experiment}
            onIndexChange={(next) => onDeckIndexChange("experiment", next)}
            radarItemId={sourceSurface === "feed_card" ? item.id : undefined}
            sourceSurface={sourceSurface}
            onBeforeReaderJump={onBeforeReaderJump}
          />
        ) : pdfState !== "missing" ? (
          renderLocalNotice("experiment")
        ) : (
          <div className={styles.honestNotice} data-abstract-only-notice="experiment">
            <div className={styles.honestTitleRow}>
              <AlertCircle />
              <span>{tFeed("expAbstractOnlyTitle")}</span>
            </div>
            <p className={styles.honestBody}>{tFeed("expAbstractOnlyBody")}</p>
            {bundle.abstractQuantSignals.length === 0 &&
              bundle.abstractDatasets.length === 0 && (
                <p className={styles.honestBody}>
                  {tFeed("expNoMetricsInAbstract")}
                </p>
              )}
            {renderPdfUnlockActions()}
          </div>
        )}

        {/* Findings & Ablation Text Evidence */}
        {(bundle.story.finding ||
          bundle.briefEvidenceSection ||
          (bundle.discovery?.textEvidence.ablationExcerpts.length ?? 0) > 0) && (
          <div className={styles.panelRoot}>
            {(bundle.story.finding || bundle.briefEvidenceSection) && (
              <div className={styles.inferenceBlock}>
                <span className={styles.inferenceTag}>
                  <Sparkles />
                  {tFeed("expFindingsLabel")} · {tFeed("provenanceAiExplanation")}
                </span>
                <p className={styles.digestBody}>
                  {bundle.story.finding || bundle.briefEvidenceSection}
                </p>
              </div>
            )}
            {bundle.discovery &&
              bundle.discovery.textEvidence.ablationExcerpts.length > 0 && (
                <ul className={styles.clueList}>
                  {bundle.discovery.textEvidence.ablationExcerpts.map(
                    (ex, idx) => (
                      <li key={idx} className={styles.clueRow}>
                        <span className={styles.digestEyebrow}>
                          {tFeed("expAblationLabel")} ·{" "}
                          {tFeed("pageTag", { page: ex.page })}
                        </span>
                        <p className={styles.clueText}>{ex.text}</p>
                      </li>
                    ),
                  )}
                </ul>
              )}
          </div>
        )}
      </div>
    );
  }

  // ── 4. FORMULA PERSPECTIVE ───────────────────────────────────────────────
  if (perspective === "formula") {
    return (
      <div
        className={styles.panelRoot}
        data-perspective-panel="formula"
        data-material-kind={bundle.materialKind}
      >
        <div className={styles.panelHeadingRow}>
          <h3 className={styles.panelTitle}>{tFeed("formulaSectionTitle")}</h3>
        </div>

        {bundle.formulaRegions.length > 0 && resume}
        {bundle.formulaRegions.length > 0 ? (
          <HorizontalDeck
            items={bundle.formulaRegions}
            perspective="formula"
            activeIndex={deckIndices.formula}
            onIndexChange={(next) => onDeckIndexChange("formula", next)}
            radarItemId={sourceSurface === "feed_card" ? item.id : undefined}
            sourceSurface={sourceSurface}
            onBeforeReaderJump={onBeforeReaderJump}
            renderSupplement={(region) => {
              const intuition =
                (locale === "en-US"
                  ? region.captionEn || bundle.abstractMethodClues[0]
                  : region.captionZh || bundle.story.method) || null;
              if (!intuition) return null;
              return (
                <div className={styles.inferenceBlock} data-explanation-block="formula">
                  <span className={styles.inferenceTag}>
                    <Sparkles />
                    {tFeed("formulaIntuitionLabel")}
                  </span>
                  <p className={styles.digestBody}>{intuition}</p>
                </div>
              );
            }}
          />
        ) : pdfState !== "missing" ? (
          renderLocalNotice("formula")
        ) : (
          <div className={styles.honestNotice} data-abstract-only-notice="formula">
            <div className={styles.honestTitleRow}>
              <AlertCircle />
              <span>{tFeed("formulaAbstractOnlyTitle")}</span>
            </div>
            <p className={styles.honestBody}>{tFeed("formulaAbstractOnlyBody")}</p>
            {bundle.abstractFormulas.length > 0 && (
              <div className={styles.digestItem}>
                <span className={styles.digestEyebrow}>
                  {tFeed("formulaAbstractExprLabel")} ·{" "}
                  {tFeed("provenanceOriginalText")}
                </span>
                <div className={styles.chipRow}>
                  {bundle.abstractFormulas.map((expr) => (
                    <span key={expr} className={styles.datasetChip}>
                      {expr}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {renderPdfUnlockActions()}
          </div>
        )}
      </div>
    );
  }

  // ── 5. INSPIRATION PERSPECTIVE ───────────────────────────────────────────
  const { inspiration } = bundle;
  return (
    <div
      className={styles.panelRoot}
      data-perspective-panel="inspiration"
      data-material-kind={bundle.materialKind}
    >
      <div className={styles.panelHeadingRow}>
        <h3 className={styles.panelTitle}>{tFeed("inspSectionTitle")}</h3>
      </div>

      <div className={styles.inspirationGrid}>
        {/* 1. Transparent Factual Basis & Research Profile Match */}
        <div className={styles.clueCard} data-inspiration-basis="true">
          <span className={styles.digestEyebrow}>
            {tFeed("inspBasisLabel")} · {tFeed("provenanceProfileMatch")}
          </span>

          {inspiration.matchedDirections.length > 0 && (
            <div className={styles.digestItem}>
              <span className={styles.explainSubLabel}>
                {tFeed("inspMatchedDirectionsLabel")}
              </span>
              <div className={styles.chipRow}>
                {inspiration.matchedDirections.map((d) => (
                  <span key={d} className={styles.metricChip}>
                    {d}
                  </span>
                ))}
              </div>
            </div>
          )}

          {inspiration.profileOverlaps.length > 0 && (
            <div className={styles.digestItem}>
              <span className={styles.explainSubLabel}>
                {tFeed("inspProfileOverlapLabel")}
              </span>
              <div className={styles.chipRow}>
                {inspiration.profileOverlaps.map((ov) => (
                  <span
                    key={`${ov.category}-${ov.value}`}
                    className={styles.overlapChip}
                  >
                    {ov.value}
                  </span>
                ))}
              </div>
            </div>
          )}

          {inspiration.basisQuote && (
            <p className={styles.clueText}>{inspiration.basisQuote}</p>
          )}

          {!inspiration.hasProfile && (
            <div className={styles.clueMeta}>
              <span>{tFeed("inspNoProfileHint")}</span>
              <Link href="/settings?tab=profile" className={styles.inlineLinkBtn}>
                {tFeed("inspEditProfileLink")}
                <ArrowRight />
              </Link>
            </div>
          )}
        </div>

        {/* 2. Concrete Transfer Path (Strictly Labeled as AI / Heuristic Inference) */}
        {inspiration.hasAiTransfer ? (
          <div className={styles.inferenceBlock} data-inspiration-transfer="true">
            <span className={styles.inferenceTag}>
              <Sparkles />
              {tFeed("inspTransferPathLabel")}
            </span>
            {inspiration.transferNote && (
              <p className={styles.digestLead}>{inspiration.transferNote}</p>
            )}
            {inspiration.transferPlanSteps
              .filter((step) => step !== inspiration.transferNote)
              .map((step, idx) => (
                <p key={idx} className={styles.digestBody}>
                  {step}
                </p>
              ))}
            {inspiration.validationHint && (
              <>
                <div className={styles.dividerRule} />
                <span className={styles.explainSubLabel}>
                  {tFeed("inspValidationLabel")}
                </span>
                <p className={styles.digestBody}>{inspiration.validationHint}</p>
              </>
            )}
          </div>
        ) : (
          <div className={styles.honestNotice}>
            <div className={styles.honestTitleRow}>
              <Sparkles />
              <span>{tFeed("inspNoAiYetTitle")}</span>
            </div>
            <p className={styles.honestBody}>{tFeed("inspNoAiYetBody")}</p>
            {sourceSurface === "feed_card" && (
              <div className={styles.honestActions}>
                <button
                  type="button"
                  className="secondary"
                  disabled={isEnriching || actionsDisabled}
                  onClick={() => onEnrich(item)}
                >
                  <BusyIcon pending={isEnriching}>
                    <Sparkles size={13} />
                  </BusyIcon>
                  <BusyLabel
                    pending={isEnriching}
                    idle={t("generateAiDigest")}
                    busy={t("generating")}
                  />
                </button>
              </div>
            )}
          </div>
        )}

        {/* 3. Actions: Deep-dive in Assistant + Local Explore */}
        <div className={styles.honestActions}>
          <button
            type="button"
            className="secondary"
            onClick={() => onAskPaper(item)}
          >
            <MessageCircle />
            {tFeed("inspAskDeepDive")}
          </button>
          <button
            type="button"
            className="secondary"
            data-inspiration-explore="true"
            onClick={() => handleExploreClue(inspiration.basisQuote || item.title, "text")}
          >
            <Compass />
            {tFeed("exploreThisClue")}
          </button>
        </div>
      </div>
    </div>
  );
}
