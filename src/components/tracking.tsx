"use client";
import { StableLabel } from "@/components/ui/timing";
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
  RefreshCw,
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
  PAPER_COUNT_URL,
  paperCount,
  patrolStatus,
  venue,
  venueCoverageResponse,
  venueList,
  type Direction,
  type PatrolUpdateInput,
  type Venue,
  type VenueCoverageItem,
} from "@/shared";
import { formatVenueTierLabel } from "@/shared/venue-badge";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { formatFor } from "@/i18n/core/format";
import type { Locale } from "@/i18n/core/locale";
import type { Translator } from "@/i18n/core/types";
import type { Spec as TrackingSpec } from "@/i18n/messages/tracking/spec";
import { libraryFetch, request, useResource } from "./api";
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
import { DirectionsFinder } from "./onboarding/first-paper-finder";
import {
  deriveDirectionDraft,
  localizeStarterDirection,
  parseKeywordInput,
} from "./onboarding/topic-direction";

type Entry = Venue | Direction;

type VenueGroupKey = "priority" | "general" | "preprint_feed";
type VenueKindBadgeId =
  | "top_conference"
  | "conference"
  | "top_journal"
  | "journal"
  | "preprint"
  | "feed";

export function classifyVenueGroup(v: Venue): VenueGroupKey {
  if (v.kind === "preprint" || v.kind === "feed") return "preprint_feed";
  return v.connectorConfig.priority === true ? "priority" : "general";
}

function isTopConference(v: Venue): boolean {
  if (v.kind !== "conference") return false;
  const rank = v.rankValue ?? "";
  return /CCF-A|top\s+conf/i.test(rank) || rank.includes("顶会");
}

function isTopJournal(v: Venue): boolean {
  if (v.kind !== "journal") return false;
  const rank = v.rankValue ?? "";
  return /CCF-A|Q1|顶刊|Nature|Science|top\s+journal/i.test(rank);
}

function classifyVenueKindBadge(
  v: Pick<Venue, "abbr" | "kind" | "rankValue">,
): { id: VenueKindBadgeId; isTop: boolean } {
  if (v.kind === "conference") {
    const top = isTopConference(v as Venue);
    return { id: top ? "top_conference" : "conference", isTop: top };
  }
  if (v.kind === "journal") {
    const top = isTopJournal(v as Venue);
    return { id: top ? "top_journal" : "journal", isTop: top };
  }
  if (v.kind === "preprint") {
    return { id: "preprint", isTop: false };
  }
  return { id: "feed", isTop: false };
}

function formatKindBadgeLabel(
  id: VenueKindBadgeId,
  locale: Locale,
  t?: Translator<TrackingSpec>,
): string {
  if (t) {
    switch (id) {
      case "top_conference":
        return t("badgeTopConference");
      case "conference":
        return t("kindConference");
      case "top_journal":
        return t("badgeTopJournal");
      case "journal":
        return t("kindJournal");
      case "preprint":
        return t("kindPreprint");
      case "feed":
        return t("badgeTrackedFeed");
    }
  }
  if (locale === "en-US") {
    switch (id) {
      case "top_conference":
        return "Top Conf.";
      case "conference":
        return "Conference";
      case "top_journal":
        return "Top Journal";
      case "journal":
        return "Journal";
      case "preprint":
        return "Preprint";
      case "feed":
        return "Tracked Feed";
    }
  }
  switch (id) {
    case "top_conference":
      return "顶会";
    case "conference":
      return "会议";
    case "top_journal":
      return "顶刊";
    case "journal":
      return "期刊";
    case "preprint":
      return "预印本";
    case "feed":
      return "追踪刊会";
  }
}

