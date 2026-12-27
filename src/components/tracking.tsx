"use client";
import { Recommend } from "./venues/recommend";
import {
  Archive,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Compass,
  LibraryBig,
  Pencil,
  Play,
  Plus,
  Presentation,
  Rss,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import {
  direction,
  directionList,
  patrolStatus,
  venue,
  venueCoverageResponse,
  venueList,
  type Direction,
  type PatrolStatus,
  type Venue,
  type VenueCoverageItem,
} from "@/shared";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { request, useResource } from "./api";
import { ToolbarPortal } from "./layout/toolbar-portal";
import { useSyncJobs } from "./sync/sync-context";
import {
  ConfirmDialog,
  Dialog,
  Empty,
  Loading,
  LoadError,
  useToast,
} from "./ui/feedback";
import { Select } from "./ui/select";

type Entry = Venue | Direction;

const kinds = {
  conference: "会议",
  journal: "期刊",
  preprint: "预印本",
  feed: "热榜 / 追踪刊会",
};

const connectors = {
  openalex: "自动匹配",
  dblp: "DBLP",
  openreview: "OpenReview",
  arxiv: "arXiv",
  hf_papers: "Hugging Face Daily Papers",
  custom_url: "自定义网址",
};

type VenueGroupKey = "priority" | "general" | "preprint_feed";

export function classifyVenueGroup(v: Venue): VenueGroupKey {
  if (v.kind === "preprint" || v.kind === "feed") return "preprint_feed";
  return v.connectorConfig.priority === true ? "priority" : "general";
}

function isTopConference(v: Venue): boolean {
  if (v.kind !== "conference") return false;
  const rank = v.rankValue ?? "";
  return (
    /CCF-A/i.test(rank) || rank.includes("顶会")
  );
}

function isTopJournal(v: Venue): boolean {
  if (v.kind !== "journal") return false;
  const rank = v.rankValue ?? "";
  return /CCF-A|Q1|顶刊|Nature|Science/i.test(rank);
}

function getVenueKindBadge(v: Pick<Venue, "abbr" | "kind" | "rankValue">): {
  label: string;
  isTop: boolean;
} {
  if (v.kind === "conference") {
    const top = isTopConference(v as Venue);
    return { label: top ? "顶会" : "会议", isTop: top };
  }
  if (v.kind === "journal") {
    const top = isTopJournal(v as Venue);
    return { label: top ? "顶刊" : "期刊", isTop: top };
  }
  if (v.kind === "preprint") {
    return { label: "预印本", isTop: false };
  }
  return { label: "追踪刊会", isTop: false };
}

export function resolveVenueBadges(
  v: Pick<Venue, "abbr" | "kind" | "rankValue">,
): { kindLabel: string; isTop: boolean; rankLabel: string | null } {
  const kindBadge = getVenueKindBadge(v);
  const cleanedRank = formatVenueTierLabel(v.rankValue, v.abbr);
  if (!cleanedRank) {
    return { kindLabel: kindBadge.label, isTop: kindBadge.isTop, rankLabel: null };
  }

  if (
    cleanedRank === kindBadge.label ||
    (kindBadge.label === "顶会" && cleanedRank === "领域顶会") ||
    (kindBadge.label === "顶刊" && cleanedRank === "领域顶刊")
  ) {
    return {
      kindLabel:
        cleanedRank === "领域顶会" || cleanedRank === "领域顶刊"
          ? cleanedRank
          : kindBadge.label,
      isTop: kindBadge.isTop,
      rankLabel: null,
    };
  }

  return {
    kindLabel: kindBadge.label,
    isTop: kindBadge.isTop,
    rankLabel: cleanedRank,
  };
}

export function summarizeVenueError(
  raw?: string | null,
  maxLen = 72,
): { summary: string; full: string; truncated: boolean } | null {
  const full = raw?.replace(/\s+/g, " ").trim() ?? "";
  if (!full) return null;

  const withoutUrls = full
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[（(]\s*[)）]/g, "")
    .replace(/(?:\s*[·•,，;；:：-]\s*)+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const base = withoutUrls || full;

  if (base.length <= maxLen) {
    return {
      summary: base,
      full,
      truncated: base !== full,
    };
  }
  const clipped = base.slice(0, maxLen).replace(/[·•,，;；:：\s-]+$/g, "");
  return {
    summary: `${clipped}…`,
    full,
    truncated: true,
  };
}

export function formatCoverageScopeLabel(
  items: ReadonlyArray<Pick<VenueCoverageItem, "yearsCovered">>,
): string {
  const uniqueYears = new Set<string>();
  for (const item of items) {
    const y = item.yearsCovered?.trim();
    if (y) uniqueYears.add(y);
  }
  if (uniqueYears.size === 1) {
    const only = Array.from(uniqueYears)[0]!;
    return `${only} 本轮扫描`;
  }
  if (uniqueYears.size === 0) {
    return "本年度扫描";
  }
  return "本轮扫描";
}

type VenueTypeFilter = "all" | "conference" | "journal";
type VenueDomainFilter = "all" | "priority" | "general";

function extractFocusSummary(rubricPrompt: string): string | null {
  const text = rubricPrompt.trim();
  if (!text) return null;
  const focusMatch = text.match(/核心关注[：:]\s*([^\n。！？]+[。！？]?)/);
  if (focusMatch?.[1]) return focusMatch[1].trim();
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith("你是 Folio") &&
        !l.startsWith("你是 openFOLIO") &&
        !l.startsWith("评分档位"),
    );
  const first = lines[0];
  if (!first) return null;
  return first.length > 90 ? first.slice(0, 90) + "…" : first;
}

