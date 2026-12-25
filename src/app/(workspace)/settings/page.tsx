"use client";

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
import { useResource, request } from "@/components/api";
import { MemoryManager } from "@/components/memory/memory-manager";
import { AiModelsCard } from "@/components/settings/ai-models-card";
import { BackupCard } from "@/components/settings/backup-card";
import {
  DesktopAboutUpdateCard,
  DesktopProxyCard,
} from "@/components/settings/desktop";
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

const STACK_FIELDS: Array<{
  key: DetailKey;
  label: string;
  placeholder: string;
}> = [
  {
    key: "researchLines",
    label: "研究主线",
    placeholder: "输入一条研究主线，按回车或点添加…",
  },
  {
    key: "theories",
    label: "理论框架",
    placeholder: "例如：因果模型、系统理论…",
  },
  {
    key: "technologies",
    label: "常用方法与技术",
    placeholder: "例如：基线比较、敏感性分析…",
  },
];

const PREFERENCE_FIELDS: Array<{
  key: DetailKey;
  label: string;
  placeholder: string;
}> = [
  {
    key: "preferences",
    label: "筛选偏好",
    placeholder: "例如：优先有原始资料或复现实验支持的研究…",
  },
  {
    key: "exclusions",
    label: "不想看的内容（排除项）",
    placeholder: "例如：泛泛的问卷调查或纯产品宣传…",
  },
];

