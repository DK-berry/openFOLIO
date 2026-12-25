"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Brain,
  CloudUpload,
  Cpu,
  FileDown,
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
import { PublishersAccessCard } from "@/components/settings/publishers-access-card";
import { SyncHealthCard } from "@/components/settings/sync-health-card";
import {
  SETTINGS_SECTION_ORDER,
  type SettingsSectionId,
} from "@/components/settings/settings-scroll-spy";
import styles from "@/components/settings/settings-cards.module.css";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { Loading, LoadError, useToast } from "@/components/ui/feedback";

type DetailKey = keyof ResearchProfile["details"];
type HubSectionId = SettingsSectionId | "sync-health" | "memory";

const HUB_SECTION_ORDER: readonly HubSectionId[] = [
  SETTINGS_SECTION_ORDER[0]!,
  "sync-health",
  "profile",
  "memory",
  ...SETTINGS_SECTION_ORDER.slice(2),
];

function resolveHubScrollSpySection(input: {
  sections: Array<{
    id: HubSectionId;
    relativeTop: number;
    relativeBottom: number;
  }>;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  anchorOffset: number;
  intersectingIds?: ReadonlySet<HubSectionId>;
}): HubSectionId {
  const {
    sections,
    scrollTop,
    scrollHeight,
    clientHeight,
    anchorOffset,
    intersectingIds,
  } = input;
  if (sections.length === 0) return "appearance";
  if (scrollTop <= 8) return sections[0]!.id;
  if (
    scrollHeight > clientHeight &&
    scrollTop + clientHeight >= scrollHeight - 8
  ) {
    return sections[sections.length - 1]!.id;
  }

  const threshold = anchorOffset + 12;
  let active = sections[0]!.id;
  for (const section of sections) {
    if (section.relativeTop <= threshold) {
      active = section.id;
    } else {
      break;
    }
  }

  if (intersectingIds && intersectingIds.size > 0) {
    if (intersectingIds.has(active)) return active;
    for (const section of sections) {
      if (intersectingIds.has(section.id)) return section.id;
    }
  }
  return active;
}

const ANCHOR_TABS: Array<{
  id: HubSectionId;
  label: string;
  icon: typeof UserRound;
}> = [
  { id: "appearance", label: "外观主题", icon: Palette },
  { id: "sync-health", label: "同步健康", icon: Activity },
  { id: "profile", label: "科研画像", icon: UserRound },
  { id: "memory", label: "科研记忆", icon: Brain },
  { id: "models", label: "AI 模型配置", icon: Cpu },
  { id: "publishers", label: "PDF 获取与插件", icon: FileDown },
  { id: "backup", label: "数据备份", icon: CloudUpload },
];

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

function ProfileForm({
  data,
  save,
}: {
  data: ResearchProfile;
  save: (next: ResearchProfile) => void;
}) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const submittingRef = useRef(false);
  const [markdown, setMarkdown] = useState(data.markdown);
  const [details, setDetails] = useState<ResearchProfile["details"]>(() => ({
    researchLines: [...data.details.researchLines],
    theories: [...data.details.theories],
    technologies: [...data.details.technologies],
    preferences: [...data.details.preferences],
    exclusions: [...data.details.exclusions],
  }));
  const [drafts, setDrafts] = useState<Record<DetailKey, string>>({
    researchLines: "",
    theories: "",
    technologies: "",
    preferences: "",
    exclusions: "",
  });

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
      style={{ scrollMarginTop: 96 }}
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
                rows={10}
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