function friendlyTrackingError(raw: string): string {
  if (/slug/i.test(raw)) {
    return "名称需要包含文字或数字，请修改后重试";
  }
  return raw;
}

function SourceFields({ entry }: { entry?: Venue }) {
  return (
    <>
      <label>
        简称
        <input
          name="abbr"
          required
          defaultValue={entry?.abbr}
          placeholder="例如：NeurIPS、AGU"
        />
      </label>
      <label>
        完整名称
        <input
          name="fullName"
          required
          defaultValue={entry?.fullName}
          placeholder="例如：Journal of Example Research"
        />
      </label>
      <div className="field-row">
        <label>
          类型
          <Select size="lg" fullWidth name="kind" defaultValue={entry?.kind ?? "conference"}>
            {Object.entries(kinds).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </label>
        <label>
          级别
          <input
            name="rankValue"
            defaultValue={entry?.rankValue ?? ""}
            placeholder="如 CCF-A / 领域顶会 / CAS Q1"
          />
        </label>
      </div>

      <details className="advanced-disclosure">
        <summary>
          <ChevronRight size={14} />
          高级设置（数据来源）
        </summary>
        <div className="advanced-disclosure-body">
          <div className="field-row">
            <label>
              数据来源
              <Select
                size="lg"
                fullWidth
                name="connectorType"
                defaultValue={entry?.connectorType ?? "openalex"}
              >
                {Object.entries(connectors).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              评级体系
              <Select
                size="lg"
                fullWidth
                name="rankSystem"
                defaultValue={entry?.rankSystem ?? "other"}
              >
                {venue.shape.rankSystem.options.map((k) => (
                  <option key={k} value={k}>
                    {k === "other" ? "其他" : k.toUpperCase()}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          <label>
            <input type="checkbox" name="priority" defaultChecked={entry?.connectorConfig.priority === true} />
            标为优先来源
          </label>
          <label>
            官网链接
            <input
              type="url"
              name="homeUrl"
              defaultValue={entry?.homeUrl ?? ""}
              placeholder="https://example.org/"
            />
          </label>
        </div>
      </details>
    </>
  );
}

function DirectionFields({ entry }: { entry?: Direction }) {
  return (
    <>
      <label>
        方向名称
        <input
          name="name"
          required
          defaultValue={entry?.name}
          placeholder="例如：可复现研究"
        />
      </label>
      <label>
        关注关键词（用逗号分隔）
        <textarea
          name="keywords"
          rows={3}
          defaultValue={entry?.keywords.join(", ")}
          placeholder="例如：reproducibility, replication study, 可复现性"
        />
      </label>
      <label>
        不想看的内容 / 排除词（用逗号分隔）
        <textarea
          name="exclude"
          rows={2}
          defaultValue={entry?.exclude.join(", ")}
          placeholder="例如：纯问卷调查, 产品宣传"
        />
      </label>

      <details className="advanced-disclosure">
        <summary>
          <ChevronRight size={14} />
          高级设置（筛选规则与权重）
        </summary>
        <div className="advanced-disclosure-body">
          <label>
            筛选标准
            <textarea
              name="rubricPrompt"
              rows={4}
              defaultValue={entry?.rubricPrompt ?? ""}
              placeholder="描述 AI 评分时重点关注的问题与排除规则…"
            />
          </label>
          <div className="field-row">
            <label>
              权重
              <input
                type="number"
                min="0"
                step="any"
                name="weight"
                required
                defaultValue={entry?.weight ?? 1}
              />
            </label>
            <label>
              标记颜色
              <input
                type="color"
                name="color"
                defaultValue={entry?.color ?? "#0071e3"}
              />
            </label>
          </div>
        </div>
      </details>
    </>
  );
}

function editData(form: FormData, sources: boolean, creating: boolean, entry?: Entry) {
  const values = Object.fromEntries(form);
  if (sources) {
    const { priority, ...fields } = values;
    const config = entry && "connectorConfig" in entry && entry.connectorType === fields.connectorType
      ? entry.connectorConfig
      : {};
    return {
      ...fields,
      ...(priority || "priority" in config
        ? { connectorConfig: { ...config, priority: Boolean(priority) } }
        : {}),
      homeUrl: values.homeUrl || null,
      rankValue: values.rankValue || null,
    };
  }
  const words = (name: string) =>
    String(values[name] ?? "")
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  const slug = String(values.name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  return {
    ...values,
    ...(creating ? { slug: slug || crypto.randomUUID() } : {}),
    keywords: words("keywords"),
    exclude: words("exclude"),
    weight: Number(values.weight || 1),
  };
}

function formatPatrolTime(iso: string | null): string {
  if (!iso) return "尚未执行";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function PatrolStrip() {
  const toast = useToast();
  const { triggerPatrol, isSyncingLatest } = useSyncJobs();
  const patrolRes = useResource("/api/patrol/status", patrolStatus);
  const [saving, setSaving] = useState(false);
  const [newTime, setNewTime] = useState("");
  const [editingTimes, setEditingTimes] = useState(false);

  const data: PatrolStatus | undefined = patrolRes.data;
  if (patrolRes.error) {
    return (
      <section
        className="settings-card patrol-card"
        aria-label="后台定时自动巡检"
        data-patrol-card="true"
      >
        <div className="settings-scope-bar">
          <p role="alert" className="text-[13px]">
            暂时无法加载自动巡检状态
          </p>
          <button
            type="button"
            className="secondary"
            disabled={patrolRes.isValidating}
            onClick={() => void patrolRes.mutate()}
          >
            {patrolRes.isValidating ? "重试中…" : "重试"}
          </button>
        </div>
      </section>
    );
  }
  if (!data) return null;

  async function savePatrol(patch: { enabled?: boolean; times?: string[] }) {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await request(
        "/api/patrol/status",
        patrolStatus,
        "PUT",
        patch,
      );
      await patrolRes.mutate(updated, false);
      toast(
        patch.enabled !== undefined
          ? updated.enabled
            ? "后台定时自动巡检已开启"
            : "后台定时自动巡检已暂停"
          : "巡检计划时间已保存",
      );
    } catch {
      toast("更新自动巡检配置失败，请重试", true);
    } finally {
      setSaving(false);
    }
  }

  function addTimeSlot() {
    if (!data) return;
    const cleaned = newTime.trim();
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cleaned)) {
      toast("请输入有效时间（如 08:00 或 20:00）", true);
      return;
    }
    if (data.times.includes(cleaned)) {
      setNewTime("");
      return;
    }
    if (data.times.length >= 6) {
      toast("最多可设置 6 个每日巡检时间点", true);
      return;
    }
    const nextTimes = [...data.times, cleaned].sort();
    setNewTime("");
    void savePatrol({ times: nextTimes });
  }

  function removeTimeSlot(slot: string) {
    if (!data || data.times.length <= 1) {
      toast("至少保留一个每日巡检时间点", true);
      return;
    }
    const nextTimes = data.times.filter((t) => t !== slot);
    void savePatrol({ times: nextTimes });
  }

  return (
    <section
      className="settings-card patrol-card"
      aria-label="后台定时自动巡检"
      data-patrol-card="true"
    >
      <div className="patrol-row">
        <div className="patrol-lead">
          <div className="patrol-title-line">
            <Clock size={15} className="accent" />
            <strong>后台定时自动巡检</strong>
            <span
              className={
                data.enabled
                  ? "patrol-status-pill patrol-status-on"
                  : "patrol-status-pill"
              }
            >
              {data.enabled ? "自动巡检已开启" : "已暂停"}
            </span>
            <span className="patrol-meta">
              <span>每日 {data.times.join(" · ")}</span>
              <span aria-hidden="true">·</span>
              <span>上次 {formatPatrolTime(data.lastPatrolAt)}</span>
              <span aria-hidden="true">·</span>
              <span>下次 {formatPatrolTime(data.nextPatrolAt)}</span>
            </span>
          </div>
          {data.lastSummary && (
            <p
              className="patrol-meta patrol-summary-line"
              data-patrol-summary="true"
              title={data.lastSummary}
            >
              {data.lastSummary}
            </p>
          )}
        </div>

        <div className="patrol-actions flex-wrap max-w-full">
          <button
            type="button"
            className="chip-toggle"
            aria-expanded={editingTimes}
            onClick={() => setEditingTimes((v) => !v)}
          >
            {editingTimes ? "收起时间" : "调整时间"}
          </button>
          <button
            type="button"
            role="switch"
            aria-label="开关后台定时自动巡检"
            aria-checked={data.enabled}
            disabled={saving}
            className="switch"
            onClick={() => void savePatrol({ enabled: !data.enabled })}
          />
          <button
            type="button"
            className="secondary"
            disabled={isSyncingLatest}
            onClick={() => void triggerPatrol({ retryId: data.retryJob?.jobId })}
          >
            <Play size={13} />
            {data.retryJob ? "补跑未完成项" : "立即巡检一次"}
          </button>
          {data.retryJob && (
            <button
              type="button"
              className="secondary"
              disabled={isSyncingLatest}
              onClick={() => void triggerPatrol({ fresh: true })}
            >
              重新巡检全部
            </button>
          )}
        </div>
      </div>

      {editingTimes && (
        <div className="patrol-schedule-bar">
          <span className="patrol-schedule-label">每日巡检时间</span>
          <div className="patrol-time-chips">
            {data.times.map((t) => (
              <span key={t} className="patrol-time-chip">
                <span>{t}</span>
                <button
                  type="button"
                  className="patrol-time-remove"
                  aria-label={`移除 ${t}`}
                  disabled={saving}
                  onClick={() => removeTimeSlot(t)}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
            <span className="patrol-time-add">
              <input
                type="time"
                aria-label="新增巡检时间"
                value={newTime}
                onChange={(e) => setNewTime(e.target.value)}
                className="patrol-time-input"
              />
              <button
                type="button"
                className="chip-toggle"
                disabled={saving || !newTime}
                onClick={addTimeSlot}
              >
                添加
              </button>
              <button
                type="button"
                className="chip-subtle"
                onClick={() => setEditingTimes(false)}
              >
                完成
              </button>
            </span>
          </div>
        </div>
      )}
    </section>
  );
}

export function fetchVenueCoverage(path: string) {
  return request(path, venueCoverageResponse);
}

type CoverageFilterKey = "all" | VenueCoverageItem["status"];

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  crossref: "Crossref",
  crossref_openalex: "Crossref / OpenAlex",
  openalex: "OpenAlex",
  openreview: "OpenReview",
  arxiv: "arXiv",
  acl: "ACL Anthology",
  acl_anthology: "ACL Anthology",
  acl_anthology_scoped: "ACL Anthology",
  archive: "Archive 论文集",
  aaai_icwsm: "AAAI 论文集",
  springer_volume: "Springer 论文集",
  icdm_program: "ICDM 官方议程",
  official_schedule: "官方会期",
  pmlr: "PMLR",
  jmlr: "JMLR",
  oaj: "OAI-PMH",
  cvf: "CVF",
  neurips: "NeurIPS",
  neurips_virtual: "NeurIPS 虚拟会场",
  semantic_scholar: "Semantic Scholar",
  dblp: "DBLP",
  hf_papers: "Hugging Face",
  custom_url: "自定义源",
};

export function formatProviderDisplay(raw?: string | null): string | null {
  const key = raw?.trim().toLowerCase();
  if (!key) return null;
  return PROVIDER_DISPLAY_NAMES[key] ?? raw!.trim();
}

function classifyCoverageStatus(
  cov?: VenueCoverageItem,
): Exclude<CoverageFilterKey, "all"> {
  if (!cov) return "pending";
  if (cov.status === "unavailable") return "unavailable";
  if (
    cov.status === "failed" ||
    (cov.status === "complete" && !cov.totalScanned)
  )
    return "failed";
  if (cov.status === "complete") return "complete";
  if (cov.status === "partial" || cov.totalScanned > 0) return "partial";
  return "pending";
}

export function formatCoverageBadge(cov?: VenueCoverageItem): {
  text: string;
  tone: "complete" | "partial" | "failed" | "pending" | "neutral";
  title?: string;
} {
  if (!cov) {
    return { text: "待补档", tone: "pending" };
  }
  const providerLabel = formatProviderDisplay(cov.providerUsed);
  if (classifyCoverageStatus(cov) === "failed") {
    return {
      text:
        cov.totalScanned > 0
          ? `补档中断 · 已扫 ${cov.totalScanned.toLocaleString("en-US")} · 命中 ${cov.matchedCount.toLocaleString("en-US")}`
          : "补档异常 · 覆盖未知",
      tone: "failed",
      title:
        cov.status === "complete"
          ? "历史扫描为零，请重新补档"
          : (cov.lastError ?? "上次补档未完成，可点击右侧补档本刊重试"),
    };
  }
  if (cov.status === "unavailable") {
    return {
      text: cov.lastError?.split(" · ")[0] || "无届次或未出卷",
      tone: "neutral",
      title: cov.lastError ?? undefined,
    };
  }
  if (
    cov.status === "complete" ||
    cov.status === "partial" ||
    cov.totalScanned > 0
  ) {
    const yearSpan = cov.yearsCovered?.trim();
    const scopeText = yearSpan ? `${yearSpan} 本轮扫描` : "本轮扫描";
    const parts = [
      scopeText,
      `已扫 ${cov.totalScanned.toLocaleString("en-US")}`,
      `命中 ${cov.matchedCount.toLocaleString("en-US")}`,
      providerLabel,
    ].filter(Boolean);
    const titleParts = [
      cov.lastError,
      cov.lastScannedAt
        ? `上次覆盖扫描：${formatPatrolTime(cov.lastScannedAt)}`
        : null,
      providerLabel ? `数据源：${providerLabel}` : null,
    ].filter(Boolean);
    return {
      text: parts.join(" · "),
      tone: cov.status === "complete" ? "complete" : "partial",
      title: titleParts.length > 0 ? titleParts.join(" · ") : undefined,
    };
  }
  return { text: "待补档", tone: "pending" };
}

export function Tracking({ sources }: { sources: boolean }) {
  const path = sources ? "/api/venues" : "/api/directions";
  const labelName = sources ? "会议/期刊" : "研究兴趣";
  const Icon = sources ? LibraryBig : Compass;
  const { startVenueBackfill, isSyncingBackfill } = useSyncJobs();

  const { data, error, mutate } = useResource<Entry[]>(
    path,
    sources ? venueList : directionList,
  );
  const coverageRes = useSWR(
    sources ? "/api/venues/coverage" : null,
    fetchVenueCoverage,
    { shouldRetryOnError: false },
  );

  useEffect(() => {
    if (!sources) return;
    function onSyncDone() {
      void coverageRes.mutate();
    }
    window.addEventListener("folio:sync-completed", onSyncDone);
    return () => window.removeEventListener("folio:sync-completed", onSyncDone);
  }, [coverageRes, sources]);

  const coverageMap = useMemo(
    () =>
      new Map(
        (coverageRes.data?.items ?? []).map((item) => [item.venueId, item]),
      ),
    [coverageRes.data?.items],
  );

  const [editing, setEditing] = useState<Entry | "create">();
  const [deleting, setDeleting] = useState<Entry>();
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState(false);
  const [backfillingVenueId, setBackfillingVenueId] = useState<string | null>(
    null,
  );
  const [search, setSearch] = useState("");
  const [venueTypeFilter, setVenueTypeFilter] =
    useState<VenueTypeFilter>("all");
  const [domainFilter, setDomainFilter] = useState<VenueDomainFilter>("all");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [coverageFilter, setCoverageFilter] =
    useState<CoverageFilterKey>("all");
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [expandedVenueErrors, setExpandedVenueErrors] = useState<
    Record<string, boolean>
  >({});
  const toast = useToast();

  async function change(method: string, entry?: Entry, values?: unknown) {
    if (pending) return;
    setPending(true);
    setFormError("");
    try {
      await request<Entry>(
        entry ? `${path}/${entry.id}` : path,
        sources ? venue : direction,
        method,
        values,
      );
      await mutate();
      setEditing(undefined);
      setDeleting(undefined);
      toast(method === "DELETE" ? `已删除${labelName}` : `已保存${labelName}`);
    } catch (e) {
      const raw = e instanceof Error ? e.message : "操作失败，请重试";
      const message = friendlyTrackingError(raw);
      if (editing) setFormError(message);
      else toast(message, true);
    } finally {
      setPending(false);
    }
  }

  if (error) return <LoadError retry={() => void mutate()} />;
  if (!data) return <Loading />;

  const current = editing === "create" ? undefined : editing;
  const addButton = (
    <button
      type="button"
      className="primary"
      onClick={() => setEditing("create")}
    >
      <Plus />
      添加{labelName}
    </button>
  );

  const normalizedQuery = search.trim().toLowerCase();

  if (sources) {
    const venuesData = data as Venue[];
    const enabledCount = venuesData.filter((v) => v.enabled).length;
    const totalConferences = venuesData.filter(
      (v) => v.kind === "conference",
    ).length;
    const totalJournals = venuesData.filter((v) => v.kind === "journal").length;

    const coverageCounts = venuesData.reduce(
      (acc, v) => {
        const key = classifyCoverageStatus(coverageMap.get(v.id));
        acc[key] += 1;
        return acc;
      },
      { complete: 0, partial: 0, pending: 0, failed: 0, unavailable: 0 },
    );

    const filteredVenues = venuesData.filter((v) => {
      if (enabledOnly && !v.enabled) return false;
      if (venueTypeFilter === "conference" && v.kind !== "conference") {
        return false;
      }
      if (venueTypeFilter === "journal" && v.kind !== "journal") {
        return false;
      }
      if (domainFilter !== "all" && classifyVenueGroup(v) !== domainFilter) {
        return false;
      }
      if (
        coverageRes.data &&
        coverageFilter !== "all" &&
        classifyCoverageStatus(coverageMap.get(v.id)) !== coverageFilter
      ) {
        return false;
      }
      if (!normalizedQuery) return true;
      return [v.abbr, v.fullName, v.rankValue].some((s) =>
        s?.toLowerCase().includes(normalizedQuery),
      );
    });

    const conferenceItems = filteredVenues.filter(
      (v) => v.kind === "conference",
    );
    const journalItems = filteredVenues.filter((v) => v.kind === "journal");
    const otherItems = filteredVenues.filter(
      (v) => v.kind !== "conference" && v.kind !== "journal",
    );

    const buildDomainSubgroups = (items: Venue[]) =>
      (
        [
          {
            key: "priority" as const,
            title: "优先来源",
            items: items.filter((v) => classifyVenueGroup(v) === "priority"),
          },
          {
            key: "general" as const,
            title: "其他来源",
            items: items.filter((v) => classifyVenueGroup(v) === "general"),
          },
        ] as Array<{
          key: "priority" | "general";
          title: string;
          items: Venue[];
        }>
      ).filter((sub) => sub.items.length > 0);

    const rawSections = [
      ...(venueTypeFilter === "all" || venueTypeFilter === "conference"
        ? [
            {
              key: "conference" as const,
              baseHeading: "学术会议",
              en: "Conferences",
              icon: Presentation,
              total: conferenceItems.length,
              subgroups: buildDomainSubgroups(conferenceItems),
            },
          ]
        : []),
      ...(venueTypeFilter === "all" || venueTypeFilter === "journal"
        ? [
            {
              key: "journal" as const,
              baseHeading: "学术期刊",
              en: "Journals",
              icon: BookOpen,
              total: journalItems.length,
              subgroups: buildDomainSubgroups(journalItems),
            },
          ]
        : []),
      ...(venueTypeFilter === "all" && otherItems.length > 0
        ? [
            {
              key: "other" as const,
              baseHeading: "预印本与追踪刊会",
              en: "Preprints & Feeds",
              icon: Rss,
              total: otherItems.length,
              subgroups: [
                {
                  key: "preprint_feed" as const,
                  title: "预印本与热榜",
                  items: otherItems,
                },
              ],
            },
          ]
        : []),
    ].filter((section) => section.total > 0);

    const cnOrdinals = ["一、", "二、", "三、"];
    const typeSections = rawSections.map((section, idx) => ({
      ...section,
      heading:
        rawSections.length > 1
          ? `${cnOrdinals[idx] ?? ""}${section.baseHeading}`
          : section.baseHeading,
    }));

    const hasAnyVenueFilter =
      venueTypeFilter !== "all" ||
      domainFilter !== "all" ||
      coverageFilter !== "all" ||
      enabledOnly ||
      Boolean(search);

    const coverageError = coverageRes.error && (
      <div className="settings-card">
        <div className="settings-scope-bar">
          <p role="alert" className="text-[13px]">
            暂时无法加载刊会补档覆盖数据
          </p>
          <button
            className="secondary"
            type="button"
            disabled={coverageRes.isValidating}
            onClick={() => void coverageRes.mutate()}
          >
            {coverageRes.isValidating ? "重试中…" : "重试"}
          </button>
        </div>
      </div>
    );

    return (
      <>
        <ToolbarPortal>
          <div className="flex items-center gap-2 ml-auto">
            {venuesData.length > 0 && (
              <label className="search" style={{ width: 200 }}>
                <Search />
                <input
                  type="search"
                  aria-label="搜索会议或期刊"
                  placeholder="搜索会议或期刊"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            )}
            {venuesData.length > 0 && addButton}
          </div>
        </ToolbarPortal>

        {venuesData.length === 0 ? (
          <div className="settings-scroll">
            <div className="settings-container">
              <Recommend
                venues={venuesData}
                refresh={mutate}
                onOpenOnboarding={() =>
                  window.dispatchEvent(new Event("openfolio:open-onboarding"))
                }
              />
              <PatrolStrip />
              {coverageError}
              <Empty
                icon={<Icon size={44} className="accent" />}
                title="还没有关注的会议/期刊"
                description="添加会议、期刊或预印本平台，建立你的论文关注清单。"
              >
                {addButton}
              </Empty>
            </div>
          </div>
        ) : (
          <div className="settings-scroll">
            <div className="settings-container">
              <Recommend
                venues={venuesData}
                refresh={mutate}
                onOpenOnboarding={() =>
                  window.dispatchEvent(new Event("openfolio:open-onboarding"))
                }
              />
              <PatrolStrip />
              {coverageError}

              {/* Unified Conference/Journal Switcher + Domain & Coverage Filter Card */}
              <div
                className="settings-card venue-filter-card"
                data-venue-coverage-summary={coverageRes.data ? "true" : undefined}
              >
                <div className="venue-filter-top">
                  <div
                    className="venue-type-tabs"
                    role="group"
                    aria-label="按会议与期刊类型筛选"
                    data-venue-type-tabs="true"
                  >
                    {(
                      [
                        [
                          "conference",
                          "学术会议",
                          totalConferences,
                          Presentation,
                        ],
                        ["journal", "学术期刊", totalJournals, BookOpen],
                        ["all", "全部", venuesData.length, LibraryBig],
                      ] as const
                    ).map(([typeKey, label, count, TypeIcon]) => (
                      <button
                        key={typeKey}
                        type="button"
                        className="venue-type-tab"
                        aria-pressed={venueTypeFilter === typeKey}
                        data-venue-type={typeKey}
                        onClick={() => setVenueTypeFilter(typeKey)}
                      >
                        <TypeIcon size={14} aria-hidden="true" />
                        <span>{label}</span>
                        <span className="venue-type-count">{count}</span>
                      </button>
                    ))}
                  </div>

                  <div className="venue-filter-right">
                    <div
                      className="tabs"
                      role="group"
                      aria-label="按研究领域筛选"
                      data-venue-domain-tabs="true"
                    >
                      {(
                        [
                          ["all", "全部领域"],
                          ["priority", "优先来源"],
                          ["general", "其他来源"],
                        ] as const
                      ).map(([domKey, label]) => (
                        <button
                          key={domKey}
                          type="button"
                          aria-pressed={domainFilter === domKey}
                          data-venue-domain={domKey}
                          onClick={() => setDomainFilter(domKey)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="settings-scope-meta">
                      <span className="tabular-nums">
                        已关注 {enabledCount}/{venuesData.length}
                      </span>
                      <button
                        type="button"
                        className="popover-btn"
                        data-active={enabledOnly}
                        aria-pressed={enabledOnly}
                        onClick={() => setEnabledOnly((v) => !v)}
                      >
                        仅看已启用
                      </button>
                      {hasAnyVenueFilter && (
                        <button
                          type="button"
                          className="chip-toggle"
                          onClick={() => {
                            setVenueTypeFilter("all");
                            setDomainFilter("all");
                            setCoverageFilter("all");
                            setEnabledOnly(false);
                            setSearch("");
                          }}
                        >
                          重置
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {coverageRes.data && (
                  <div
                    className="venue-filter-bottom"
                    aria-label="刊会补档覆盖审计汇总"
                  >
                    <div className="venue-coverage-stat">
                      <CheckCircle2 size={14} className="accent shrink-0" />
                      <span className="tabular-nums">
                        {formatCoverageScopeLabel(coverageRes.data.items)} ·
                        覆盖 {coverageRes.data.summary.coveredVenues}/
                        {coverageRes.data.summary.totalVenues} · 命中{" "}
                        {coverageRes.data.summary.totalMatched} 篇
                      </span>
                    </div>
                    <div
                      className="venue-coverage-filters"
                      role="group"
                      aria-label="按补档覆盖状态筛选"
                      data-venue-coverage-filters="true"
                    >
                      {(
                        [
                          ["all", "全部", venuesData.length],
                          ["complete", "已覆盖", coverageCounts.complete],
                          ["partial", "部分覆盖", coverageCounts.partial],
                          ["pending", "待补档", coverageCounts.pending],
                          [
                            "unavailable",
                            "无届次或未出卷",
                            coverageCounts.unavailable,
                          ],
                          ["failed", "补档异常", coverageCounts.failed],
                        ] as const
                      ).map(([key, label, count]) => (
                        <button
                          key={key}
                          type="button"
                          className="venue-coverage-pill"
                          aria-pressed={coverageFilter === key}
                          data-coverage-filter={key}
                          data-tone={key}
                          onClick={() => setCoverageFilter(key)}
                        >
                          <span>{label}</span>
                          <span className="tabular-nums">{count}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {typeSections.length === 0 ? (
                <Empty
                  icon={<Search size={30} />}
                  title="没有匹配的会议或期刊"
                  description="试试切换会议/期刊类型、研究领域、覆盖状态筛选或更换搜索词。"
                >
                  {hasAnyVenueFilter && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setVenueTypeFilter("all");
                        setDomainFilter("all");
                        setCoverageFilter("all");
                        setEnabledOnly(false);
                        setSearch("");
                      }}
                    >
                      重置筛选
                    </button>
                  )}
                </Empty>
              ) : (
                typeSections.map((section) => {
                  const SectionIcon = section.icon;
                  return (
                    <section
                      key={section.key}
                      className="venue-type-section"
                      aria-label={`${section.heading}（${section.en}）`}
                      data-venue-type-section={section.key}
                    >
                      <div className="venue-type-heading">
                        <div className="venue-type-heading-main">
                          <SectionIcon
                            size={16}
                            className="accent"
                            aria-hidden="true"
                          />
                          <h2>{section.heading}</h2>
                          <span className="venue-type-heading-en">
                            {section.en}
                          </span>
                        </div>
                        <span className="venue-type-total">
                          {section.total}
                        </span>
                      </div>

                      <div className="venue-subgroups">
                        {section.subgroups.map((group) => (
                          <div
                            key={`${section.key}-${group.key}`}
                            className="settings-section"
                          >
                            <div className="settings-group-title">
                              <span>{group.title}</span>
                              <span className="tabular-nums">
                                {group.items.length}
                              </span>
                            </div>
                            <ul className="settings-card">
                              {group.items.map((entry) => {
                                const cov = coverageMap.get(entry.id);
                                const covBadge =
                                  !cov && coverageRes.error
                                    ? {
                                        text: "覆盖加载失败",
                                        tone: "neutral" as const,
                                        title: "补档覆盖数据加载失败，请点击上方重试",
                                      }
                                    : formatCoverageBadge(cov);
                                const resolvedBadges = resolveVenueBadges(entry);
                                const rawErrorText =
                                  cov?.status === "failed"
                                    ? cov.lastError?.trim() ||
                                      "上次补档未完成，可点击右侧「补档本刊」重试"
                                    : cov?.status === "unavailable" ||
                                        cov?.status === "partial"
                                      ? cov.lastError?.trim() || null
                                      : null;
                                const errorInfo =
                                  summarizeVenueError(rawErrorText);
                                const errorExpanded = Boolean(
                                  expandedVenueErrors[entry.id],
                                );
                                const badgeStyle =
                                  covBadge.tone === "complete"
                                    ? {
                                        background: "var(--emerald-tint)",
                                        color: "var(--emerald)",
                                      }
                                    : covBadge.tone === "partial"
                                      ? {
                                          background: "var(--tint)",
                                          color: "var(--accent)",
                                        }
                                      : covBadge.tone === "failed"
                                        ? {
                                            background: "var(--amber-tint)",
                                            color: "var(--amber)",
                                          }
                                        : covBadge.tone === "neutral"
                                          ? {
                                              background:
                                                "rgba(100, 116, 139, 0.14)",
                                              color: "var(--muted)",
                                            }
                                          : undefined;

                                return (
                                  <li
                                    className="settings-row"
                                    key={entry.id}
                                    data-venue-row={entry.id}
                                    data-venue-kind={entry.kind}
                                  >
                                    <div className="settings-row-main">
                                      <button
                                        type="button"
                                        className="text-left w-full"
                                        onClick={() => setEditing(entry)}
                                      >
                                        <div className="settings-row-title">
                                          <strong>{entry.abbr}</strong>
                                          <span
                                            className="venue-kind-pill"
                                            data-kind={entry.kind}
                                            data-top={
                                              resolvedBadges.isTop
                                                ? "true"
                                                : undefined
                                            }
                                          >
                                            {resolvedBadges.kindLabel}
                                          </span>
                                          {resolvedBadges.rankLabel && (
                                            <span className="settings-pill">
                                              {resolvedBadges.rankLabel}
                                            </span>
                                          )}
                                          {coverageRes.data && (
                                            <span
                                              className="settings-pill tabular-nums"
                                              style={badgeStyle}
                                              title={covBadge.title}
                                              data-venue-coverage={entry.id}
                                              data-coverage-tone={covBadge.tone}
                                            >
                                              {covBadge.text}
                                            </span>
                                          )}
                                        </div>
                                        <small className="truncate block">
                                          {entry.fullName}
                                        </small>
                                      </button>
                                      {errorInfo && (
                                        <div
                                          className="venue-error-inline"
                                          data-venue-error={entry.id}
                                        >
                                          <span>
                                            {errorExpanded
                                              ? errorInfo.full
                                              : errorInfo.summary}
                                          </span>
                                          {errorInfo.truncated && (
                                            <button
                                              type="button"
                                              className="chip-toggle ml-1.5"
                                              aria-expanded={errorExpanded}
                                              onClick={() =>
                                                setExpandedVenueErrors((prev) => ({
                                                  ...prev,
                                                  [entry.id]: !prev[entry.id],
                                                }))
                                              }
                                            >
                                              {errorExpanded ? "收起" : "展开详情"}
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    <button
                                      type="button"
                                      className="venue-backfill-btn"
                                      aria-label={`补档 ${entry.abbr}`}
                                      title={
                                        isSyncingBackfill
                                          ? "全局补档进行中，结束后可单刊重试"
                                          : `单独补档 ${entry.abbr}`
                                      }
                                      disabled={
                                        isSyncingBackfill ||
                                        backfillingVenueId === entry.id
                                      }
                                      onClick={async () => {
                                        setBackfillingVenueId(entry.id);
                                        try {
                                          await startVenueBackfill(
                                            entry.id,
                                            entry.abbr,
                                          );
                                        } finally {
                                          setBackfillingVenueId(null);
                                        }
                                      }}
                                    >
                                      <Archive size={13} />
                                      补档本刊
                                    </button>

                                    <button
                                      type="button"
                                      role="switch"
                                      aria-label={"追踪 " + entry.abbr}
                                      aria-checked={entry.enabled}
                                      disabled={pending}
                                      className="switch"
                                      onClick={() =>
                                        void change("PATCH", entry, {
                                          enabled: !entry.enabled,
                                        })
                                      }
                                    />
                                    <button
                                      type="button"
                                      aria-label={"编辑 " + entry.abbr}
                                      className="icon"
                                      onClick={() => setEditing(entry)}
                                    >
                                      <Pencil />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={"删除 " + entry.abbr}
                                      className="icon"
                                      disabled={pending}
                                      onClick={() => setDeleting(entry)}
                                    >
                                      <Trash2 />
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </section>
                  );
                })
              )}
            </div>
          </div>
        )}

        {editing && (
          <Dialog
            title={(current ? "编辑" : "添加") + labelName}
            close={() => {
              setEditing(undefined);
              setFormError("");
            }}
          >
            <form
              className="fields"
              onSubmit={(e) => {
                e.preventDefault();
                void change(
                  current ? "PATCH" : "POST",
                  current,
                  editData(new FormData(e.currentTarget), true, !current, current ?? undefined),
                );
              }}
            >
              <SourceFields
                entry={current && "abbr" in current ? current : undefined}
              />
              {formError && (
                <p role="alert" className="text-red-500 text-xs">
                  {formError}
                </p>
              )}
              <footer>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setEditing(undefined);
                    setFormError("");
                  }}
                >
                  取消
                </button>
                <button type="submit" disabled={pending} className="primary">
                  保存
                </button>
              </footer>
            </form>
          </Dialog>
        )}

        {deleting && (
          <ConfirmDialog
            name={"abbr" in deleting ? deleting.abbr : deleting.name}
            close={() => setDeleting(undefined)}
            confirm={() => change("DELETE", deleting)}
          />
        )}
      </>
    );
  }

  // Directions («研究兴趣»)
  const directionsData = data as Direction[];
  const enabledDirs = directionsData.filter((d) => d.enabled).length;

  return (
    <>
      <ToolbarPortal>
        <div className="flex items-center gap-2 ml-auto">
          {directionsData.length > 0 && addButton}
        </div>
      </ToolbarPortal>

      {directionsData.length === 0 ? (
        <Empty
          icon={<Icon size={44} className="accent" />}
          title="还没有研究兴趣"
          description="告诉 openFOLIO 你关注的研究主题和关键词，每天帮你自动挑出相关论文。"
        >
          {addButton}
        </Empty>
      ) : (
        <div className="settings-scroll">
          <div className="settings-container">
            <div className="settings-group-title">
              <span>
                当前启用 {enabledDirs} / {directionsData.length} 个研究兴趣
              </span>
            </div>

            <ul className="settings-card">
              {directionsData.map((entry) => {
                const focusSummary = extractFocusSummary(entry.rubricPrompt);
                const isExpanded = Boolean(expandedDirs[entry.id]);
                const visibleKeywords = isExpanded
                  ? entry.keywords
                  : entry.keywords.slice(0, 5);
                const hiddenCount = Math.max(0, entry.keywords.length - 5);

                return (
                  <li className="settings-row" key={entry.id}>
                    <div className="settings-row-main">
                      <button
                        type="button"
                        className="text-left w-full"
                        onClick={() => setEditing(entry)}
                      >
                        <strong>{entry.name}</strong>
                        {focusSummary && (
                          <small className="mt-0.5 line-clamp-1">
                            {focusSummary}
                          </small>
                        )}
                      </button>

                      {entry.keywords.length > 0 ? (
                        <div className="chip-list">
                          {visibleKeywords.map((kw) => (
                            <span key={kw} className="chip-subtle">
                              {kw}
                            </span>
                          ))}
                          {hiddenCount > 0 && (
                            <button
                              type="button"
                              className="chip-toggle"
                              onClick={() =>
                                setExpandedDirs((prev) => ({
                                  ...prev,
                                  [entry.id]: !prev[entry.id],
                                }))
                              }
                            >
                              {isExpanded ? "收起" : `+${hiddenCount}`}
                            </button>
                          )}
                        </div>
                      ) : (
                        <small className="mt-1">暂未设置关键词</small>
                      )}
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-label={"追踪 " + entry.name}
                      aria-checked={entry.enabled}
                      disabled={pending}
                      className="switch"
                      onClick={() =>
                        void change("PATCH", entry, {
                          enabled: !entry.enabled,
                        })
                      }
                    />
                    <button
                      type="button"
                      aria-label={"编辑 " + entry.name}
                      className="icon"
                      onClick={() => setEditing(entry)}
                    >
                      <Pencil />
                    </button>
                    <button
                      type="button"
                      aria-label={"删除 " + entry.name}
                      className="icon"
                      disabled={pending}
                      onClick={() => setDeleting(entry)}
                    >
                      <Trash2 />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}

      {editing && (
        <Dialog
          title={(current ? "编辑" : "添加") + labelName}
          close={() => {
            setEditing(undefined);
            setFormError("");
          }}
        >
          <form
            className="fields"
            onSubmit={(e) => {
              e.preventDefault();
              void change(
                current ? "PATCH" : "POST",
                current,
                editData(new FormData(e.currentTarget), false, !current),
              );
            }}
          >
            <DirectionFields
              entry={current && "slug" in current ? current : undefined}
            />
            {formError && (
              <p role="alert" className="text-red-500 text-xs">
                {formError}
              </p>
            )}
            <footer>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setEditing(undefined);
                  setFormError("");
                }}
              >
                取消
              </button>
              <button type="submit" disabled={pending} className="primary">
                保存
              </button>
            </footer>
          </form>
        </Dialog>
      )}

      {deleting && (
        <ConfirmDialog
          name={"abbr" in deleting ? deleting.abbr : deleting.name}
          close={() => setDeleting(undefined)}
          confirm={() => change("DELETE", deleting)}
        />
      )}
    </>
  );
}
