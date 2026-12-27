"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { Highlight } from "@/shared";
import {
  annotationMarkdown,
  CLIP_LINE,
  highlightCategory,
  QUOTE_LINE,
} from "./annotation-format";
import { ClipImage } from "./annotation-index";
import { MarkdownView } from "./markdown-view";
import type { BriefPayload } from "./types";
import styles from "./reader.module.css";

const NOTE_COMMENT_PREFIX_RE = /^(> (?:批注：|Note:\s*))/;

const TEMPLATE_KEYS = [
  ["tplThreeQuestions", "tplThreeQ1", "tplThreeQ2", "tplThreeQ3"],
  ["tplGrantTransfer", "tplGrant1", "tplGrant2", "tplGrant3"],
  ["tplReviewer", "tplReviewer1", "tplReviewer2", "tplReviewer3"],
] as const;

export function appendMarkdown(existing: string, addition: string) {
  return (
    [existing.trimEnd(), addition.trimEnd()].filter(Boolean).join("\n\n") + "\n"
  );
}

type NoteVersion = { markdown: string; revision: number };
type Draft = NoteVersion & { key: string; editedAt: number };
type SaveResult = { saved: NoteVersion } | { conflict: NoteVersion };

function localDrafts(prefix: string, legacy = false) {
  const drafts: Draft[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      // Match the entire paper ID, including IDs that themselves contain ":".
      const suffix = /^(\d+):[a-zA-Z0-9_-]+$/.exec(key.slice(prefix.length));
      if (!suffix) continue;
      try {
        const value = JSON.parse(localStorage.getItem(key) ?? "null");
        if (
          typeof value?.markdown === "string" &&
          (legacy || value.key === key) &&
          Number.isSafeInteger(value.revision) &&
          value.revision === Number(suffix[1]) &&
          Number.isFinite(value.editedAt)
        )
          drafts.push({ ...value, key });
      } catch {
        // One damaged entry must not hide other recoverable drafts.
      }
    }
  } catch {
    // The editor remains usable when browser storage is unavailable.
  }
  return drafts.sort((a, b) => b.editedAt - a.editedAt);
}

function writeDraft(next: Draft | null, previous: Draft | null) {
  try {
    if (next) localStorage.setItem(next.key, JSON.stringify(next));
    if (
      previous &&
      previous.key !== next?.key &&
      localStorage.getItem(previous.key) === JSON.stringify(previous)
    )
      localStorage.removeItem(previous.key);
  } catch {
    // Keep the current draft in memory when browser storage is unavailable.
  }
}