export default function Settings() {
  const { data, error, mutate } = useResource("/api/profile", profile);
  const [activeAnchor, setActiveAnchor] = useState<HubSectionId>("appearance");
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorBarRef = useRef<HTMLDivElement>(null);
  const hubStackRef = useRef<HTMLDivElement>(null);
  const pendingInitialAnchorRef = useRef<HubSectionId | null>(null);
  const scrollSpyLockedRef = useRef(false);
  const scrollSpyUnlockTimerRef = useRef<number | null>(null);
  const intersectingRef = useRef<Set<HubSectionId>>(new Set());

  const clearScrollSpyLock = useCallback(() => {
    scrollSpyLockedRef.current = false;
    if (scrollSpyUnlockTimerRef.current !== null) {
      window.clearTimeout(scrollSpyUnlockTimerRef.current);
      scrollSpyUnlockTimerRef.current = null;
    }
  }, []);

  const lockScrollSpy = useCallback(
    (durationMs: number) => {
      clearScrollSpyLock();
      scrollSpyLockedRef.current = true;
      scrollSpyUnlockTimerRef.current = window.setTimeout(() => {
        scrollSpyLockedRef.current = false;
        scrollSpyUnlockTimerRef.current = null;
      }, durationMs);
    },
    [clearScrollSpyLock],
  );

  useEffect(() => () => clearScrollSpyLock(), [clearScrollSpyLock]);

  const getAnchorOffset = useCallback(() => {
    const anchorHeight =
      anchorBarRef.current?.getBoundingClientRect().height ?? 57;
    return Math.round(anchorHeight + 24);
  }, []);

  const scrollSectionIntoView = useCallback(
    (sectionId: HubSectionId, behavior?: ScrollBehavior) => {
      const target = document.getElementById(sectionId);
      if (!target) return;
      const prefersReducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const scrollBehavior: ScrollBehavior =
        behavior ?? (prefersReducedMotion ? "auto" : "smooth");

      const scroller = scrollRef.current;
      if (scroller) {
        if (sectionId === "appearance") {
          scroller.scrollTo({ top: 0, behavior: scrollBehavior });
          return;
        }
        const anchorOffset = getAnchorOffset();
        const alignEl = target.querySelector("h2") ?? target;
        const offsetTop =
          alignEl.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop -
          anchorOffset;
        scroller.scrollTo({
          top: Math.max(0, Math.round(offsetTop)),
          behavior: scrollBehavior,
        });
        return;
      }
      target.scrollIntoView({ behavior: scrollBehavior, block: "start" });
    },
    [getAnchorOffset],
  );

  // Sync Scroll-Spy across all 6 settings sections using IntersectionObserver + scroll bounds
  useEffect(() => {
    if (!data) return;
    const scroller = scrollRef.current;
    if (!scroller) return;

    const sectionElements = HUB_SECTION_ORDER.map((id) => ({
      id,
      el: document.getElementById(id),
    })).filter(
      (entry): entry is { id: HubSectionId; el: HTMLElement } =>
        Boolean(entry.el),
    );
    if (sectionElements.length === 0) return;

    const syncActiveAnchor = () => {
      if (scrollSpyLockedRef.current) return;
      const scrollerTop = scroller.getBoundingClientRect().top;
      const snapshots = sectionElements.map(({ id, el }) => {
        const rect = el.getBoundingClientRect();
        return {
          id,
          relativeTop: rect.top - scrollerTop,
          relativeBottom: rect.bottom - scrollerTop,
        };
      });
      const next = resolveHubScrollSpySection({
        sections: snapshots,
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        anchorOffset: getAnchorOffset(),
        intersectingIds: intersectingRef.current,
      });
      setActiveAnchor((prev) => (prev === next ? prev : next));
    };

    let io: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const id = entry.target.id as HubSectionId;
            if (entry.isIntersecting) {
              intersectingRef.current.add(id);
            } else {
              intersectingRef.current.delete(id);
            }
          }
          syncActiveAnchor();
        },
        {
          root: scroller,
          rootMargin: "-64px 0px -65% 0px",
          threshold: [0, 0.1, 0.5],
        },
      );
      for (const { el } of sectionElements) {
        io.observe(el);
      }
    }

    let rafId = 0;
    const handleScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncActiveAnchor();
      });
    };
    scroller.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      io?.disconnect();
      scroller.removeEventListener("scroll", handleScroll);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [data, getAnchorOffset]);

  useEffect(() => {
    if (typeof window === "undefined" || !data) return;
    const params = new URLSearchParams(window.location.search);
    const tab = params.get("tab");
    const hash = window.location.hash.replace(/^#/, "");
    const target = tab || hash;
    if (
      target === "appearance" ||
      target === "sync-health" ||
      target === "memory" ||
      target === "models" ||
      target === "publishers" ||
      target === "backup" ||
      target === "profile"
    ) {
      pendingInitialAnchorRef.current = target;
      lockScrollSpy(900);
      const raf = requestAnimationFrame(() => {
        setActiveAnchor(target);
        scrollSectionIntoView(target);
      });
      const stackEl = hubStackRef.current;
      let observer: ResizeObserver | undefined;
      if (stackEl && typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
          const pending = pendingInitialAnchorRef.current;
          if (!pending) return;
          scrollSectionIntoView(pending, "auto");
        });
        observer.observe(stackEl);
      }
      const clearTimer = window.setTimeout(() => {
        pendingInitialAnchorRef.current = null;
        observer?.disconnect();
      }, 2500);
      return () => {
        cancelAnimationFrame(raf);
        window.clearTimeout(clearTimer);
        observer?.disconnect();
      };
    }
  }, [data, lockScrollSpy, scrollSectionIntoView]);

  function jumpToSection(sectionId: HubSectionId) {
    pendingInitialAnchorRef.current = null;
    lockScrollSpy(750);
    setActiveAnchor(sectionId);
    scrollSectionIntoView(sectionId);
  }

  if (error) return <LoadError retry={() => void mutate()} />;
  if (!data) return <Loading />;

  return (
    <div
      ref={scrollRef}
      className="settings-scroll"
      data-settings-scroll="true"
      onWheel={() => {
        pendingInitialAnchorRef.current = null;
        clearScrollSpyLock();
      }}
      onTouchStart={() => {
        pendingInitialAnchorRef.current = null;
        clearScrollSpyLock();
      }}
    >
      <style>{`
        .settings-scroll [id="appearance"],
        .settings-scroll [id="sync-health"],
        .settings-scroll [id="profile"],
        .settings-scroll [id="memory"],
        .settings-scroll [id="models"],
        .settings-scroll [id="publishers"],
        .settings-scroll [id="backup"] {
          scroll-margin-top: 96px;
        }
        .settings-scroll [id="appearance"],
        .settings-scroll [id="sync-health"],
        .settings-scroll [id="profile"],
        .settings-scroll [id="memory"],
        .settings-scroll [id="models"] {
          padding-bottom: 24px;
        }
        .settings-scroll [id="sync-health"],
        .settings-scroll [id="profile"],
        .settings-scroll [id="memory"],
        .settings-scroll [id="models"],
        .settings-scroll [id="publishers"],
        .settings-scroll [id="backup"] {
          padding-top: 28px;
          border-top: 1px solid var(--line);
        }
      `}</style>
      <div
        ref={anchorBarRef}
        className={styles.anchorBar}
        data-settings-anchor-bar="true"
      >
        <div className={styles.anchorInner}>
          <div
            role="navigation"
            className={styles.anchorTabs}
            aria-label="设置分区导航"
            data-settings-anchor-tabs="true"
          >
            {ANCHOR_TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className={styles.anchorTab}
                aria-current={activeAnchor === id ? "true" : undefined}
                data-settings-tab={id}
                onClick={() => jumpToSection(id)}
              >
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div ref={hubStackRef} className={styles.hubStack}>
        <ThemeSwitcher variant="card" />

        <SyncHealthCard />

        <ProfileForm
          key={data.updatedAt}
          data={data}
          save={(next) => void mutate(next, false)}
        />

        <MemoryManager variant="settings" />

        <AiModelsCard />

        <PublishersAccessCard />

        <BackupCard />
      </div>
    </div>
  );
}