export function resolveVenueBadges(
  v: Pick<Venue, "abbr" | "kind" | "rankValue">,
  locale: Locale = "zh-CN",
  t?: Translator<TrackingSpec>,
): {
  kindId: VenueKindBadgeId;
  kindLabel: string;
  isTop: boolean;
  rankLabel: string | null;
} {
  const kindBadge = classifyVenueKindBadge(v);
  const kindLabel = formatKindBadgeLabel(kindBadge.id, locale, t);
  const cleanedRank = formatVenueTierLabel(v.rankValue, v.abbr);
  if (!cleanedRank) {
    return {
      kindId: kindBadge.id,
      kindLabel,
      isTop: kindBadge.isTop,
      rankLabel: null,
    };
  }

  const isFieldTopConf =
    cleanedRank === "领域顶会" || /^top\s+conference$/i.test(cleanedRank);
  const isFieldTopJournal =
    cleanedRank === "领域顶刊" || /^top\s+journal$/i.test(cleanedRank);
  const isSameKind =
    cleanedRank === kindLabel ||
    (kindBadge.id === "top_conference" &&
      (cleanedRank === "顶会" || isFieldTopConf)) ||
    (kindBadge.id === "top_journal" &&
      (cleanedRank === "顶刊" || isFieldTopJournal)) ||
    (kindBadge.id === "conference" && cleanedRank === "会议") ||
    (kindBadge.id === "journal" && cleanedRank === "期刊") ||
    (kindBadge.id === "preprint" && cleanedRank === "预印本");

  if (isSameKind) {
    const promoted = isFieldTopConf
      ? (t ? t("badgeFieldTopConference") : locale === "en-US" ? "Top Conference" : "领域顶会")
      : isFieldTopJournal
        ? (t ? t("badgeFieldTopJournal") : locale === "en-US" ? "Top Journal" : "领域顶刊")
        : kindLabel;
    return {
      kindId: kindBadge.id,
      kindLabel: promoted,
      isTop: kindBadge.isTop,
      rankLabel: null,
    };
  }

  const localizedRank =
    locale === "en-US"
      ? cleanedRank === "未评级"
        ? "Unrated"
        : cleanedRank === "领域顶会"
          ? "Top Conference"
          : cleanedRank === "领域顶刊"
            ? "Top Journal"
            : cleanedRank === "顶会"
              ? "Top Venue"
              : cleanedRank === "顶刊"
                ? "Top Journal"
                : cleanedRank
      : cleanedRank;

  return {
    kindId: kindBadge.id,
    kindLabel,
    isTop: kindBadge.isTop,
    rankLabel: localizedRank,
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
  locale: Locale = "zh-CN",
  t?: Translator<TrackingSpec>,
): string {
  const uniqueYears = new Set<string>();
  for (const item of items) {
    const y = item.yearsCovered?.trim();
    if (y) uniqueYears.add(y);
  }
  if (uniqueYears.size === 1) {
    const only = Array.from(uniqueYears)[0]!;
    return t
      ? t("coverageScopeYear", { year: only })
      : locale === "en-US"
        ? `${only} scan`
        : `${only} 本轮扫描`;
  }
  if (uniqueYears.size === 0) {
    return t
      ? t("coverageScopeAnnual")
      : locale === "en-US"
        ? "Annual scan"
        : "本年度扫描";
  }
  return t
    ? t("coverageScopeCurrent")
    : locale === "en-US"
      ? "Current scan"
      : "本轮扫描";
}

type VenueTypeFilter = "all" | "conference" | "journal";
type VenueDomainFilter = "all" | "priority" | "general";

function extractFocusSummary(rubricPrompt: string): string | null {
  const text = rubricPrompt.trim();
  if (!text) return null;
  const focusMatch = text.match(/(?:核心关注|Core focus)[：:]\s*([^\n。！？]+[。！？]?)/i);
  if (focusMatch?.[1]) return focusMatch[1].trim();
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith("你是 Folio") &&
        !l.startsWith("你是 openFOLIO") &&
        !l.startsWith("评分档位") &&
        !/^You are (?:Folio|openFOLIO)/i.test(l),
    );
  const first = lines[0];
  if (!first) return null;
  return first.length > 90 ? first.slice(0, 90) + "…" : first;
}

function friendlyTrackingError(raw: string, t: Translator<TrackingSpec>): string {
  if (/slug/i.test(raw)) {
    return t("slugError");
  }
  return raw;
}