export function useNoteDraft(
  paperId: string,
  saved: NoteVersion | undefined,
  save: (
    markdown: string,
    expectedRevision: number,
    signal: AbortSignal,
  ) => Promise<SaveResult>,
  libraryScope: string,
  changed: boolean,
) {
  const prefix = `folio:note-draft-v2:${libraryScope}:${encodeURIComponent(paperId)}:`;
  const legacyPrefix = `folio:note-draft:${paperId}:`;
  const [legacy, setLegacy] = useState<Draft[]>([]);
  const [draft, setCurrent] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const owner = useRef<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<NoteVersion | null>(null);
  const [confirmed, setConfirmed] = useState<NoteVersion | null>(null);
  const [loaded, setLoaded] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const base =
    confirmed && confirmed.revision >= (saved?.revision ?? 0)
      ? confirmed
      : saved;
  const markdown = draft?.markdown ?? base?.markdown ?? "";
  const latest = conflict ?? base;
  const stale =
    draft && latest && draft.revision !== latest.revision ? latest : null;
  const conflictVersion = stale ?? conflict;

  const replaceDraft = useCallback((next: Draft | null) => {
    writeDraft(next, draftRef.current);
    draftRef.current = next;
    setCurrent(next);
  }, []);

  useEffect(() => {
    if (!saved || loaded || changed) return;
    // Restore once when the server revision is available, before editing.
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      if (!draftRef.current) {
        const restored = localDrafts(prefix).find(
          (entry) => entry.markdown !== saved.markdown,
        ) ?? null;
        draftRef.current = restored;
        setCurrent(restored);
      }
      setLegacy(localDrafts(legacyPrefix, true));
      setLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [loaded, prefix, legacyPrefix, saved, changed]);

  function setDraft(
    change: string | ((current: string | null) => string),
    fallback?: NoteVersion,
  ) {
    const currentBase = base ?? fallback;
    if (!currentBase || changed) return;
    owner.current ??=
      globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
    const current = draftRef.current;
    const revision = current?.revision ?? currentBase.revision;
    const value =
      typeof change === "string"
        ? change
        : change(current?.markdown ?? currentBase.markdown);
    setFailure(null);
    replaceDraft({
      key: prefix + revision + ":" + owner.current,
      editedAt: Date.now(),
      revision,
      markdown: value,
    });
  }

  const persist = useCallback(
    async (overwrite?: NoteVersion) => {
      const submitted = draftRef.current;
      if (!submitted) return true;
      if (changed || pending.current || (conflictVersion && !overwrite)) return false;
      const controller = new AbortController();
      pending.current = controller;
      setSaving(true);
      setFailure(null);
      try {
        const result = await save(
          submitted.markdown,
          overwrite?.revision ?? submitted.revision,
          controller.signal,
        );
        if (controller.signal.aborted) return false;
        if ("conflict" in result) {
          setConflict(result.conflict);
          return false;
        }
        const current = draftRef.current;
        const saved = result.saved;
        if (current === submitted || current?.markdown === saved.markdown) {
          replaceDraft(null);
        } else if (current) {
          replaceDraft({
            ...current,
            key: prefix + saved.revision + ":" + owner.current,
            revision: saved.revision,
          });
        }
        setConfirmed(saved);
        setConflict(null);
        return draftRef.current === null;
      } catch {
        if (!controller.signal.aborted) setFailure(submitted.markdown);
        return false;
      } finally {
        pending.current = null;
        if (!controller.signal.aborted) setSaving(false);
      }
    },
    [changed, conflictVersion, prefix, replaceDraft, save],
  );

  useEffect(() => {
    if (changed || !draft || saving || failure === draft.markdown || conflictVersion)
      return;
    const timer = setTimeout(() => void persist(), 700);
    return () => clearTimeout(timer);
  }, [changed, conflictVersion, draft, failure, persist, saving]);

  const statusKind: "saving" | "conflict" | "failed" | "pending" | "saved" | "idle" = saving
    ? "saving"
    : conflictVersion
      ? "conflict"
      : failure === markdown
        ? "failed"
        : draft
          ? "pending"
          : base?.revision
            ? "saved"
            : "idle";

  return {
    markdown,
    dirty: draft !== null,
    setDraft,
    persist,
    conflict: conflictVersion,
    loadLatest: () => {
      if (!conflictVersion || pending.current) return;
      replaceDraft(null);
      setConfirmed(conflictVersion);
      setConflict(null);
      setFailure(null);
    },
    ready: loaded && !changed,
    changed,
    legacy,
    saving,
    statusKind,
    status: saving
      ? "正在保存…"
      : conflictVersion
        ? "存在版本冲突"
        : failure === markdown
          ? "保存失败"
          : draft
            ? "等待自动保存…"
            : base?.revision
              ? "已自动保存"
              : "",
  };
}

type Studio = ReturnType<typeof useNoteDraft>;

function NotePreview({
  markdown,
  highlights,
  onJumpPage,
  onJumpHighlight,
  onZoomClip,
  onChange,
}: {
  markdown: string;
  highlights: Highlight[];
  onJumpPage: (page: number) => void;
  onJumpHighlight: (highlight: Highlight) => void;
  onZoomClip: (highlight: Highlight) => void;
  onChange: (markdown: string) => void;
}) {
  const t = useT("reader");
  const { locale } = useLocale();
  const highlightsById = new Map(highlights.map((h) => [h.id, h]));
  const lines = markdown.split(/\r?\n/);
  const sections = [];
  for (let index = 0; index < lines.length;) {
    const start = index;
    const line = lines[index].trim();
    const clip = CLIP_LINE.exec(line);
    const quote = QUOTE_LINE.exec(line);
    if (!clip && !quote) {
      do {
        index++;
      } while (
        index < lines.length &&
        !CLIP_LINE.test(lines[index].trim()) &&
        !QUOTE_LINE.test(lines[index].trim())
      );
      sections.push(
        <MarkdownView
          key={start}
          markdown={lines.slice(start, index).join("\n")}
          onJumpToPage={onJumpPage}
        />,
      );
      continue;
    }

    const linked = highlightsById.get(clip?.[1] ?? quote?.[3] ?? "");
    const page = linked?.page ?? Number(clip?.[2] ?? quote?.[1]);
    const jump = () => (linked ? onJumpHighlight(linked) : onJumpPage(page));
    index++;
    const commentary: string[] = [];
    let existingPrefix: string | null = null;
    while (index < lines.length) {
      const commentMatch = NOTE_COMMENT_PREFIX_RE.exec(lines[index]);
      if (!commentMatch) break;
      existingPrefix ??= commentMatch[1];
      commentary.push(lines[index].slice(commentMatch[1].length));
      index++;
    }
    const commentPrefix =
      existingPrefix ?? (locale === "en-US" ? "> Note: " : "> 批注：");
    const end = index;
    const categoryLabel = clip
      ? t("noteClipHeader")
      : linked
        ? highlightCategory(linked, locale)
        : quote?.[2];
    sections.push(
      <article
        className={styles.noteCard}
        key={start}
        style={{ borderInlineStartColor: linked?.color }}
      >
        <header>
          <button className={styles.citePill} type="button" onClick={jump}>
            [p.{page} ↗]
          </button>
          <span>{categoryLabel}</span>
        </header>
        {clip ? (
          linked?.kind === "area" && linked.imagePath ? (
            <button
              type="button"
              className={styles.clipJump}
              onClick={() => onZoomClip(linked)}
              title={t("noteViewClipTitle", { page })}
            >
              <ClipImage highlight={linked} />
            </button>
          ) : (
            <p className="muted">{t("noteClipDeleted")}</p>
          )
        ) : (
          <blockquote>{quote?.[4]}</blockquote>
        )}
        <textarea
          aria-label={t("noteCommentAria", { page })}
          rows={2}
          placeholder={t("noteCommentPlaceholder")}
          value={commentary.join("\n")}
          onChange={(event) => {
            const value = event.target.value;
            const next = value
              ? value.split("\n").map((part) => `${commentPrefix}${part}`)
              : [];
            onChange(
              [...lines.slice(0, start + 1), ...next, ...lines.slice(end)].join(
                "\n",
              ),
            );
          }}
        />
      </article>,
    );
  }
  return (
    <div className={styles.notePreview} aria-label={t("notePreviewAria")}>
      {sections}
    </div>
  );
}

export function NoteStudio({
  studio,
  currentPage,
  highlights,
  brief,
  onJumpPage,
  onJumpHighlight,
  onZoomClip,
}: {
  studio: Studio;
  currentPage: number;
  highlights: Highlight[];
  brief: BriefPayload | null;
  onJumpPage: (page: number) => void;
  onJumpHighlight: (h: Highlight) => void;
  onZoomClip: (h: Highlight) => void;
}) {
  const t = useT("reader");
  const { locale } = useLocale();
  const [showPreview, setShowPreview] = useState(true);
  const [showLegacy, setShowLegacy] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const { markdown, setDraft } = studio;

  const statusText =
    studio.statusKind === "saving"
      ? t("noteStatusSaving")
      : studio.statusKind === "conflict"
        ? t("noteStatusConflict")
        : studio.statusKind === "failed"
          ? t("noteStatusFailed")
          : studio.statusKind === "pending"
            ? t("noteStatusPending")
            : studio.statusKind === "saved"
              ? t("noteStatusSaved")
              : "";

  function append(content: string, separator = "") {
    setDraft((current) =>
      appendMarkdown(
        current ?? markdown,
        ((current ?? markdown).trim() ? separator : "") + content,
      ),
    );
  }

  function format(before: string, after = "") {
    const input = editor.current;
    if (!input) return;
    const { selectionStart: start, selectionEnd: end } = input;
    const selected = markdown.slice(start, end);
    setDraft(
      markdown.slice(0, start) +
        before +
        selected +
        after +
        markdown.slice(end),
    );
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + before.length, end + before.length);
    });
  }

  function consolidate() {
    const commentPrefix = locale === "en-US" ? "\n> Note: " : "\n> 批注：";
    const sections = [];
    if (brief?.briefMd)
      sections.push(`${t("consolidateBriefHeading")}\n\n${brief.briefMd.trim()}`);
    if (brief?.transferMd)
      sections.push(
        `${t("consolidateTransferHeading")}\n\n${brief.transferMd.trim()}`,
      );
    if (highlights.length)
      sections.push(
        `${t("consolidateHighlightsHeading")}\n\n` +
          highlights
            .map(
              (h) =>
                annotationMarkdown(h, locale) +
                (h.annotation
                  ? h.annotation
                      .split(/\r?\n/)
                      .map((part) => `${commentPrefix}${part}`)
                      .join("")
                  : ""),
            )
            .join("\n\n"),
      );
    if (sections.length) append(sections.join("\n\n---\n\n"), "---\n\n");
  }

  if (studio.changed)
    return (
      <section className={styles.inspectorBody} role="alert">
        <p>{t("noteLibraryChangedAlert")}</p>
        {studio.dirty && (
          <textarea
            aria-label={t("unsavedNoteAria")}
            className={styles.noteEditor}
            value={markdown}
            readOnly
          />
        )}
      </section>
    );

  return (
    <section className={styles.inspectorBody} aria-label={t("noteStudioAria")}>
      {studio.legacy.length > 0 && (
        <div>
          <p>{t("noteLegacyDraftsNotice")}</p>
          <button
            className={styles.popBtn}
            type="button"
            aria-expanded={showLegacy}
            onClick={() => setShowLegacy(!showLegacy)}
          >
            {showLegacy ? t("hideLegacyDrafts") : t("showLegacyDrafts")}
          </button>
          {showLegacy && studio.legacy.map((draft, index) => (
            <label key={draft.key}>
              {t("legacyDraftLabel", {
                index: index + 1,
                time: new Date(draft.editedAt).toLocaleString(locale),
              })}
              <textarea
                className={styles.noteEditor}
                value={draft.markdown}
                readOnly
              />
            </label>
          ))}
        </div>
      )}
      <div
        className={styles.templateStrip}
        role="group"
        aria-label={t("noteTemplatesAria")}
      >
        {TEMPLATE_KEYS.map(([nameKey, ...headingKeys]) => {
          const name = t(nameKey);
          return (
            <button
              key={nameKey}
              type="button"
              className={styles.popBtn}
              disabled={!studio.ready}
              onClick={() =>
                append(
                  `## ${name}\n\n${headingKeys.map((hk) => `### ${t(hk)}\n`).join("\n")}`,
                  "---\n\n",
                )
              }
            >
              {name}
            </button>
          );
        })}
        <div className={styles.noteStatusGroup}>
          <span className={styles.noteStatus} role="status">
            {statusText}
          </span>
          {studio.dirty && !studio.conflict && (
            <button
              type="button"
              className={styles.saveNowBtn}
              disabled={studio.saving}
              onClick={() => void studio.persist()}
            >
              {t("saveNow")}
            </button>
          )}
          {studio.statusKind === "failed" && !studio.dirty && (
            <button
              className={styles.popBtn}
              type="button"
              onClick={() => void studio.persist()}
            >
              {t("retry")}
            </button>
          )}
        </div>
      </div>
      <div
        className={styles.noteToolbar}
        role="group"
        aria-label={t("noteToolbarAria")}
      >
        <button
          type="button"
          disabled={!studio.ready}
          onClick={() => format("## ")}
        >
          H2
        </button>
        <button
          type="button"
          disabled={!studio.ready}
          onClick={() => format("**", "**")}
        >
          {t("fmtBold")}
        </button>
        <button
          type="button"
          disabled={!studio.ready}
          onClick={() => format("- ")}
        >
          {t("fmtList")}
        </button>
        <button
          type="button"
          disabled={!studio.ready}
          onClick={() => format("> ")}
        >
          {t("fmtQuote")}
        </button>
        <button
          type="button"
          disabled={!studio.ready}
          aria-label={t("insertPageAnchorAria")}
          onClick={() => format(`[p.${currentPage} ↗]`)}
        >
          [p.{currentPage} ↗]
        </button>
        <div
          className={`${styles.segmented} ${styles.noteModeSwitch}`}
          role="group"
          aria-label={t("noteDisplayModeAria")}
        >
          <button
            type="button"
            aria-pressed={!showPreview}
            onClick={() => setShowPreview(false)}
          >
            {t("noteModeEdit")}
          </button>
          <button
            type="button"
            aria-pressed={showPreview}
            onClick={() => setShowPreview(true)}
          >
            {t("noteModeSplit")}
          </button>
        </div>
      </div>
      {studio.conflict && (
        <div role="alert">
          <p>{t("noteConflictNotice")}</p>
          <button
            type="button"
            className={styles.popBtn}
            disabled={studio.saving}
            onClick={() =>
              studio.conflict && void studio.persist(studio.conflict)
            }
          >
            {t("useMyVersion")}
          </button>
          <button
            type="button"
            className={styles.popBtn}
            disabled={studio.saving}
            onClick={studio.loadLatest}
          >
            {t("loadServerVersion")}
          </button>
        </div>
      )}
      <textarea
        ref={editor}
        aria-label={t("paperNoteAria")}
        className={`${styles.noteEditor} ${showPreview ? styles.splitEditor : ""}`}
        placeholder={t("paperNotePlaceholder")}
        value={markdown}
        disabled={!studio.ready}
        onChange={(event) => setDraft(event.target.value)}
      />
      {showPreview && markdown.trim() && (
        <NotePreview
          markdown={markdown}
          highlights={highlights}
          onJumpPage={onJumpPage}
          onJumpHighlight={onJumpHighlight}
          onZoomClip={onZoomClip}
          onChange={setDraft}
        />
      )}
      <button
        type="button"
        className={styles.consolidate}
        onClick={consolidate}
        disabled={
          !studio.ready ||
          (!brief?.briefMd && !brief?.transferMd && !highlights.length)
        }
      >
        {t("consolidateNotesBtn")}
      </button>
    </section>
  );
}
