"use client";
import { StableLabel, useDelayedLoading } from "../ui/timing";
import { InlineError } from "../ui/feedback";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  CloudUpload,
  Cpu,
  FileDown,
  Globe,
  Palette,
  Plus,
  UserRound,
  X,
} from "lucide-react";
import { profile, type ResearchProfile } from "@/shared";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { Preference } from "@/i18n/core/locale";
import { useResource, request } from "@/components/api";
import { MemoryManager } from "@/components/memory/memory-manager";
import { InterestControlCenter } from "@/components/interests/interest-control-center";
import { AiModelsCard } from "@/components/settings/ai-models-card";
import { BackupCard } from "@/components/settings/backup-card";
import {
  DesktopAboutUpdateCard,
  DesktopProxyCard,
} from "@/components/settings/desktop";
import { DiagnosticsExportCard } from "@/components/settings/diagnostics-card";
import { PublishersAccessCard } from "@/components/settings/publishers-access-card";
import {
  resolveSettingsTarget,
  SETTINGS_GROUPS,
  type SettingsGroupId,
} from "@/components/settings/settings-groups";
import { SyncHealthCard } from "@/components/settings/sync-health-card";
import styles from "@/components/settings/settings-cards.module.css";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { Loading, LoadError, useToast } from "@/components/ui/feedback";

type DetailKey = keyof ResearchProfile["details"];

const GROUP_ICONS: Record<SettingsGroupId, typeof Palette> = {
  appearance: Palette,
  models: Cpu,
  research: UserRound,
  publishers: FileDown,
  backup: CloudUpload,
};