function SourceFields({ entry }: { entry?: Venue }) {
  const t = useT("tracking");
  const kinds = {
    conference: t("kindConference"),
    journal: t("kindJournal"),
    preprint: t("kindPreprint"),
    feed: t("kindFeed"),
  };
  const connectors = {
    openalex: t("connectorAuto"),
    dblp: "DBLP",
    openreview: "OpenReview",
    arxiv: "arXiv",
    hf_papers: "Hugging Face Daily Papers",
    custom_url: t("connectorCustom"),
  };

  return (
    <>
      <label>
        {t("abbrLabel")}
        <input
          name="abbr"
          required
          defaultValue={entry?.abbr}
          placeholder={t("abbrPlaceholder")}
        />
      </label>
      <label>
        {t("fullNameLabel")}
        <input
          name="fullName"
          required
          defaultValue={entry?.fullName}
          placeholder={t("fullNamePlaceholder")}
        />
      </label>
      <div className="field-row">
        <label>
          {t("typeLabel")}
          <Select
            size="lg"
            fullWidth
            name="kind"
            defaultValue={entry?.kind ?? "conference"}
          >
            {Object.entries(kinds).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </label>
        <label>
          {t("rankLabel")}
          <input
            name="rankValue"
            defaultValue={entry?.rankValue ?? ""}
            placeholder={t("rankPlaceholder")}
          />
        </label>
      </div>

      <details className="advanced-disclosure">
        <summary>
          <ChevronRight size={14} />
          {t("advancedSourceSettings")}
        </summary>
        <div className="advanced-disclosure-body">
          <div className="field-row">
            <label>
              {t("dataSourceLabel")}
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
              {t("rankSystemLabel")}
              <Select
                size="lg"
                fullWidth
                name="rankSystem"
                defaultValue={entry?.rankSystem ?? "other"}
              >
                {venue.shape.rankSystem.options.map((k) => (
                  <option key={k} value={k}>
                    {k === "other" ? t("rankSystemOther") : k.toUpperCase()}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          <label>
            <input
              type="checkbox"
              name="priority"
              defaultChecked={entry?.connectorConfig.priority === true}
            />
            {t("markPriority")}
          </label>
          <label>
            {t("homeUrlLabel")}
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
  const t = useT("tracking");
  return (
    <>
      <label>
        {t("directionNameLabel")}
        <input
          name="name"
          required
          defaultValue={entry?.name}
          placeholder={t("directionNamePlaceholder")}
        />
      </label>
      <label>
        {t("keywordsLabel")}
        <textarea
          name="keywords"
          rows={3}
          defaultValue={entry?.keywords.join(", ")}
          placeholder={t("keywordsPlaceholder")}
        />
      </label>
      <label>
        {t("excludeLabel")}
        <textarea
          name="exclude"
          rows={2}
          defaultValue={entry?.exclude.join(", ")}
          placeholder={t("excludePlaceholder")}
        />
      </label>

      <details className="advanced-disclosure">
        <summary>
          <ChevronRight size={14} />
          {t("advancedDirectionSettings")}
        </summary>
        <div className="advanced-disclosure-body">
          <label>
            {t("rubricLabel")}
            <textarea
              name="rubricPrompt"
              rows={4}
              defaultValue={entry?.rubricPrompt ?? ""}
              placeholder={t("rubricPlaceholder")}
            />
          </label>
          <div className="field-row">
            <label>
              {t("weightLabel")}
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
              {t("colorLabel")}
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

function editData(
  form: FormData,
  sources: boolean,
  creating: boolean,
  entry?: Entry,
) {
  const values = Object.fromEntries(form);
  if (sources) {
    const { priority, ...fields } = values;
    const config =
      entry &&
      "connectorConfig" in entry &&
      entry.connectorType === fields.connectorType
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

function formatPatrolTime(
  iso: string | null,
  locale: Locale = "zh-CN",
  t?: Translator<TrackingSpec>,
): string {
  if (!iso) return t ? t("neverRun") : locale === "en-US" ? "Never run" : "尚未执行";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return formatFor(locale).date(d, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

async function readPatrol(path: string, patch?: PatrolUpdateInput) {
  let runtimeDisabled = false;
  const data = await request(path, patrolStatus, patch ? "PUT" : "GET", patch, {
    fetcher: async (url, init) => {
      const response = await libraryFetch(url, init);
      runtimeDisabled = response.headers.get("X-OpenFOLIO-Scheduling") === "disabled";
      return response;
    },
  });
  return { ...data, runtimeDisabled };
}

function PatrolStrip() {
  const t = useT("tracking");
  const { locale } = useLocale();
  const toast = useToast();
  const { triggerPatrol, isSyncingLatest } = useSyncJobs();
  const patrolRes = useSWR("/api/patrol/status", (path) => readPatrol(path), {
    keepPreviousData: false,
    shouldRetryOnError: false,
  });
  const [saving, setSaving] = useState(false);
  const [newTime, setNewTime] = useState("");
  const [editingTimes, setEditingTimes] = useState(false);

  const data = patrolRes.data;
  if (patrolRes.error) {
    return (
      <section
        className="settings-card patrol-card"
        aria-label={t("patrolAria")}
        data-patrol-card="true"
      >
        <div className="settings-scope-bar">
          <p role="alert" className="text-[13px]">
            {t("patrolLoadError")}
          </p>
          <button
            type="button"
            className="secondary"
            disabled={patrolRes.isValidating}
            onClick={() => void patrolRes.mutate()}
          >
            {patrolRes.isValidating ? t("retrying") : t("retry")}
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
      const updated = await readPatrol("/api/patrol/status", patch);
      await patrolRes.mutate(updated, false);
      toast(
        patch.enabled !== undefined
          ? updated.enabled
            ? t(updated.runtimeDisabled ? "patrolRuntimePaused" : "patrolEnabledToast")
            : t("patrolPausedToast")
          : t("patrolTimesSavedToast"),
      );
    } catch {
      toast(t("patrolSaveErrorToast"), true);
    } finally {
      setSaving(false);
    }
  }

  function addTimeSlot() {
    if (!data) return;
    const cleaned = newTime.trim();
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cleaned)) {
      toast(t("patrolInvalidTimeToast"), true);
      return;
    }
    if (data.times.includes(cleaned)) {
      setNewTime("");
      return;
    }
    if (data.times.length >= 6) {
      toast(t("patrolMaxTimesToast"), true);
      return;
    }
    const nextTimes = [...data.times, cleaned].sort();
    setNewTime("");
    void savePatrol({ times: nextTimes });
  }

  function removeTimeSlot(slot: string) {
    if (!data || data.times.length <= 1) {
      toast(t("patrolMinTimesToast"), true);
      return;
    }
    const nextTimes = data.times.filter((item) => item !== slot);
    void savePatrol({ times: nextTimes });
  }

  return (
    <section
      className="settings-card patrol-card"
      aria-label={t("patrolAria")}
      data-patrol-card="true"
    >
      <div className="patrol-row">
        <div className="patrol-lead">
          <div className="patrol-title-line">
            <Clock size={15} className="accent" />
            <strong>{t("patrolTitle")}</strong>
            <span
              className={
                data.enabled && !data.runtimeDisabled
                  ? "patrol-status-pill patrol-status-on"
                  : "patrol-status-pill"
              }
            >
              {!data.enabled ? t("patrolStatusPaused")
                : t(data.runtimeDisabled ? "patrolRuntimePaused" : "patrolStatusOn")}
            </span>
            <span className="patrol-meta">
              <span>{t(data.runtimeDisabled || !data.enabled ? "patrolSavedTimes" : "patrolDailyTimes",
                { times: data.times.join(" · ") })}</span>
              {locale === "en-US" && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{t("patrolTimezoneNote")}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                {t("patrolLastRun", {
                  time: formatPatrolTime(data.lastPatrolAt, locale, t),
                })}
              </span>
              {data.enabled && !data.runtimeDisabled && data.nextPatrolAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t("patrolNextRun", {
                      time: formatPatrolTime(data.nextPatrolAt, locale, t),
                    })}
                  </span>
                </>
              )}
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
            {editingTimes ? t("patrolHideTimes") : t("patrolAdjustTimes")}
          </button>
          <button
            type="button"
            role="switch"
            aria-label={t("patrolToggleAria")}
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
            {data.retryJob ? t("patrolRetryIncomplete") : t("patrolRunNow")}
          </button>
          {data.retryJob && (
            <button
              type="button"
              className="secondary"
              disabled={isSyncingLatest}
              onClick={() => void triggerPatrol({ fresh: true })}
            >
              {t("patrolRescanAll")}
            </button>
          )}
        </div>
      </div>

      {editingTimes && (
        <div className="patrol-schedule-bar">
          <span className="patrol-schedule-label">
            {t("patrolDailyScheduleLabel")}
          </span>
          <div className="patrol-time-chips">
            {data.times.map((slot) => (
              <span key={slot} className="patrol-time-chip">
                <span>{slot}</span>
                <button
                  type="button"
                  className="patrol-time-remove"
                  aria-label={t("patrolRemoveTimeAria", { time: slot })}
                  disabled={saving}
                  onClick={() => removeTimeSlot(slot)}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
            <span className="patrol-time-add">
              <input
                type="time"
                aria-label={t("patrolAddTimeAria")}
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
                {t("add")}
              </button>
              <button
                type="button"
                className="chip-subtle"
                onClick={() => setEditingTimes(false)}
              >
                {t("done")}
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

const PROVIDER_DISPLAY_NAMES_ZH: Record<string, string> = {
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

const PROVIDER_DISPLAY_NAMES_EN: Record<string, string> = {
  ...PROVIDER_DISPLAY_NAMES_ZH,
  archive: "Archive Proceedings",
  aaai_icwsm: "AAAI Proceedings",
  springer_volume: "Springer Proceedings",
  icdm_program: "ICDM Official Program",
  official_schedule: "Official Schedule",
  neurips_virtual: "NeurIPS Virtual",
  custom_url: "Custom Source",
};

export function formatProviderDisplay(
  raw?: string | null,
  locale: Locale = "zh-CN",
): string | null {
  const key = raw?.trim().toLowerCase();
  if (!key) return null;
  const table =
    locale === "en-US" ? PROVIDER_DISPLAY_NAMES_EN : PROVIDER_DISPLAY_NAMES_ZH;
  return table[key] ?? raw!.trim();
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

export function formatCoverageBadge(
  cov?: VenueCoverageItem,
  locale: Locale = "zh-CN",
  t?: Translator<TrackingSpec>,
): {
  text: string;
  tone: "complete" | "partial" | "failed" | "pending" | "neutral";
  title?: string;
} {
  const en = locale === "en-US";
  if (!cov) {
    return {
      text: t ? t("coveragePending") : en ? "Pending backfill" : "待补档",
      tone: "pending",
    };
  }
  const providerLabel = formatProviderDisplay(cov.providerUsed, locale);
  if (classifyCoverageStatus(cov) === "failed") {
    return {
      text:
        cov.totalScanned > 0
          ? t
            ? t("coverageFailedPartial", {
                scanned: cov.totalScanned,
                matched: cov.matchedCount,
              })
            : en
              ? `Interrupted · ${cov.totalScanned.toLocaleString("en-US")} scanned · ${cov.matchedCount.toLocaleString("en-US")} matched`
              : `补档中断 · 已扫 ${cov.totalScanned.toLocaleString("en-US")} · 命中 ${cov.matchedCount.toLocaleString("en-US")}`
          : t
            ? t("coverageFailedUnknown")
            : en
              ? "Backfill error · Unknown coverage"
              : "补档异常 · 覆盖未知",
      tone: "failed",
      title:
        cov.status === "complete"
          ? t
            ? t("coverageZeroScannedHint")
            : en
              ? "Zero papers scanned previously; please backfill again"
              : "历史扫描为零，请重新补档"
          : (cov.lastError ??
            (t
              ? t("coverageFailedRetryHint")
              : en
                ? "Last backfill did not finish. Use Backfill on the right to retry."
                : "上次补档未完成，可点击右侧补档本刊重试")),
    };
  }
  if (cov.status === "unavailable") {
    return {
      text:
        cov.lastError?.split(" · ")[0] ||
        (t
          ? t("coverageUnavailable")
          : en
            ? "No edition or volume yet"
            : "无届次或未出卷"),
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
    const scopeText = yearSpan
      ? t
        ? t("coverageScopeYear", { year: yearSpan })
        : en
          ? `${yearSpan} scan`
          : `${yearSpan} 本轮扫描`
      : t
        ? t("coverageScopeCurrent")
        : en
          ? "Current scan"
          : "本轮扫描";
    const parts = [
      scopeText,
      t
        ? t("coverageScannedPart", { count: cov.totalScanned })
        : en
          ? `${cov.totalScanned.toLocaleString("en-US")} scanned`
          : `已扫 ${cov.totalScanned.toLocaleString("en-US")}`,
      t
        ? t("coverageMatchedPart", { count: cov.matchedCount })
        : en
          ? `${cov.matchedCount.toLocaleString("en-US")} matched`
          : `命中 ${cov.matchedCount.toLocaleString("en-US")}`,
      providerLabel,
    ].filter(Boolean);
    const titleParts = [
      cov.lastError,
      cov.lastScannedAt
        ? t
          ? t("coverageLastScannedTitle", {
              time: formatPatrolTime(cov.lastScannedAt, locale, t),
            })
          : en
            ? `Last coverage scan: ${formatPatrolTime(cov.lastScannedAt, locale)}`
            : `上次覆盖扫描：${formatPatrolTime(cov.lastScannedAt, locale)}`
        : null,
      providerLabel
        ? t
          ? t("coverageProviderTitle", { provider: providerLabel })
          : en
            ? `Source: ${providerLabel}`
            : `数据源：${providerLabel}`
        : null,
    ].filter(Boolean);
    return {
      text: parts.join(" · "),
      tone: cov.status === "complete" ? "complete" : "partial",
      title: titleParts.length > 0 ? titleParts.join(" · ") : undefined,
    };
  }
  return {
    text: t ? t("coveragePending") : en ? "Pending backfill" : "待补档",
    tone: "pending",
  };
}

export function Tracking({ sources }: { sources: boolean }) {
  const t = useT("tracking");
  const { locale } = useLocale();
  const path = sources ? "/api/venues" : "/api/directions";
  const labelName = sources ? t("entityVenue") : t("entityDirection");
  const Icon = sources ? LibraryBig : Compass;
  const {
    startLatestSync,
    isSyncingLatest,
    startVenueBackfill,
    isSyncingBackfill,
  } = useSyncJobs();

  const { data, error, mutate } = useResource<Entry[]>(
    path,
    sources ? venueList : directionList,
  );
  const savedPapersRes = useResource(
    sources ? null : PAPER_COUNT_URL,
    paperCount,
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
      toast(
        method === "DELETE"
          ? t("deletedEntity", { entity: labelName })
          : t("savedEntity", { entity: labelName }),
      );
    } catch (e) {
      const raw = e instanceof Error ? e.message : t("actionFailed");
      const message = friendlyTrackingError(raw, t);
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
      {t("addEntity", { entity: labelName })}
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
            title: t("prioritySources"),
            items: items.filter((v) => classifyVenueGroup(v) === "priority"),
          },
          {
            key: "general" as const,
            title: t("otherSources"),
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
              baseHeading: t("sectionConferences"),
              en: locale === "zh-CN" ? "Conferences" : "",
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
              baseHeading: t("sectionJournals"),
              en: locale === "zh-CN" ? "Journals" : "",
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
              baseHeading: t("sectionPreprintsFeeds"),
              en: locale === "zh-CN" ? "Preprints & Feeds" : "",
              icon: Rss,
              total: otherItems.length,
              subgroups: [
                {
                  key: "preprint_feed" as const,
                  title: t("subgroupPreprintsFeeds"),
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
        locale === "zh-CN" && rawSections.length > 1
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
            {t("coverageLoadErrorText")}
          </p>
          <button
            className="secondary"
            type="button"
            disabled={coverageRes.isValidating}
            onClick={() => void coverageRes.mutate()}
          >
            {coverageRes.isValidating ? t("retrying") : t("retry")}
          </button>
        </div>
      </div>
    );

    return (
      <>
        <ToolbarPortal>
          <div className="flex items-center gap-2 ml-auto min-w-0 shrink">
            {venuesData.length > 0 && (
              <label
                className="search"
                style={{ width: "clamp(120px, 13vw, 190px)", minWidth: 0 }}
              >
                <Search />
                <input
                  type="search"
                  aria-label={t("searchVenuesPlaceholder")}
                  placeholder={t("searchVenuesPlaceholder")}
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
                title={t("emptyVenuesTitle")}
                description={t("emptyVenuesDesc")}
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
                    aria-label={t("filterByTypeAria")}
                    data-venue-type-tabs="true"
                  >
                    {(
                      [
                        [
                          "conference",
                          t("sectionConferences"),
                          totalConferences,
                          Presentation,
                        ],
                        ["journal", t("sectionJournals"), totalJournals, BookOpen],
                        ["all", t("filterAll"), venuesData.length, LibraryBig],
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
                        <StableLabel>{label}</StableLabel>
                        <span className="venue-type-count">{count}</span>
                      </button>
                    ))}
                  </div>

                  <div className="venue-filter-right">
                    <div
                      className="tabs"
                      role="group"
                      aria-label={t("filterByDomainAria")}
                      data-venue-domain-tabs="true"
                    >
                      {(
                        [
                          ["all", t("filterAllDomains")],
                          ["priority", t("prioritySources")],
                          ["general", t("otherSources")],
                        ] as const
                      ).map(([domKey, label]) => (
                        <button
                          key={domKey}
                          type="button"
                          aria-pressed={domainFilter === domKey}
                          data-venue-domain={domKey}
                          onClick={() => setDomainFilter(domKey)}
                        >
                          <StableLabel>{label}</StableLabel>
                        </button>
                      ))}
                    </div>

                    <div className="settings-scope-meta">
                      <span className="tabular-nums">
                        {t("followedFraction", {
                          enabled: enabledCount,
                          total: venuesData.length,
                        })}
                      </span>
                      <button
                        type="button"
                        className="popover-btn"
                        data-active={enabledOnly}
                        aria-pressed={enabledOnly}
                        onClick={() => setEnabledOnly((v) => !v)}
                      >
                        {t("enabledOnly")}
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
                          {t("reset")}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {coverageRes.data && (
                  <div
                    className="venue-filter-bottom"
                    aria-label={t("coverageAuditAria")}
                  >
                    <div className="venue-coverage-stat">
                      <CheckCircle2 size={14} className="accent shrink-0" />
                      <span className="tabular-nums">
                        {t("coverageSummaryText", {
                          scope: formatCoverageScopeLabel(
                            coverageRes.data.items,
                            locale,
                            t,
                          ),
                          covered: coverageRes.data.summary.coveredVenues,
                          total: coverageRes.data.summary.totalVenues,
                          matched: coverageRes.data.summary.totalMatched,
                        })}
                      </span>
                    </div>
                    <div
                      className="venue-coverage-filters"
                      role="group"
                      aria-label={t("filterByCoverageAria")}
                      data-venue-coverage-filters="true"
                    >
                      {(
                        [
                          ["all", t("filterAll"), venuesData.length],
                          ["complete", t("coverageFilterComplete"), coverageCounts.complete],
                          ["partial", t("coverageFilterPartial"), coverageCounts.partial],
                          ["pending", t("coverageFilterPending"), coverageCounts.pending],
                          [
                            "unavailable",
                            t("coverageFilterUnavailable"),
                            coverageCounts.unavailable,
                          ],
                          ["failed", t("coverageFilterFailed"), coverageCounts.failed],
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
                  title={t("noMatchingVenuesTitle")}
                  description={t("noMatchingVenuesDesc")}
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
                      {t("resetFilters")}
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
                      aria-label={
                        section.en
                          ? `${section.heading} (${section.en})`
                          : section.heading
                      }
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
                          {section.en && (
                            <span className="venue-type-heading-en">
                              {section.en}
                            </span>
                          )}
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
                                        text: t("coverageLoadFailed"),
                                        tone: "neutral" as const,
                                        title: t("coverageLoadFailedTitle"),
                                      }
                                    : formatCoverageBadge(cov, locale, t);
                                const resolvedBadges = resolveVenueBadges(
                                  entry,
                                  locale,
                                  t,
                                );
                                const rawErrorText =
                                  cov?.status === "failed"
                                    ? cov.lastError?.trim() ||
                                      t("coverageFailedRetryHint")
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
                                              {errorExpanded
                                                ? t("collapse")
                                                : t("expandDetails")}
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    <button
                                      type="button"
                                      className="venue-backfill-btn"
                                      aria-label={t("backfillVenueAria", {
                                        abbr: entry.abbr,
                                      })}
                                      title={
                                        isSyncingBackfill
                                          ? t("backfillBusyTitle")
                                          : t("backfillSingleTitle", {
                                              abbr: entry.abbr,
                                            })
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
                                      {t("backfillVenueBtn")}
                                    </button>

                                    <button
                                      type="button"
                                      role="switch"
                                      aria-label={t("trackItemAria", {
                                        name: entry.abbr,
                                      })}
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
                                      aria-label={t("editItemAria", {
                                        name: entry.abbr,
                                      })}
                                      className="icon"
                                      onClick={() => setEditing(entry)}
                                    >
                                      <Pencil />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={t("deleteItemAria", {
                                        name: entry.abbr,
                                      })}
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
            title={
              current
                ? t("editEntity", { entity: labelName })
                : t("addEntity", { entity: labelName })
            }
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
                  editData(
                    new FormData(e.currentTarget),
                    true,
                    !current,
                    current ?? undefined,
                  ),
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
                  {t("cancel")}
                </button>
                <button type="submit" disabled={pending} className="primary">
                  {t("save")}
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

  // Directions
  const directionsData = data as Direction[];
  const enabledDirs = directionsData.filter((d) => d.enabled).length;
  const hasZeroLibraryPapers =
    savedPapersRes.data !== undefined && savedPapersRes.data.total === 0;

  const starterDirectionTemplates = [
    {
      name: t("templateClimateName"),
      keywords: t("templateClimateKeywords"),
    },
    {
      name: t("templateEconomicsName"),
      keywords: t("templateEconomicsKeywords"),
    },
    {
      name: t("templateImagingName"),
      keywords: t("templateImagingKeywords"),
    },
    {
      name: t("templateEnergyName"),
      keywords: t("templateEnergyKeywords"),
    },
  ];

  async function applyStarterTemplate(template: {
    name: string;
    keywords: string;
  }) {
    if (pending) return;
    setPending(true);
    try {
      const draft = deriveDirectionDraft(template.name);
      const keywords = parseKeywordInput(template.keywords);
      await request("/api/directions", direction, "POST", {
        name: template.name,
        slug: draft.slug,
        keywords,
        enabled: true,
      }, { headers: { "X-OpenFOLIO-Setup": "direction" } });
      await mutate();
      const online =
        typeof navigator === "undefined" || navigator.onLine !== false;
      if (online && !isSyncingLatest && await startLatestSync()) {
        toast(t("directionsCreatedAndSyncing", { name: template.name }));
      } else {
        toast(t("savedEntity", { entity: labelName }));
      }
    } catch (e) {
      const raw = e instanceof Error ? e.message : t("actionFailed");
      toast(friendlyTrackingError(raw, t), true);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <ToolbarPortal>
        <div className="flex items-center gap-2 ml-auto">
          {directionsData.length > 0 && addButton}
        </div>
      </ToolbarPortal>

      {directionsData.length === 0 ? (
        <div className="settings-scroll">
          <div className="settings-container">
            <Empty
              icon={<Icon size={44} className="accent" />}
              title={t("emptyDirectionsTitle")}
              description={t("emptyDirectionsDesc")}
            >
              {addButton}
            </Empty>
            <DirectionsFinder empty={hasZeroLibraryPapers} />
          </div>
        </div>
      ) : (
        <div className="settings-scroll">
          <div className="settings-container">
            {enabledDirs === 0 && (
              <section
                className="settings-card p-4 flex flex-col gap-3"
                aria-label={t("directionsQuickStartAria")}
                data-directions-quickstart="true"
              >
                <div className="flex flex-col gap-1">
                  <strong className="text-[14px] font-semibold">
                    {t("directionsZeroActiveTitle")}
                  </strong>
                  <p className="text-[12.5px] muted leading-relaxed">
                    {t("directionsZeroActiveDesc")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] muted">
                    {t("directionsQuickTemplatesLabel")}
                  </span>
                  {starterDirectionTemplates.map((tpl) => (
                    <button
                      key={tpl.name}
                      type="button"
                      className="chip-toggle inline-flex items-center gap-1"
                      disabled={pending}
                      data-direction-template={tpl.name}
                      onClick={() => void applyStarterTemplate(tpl)}
                    >
                      <Plus size={12} aria-hidden="true" />
                      {tpl.name}
                    </button>
                  ))}
                </div>
                <DirectionsFinder empty={hasZeroLibraryPapers} />
              </section>
            )}

            <div className="settings-group-title">
              <span>
                {t("enabledDirectionsCount", {
                  enabled: enabledDirs,
                  total: directionsData.length,
                })}
              </span>
              {enabledDirs > 0 && (
                <button
                  type="button"
                  className="chip-toggle inline-flex items-center gap-1.5"
                  disabled={isSyncingLatest}
                  data-directions-sync-btn="true"
                  onClick={() => void startLatestSync()}
                >
                  <RefreshCw
                    size={12}
                    className={isSyncingLatest ? "animate-spin" : undefined}
                    aria-hidden="true"
                  />
                  {isSyncingLatest
                    ? t("directionsSyncingBtn")
                    : t("directionsSyncNowBtn")}
                </button>
              )}
            </div>

            <ul className="settings-card">
              {directionsData.map((entry) => {
                const localized = localizeStarterDirection(entry, locale);
                const focusSummary = extractFocusSummary(
                  localized.rubricPrompt,
                );
                const isExpanded = Boolean(expandedDirs[entry.id]);
                const visibleKeywords = isExpanded
                  ? localized.keywords
                  : localized.keywords.slice(0, 5);
                const hiddenCount = Math.max(0, localized.keywords.length - 5);

                return (
                  <li className="settings-row" key={entry.id}>
                    <div className="settings-row-main">
                      <button
                        type="button"
                        className="text-left w-full"
                        onClick={() => setEditing(entry)}
                      >
                        <strong>{localized.name}</strong>
                        {focusSummary && (
                          <small className="mt-0.5 line-clamp-1">
                            {focusSummary}
                          </small>
                        )}
                      </button>

                      {localized.keywords.length > 0 ? (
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
                              {isExpanded ? t("collapse") : `+${hiddenCount}`}
                            </button>
                          )}
                        </div>
                      ) : (
                        <small className="mt-1">{t("noKeywordsYet")}</small>
                      )}
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-label={t("trackItemAria", { name: localized.name })}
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
                      aria-label={t("editItemAria", { name: localized.name })}
                      className="icon"
                      onClick={() => setEditing(entry)}
                    >
                      <Pencil />
                    </button>
                    <button
                      type="button"
                      aria-label={t("deleteItemAria", { name: localized.name })}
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
          title={
            current
              ? t("editEntity", { entity: labelName })
              : t("addEntity", { entity: labelName })
          }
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
                {t("cancel")}
              </button>
              <button type="submit" disabled={pending} className="primary">
                {t("save")}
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