function splitEntries(raw: string): string[] {
  return raw
    .split(/[\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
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
  return (
    <div className="tag-field">
      <label className="tag-field-label" htmlFor={`profile-${fieldKey}`}>
        {label}
      </label>

      {items.length > 0 && (
        <div className="tag-chips" aria-label={`${label}列表`}>
          {items.map((item, idx) => (
            <span key={`${item}-${idx}`} className="tag-chip">
              <span>{item}</span>
              <button
                type="button"
                className="tag-chip-remove"
                aria-label={`移除「${item}」`}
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
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onAdd();
            }
          }}
        />
        <button
          type="button"
          className="secondary"
          disabled={!draft.trim()}
          onClick={onAdd}
        >
          <Plus />
          添加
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
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const submittingRef = useRef(false);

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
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
      toast("科研画像已保存");
    } catch {
      toast("保存失败，请检查输入并重试", true);
    } finally {
      submittingRef.current = false;
      setPending(false);
    }
  }

  return (
    <form
      id="profile"
      className={styles.hubSection}
      onSubmit={(e) => void handleSubmit(e)}
    >
      <div className={styles.sectionLead}>
        <h2>
          <UserRound aria-hidden="true" />
          科研画像
        </h2>
        <p className="muted">
          让 AI 更懂你的研究方向、方法栈与筛选偏好。画像保存在本机，使用在线模型时会发送相关内容。
        </p>
      </div>

      <section className="settings-section">
        <div className="settings-group-title">
          <span>个人简介与研究定位</span>
        </div>
        <div className="settings-card">
          <div className="settings-card-body settings">
            <label>
              研究简介
              <textarea
                name="markdown"
                rows={6}
                value={markdown}
                onChange={(e) => setMarkdown(e.target.value)}
                placeholder="概述你的学术身份、核心研究问题与近期关注重点…"
              />
            </label>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-group-title">
          <span>研究主线与方法栈</span>
        </div>
        <div className="settings-card">
          <div className="settings-card-body">
            {STACK_FIELDS.map((field) => (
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
          <span>筛选偏好与排除项</span>
        </div>
        <div className="settings-card">
          <div className="settings-card-body">
            {PREFERENCE_FIELDS.map((field) => (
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

      <div className="flex items-center gap-3">
        <button type="submit" className="primary" disabled={pending}>
          保存画像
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
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const { data, error, mutate } = useResource("/api/profile", profile);
  const [activeGroup, setActiveGroup] = useState<SettingsGroupId>("appearance");
  const [pendingSubAnchor, setPendingSubAnchor] = useState<string | null>(null);
  const [profileDraft, setProfileDraft] = useState<ProfileDraftState | null>(
    null,
  );
  const detailScrollRef = useRef<HTMLDivElement>(null);
  const prevGroupRef = useRef<SettingsGroupId>("appearance");
  const pendingSubAnchorRef = useRef<string | null>(null);

  const syncFromLocation = useCallback(() => {
    const resolved = readLocationTarget();
    const nextAnchor = resolved.subAnchor ?? null;
    pendingSubAnchorRef.current = nextAnchor;
    setActiveGroup(resolved.group);
    setPendingSubAnchor(nextAnchor);
  }, []);

  // Hydrate initial ?tab= / #hash deep link & keep synced with router/hashchange/popstate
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

  // Reset detail scroll to top ONLY when activeGroup actually changes without a target sub-anchor
  useEffect(() => {
    if (prevGroupRef.current === activeGroup) return;
    prevGroupRef.current = activeGroup;
    if (!pendingSubAnchorRef.current) {
      detailScrollRef.current?.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [activeGroup]);

  // Align sub-anchors inside the active Sequoia pane (e.g., #memory, #sync-health)
  // without cancelling the scroll when pendingSubAnchor is cleared, and re-align
  // briefly if async cards below expand the scrollable height after initial mount.
  useEffect(() => {
    if (!data || !pendingSubAnchor) return;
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
        attachedScroller.removeEventListener("wheel", cleanupWatch);
        attachedScroller.removeEventListener("pointerdown", cleanupWatch);
        attachedScroller.removeEventListener("touchstart", cleanupWatch);
        attachedScroller = null;
      }
    };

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
      // True when the scroller had enough height to place the target near the top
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
      if (!settled && typeof ResizeObserver !== "undefined") {
        attachedScroller = scroller;
        scroller.addEventListener("wheel", cleanupWatch, { passive: true });
        scroller.addEventListener("pointerdown", cleanupWatch, {
          passive: true,
        });
        scroller.addEventListener("touchstart", cleanupWatch, {
          passive: true,
        });
        observer = new ResizeObserver(() => {
          if (cancelled) return;
          if (scrollToTarget()) {
            cleanupWatch();
            pendingSubAnchorRef.current = null;
            setPendingSubAnchor(null);
          }
        });
        const contentNode = scroller.firstElementChild ?? scroller;
        observer.observe(contentNode);
        timer = setTimeout(() => {
          cleanupWatch();
          if (!cancelled) {
            pendingSubAnchorRef.current = null;
            setPendingSubAnchor(null);
          }
        }, 900);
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
  }, [activeGroup, data, pendingSubAnchor]);

  function selectGroup(group: SettingsGroupId) {
    pendingSubAnchorRef.current = null;
    prevGroupRef.current = group;
    setActiveGroup(group);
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
  if (!data) return <Loading />;

  return (
    <div
      className={styles.sequoiaShell}
      data-settings-sequoia="true"
      data-settings-active-group={activeGroup}
    >
      <nav
        className={styles.sequoiaNav}
        aria-label="设置分区导航"
        data-settings-anchor-bar="true"
      >
        <div
          className={styles.sequoiaNavList}
          data-settings-anchor-tabs="true"
        >
          {SETTINGS_GROUPS.map((group) => {
            const Icon = GROUP_ICONS[group.id];
            const active = activeGroup === group.id;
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
                <span className={styles.sequoiaNavLabelFull}>{group.label}</span>
                <span className={styles.sequoiaNavLabelShort}>
                  {group.shortLabel}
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
        <div className={styles.sequoiaDetailInner}>
          {activeGroup === "appearance" && (
            <>
              <ThemeSwitcher variant="card" />

              <section
                className={styles.languageRowCard}
                aria-label="界面语言与区域"
              >
                <div className={styles.languageRowLead}>
                  <Globe size={16} className="accent shrink-0" aria-hidden="true" />
                  <div>
                    <strong>界面语言与时间口径</strong>
                    <p className="muted text-[12px]">
                      中文工作台 · 截稿与巡检默认按北京时间（UTC+8）校准，学术文献保留英文原文题名与中英双语要点。
                    </p>
                  </div>
                </div>
                <span className={styles.statusPill} data-state="saved">
                  简体中文
                </span>
              </section>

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
            </>
          )}

          {activeGroup === "publishers" && <PublishersAccessCard />}

          {activeGroup === "backup" && (
            <>
              <BackupCard />
              <DesktopAboutUpdateCard />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function Settings() {
  return (
    <Suspense fallback={<Loading />}>
      <SettingsInner />
    </Suspense>
  );
}