function splitEntries(raw: string): string[] {
  return raw
    .split(/[\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function LanguagePreferenceCard() {
  const t = useT("settings");
  const { preference, locale, saving, savePreference } = useLocale();
  const [status, setStatus] = useState<
    | { kind: "saved"; preference: Preference; locale: "zh-CN" | "en-US" }
    | { kind: "error" }
    | null
  >(null);

  const options: ReadonlyArray<{
    value: Preference;
    label: string;
    lang?: string;
  }> = [
    { value: "system", label: t("languageOptionSystem") },
    { value: "zh-CN", label: "简体中文", lang: "zh-CN" },
    { value: "en-US", label: "English", lang: "en" },
  ];

  async function choose(next: Preference) {
    if (saving || preference === next) return;
    setStatus(null);
    try {
      const committed = await savePreference(next);
      setStatus({
        kind: "saved",
        preference: committed.preference,
        locale: committed.locale,
      });
    } catch {
      setStatus({ kind: "error" });
    }
  }

  return (
    <section
      id="language"
      className={styles.languageRowCard}
      aria-label={t("languageCardAria")}
      data-settings-language-card="true"
    >
      <div className={styles.languageRowTop}>
        <div className={styles.languageRowLead}>
          <Globe size={16} className="accent shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <strong>{t("languageCardTitle")}</strong>
            <p className="muted text-[12px] leading-relaxed">
              {t("languageCardDesc")}
            </p>
          </div>
        </div>

        <div
          className={styles.languageSegmented}
          role="radiogroup"
          aria-label={t("languageGroupAria")}
          aria-busy={saving}
          data-settings-language-switcher="true"
        >
          {options.map((opt) => {
            const active = preference === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                lang={opt.lang}
                aria-checked={active}
                disabled={saving}
                className={styles.languageOption}
                data-settings-locale-option={opt.value}
                onClick={() => void choose(opt.value)}
              >
                <StableLabel>{opt.label}</StableLabel>
              </button>
            );
          })}
        </div>
      </div>

      <div aria-live="polite" role="status" className={styles.languageStatus}>
        {saving ? (
          <p className={styles.languageFeedback}>{t("languageSaving")}</p>
        ) : status ? (
          <p
            className={styles.languageFeedback}
            data-state={status.kind === "error" ? "error" : "ok"}
            data-settings-language-feedback="true"
          >
            {status.kind === "error"
              ? t("languageSaveFailed")
              : status.preference === "system"
                ? t("languageSavedSystem", {
                    active: status.locale === "en-US" ? "English" : "简体中文",
                  })
                : t("languageSavedExplicit", {
                    active: status.locale === "en-US" ? "English" : "简体中文",
                  })}
          </p>
        ) : preference === "system" ? (
          <p className={styles.languageFeedback}>
            {t("languageSavedSystem", {
              active: locale === "en-US" ? "English" : "简体中文",
            })}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function TagChipsEditor({
  fieldKey,
  label,
  placeholder,
  items,
  draft,
  onDraftChange,
  onAdd,
  onRemove,
}: {
  fieldKey: DetailKey;
  label: string;
  placeholder: string;
  items: string[];
  draft: string;
  onDraftChange: (value: string) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}) {
  const t = useT("settings");
  return (
    <div className="tag-field">
      <label className="tag-field-label" htmlFor={`profile-${fieldKey}`}>
        {label}
      </label>

      {items.length > 0 && (
        <div className="tag-chips" aria-label={t("tagListAria", { label })}>
          {items.map((item, idx) => (
            <span key={`${item}-${idx}`} className="tag-chip">
              <span>{item}</span>
              <button
                type="button"
                className="tag-chip-remove"
                aria-label={t("tagRemoveAria", { item })}
                onClick={() => onRemove(idx)}
              >
                <X />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="tag-input-row">
        <input
          id={`profile-${fieldKey}`}
          aria-label={label}
          placeholder={placeholder}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
        />
        <button
          type="button"
          className="secondary"
          disabled={!draft.trim()}
          onClick={onAdd}
        >
          <Plus />
          {t("add")}
        </button>
      </div>
    </div>
  );
}

type ProfileDraftState = {
  baseUpdatedAt: string;
  markdown: string;
  details: ResearchProfile["details"];
  drafts: Record<DetailKey, string>;
};

function ProfileForm({
  data,
  cachedDraft,
  onCacheDraft,
  save,
}: {
  data: ResearchProfile;
  cachedDraft: ProfileDraftState | null;
  onCacheDraft: (next: ProfileDraftState | null) => void;
  save: (next: ResearchProfile) => void;
}) {
  const t = useT("settings");
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const submittingRef = useRef(false);

  const stackFields: Array<{
    key: DetailKey;
    label: string;
    placeholder: string;
  }> = [
    {
      key: "researchLines",
      label: t("profileResearchLinesLabel"),
      placeholder: t("profileResearchLinesPlaceholder"),
    },
    {
      key: "theories",
      label: t("profileTheoriesLabel"),
      placeholder: t("profileTheoriesPlaceholder"),
    },
    {
      key: "technologies",
      label: t("profileTechnologiesLabel"),
      placeholder: t("profileTechnologiesPlaceholder"),
    },
  ];

  const preferenceFields: Array<{
    key: DetailKey;
    label: string;
    placeholder: string;
  }> = [
    {
      key: "preferences",
      label: t("profilePreferencesLabel"),
      placeholder: t("profilePreferencesPlaceholder"),
    },
    {
      key: "exclusions",
      label: t("profileExclusionsLabel"),
      placeholder: t("profileExclusionsPlaceholder"),
    },
  ];

  const reusable =
    cachedDraft && cachedDraft.baseUpdatedAt === data.updatedAt
      ? cachedDraft
      : null;

  const [markdown, setMarkdown] = useState(reusable?.markdown ?? data.markdown);
  const [details, setDetails] = useState<ResearchProfile["details"]>(() =>
    reusable
      ? {
          researchLines: [...reusable.details.researchLines],
          theories: [...reusable.details.theories],
          technologies: [...reusable.details.technologies],
          preferences: [...reusable.details.preferences],
          exclusions: [...reusable.details.exclusions],
        }
      : {
          researchLines: [...data.details.researchLines],
          theories: [...data.details.theories],
          technologies: [...data.details.technologies],
          preferences: [...data.details.preferences],
          exclusions: [...data.details.exclusions],
        },
  );
  const [drafts, setDrafts] = useState<Record<DetailKey, string>>(
    () =>
      reusable?.drafts ?? {
        researchLines: "",
        theories: "",
        technologies: "",
        preferences: "",
        exclusions: "",
      },
  );

  // Persist unsaved edits in parent state when user switches Sequoia settings tabs
  useEffect(() => {
    onCacheDraft({
      baseUpdatedAt: data.updatedAt,
      markdown,
      details,
      drafts,
    });
  }, [data.updatedAt, details, drafts, markdown, onCacheDraft]);

  function commitDraft(key: DetailKey) {
    const incoming = splitEntries(drafts[key]);
    if (incoming.length === 0) return;
    setDetails((prev) => ({
      ...prev,
      [key]: [...prev[key], ...incoming],
    }));
    setDrafts((prev) => ({ ...prev, [key]: "" }));
  }

  function removeItem(key: DetailKey, index: number) {
    setDetails((prev) => ({
      ...prev,
      [key]: prev[key].filter((_, i) => i !== index),
    }));
  }

  async function saveProfile() {
    if (pending || submittingRef.current) return;
    submittingRef.current = true;
    const mergedDetails: ResearchProfile["details"] = {
      researchLines: [
        ...details.researchLines,
        ...splitEntries(drafts.researchLines),
      ],
      theories: [...details.theories, ...splitEntries(drafts.theories)],
      technologies: [
        ...details.technologies,
        ...splitEntries(drafts.technologies),
      ],
      preferences: [
        ...details.preferences,
        ...splitEntries(drafts.preferences),
      ],
      exclusions: [...details.exclusions, ...splitEntries(drafts.exclusions)],
    };

    setFailed(false);
    setPending(true);
    try {
      const updated = await request("/api/profile", profile, "PUT", {
        markdown,
        details: mergedDetails,
      });
      setDetails(updated.details);
      setDrafts({
        researchLines: "",
        theories: "",
        technologies: "",
        preferences: "",
        exclusions: "",
      });
      onCacheDraft(null);
      save(updated);
      toast(t("profileSavedToast"));
    } catch {
      setFailed(true);
    } finally {
      submittingRef.current = false;
      setPending(false);
    }
  }

  return (
    <form
      id="profile"
      className={styles.hubSection}
      onSubmit={(e) => e.preventDefault()}
    >
      <div className={styles.sectionLead}>
        <h2>
          <UserRound aria-hidden="true" />
          {t("profileTitle")}
        </h2>
        <p className="muted">{t("profileDesc")}</p>
      </div>

      <section className="settings-section">
        <div className="settings-group-title">
          <span>{t("profileIntroGroup")}</span>
        </div>
        <div className="settings-card">
          <div className="settings-card-body settings">
            <label>
              {t("profileIntroLabel")}
              <textarea
                name="markdown"
                rows={6}
                value={markdown}
                onChange={(e) => setMarkdown(e.target.value)}
                placeholder={t("profileIntroPlaceholder")}
              />
            </label>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-group-title">
          <span>{t("profileStackGroup")}</span>
        </div>
        <div className="settings-card">
          <div className="settings-card-body">
            {stackFields.map((field) => (
              <TagChipsEditor
                key={field.key}
                fieldKey={field.key}
                label={field.label}
                placeholder={field.placeholder}
                items={details[field.key]}
                draft={drafts[field.key]}
                onDraftChange={(val) =>
                  setDrafts((prev) => ({ ...prev, [field.key]: val }))
                }
                onAdd={() => commitDraft(field.key)}
                onRemove={(idx) => removeItem(field.key, idx)}
              />
            ))}
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-group-title">
          <span>{t("profilePreferencesGroup")}</span>
        </div>
        <div className="settings-card">
          <div className="settings-card-body">
            {preferenceFields.map((field) => (
              <TagChipsEditor
                key={field.key}
                fieldKey={field.key}
                label={field.label}
                placeholder={field.placeholder}
                items={details[field.key]}
                draft={drafts[field.key]}
                onDraftChange={(val) =>
                  setDrafts((prev) => ({ ...prev, [field.key]: val }))
                }
                onAdd={() => commitDraft(field.key)}
                onRemove={(idx) => removeItem(field.key, idx)}
              />
            ))}
          </div>
        </div>
      </section>

      <div className="folio-feedback-line">
        {failed && <InlineError message={t("profileSaveFailedToast")} retry={() => void saveProfile()} />}
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className="primary"
          disabled={pending}
          onClick={() => void saveProfile()}
        >
          {t("saveProfileBtn")}
        </button>
      </div>
    </form>
  );
}

function readLocationTarget() {
  if (typeof window === "undefined") {
    return { group: "appearance" as SettingsGroupId, subAnchor: undefined };
  }
  const params = new URLSearchParams(window.location.search);
  return resolveSettingsTarget(params.get("tab"), window.location.hash);
}

function SettingsInner() {
  const t = useT("settings");
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const { data, error, mutate } = useResource("/api/profile", profile);
  const showLoading = useDelayedLoading(!data);
  const [activeGroup, setActiveGroup] = useState<SettingsGroupId>("appearance");
  const [pendingSubAnchor, setPendingSubAnchor] = useState<string | null>(null);
  const [alignInterests, setAlignInterests] = useState(false);
  const [profileDraft, setProfileDraft] = useState<ProfileDraftState | null>(
    null,
  );
  const detailScrollRef = useRef<HTMLDivElement>(null);
  const prevGroupRef = useRef<SettingsGroupId>("appearance");
  const pendingSubAnchorRef = useRef<string | null>(null);

  const groupLabels: Record<
    SettingsGroupId,
    { label: string; shortLabel: string }
  > = {
    appearance: {
      label: t("groupAppearance"),
      shortLabel: t("groupAppearanceShort"),
    },
    models: {
      label: t("groupModels"),
      shortLabel: t("groupModelsShort"),
    },
    research: {
      label: t("groupResearch"),
      shortLabel: t("groupResearchShort"),
    },
    publishers: {
      label: t("groupPublishers"),
      shortLabel: t("groupPublishersShort"),
    },
    backup: {
      label: t("groupBackup"),
      shortLabel: t("groupBackupShort"),
    },
  };

  const syncFromLocation = useCallback(() => {
    const resolved = readLocationTarget();
    const nextAnchor = resolved.subAnchor ?? null;
    pendingSubAnchorRef.current = nextAnchor;
    setActiveGroup(resolved.group);
    setAlignInterests(nextAnchor === "interests");
    setPendingSubAnchor(nextAnchor);
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => syncFromLocation());
    window.addEventListener("hashchange", syncFromLocation);
    window.addEventListener("popstate", syncFromLocation);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", syncFromLocation);
      window.removeEventListener("popstate", syncFromLocation);
    };
  }, [syncFromLocation, tabParam]);

  useEffect(() => {
    if (prevGroupRef.current === activeGroup) return;
    prevGroupRef.current = activeGroup;
    if (!pendingSubAnchorRef.current) {
      detailScrollRef.current?.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [activeGroup]);

  useEffect(() => {
    if (!data || showLoading || !pendingSubAnchor) return;
    const anchorId = pendingSubAnchor;
    let cancelled = false;
    let attempts = 0;
    let frame = 0;
    let observer: ResizeObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attachedScroller: HTMLDivElement | null = null;

    const cleanupWatch = () => {
      observer?.disconnect();
      observer = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (attachedScroller) {
        attachedScroller.removeEventListener("wheel", finish);
        attachedScroller.removeEventListener("pointerdown", finish);
        attachedScroller.removeEventListener("touchstart", finish);
        attachedScroller.removeEventListener("keydown", finish);
        attachedScroller = null;
      }
    };

    function finish() {
      cleanupWatch();
      if (cancelled) return;
      pendingSubAnchorRef.current = null;
      setPendingSubAnchor(null);
    }

    const scrollToTarget = (): boolean => {
      const scroller = detailScrollRef.current;
      const target = document.getElementById(anchorId);
      if (!scroller || !target) return false;
      const scrollerRect = scroller.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = Math.max(
        0,
        Math.round(targetRect.top - scrollerRect.top + scroller.scrollTop - 18),
      );
      scroller.scrollTo({ top: nextTop, behavior: "instant" });
      return Math.abs(scroller.scrollTop - nextTop) <= 4;
    };

    const align = () => {
      if (cancelled) return;
      const scroller = detailScrollRef.current;
      const target = document.getElementById(anchorId);
      if (!scroller || !target) {
        if (attempts < 8) {
          attempts += 1;
          frame = requestAnimationFrame(align);
        } else {
          pendingSubAnchorRef.current = null;
          setPendingSubAnchor(null);
        }
        return;
      }

      const settled = scrollToTarget();
      // The memory list above interests loads separately. Its final height
      // can change even after the first scroll reached the requested offset.
      const watchSiblings = anchorId === "interests";
      if ((!settled || watchSiblings) && typeof ResizeObserver !== "undefined") {
        attachedScroller = scroller;
        scroller.addEventListener("wheel", finish, { passive: true });
        scroller.addEventListener("pointerdown", finish, {
          passive: true,
        });
        scroller.addEventListener("touchstart", finish, {
          passive: true,
        });
        scroller.addEventListener("keydown", finish);
        observer = new ResizeObserver(() => {
          if (cancelled) return;
          if (scrollToTarget() && !watchSiblings) finish();
        });
        const contentNode = scroller.firstElementChild ?? scroller;
        observer.observe(contentNode);
        timer = setTimeout(finish, 900);
        return;
      }

      pendingSubAnchorRef.current = null;
      setPendingSubAnchor(null);
    };

    frame = requestAnimationFrame(align);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      cleanupWatch();
    };
  }, [activeGroup, data, showLoading, pendingSubAnchor]);

  function selectGroup(group: SettingsGroupId) {
    pendingSubAnchorRef.current = null;
    prevGroupRef.current = group;
    setActiveGroup(group);
    setAlignInterests(false);
    setPendingSubAnchor(null);
    detailScrollRef.current?.scrollTo({ top: 0, behavior: "instant" });
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", group);
      url.hash = "";
      window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    }
  }

  if (error) return <LoadError retry={() => void mutate()} />;
  if (!data || showLoading) return <Loading visible={showLoading} />;

  return (
    <div
      className={styles.sequoiaShell}
      data-settings-sequoia="true"
      data-settings-active-group={activeGroup}
    >
      <nav
        className={styles.sequoiaNav}
        aria-label={t("navAria")}
        data-settings-anchor-bar="true"
      >
        <div
          className={styles.sequoiaNavList}
          data-settings-anchor-tabs="true"
        >
          {SETTINGS_GROUPS.map((group) => {
            const Icon = GROUP_ICONS[group.id];
            const active = activeGroup === group.id;
            const localized = groupLabels[group.id];
            return (
              <button
                key={group.id}
                type="button"
                className={styles.sequoiaNavItem}
                aria-current={active ? "page" : undefined}
                data-settings-tab={group.id}
                onClick={() => selectGroup(group.id)}
              >
                <span
                  className={styles.sequoiaIconBadge}
                  data-tone={group.tone}
                  aria-hidden="true"
                >
                  <Icon />
                </span>
                <span className={styles.sequoiaNavLabelFull}>
                  {localized.label}
                </span>
                <span className={styles.sequoiaNavLabelShort}>
                  {localized.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      <div
        ref={detailScrollRef}
        className={styles.sequoiaDetail}
        data-settings-scroll="true"
      >
        <div className={styles.sequoiaDetailInner} data-align-interests={alignInterests}>
          {activeGroup === "appearance" && (
            <>
              <ThemeSwitcher variant="card" />

              <LanguagePreferenceCard />

              <SyncHealthCard />

              <DesktopProxyCard />
            </>
          )}

          {activeGroup === "models" && <AiModelsCard />}

          {activeGroup === "research" && (
            <>
              <ProfileForm
                key={data.updatedAt}
                data={data}
                cachedDraft={profileDraft}
                onCacheDraft={setProfileDraft}
                save={(next) => void mutate(next, false)}
              />
              <div className={styles.paneDivider} />
              <MemoryManager variant="settings" />
              <div className={styles.paneDivider} />
              <InterestControlCenter />
            </>
          )}

          {activeGroup === "publishers" && <PublishersAccessCard />}

          {activeGroup === "backup" && (
            <>
              <BackupCard />
              <DesktopAboutUpdateCard />
              <DiagnosticsExportCard />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function SettingsClient() {
  return (
    <Suspense fallback={<Loading />}>
      <SettingsInner />
    </Suspense>
  );
}
