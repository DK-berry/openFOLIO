"use client";
import { ExploreButton } from "../discover/explore";

import { useLocale } from "@/i18n/client/provider";
import { getStewardT, useStewardT } from "./messages";
import { useDesktop } from "../settings/desktop";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Brain,
  Check,
  ChevronDown,
  CircleHelp,
  Cpu,
  FileStack,
  FileText,
  Library,
  MessageSquarePlus,
  Radar,
  Settings2,
  ShieldAlert,
  Sparkles,
  Square,
  Users,
  X,
  Zap,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSWRConfig } from "swr";
import { z } from "zod";
import {
  aiModelProviderId,
  type AiModelProviderId,
  type UiAction,
} from "@/shared";
import {
  modelRoutingConfig,
  modelRoutingStatus,
  type ModelEndpointRef,
  type ModelRoutingConfig,
} from "@/shared/model-routing";
import {
  chatEventV7,
  chatHistoryV7,
  chatTurnV7,
  researchArtifactSchema,
  type ChatEventV7,
  type ChatTurnV7,
  type PlanStep,
  type ResearchArtifact,
} from "@/shared/steward-v7";
import { directionReview } from "@/shared/steward-directions";
import { DirectionPicker, DirectionReceipt } from "./direction-review";
import type { MemorySuggestion } from "@/shared/research-memory";
import { decodeFault, formatFault, request, useResource } from "../api";
import { useStewardResource, type StewardClient } from "./session";
import { MemoryManager } from "../memory/memory-manager";
import { MemorySuggestionBar } from "../memory/memory-suggestion-bar";
import {
  CHANNEL_META,
  ORDERED_CHANNELS,
  defaultModelForChannel,
  effectiveRoleEndpoint,
  type ChannelId,
  type EffortLevel,
} from "../settings/model-routing-utils";
import { Dialog, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import { ArtifactCard } from "./artifact-card";
import { ArtifactHistory } from "./artifact-history";
import { ArtifactPanel } from "./artifact-panel";
import {
  chatInput,
  clearedChat,
  deepSeekFlash,
  modelDisplayName,
  modelId,
  modelIdMaxLength,
  modelsDiscoveryResponse,
  providerDisplayNames,
  stewardModelsResponse,
  type ModelInfo,
  type PaperContext,
  type ToolTraceItem,
} from "./chat-contract";
import { MarkdownTableView } from "./markdown-table";
import { StepChecklist, isMultiStepPlan } from "./step-checklist";
import {
  ToolActivityGroup,
  toLiveToolActivities,
  type LiveToolActivity,
} from "./tool-pill";
import styles from "./panel.module.css";
import v7Styles from "./steward-v7.module.css";
import workStyles from "../work/work.module.css";
import { WorkItemsView } from "../work/work-items-view";
import { WatchesView } from "../work/watches-view";
import { useWorkItemsSummary } from "../work/use-work-items-summary";
import {
  AgentCurveLoader,
  AgentStepStatus,
  SegmentedCapsule,
  TurnScrollbar,
  extractAnswerLead,
  hideNativeScrollbarClass,
  type AgentCurveState,
  type CompletedStepEntry,
  type TurnScrollbarItem,
} from "../ui-craft";
import craftTactile from "../ui-craft/craft-tactile.module.css";

const endpoint = "/api/steward/chat";
const v7HistoryEndpoint = "/api/steward/chat?version=7";
const artifactsEndpoint = "/api/steward/artifacts";

const artifactListSchema = z.object({
  items: z.array(researchArtifactSchema),
});

const ollamaTagsSchema = z.object({
  reachable: z.boolean(),
  models: z.array(z.string()),
});

const runStatusSchema = z.object({
  id: z.string(),
  state: z.string(),
  lastSeq: z.number(),
  steps: z.array(z.unknown()),
  grant: z
    .object({
      grantId: z.string(),
      callId: z.string(),
      tool: z.string(),
      previewZh: z.string(),
      expiresAt: z.string(),
      review: directionReview.optional(),
    })
    .nullable(),
});

type PendingGrant = NonNullable<z.infer<typeof runStatusSchema>["grant"]>;

type StewardRequest = z.input<typeof chatInput> & {
  version?: 7;
  channel?: ChannelId;
  effort?: EffortLevel;
  focusedPaperId?: string;
};

async function consumeStreamBody(
  body: ReadableStream<Uint8Array>,
  isSse: boolean,
  onEvent: (event: ChatEventV7, eventId?: number) => void,
): Promise<{ terminalTurn?: ChatTurnV7; terminalError?: string; lastSeq: number }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let lastSeq = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (isSse) {
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (!frame.trim()) continue;
          let idNum: number | undefined;
          let dataText = "";
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith("id:")) {
              const parsedId = Number.parseInt(line.slice(3).trim(), 10);
              if (Number.isFinite(parsedId)) {
                idNum = parsedId;
                lastSeq = Math.max(lastSeq, parsedId);
              }
            } else if (line.startsWith("data:")) {
              dataText += (dataText ? "\n" : "") + line.slice(5).trim();
            }
          }
          if (!dataText) continue;
          const event = chatEventV7.parse(JSON.parse(dataText));
          if (event.type === "done") return { terminalTurn: event.turn, lastSeq };
          if (event.type === "error") {
            if (event.turn) return { terminalTurn: event.turn, lastSeq };
            return { terminalError: event.reason, lastSeq };
          }
          onEvent(event, idNum);
        }
      } else {
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const raw = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!raw) continue;
          const event = chatEventV7.parse(JSON.parse(raw));
          if (event.type === "done") return { terminalTurn: event.turn, lastSeq };
          if (event.type === "error") {
            if (event.turn) return { terminalTurn: event.turn, lastSeq };
            return { terminalError: event.reason, lastSeq };
          }
          onEvent(event);
        }
      }
    }
    return { lastSeq };
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function readChatV7(
  client: StewardClient,
  input: StewardRequest,
  signal: AbortSignal,
  callbacks: {
    onRunStarted: (runId: string) => void;
    onEvent: (event: ChatEventV7) => void;
  },
): Promise<ChatTurnV7> {
  const t = getStewardT();
  const response = await client.fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "X-Folio-Events": "v7",
    },
    body: JSON.stringify({ ...input, version: 7 }),
    signal,
  });
  if (!response.ok) {
    const fault = decodeFault(response.status, await response.json().catch(() => null), response.headers);
    throw new Error(fault.reason || fault.code ? formatFault(fault) : t("sendFailed"));
  }

  const runId = response.headers.get("x-folio-run-id");
  if (runId) callbacks.onRunStarted(runId);

  const contentType = response.headers.get("content-type") ?? "";
  const isSse = contentType.includes("text/event-stream");
  const isNdjson = contentType.includes("application/x-ndjson");
  if (!isSse && !isNdjson) {
    return chatTurnV7.parse(await response.json());
  }
  if (!response.body) throw new Error(t("disconnected"));

  let result = await consumeStreamBody(response.body, isSse, (ev) =>
    callbacks.onEvent(ev),
  );
  if (result.terminalTurn) return result.terminalTurn;
  if (result.terminalError) throw new Error(result.terminalError);

  // Automatic SSE replay reconnect if stream broke before terminal done/error
  let after = result.lastSeq;
  for (let attempt = 0; attempt < 3 && runId && !signal.aborted; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    if (signal.aborted) break;
    const replay = await client.fetch(
      `/api/steward/runs/${encodeURIComponent(runId)}/events?after=${after}`,
      {
        headers: {
          Accept: "text/event-stream",
          "Last-Event-ID": String(after),
        },
        signal,
      },
    );
    if (!replay.ok || !replay.body) continue;
    result = await consumeStreamBody(replay.body, true, (ev) =>
      callbacks.onEvent(ev),
    );
    after = Math.max(after, result.lastSeq);
    if (result.terminalTurn) return result.terminalTurn;
    if (result.terminalError) throw new Error(result.terminalError);
  }

  throw new Error(t("disconnected"));
}

function formatRouteLabel(path: string): string {
  const t = getStewardT();
  const ROUTE_LABELS: Record<string, string> = {
    "/triage": t("triage"),
    "/library": t("papersPage"),
    "/pulse": t("pulse"),
    "/scholars": t("scholars"),
    "/venues": t("venues"),
    "/directions": t("directions"),
    "/backfill": t("backfill"),
    "/settings": t("settings"),
  };


  const base = path.split("?")[0] ?? path;
  for (const [prefix, label] of Object.entries(ROUTE_LABELS)) {
    if (base === prefix || base.startsWith(`${prefix}/`)) return label;
  }
  return base;
}

function buildNavigateTarget(payload: Record<string, unknown>): string | null {
  const rawPath = typeof payload.path === "string" ? payload.path.trim() : "";
  if (!rawPath || !rawPath.startsWith("/") || rawPath.startsWith("//")) {
    return null;
  }
  const queryObj =
    payload.query &&
    typeof payload.query === "object" &&
    !Array.isArray(payload.query)
      ? (payload.query as Record<string, unknown>)
      : null;
  if (!queryObj) return rawPath;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(queryObj)) {
    if (v === undefined || v === null) continue;
    if (
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean"
    ) {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  if (!qs) return rawPath;
  return rawPath.includes("?") ? `${rawPath}&${qs}` : `${rawPath}?${qs}`;
}

export function getRouteStarters(pathname: string, t = getStewardT()): string[] {
  const readerStarters = [
    t("promptMethod"),
    t("promptDesign"),
  ];

  if (pathname.startsWith("/reader/")) return readerStarters;
  if (pathname.startsWith("/pulse")) {
    return [t("promptTopNews"), t("promptNews")];
  }
  if (pathname.startsWith("/library")) {
    return [
      t("promptTopics"),
      t("promptConnections"),
      t("promptClassify"),
    ];
  }
  if (pathname.startsWith("/venues")) {
    return [t("promptCoverage"), t("promptTopVenues"), t("promptReport")];
  }
  if (pathname.startsWith("/scholars")) {
    return [t("promptScholars"), t("promptNetwork")];
  }
  if (pathname.startsWith("/settings")) {
    return [
      t("promptProfile"),
      t("promptCoverage"),
      t("promptNews"),
    ];
  }
  if (!/^\/(triage|backfill)(\/|$)/.test(pathname)) {
    return [t("promptNews"), t("promptNew")];
  }
  return [
    t("promptPriority"),
    t("promptCluster"),
    t("promptTracking"),
    t("promptNew"),
  ];
}

const REFRESH_SCOPE_PREFIXES: Record<string, readonly string[]> = {
  venues: ["/api/venues"],
  directions: ["/api/directions", "/api/library-views"],
  profile: ["/api/profile"],
  memory: ["/api/memory"],
  radar: ["/api/radar"],
  papers: ["/api/papers", "/api/matrix", "/api/library-views"],
  library: ["/api/papers", "/api/matrix", "/api/library-views"],
  matrix: ["/api/papers", "/api/matrix", "/api/library-views"],
  scholars: ["/api/scholars", "/api/insights"],
  insights: ["/api/insights", "/api/scholars"],
  pulse: ["/api/pulse", "/api/news"],
  news: ["/api/news", "/api/pulse"],
  backfill: ["/api/backfill", "/api/jobs", "/api/radar"],
  jobs: ["/api/jobs", "/api/backfill", "/api/patrol"],
  patrol: ["/api/patrol", "/api/jobs", "/api/radar"],
  publishers: ["/api/publishers"],
  models: ["/api/models"],
  backup: ["/api/backup"],
  tasks: ["/api/tasks"],
  automations: ["/api/automations"],
};

const ALL_REFRESHABLE_API_PATTERN =
  /^\/api\/(venues|directions|profile|memory|radar|papers|library-views|matrix|scholars|insights|pulse|news|backfill|jobs|patrol|publishers|models|backup|tasks|automations)(?:[/?]|$)/;

export function extractRefreshScopes(
  payload: Record<string, unknown>,
  fallback: string[] = [],
): string[] {
  const collected = new Set<string>();
  for (const field of ["resources", "scopes"] as const) {
    const raw = payload[field];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === "string" && item.trim()) {
          collected.add(item.trim());
        }
      }
    }
  }
  if (collected.size === 0) {
    for (const item of fallback) {
      if (typeof item === "string" && item.trim()) {
        collected.add(item.trim());
      }
    }
  }
  return Array.from(collected);
}

export function matchesRefreshScope(key: unknown, scopes: string[]): boolean {
  // The menu appends its session as a fragment. Preview keys also carry
  // draft conditions and a revision, which must stay out of URL matching.
  const path = Array.isArray(key) ? key[0] : key;
  if (typeof path !== "string") return false;
  const swrKey = path.split("#", 1)[0];
  if (scopes.length === 0) {
    return ALL_REFRESHABLE_API_PATTERN.test(swrKey);
  }
  for (const rawScope of scopes) {
    const scope = rawScope.trim().toLowerCase();
    if (!scope) continue;
    const prefixes = REFRESH_SCOPE_PREFIXES[scope] ?? [`/api/${scope}`];
    for (const prefix of prefixes) {
      if (
        swrKey === prefix ||
        swrKey.startsWith(`${prefix}/`) ||
        swrKey.startsWith(`${prefix}?`)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function isNearScrollBottom(
  metrics: { scrollTop: number; scrollHeight: number; clientHeight: number },
  threshold = 48,
): boolean {
  return (
    metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= threshold
  );
}

const httpUrl = z.httpUrl();

export function formatModelDisplayName(
  provider: AiModelProviderId | "ollama",
  model: string,
  fallbackLabel?: string,
): string {
  const t = getStewardT();
  const providerLabel =
    provider === "ollama" ? t("ollama") : providerDisplayNames[provider];
  return modelDisplayName(
    model,
    fallbackLabel?.trim() || `${providerLabel} · ${model}`,
  );
}

function channelLabel(channel: ChannelId, t: ReturnType<typeof useStewardT>) {
  if (channel === "codex") return t("accountOpenAI");
  if (channel === "openai_api") return t("compatibleOpenAI");
  if (channel === "ollama") return t("ollama");
  return CHANNEL_META[channel].label;
}

function endpointLabel(ref: ModelEndpointRef, t: ReturnType<typeof useStewardT>) {
  const model = ref.model.trim();
  if (CHANNEL_META[ref.channel].group === "api")
    return model ? modelDisplayName(model) : ref.channel === "ollama" ? "llama3.2" : t("defaultEndpoint");
  const label = channelLabel(ref.channel, t);
  return model ? label + " · " + modelDisplayName(model) : label;
}

export type ResolvedActiveModel = {
  provider: AiModelProviderId;
  model: string;
  label: string;
  configured: boolean;
};

export function resolveActiveModel(
  role: "chat" | "reader",
  data?: z.infer<typeof stewardModelsResponse>,
  override?: {
    provider: AiModelProviderId;
    model: string;
    label: string;
  } | null,
): ResolvedActiveModel {
  const providers = data?.providers ?? [];
  if (override) {
    const matched = providers.find((p) => p.id === override.provider);
    return {
      provider: override.provider,
      model: override.model,
      label: formatModelDisplayName(
        override.provider,
        override.model,
        override.label,
      ),
      configured: matched ? matched.configured : true,
    };
  }
  const serverActive =
    role === "reader" ? data?.activeReader : data?.activeChat;
  if (serverActive) {
    const matched = providers.find((p) => p.id === serverActive.provider);
    return {
      provider: serverActive.provider,
      model: serverActive.model,
      label: formatModelDisplayName(
        serverActive.provider,
        serverActive.model,
        serverActive.label,
      ),
      configured: matched ? matched.configured : false,
    };
  }
  return {
    provider: "deepseek",
    model: deepSeekFlash,
    label: modelDisplayName(deepSeekFlash),
    configured: false,
  };
}

export function ModelPillSwitcher({
  role,
  align = "left",
  placement = "down",
  onNavigateSettings,
  override,
  onModelSelected,
  dataBtnAttr,
  dataMenuAttr,
  titlePrefix,
  menuTitle,
  menuAriaLabel,
}: {
  role: "chat" | "reader";
  align?: "left" | "right";
  placement?: "down" | "up";
  onNavigateSettings?: () => void;
  override?: {
    provider: AiModelProviderId;
    model: string;
    label: string;
  } | null;
  onModelSelected?: (selection: {
    provider: AiModelProviderId;
    model: string;
    label: string;
  }) => void;
  dataBtnAttr?: "steward" | "reader" | "synthesis";
  dataMenuAttr?: "steward" | "reader" | "synthesis";
  titlePrefix?: string;
  menuTitle?: string;
  menuAriaLabel?: string;
}) {
  const t = useStewardT();
  const router = useRouter();
  const toast = useToast();
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const routingRes = useResource("/api/models/routing", modelRoutingStatus);
  const desktop = useDesktop().data;
  const { mutate: refreshModels } = useSWRConfig();
  const isDesktop = Boolean(desktop?.desktop);

  const [menuOpen, setMenuOpen] = useState(false);
  const ollamaRes = useResource(
    menuOpen ? "/api/models/ollama/tags" : null,
    ollamaTagsSchema,
  );
  const [switching, setSwitching] = useState(false);
  const [catalogProvider, setCatalogProvider] = useState<AiModelProviderId>();
  const [customModel, setCustomModel] = useState("");
  const [discovering, setDiscovering] = useState(false);
  const [catalogFeedback, setCatalogFeedback] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);

  const activeModel = useMemo(
    () => resolveActiveModel(role, modelsRes.data, override),
    [role, modelsRes.data, override],
  );
  const activeEndpoint = useMemo(
    () => effectiveRoleEndpoint(routingRes.data, "deep"),
    [routingRes.data],
  );
  const routingMissingDeep = Boolean(
    activeEndpoint &&
      routingRes.data &&
      !routingRes.data.ready &&
      routingRes.data.missingKeys.includes("deep"),
  );

  const providers = modelsRes.data?.providers ?? [];
  const selectedProvider = catalogProvider ?? activeModel.provider;

  useEffect(() => {
    if (!menuOpen) return;
    function onDown(e: MouseEvent) {
      if (!menuRef.current?.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        setMenuOpen(false);
      }
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menuOpen]);

  function openSettings() {
    setMenuOpen(false);
    if (onNavigateSettings) {
      onNavigateSettings();
    } else {
      router.push("/settings?tab=models");
    }
  }

  async function assignDeep(endpointRef: ModelEndpointRef) {
    // Do not synthesize a fast route while the saved split is loading.
    const current = modelRoutingConfig.parse(await routingRes.mutate());
    if (!routingRes.data || JSON.stringify(current) !== JSON.stringify(modelRoutingConfig.parse(routingRes.data)))
      throw Error(t("switchFailed"));
    const next: ModelRoutingConfig = {
      ...current,
      deep: endpointRef,
      ...(current.unified ? { fast: endpointRef } : {}),
    };
    const saved = await request("/api/models/routing", modelRoutingStatus, "PUT", next);
    await routingRes.mutate(saved, false);
    await Promise.all([modelsRes.mutate(), refreshModels("/api/models/capabilities"), refreshModels("/api/desktop")]);
    return saved.unified;
  }

  async function saveDeepEndpoint(endpointRef: ModelEndpointRef) {
    if (switching || discovering) return;
    setSwitching(true);
    try {
      const all = await assignDeep(endpointRef);
      setMenuOpen(false);
      toast(t(all ? "switchedAll" : "switchedDeep", { value: endpointLabel(endpointRef, t) }));
    } catch (error) {
      toast(
        error instanceof Error ? error.message : t("switchFailed"),
        true,
      );
    } finally {
      setSwitching(false);
    }
  }

  async function selectModel(provider: AiModelProviderId, model: string) {
    if (switching || discovering) return;
    const checked = modelId.safeParse(model);
    if (!checked.success) {
      setCatalogFeedback(t("invalidId"));
      return;
    }
    model = checked.data;
    const label = formatModelDisplayName(provider, model);
    const nextSel = { provider, model, label };
    setSwitching(true);
    try {
      // The routing endpoint also updates legacy selections and remembers custom models.
      const all = await assignDeep({ channel: `${provider}_api`, model });
      onModelSelected?.(nextSel);
      setCustomModel("");
      setCatalogFeedback("");
      setMenuOpen(false);
      toast(t(all ? "switchedAll" : "switchedDeep", { value: label }));
    } catch {
      toast(
        role === "chat" ? t("saveChatFailed") : t("saveReaderFailed"),
        true,
      );
    } finally {
      setSwitching(false);
    }
  }

  async function discoverModels() {
    if (switching || discovering) return;
    setDiscovering(true);
    try {
      const result = await request(
        "/api/models/discover",
        modelsDiscoveryResponse,
        "POST",
        { provider: selectedProvider },
      );
      await modelsRes.mutate(result.models, false);
      setCatalogFeedback(result.message);
    } catch (error) {
      setCatalogFeedback(
        error instanceof Error ? error.message : t("fetchFailed"),
      );
    } finally {
      setDiscovering(false);
    }
  }

  const btnAttrs: Record<string, string> = {};
  const menuAttrs: Record<string, string> = {};
  if (dataBtnAttr === "steward") btnAttrs["data-steward-model-btn"] = "true";
  if (dataBtnAttr === "reader") btnAttrs["data-reader-model-btn"] = "true";
  if (dataBtnAttr === "synthesis") btnAttrs["data-synthesis-model-btn"] = "true";
  if (dataMenuAttr === "steward") menuAttrs["data-steward-model-menu"] = "true";
  if (dataMenuAttr === "reader") menuAttrs["data-reader-model-menu"] = "true";
  if (dataMenuAttr === "synthesis")
    menuAttrs["data-synthesis-model-menu"] = "true";

  const pillDisplayLabel = useMemo(() => {
    if (override) return activeModel.label;
    if (routingMissingDeep) return t("setupModel");
    if (activeEndpoint) return endpointLabel(activeEndpoint, t);
    if (modelsRes.data && !activeModel.configured) return t("setupModel");
    return activeModel.label;
  }, [
    t,
    activeEndpoint,
    activeModel.configured,
    activeModel.label,
    modelsRes.data,
    override,
    routingMissingDeep,
  ]);

  const resolvedTitlePrefix =
    titlePrefix ?? (role === "reader" ? t("currentReader") : t("currentDeep"));
  const resolvedMenuTitle =
    menuTitle ?? (role === "reader" ? t("switchReader") : t("switchDeep"));
  const resolvedMenuAria =
    menuAriaLabel ??
    (role === "reader" ? t("switchReaderAi") : t("switchAssistant"));

  const accountChannels = ORDERED_CHANNELS.filter(
    (ch) => CHANNEL_META[ch].group === "account",
  );

  return (
    <div ref={menuRef} className={styles.modelSwitcherWrap}>
      <button
        type="button"
        className={styles.modelPillBtn}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        disabled={switching}
        title={`${resolvedTitlePrefix}：${pillDisplayLabel}`}
        onClick={() => {
          const next = !menuOpen;
          setMenuOpen(next);
          if (next) {
            void modelsRes.mutate();
            void routingRes.mutate();
          }
        }}
        {...btnAttrs}
      >
        <Cpu size={12} aria-hidden="true" />
        <span className={styles.modelPillLabel}>{pillDisplayLabel}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>

      {menuOpen && (
        <div
          className={[
            styles.modelMenu,
            align === "right" ? styles.modelMenuRight : "",
            placement === "up" ? styles.modelMenuUp : "",
          ]
            .filter(Boolean)
            .join(" ")}
          role="menu"
          aria-label={resolvedMenuAria}
          {...menuAttrs}
        >
          <div className={styles.modelMenuHeader}>
            <span>{resolvedMenuTitle}</span>
            <button
              type="button"
              className={styles.modelSettingsLink}
              onClick={openSettings}
            >
              <Settings2 size={12} />
              {t("routing")}
            </button>
          </div>

          {routingRes.data && (
            <p className={styles.modelMenuEmpty}>
              {t(routingRes.data.unified ? "assignmentAll" : "assignmentDeep")}
            </p>
          )}
          <div className={styles.modelMenuGroups}>
            {/* Official CLI Account channels when running in Desktop mode */}
            {isDesktop && desktop?.desktop && (
              <div className={styles.modelGroup}>
                <div className={styles.modelGroupHead}>
                  <span className={styles.modelGroupName}>{t("accounts")}</span>
                </div>
                <div className={styles.modelOptions}>
                  {accountChannels.map((ch) => {
                    const meta = CHANNEL_META[ch];
                    const info = desktop.accounts.find(
                      (a) => a.id === meta.accountId,
                    );
                    const isCurrent = activeEndpoint?.channel === ch;
                    return (
                      <div key={ch} className="flex flex-col gap-1">
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={isCurrent}
                          disabled={switching || !info?.installed || info.authorized === false}
                          className={styles.modelOptionBtn}
                          data-model-option={`${ch}:default`}
                          onClick={() =>
                            void saveDeepEndpoint({
                              channel: ch,
                              model: isCurrent ? (activeEndpoint.model ?? "") : "",
                              ...(meta.supportsEffort
                                ? { effort: isCurrent ? activeEndpoint.effort ?? "low" : "low" }
                                : {}),
                            })
                          }
                        >
                          <span className="truncate">
                            {channelLabel(ch, t)}
                            {!info?.installed ? t("unavailable") : info.authorized === false
                              ? t("needsLogin") : info.authorized == null ? t("signInUnknown") : ""}
                          </span>
                          {isCurrent && <Check size={13} />}
                        </button>
                        {isCurrent && meta.supportsEffort && (
                          <div className="flex items-center gap-1 px-2 pb-1">
                            {(["low", "medium", "high"] as readonly EffortLevel[]).map(
                              (lvl) => (
                                <button
                                  key={lvl}
                                  type="button"
                                  className="chip-toggle"
                                  disabled={switching || !info?.installed || info.authorized === false}
                                  aria-pressed={
                                    (activeEndpoint?.effort ?? "low") === lvl
                                  }
                                  onClick={() =>
                                    void saveDeepEndpoint({
                                      ...activeEndpoint!,
                                      effort: lvl,
                                    })
                                  }
                                >
                                  {t(lvl === "low" ? "effortLow" : lvl === "medium" ? "effortMedium" : "effortHigh")}
                                </button>
                              ),
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Local Ollama */}
            <div className={styles.modelGroup}>
              <div className={styles.modelGroupHead}>
                <span className={styles.modelGroupName}>{t("localModel")}</span>
                {ollamaRes.data && (
                  <span
                    className={
                      ollamaRes.data.reachable
                        ? styles.modelStatusReady
                        : "muted text-[11px]"
                    }
                  >
                    {ollamaRes.data.reachable ? t("connected") : t("offline")}
                  </span>
                )}
              </div>
              <div className={styles.modelOptions}>
                {Array.from(
                  new Set([
                    ...(activeEndpoint?.channel === "ollama" &&
                    activeEndpoint.model
                      ? [activeEndpoint.model]
                      : []),
                    ...(ollamaRes.data?.models ?? []),
                  ]),
                )
                  .slice(0, 5)
                  .map((ollamaModel) => {
                    const isCurrent =
                      activeEndpoint?.channel === "ollama" &&
                      (activeEndpoint.model || defaultModelForChannel("ollama")) ===
                        ollamaModel;
                    return (
                      <button
                        key={ollamaModel}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isCurrent}
                        disabled={switching || !ollamaRes.data?.models.some((m) => m === ollamaModel || m === ollamaModel + ":latest")}
                        className={styles.modelOptionBtn}
                        data-model-option={`ollama:${ollamaModel}`}
                        onClick={() =>
                          void saveDeepEndpoint({
                            channel: "ollama",
                            model: ollamaModel,
                          })
                        }
                      >
                        <span className="truncate">
                          {t("ollamaLabel")} {ollamaModel}
                        </span>
                        {isCurrent && <Check size={13} />}
                      </button>
                    );
                  })}
              </div>
            </div>

            {/* API Providers */}
            {providers.length === 0 ? (
              <p className={styles.modelMenuEmpty}>
                {modelsRes.error ? t("modelsUnavailable") : t("loadingModels")}
              </p>
            ) : (
              providers.map((provider) => (
                <div key={provider.id} className={styles.modelGroup}>
                  <div className={styles.modelGroupHead}>
                    <span className={styles.modelGroupName}>
                      {provider.label}
                    </span>
                    {provider.configured ? (
                      <span className={styles.modelStatusReady}>{t("ready")}</span>
                    ) : (
                      <button
                        type="button"
                        className={styles.modelSetupLink}
                        data-setup-provider={provider.id}
                        onClick={openSettings}
                      >
                        {t("configureKey")}
                      </button>
                    )}
                  </div>

                  <div className={styles.modelOptions}>
                    {provider.availableModels.map((modelName) => {
                      const expectedChannel = `${provider.id}_api` as ChannelId;
                      const isCurrent = activeEndpoint
                        ? activeEndpoint.channel === expectedChannel &&
                          activeEndpoint.model === modelName
                        : activeModel.provider === provider.id &&
                          activeModel.model === modelName;
                      const display = formatModelDisplayName(
                        provider.id,
                        modelName,
                      );
                      return (
                        <button
                          key={`${provider.id}:${modelName}`}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isCurrent}
                          disabled={switching || discovering}
                          className={styles.modelOptionBtn}
                          data-model-option={`${provider.id}:${modelName}`}
                          onClick={() =>
                            void selectModel(provider.id, modelName)
                          }
                        >
                          <span className="truncate">{display}</span>
                          {isCurrent && <Check size={13} />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          {providers.length > 0 && (
            <div className={styles.catalogControls}>
              <div className={styles.catalogRow}>
                <Select
                  size="sm"
                  fullWidth
                  aria-label={t("provider")}
                  value={selectedProvider}
                  disabled={switching || discovering}
                  onChange={(event) => {
                    setCatalogProvider(
                      aiModelProviderId.parse(event.target.value),
                    );
                    setCatalogFeedback("");
                  }}
                >
                  {providers.map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </Select>
                <button
                  type="button"
                  disabled={switching || discovering}
                  onClick={() => void discoverModels()}
                >
                  {discovering ? t("fetching") : t("discover")}
                </button>
              </div>
              <div className={styles.catalogRow}>
                <input
                  aria-label={t("customModel")}
                  placeholder={t("customModel")}
                  maxLength={modelIdMaxLength}
                  value={customModel}
                  onChange={(event) => setCustomModel(event.target.value)}
                />
                <button
                  type="button"
                  disabled={!customModel.trim() || switching || discovering}
                  onClick={() =>
                    void selectModel(selectedProvider, customModel)
                  }
                >
                  {t("addAndSwitch")}
                </button>
              </div>
              {catalogFeedback && <p role="status">{catalogFeedback}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type ExecutedUiActionBadge = {
  type: UiAction["type"];
  label: string;
};

function recipientLabel(info: ModelInfo, t: ReturnType<typeof useStewardT>) {
  const selected = info.actualModel ?? info.model;
  const channel = ORDERED_CHANNELS.find((id) =>
    CHANNEL_META[id].group === "account" && id === info.providerLabel);
  if (channel) return channelLabel(channel, t) + (selected !== channel ? " · " + selected : "");
  if (info.provider === "ollama") return t("ollama") + " · " + selected;
  return formatModelDisplayName(info.provider, selected, info.label === selected ? undefined : info.label);
}

function TurnBadge({ info }: { info: ModelInfo }) {
  const t = useStewardT();
  const mode = info.executionMode;
  const model = recipientLabel(info, t);
  const requested = info.requestedModel
    ? recipientLabel({ ...info, model: info.requestedModel, actualModel: null, label: info.requestedModel }, t)
    : model;
  const text =
    mode === "local_fallback"
      ? t("localFallback", { value: requested })
      : mode === "error"
        ? [
            info.actualModel ? model : t("requested", { value: requested }),
            t("failed"),
            info.errorReason,
          ]
            .filter(Boolean)
            .join(" · ")
        : mode === "online"
          ? t("online", { value: model })
          : model;
  return (
    <span
      className={styles.modelTurnTag}
      data-assistant-model-label="true"
      data-execution-mode={mode}
      title={[info.providerLabel, t("requestedModel", { value: requested })]
        .filter(Boolean)
        .join(" · ")}
    >
      {text}
    </span>
  );
}

type TurnMeta = {
  modelInfo?: ModelInfo;
  steps?: PlanStep[];
  toolActivities?: LiveToolActivity[];
  directionReviews?: ChatTurnV7["directionReviews"];
  artifactIds?: string[];
  toolTrace?: ToolTraceItem[];
  uiActions?: ExecutedUiActionBadge[];
  viewLink?: { label: string; path: string };
  elapsedMs?: number;
};

type StewardSubview = "chat" | "work" | "watches" | "artifacts" | "memory";

export type StewardPrefillRequest = {
  nonce: number;
  prompt?: string;
  artifactId?: string;
};

type StewardProps = {
  close: () => void;
  go: (path: string) => void;
  initial: string;
  focusedPaper?: PaperContext | null;
  onClearFocusedPaper?: () => void;
  prefill?: StewardPrefillRequest | null;
  onPrefillConsumed?: () => void;
  dockWidth?: number;
};

export function Steward({ client, ...props }: StewardProps & { client: StewardClient | null }) {
  const t = useStewardT();
  const { locale } = useLocale();
  // Unmount the entire conversation, including portals, pending grants and drafts.
  if (client) return <Conversation client={client} {...props} />;
  return (
    <div className={`steward ${styles.stewardRoot}`} aria-label={t("assistant")} data-steward-panel="true">
      <header className={styles.header}>
        <strong className={styles.headerTitle}>{t("assistant")}</strong>
        <button type="button" className="icon" aria-label={t("closeAssistant")} onClick={props.close}>
          <X />
        </button>
      </header>
      <p className="p-4" role="alert">{formatFault({status:403,reason:"LIBRARY_CHANGED"},locale)}</p>
    </div>
  );
}

function Conversation({
  client,
  close,
  go,
  initial,
  focusedPaper,
  onClearFocusedPaper,
  prefill,
  onPrefillConsumed,
  dockWidth = 380,
}: StewardProps & { client: StewardClient }) {
  const t = useStewardT();
  const pathname = usePathname() ?? "/triage";
  const router = useRouter();
  const [subview, setSubview] = useState<StewardSubview>("chat");
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState<{
    text: string;
    messages: z.infer<typeof chatHistoryV7>["messages"];
  }>();
  const [streamText, setStreamText] = useState("");
  const [liveModel, setLiveModel] = useState<ModelInfo>();
  const [liveSteps, setLiveSteps] = useState<PlanStep[]>([]);
  const [liveActivities, setLiveActivities] = useState<LiveToolActivity[]>([]);
  const [liveArtifacts, setLiveArtifacts] = useState<ResearchArtifact[]>([]);
  const [liveSuggestions, setLiveSuggestions] = useState<MemorySuggestion[]>(
    [],
  );
  const [liveElapsedMs, setLiveElapsedMs] = useState<number>(0);
  const liveElapsedRef = useRef<number>(0);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [pendingGrant, setPendingGrant] = useState<PendingGrant | null>(null);
  const [grantBusy, setGrantBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [openArtifact, setOpenArtifact] = useState<ResearchArtifact | null>(
    null,
  );
  const [focusedArtifact, setFocusedArtifact] =
    useState<ResearchArtifact | null>(null);
  const live = useRef<AbortController>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const retry = useRef<StewardRequest | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [guideOpen, setGuideOpen] = useState<boolean>();
  const [setupHintDismissed, setSetupHintDismissed] = useState(false);
  const [turnMetaMap, setTurnMetaMap] = useState<Record<string, TurnMeta>>({});

  const busy = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const lastTouchYRef = useRef<number | null>(null);
  const [autoFollowPaused, setAutoFollowPaused] = useState(false);
  const guide = useRef<HTMLElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const { mutate: revalidate } = useSWRConfig();
  const toast = useToast();

  const {
    data: history,
    error,
    mutate: updateHistory,
  } = useStewardResource(client, v7HistoryEndpoint, chatHistoryV7);
  const artifactsRes = useStewardResource(client, artifactsEndpoint, artifactListSchema);
  const workItemsSummaryRes = useWorkItemsSummary(20_000);
  const openGateCount = workItemsSummaryRes.data?.openGateCount ?? 0;
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const routingRes = useResource("/api/models/routing", modelRoutingStatus);

  const artifacts = useMemo(
    () => artifactsRes.data?.items ?? [],
    [artifactsRes.data?.items],
  );
  const artifactMap = useMemo(() => {
    const map = new Map<string, ResearchArtifact>();
    for (const item of artifacts) map.set(item.id, item);
    for (const item of liveArtifacts) map.set(item.id, item);
    return map;
  }, [artifacts, liveArtifacts]);

  // Hydrate persisted turn metadata (steps, collapsible tool pills, artifacts) from GET /api/steward/chat?version=7
  const persistedTurnMeta = useMemo(() => {
    const map: Record<string, TurnMeta> = {};
    for (const entry of history?.turns ?? []) {
      const msgId = entry.turn.assistantMessage.id;
      const stepElapsed = (entry.turn.steps ?? []).reduce(
        (sum, step) => sum + (step.elapsedMs ?? 0),
        0,
      );
      const toolElapsed = (entry.turn.toolActivities ?? []).reduce(
        (sum, act) => sum + (act.elapsedMs ?? 0),
        0,
      );
      const totalElapsed = Math.max(stepElapsed, toolElapsed);
      map[msgId] = {
        modelInfo: entry.turn.modelInfo,
        steps: entry.turn.steps,
        toolActivities: toLiveToolActivities(entry.turn.toolActivities),
        directionReviews: entry.turn.directionReviews,
        artifactIds: entry.turn.artifactIds,
        toolTrace: entry.turn.toolTrace,
        viewLink: entry.turn.viewLink,
        elapsedMs: totalElapsed > 0 ? totalElapsed : undefined,
      };
    }
    return map;
  }, [history?.turns]);

  // History can refresh after the user message is saved, and again when
  // the answer lands. Replace the live pair together when the turn settles.
  const messages = pending?.messages ?? history?.messages;
  const showGuide = guideOpen ?? messages?.length === 0;
  const readerPaperId = /^\/reader\/([^/]+)$/.exec(pathname)?.[1];
  const paperForTurn =
    !readerPaperId || readerPaperId === focusedPaper?.id ? focusedPaper : null;
  const readerStarters = [
    t("promptMethod"),
    t("promptDesign"),
  ];
  const paperStarters = [
    t("promptLimit"),
    t("promptUse"),
    t("promptCritique"),
  ];

  const capabilities = [
    {
      icon: FileText,
      title: t("discovery"),
      description: t("discoveryHint"),
      prompt: t("promptNew"),
    },
    {
      icon: Users,
      title: t("tracking"),
      description: t("trackingHint"),
      prompt: t("promptFollowing"),
    },
    {
      icon: Library,
      title: t("comparison"),
      description: t("comparisonHint"),
      prompt: t("promptCompare"),
    },
    {
      icon: Radar,
      title: t("scheduling"),
      description: t("schedulingHint"),
      prompt: t("promptReport"),
    },
  ];

  const viewLinks: Record<string, { label: string; path: string }> = {
    list_venues: { label: t("sources"), path: "/venues" },
    list_directions: { label: t("interests"), path: "/directions" },
    get_research_profile: { label: t("editProfile"), path: "/settings?tab=profile" },
    set_tracking_scope: { label: t("sources"), path: "/venues" },
    search_library_papers: { label: t("openLibrary"), path: "/library" },
    list_scholars: { label: t("insights"), path: "/scholars" },
    follow_scholar: { label: t("insights"), path: "/scholars" },
    unfollow_scholar: { label: t("insights"), path: "/scholars" },
    get_academic_pulse: { label: t("openPulse"), path: "/pulse" },
    start_backfill: { label: t("openBackfill"), path: "/backfill" },
    check_venue_coverage: { label: t("coverage"), path: "/venues" },
    compare_library_matrix: { label: t("openLibrary"), path: "/library" },
  };

  const starters = paperForTurn ? readerStarters : getRouteStarters(pathname, t);

  const activeDeepEndpoint = useMemo(
    () => effectiveRoleEndpoint(routingRes.data, "deep"),
    [routingRes.data],
  );
  const showUnconfiguredBanner = Boolean(
    !setupHintDismissed &&
      (routingRes.data
        ? routingRes.data.missingKeys.includes("deep")
        : history?.llmConfigured === false),
  );

  // Allow external widgets (e.g. Tasks popover) to prefill composer
  useEffect(() => {
    if (!initial) return;
    const frame = requestAnimationFrame(() => {
      setSubview("chat");
      setDraft(initial);
    });
    return () => cancelAnimationFrame(frame);
  }, [initial]);

  useEffect(() => {
    function handlePrefill(event: Event) {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as { prompt?: string; artifactId?: string } | undefined)
          : undefined;
      if (detail?.prompt) {
        setSubview("chat");
        setDraft(detail.prompt);
        requestAnimationFrame(() => composer.current?.focus());
      }
      if (detail?.artifactId) {
        const found = artifactMap.get(detail.artifactId);
        if (found) setOpenArtifact(found);
      }
    }
    window.addEventListener("folio:steward-prefill", handlePrefill);
    return () =>
      window.removeEventListener("folio:steward-prefill", handlePrefill);
  }, [artifactMap]);

  const consumedPrefillNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!prefill || consumedPrefillNonceRef.current === prefill.nonce) return;
    if (prefill.prompt) {
      const prompt = prefill.prompt;
      const nonce = prefill.nonce;
      const frame = requestAnimationFrame(() => {
        if (consumedPrefillNonceRef.current === nonce) return;
        consumedPrefillNonceRef.current = nonce;
        setSubview("chat");
        setDraft(prompt);
        composer.current?.focus();
        onPrefillConsumed?.();
      });
      return () => cancelAnimationFrame(frame);
    }
    if (prefill.artifactId) {
      const found = artifactMap.get(prefill.artifactId);
      if (found) {
        const nonce = prefill.nonce;
        const frame = requestAnimationFrame(() => {
          if (consumedPrefillNonceRef.current === nonce) return;
          consumedPrefillNonceRef.current = nonce;
          setOpenArtifact(found);
          onPrefillConsumed?.();
        });
        return () => cancelAnimationFrame(frame);
      }
    }
  }, [artifactMap, onPrefillConsumed, prefill]);

  useEffect(() => {
    if (!pending) return;
    const started = Date.now();
    liveElapsedRef.current = 0;
    const timer = window.setInterval(() => {
      const delta = Date.now() - started;
      liveElapsedRef.current = delta;
      setLiveElapsedMs(delta);
    }, 250);
    return () => {
      liveElapsedRef.current = Date.now() - started;
      window.clearInterval(timer);
    };
  }, [pending]);

  // Poll run status when a step enters confirmation waiting state
  const hasWaitingStep = useMemo(
    () => liveSteps.some((step) => step.awaitingApproval),
    [liveSteps],
  );
  const visiblePendingGrant =
    activeRunId && hasWaitingStep ? pendingGrant : null;

  useEffect(() => {
    if (!activeRunId || !hasWaitingStep) return;
    let cancelled = false;
    async function pollGrant() {
      try {
        const res = await client.fetch(
          `/api/steward/runs/${encodeURIComponent(activeRunId!)}`,
          { cache: "no-store" },
        );
        if (!res.ok || cancelled) return;
        const parsed = runStatusSchema.safeParse(await res.json());
        if (!cancelled && parsed.success) {
          setPendingGrant(parsed.data.grant);
        }
      } catch {
        // Ignore transient status poll errors
      }
    }
    void pollGrant();
    const timer = window.setInterval(() => void pollGrant(), 800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeRunId, hasWaitingStep, client]);

  useEffect(() => {
    const element = log.current;
    if (!element || subview !== "chat") return;
    if (showGuide && guide.current) {
      element.scrollTop = guide.current.offsetTop;
      return;
    }
    if (stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [
    messages,
    pending,
    streamText,
    liveActivities,
    liveArtifacts,
    showGuide,
    subview,
  ]);

  useEffect(() => () => live.current?.abort(), []);

  useEffect(() => {
    if (!focusedPaper?.id) return;
    const frame = requestAnimationFrame(() => {
      setSubview("chat");
      composer.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusedPaper?.id]);

  function revalidateViews(scopes: string[]) {
    if (scopes.length === 0) {
      router.refresh();
    }
    window.dispatchEvent(new CustomEvent("folio:data-mutated"));
    window.dispatchEvent(
      new CustomEvent("folio:state-mutated", {
        detail: { scopes, resources: scopes },
      }),
    );
    void revalidate((key) => matchesRefreshScope(key, scopes));
  }

  function executeUiActions(
    actions: UiAction[],
    mutatedResources: string[],
  ): { badges: ExecutedUiActionBadge[]; refreshed: boolean } {
    const badges: ExecutedUiActionBadge[] = [];
    let refreshed = false;

    for (const action of actions) {
      if (action.type === "set_theme") {
        const theme = action.payload.theme;
        if (theme === "light" || theme === "dark" || theme === "system") {
          window.dispatchEvent(
            new CustomEvent("folio:set-theme", { detail: { theme } }),
          );
          const label =
            theme === "light"
              ? t("light")
              : theme === "dark"
                ? t("dark")
                : t("system");
          badges.push({ type: "set_theme", label });
        }
      } else if (action.type === "switch_model") {
        const parsedProvider = aiModelProviderId.safeParse(
          action.payload.provider,
        );
        const model =
          typeof action.payload.model === "string"
            ? action.payload.model.trim()
            : "";
        if (parsedProvider.success && model) {
          const displayLabel = formatModelDisplayName(
            parsedProvider.data,
            model,
            typeof action.payload.label === "string"
              ? action.payload.label
              : undefined,
          );
          void modelsRes.mutate();
          void routingRes.mutate();
          void revalidate("/api/models/capabilities");
          void revalidate("/api/desktop");
          badges.push({
            type: "switch_model",
            label: t("switchedModel", { value: displayLabel }),
          });
        }
      } else if (action.type === "navigate") {
        const target = buildNavigateTarget(action.payload);
        if (target) {
          router.push(target);
          badges.push({
            type: "navigate",
            label: t("navigated", { value: formatRouteLabel(target) }),
          });
        }
      } else if (action.type === "refresh_views") {
        const payloadScopes = extractRefreshScopes(
          action.payload,
          mutatedResources,
        );
        revalidateViews(payloadScopes);
        refreshed = true;
        badges.push({ type: "refresh_views", label: t("refreshed") });
      } else if (action.type === "open_url") {
        const rawUrl =
          typeof action.payload.url === "string"
            ? action.payload.url.trim()
            : "";
        const checked = httpUrl.safeParse(rawUrl);
        if (checked.success) {
          window.open(checked.data, "_blank", "noopener,noreferrer");
          badges.push({ type: "open_url", label: t("external") });
        }
      }
    }

    return { badges, refreshed };
  }

  function refreshDirections() {
    revalidateViews(["papers"]);
    void updateHistory();
  }

  async function decideGrant(decision: "approve" | "deny", selectedIds?: string[]) {
    if (!activeRunId || !pendingGrant || grantBusy) return;
    setGrantBusy(true);
    try {
      const { grantId, callId, review } = pendingGrant;
      const response = await client.fetch(
        `/api/steward/runs/${encodeURIComponent(activeRunId)}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            grantId, decision,
            ...(review && decision === "approve" && {
              callId,
              conversationId: review.conversationId,
              planId: review.planId,
              selectedIds,
            }),
          }),
        },
      );
      if (!response.ok) {
        toast(response.status === 409 ? t("expiredGrant") : t("submitFailed"), true);
        return;
      }
      setPendingGrant((current) => current?.grantId === grantId ? null : current);
      if (!review) toast(decision === "approve" ? t("granted") : t("denied"));
    } catch {
      if (!client.signal.aborted) toast(t("submitFailed"), true);
    } finally {
      setGrantBusy(false);
    }
  }

  async function send(value: string) {
    const rawMessage = value.trim();
    if (!rawMessage || busy.current) return;
    const message = focusedArtifact
      ? t("aboutOutput", { value: focusedArtifact.title, other: rawMessage }).slice(0, 1000)
      : rawMessage;

    busy.current = true;
    stickToBottomRef.current = true;
    setAutoFollowPaused(false);
    setSubview("chat");
    setGuideOpen(undefined);
    setDraft("");
    setPending({ text: rawMessage, messages: history?.messages ?? [] });
    setLiveModel(undefined);
    setStreamText("");
    setLiveSteps([]);
    setLiveActivities([]);
    setLiveArtifacts([]);
    setPendingGrant(null);
    setActiveRunId(null);
    activeRunIdRef.current = null;
    setLiveElapsedMs(0);

    const controller = new AbortController();
    live.current = controller;
    const previous = retry.current;
    const endpointRoute = activeDeepEndpoint;
    const input: StewardRequest =
      previous?.message === message &&
      previous.channel === endpointRoute?.channel &&
      previous.model === (endpointRoute?.model || undefined) &&
      previous.effort === endpointRoute?.effort &&
      previous.paperContext?.id === paperForTurn?.id &&
      previous.focusedPaperId === (paperForTurn ? undefined : readerPaperId)
        ? previous
        : {
            version: 7,
            turnId: crypto.randomUUID(),
            message,
            ...(paperForTurn
              ? { paperContext: paperForTurn }
              : { focusedPaperId: readerPaperId }),
            ...(endpointRoute
              ? {
                  channel: endpointRoute.channel,
                  ...(endpointRoute.model ? { model: endpointRoute.model } : {}),
                  ...(endpointRoute.effort ? { effort: endpointRoute.effort } : {}),
                }
              : {}),
          };

    try {
      const turn = await readChatV7(client, input, controller.signal, {
        onRunStarted(runId) {
          activeRunIdRef.current = runId;
          setActiveRunId(runId);
        },
        onEvent(event) {
          if (client.signal.aborted || controller.signal.aborted) return;
          if (event.type === "meta") {
            setLiveModel(event.modelInfo);
          } else if (event.type === "delta") {
            setStreamText((current) =>
              event.reset ? event.text : current + event.text,
            );
          } else if (event.type === "plan_update") {
            setLiveSteps(event.steps);
          } else if (event.type === "tool_start") {
            const callId = event.callId ?? `${event.tool}-${Date.now()}`;
            setLiveActivities((prev) => [
              ...prev,
              {
                callId,
                labelZh: event.intentSummaryZh ?? event.labelZh,
                state: "running",
              },
            ]);
          } else if (event.type === "tool_done") {
            setLiveActivities((prev) => {
              const idx = prev.findIndex(
                (item) =>
                  (event.callId && item.callId === event.callId) ||
                  (item.state === "running" && item.labelZh === event.labelZh),
              );
              const nextItem: LiveToolActivity = {
                callId: event.callId ?? `${event.tool}-${Date.now()}`,
                labelZh: event.labelZh,
                state: event.ok ? "done" : "failed",
                summary: event.summary,
                elapsedMs: event.elapsedMs,
                filterSummaryZh: event.filterSummaryZh,
                displayItems: event.displayItems,
              };
              if (idx < 0) return [...prev, nextItem];
              return prev.map((item, i) => (i === idx ? nextItem : item));
            });
          } else if (event.type === "artifact") {
            setLiveArtifacts((prev) =>
              prev.some((a) => a.id === event.artifact.id)
                ? prev
                : [...prev, event.artifact],
            );
            void artifactsRes.mutate();
          } else if (event.type === "memory_suggestion") {
            setLiveSuggestions((prev) =>
              prev.some((s) => s.id === event.suggestion.id)
                ? prev
                : [...prev, event.suggestion],
            );
            void revalidate("/api/memory");
          }
        },
      });

      if (client.signal.aborted || controller.signal.aborted) return;
      retry.current = null;
      const mutatedScopes = turn.mutatedResources ?? [];
      const { badges: executedBadges, refreshed } = turn.uiActions?.length
        ? executeUiActions(turn.uiActions, mutatedScopes)
        : { badges: [], refreshed: false };

      const stepElapsed = (turn.steps ?? []).reduce(
        (sum, step) => sum + (step.elapsedMs ?? 0),
        0,
      );
      const toolElapsed = (turn.toolActivities ?? []).reduce(
        (sum, act) => sum + (act.elapsedMs ?? 0),
        0,
      );
      const finalElapsed = Math.max(
        liveElapsedRef.current,
        stepElapsed,
        toolElapsed,
      );

      setTurnMetaMap((prev) => ({
        ...prev,
        [turn.assistantMessage.id]: {
          modelInfo: turn.modelInfo,
          steps: turn.steps,
          toolActivities: toLiveToolActivities(turn.toolActivities),
          directionReviews: turn.directionReviews,
          artifactIds: turn.artifactIds,
          toolTrace: turn.toolTrace,
          uiActions: executedBadges.length > 0 ? executedBadges : undefined,
          viewLink: turn.viewLink,
          elapsedMs: finalElapsed > 0 ? finalElapsed : undefined,
        },
      }));

      if (turn.mutated && !refreshed) {
        revalidateViews(mutatedScopes);
      }
      if (turn.artifactIds?.length) {
        void artifactsRes.mutate();
      }
      await updateHistory();
    } catch {
      if (client.signal.aborted) return;
      if (controller.signal.aborted) {
        if (controller.signal.reason !== "stop") return;
        retry.current = null;
        toast(t("stopped"));
        await updateHistory().catch(() => {});
        if (!client.signal.aborted) revalidateViews([]);
      } else {
        retry.current = input;
        toast(t("sendFailed"), true);
        setDraft((current) => current || rawMessage);
        void updateHistory();
      }
    } finally {
      live.current = null;
      busy.current = false;
      activeRunIdRef.current = null;
      setActiveRunId(null);
      setPendingGrant(null);
      setPending(undefined);
      setStreamText("");
      setLiveSteps([]);
      setLiveActivities([]);
      setLiveArtifacts([]);
      setStopping(false);
    }
  }

  function stop() {
    setStopping(true);
    const runId = activeRunIdRef.current;
    if (runId) {
      void client.fetch(`/api/steward/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST",
      }).catch(() => {});
    }
    live.current?.abort("stop");
  }

  async function clearHistory() {
    if (busy.current || !history) return;
    busy.current = true;
    setClearing(true);
    try {
      await client.request(endpoint, clearedChat, "DELETE");
      await updateHistory(
        { ...history, messages: [], turns: [], recoveredDirections: [] },
        { revalidate: false },
      );
      setTurnMetaMap({});
      setLiveSuggestions([]);
      setDraft("");
      setGuideOpen(undefined);
      retry.current = null;
      setConfirmClear(false);
      requestAnimationFrame(() => composer.current?.focus());
    } catch {
      if (!client.signal.aborted) toast(t("clearFailed"), true);
    } finally {
      busy.current = false;
      setClearing(false);
    }
  }

  const runningToolLabel = liveActivities.find(
    (item) => item.state === "running",
  )?.labelZh;

  const turnScrollbarItems = useMemo<TurnScrollbarItem[]>(() => {
    if (!messages?.length) return [];
    const items: TurnScrollbarItem[] = [];
    let turnNum = 0;
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i]!;
      if (msg.role !== "user") continue;
      turnNum += 1;
      let answerLead = "";
      for (let j = i + 1; j < messages.length; j += 1) {
        const next = messages[j]!;
        if (next.role === "user") break;
        if (next.role === "assistant" && next.content.trim()) {
          answerLead = extractAnswerLead(next.content);
          break;
        }
      }
      items.push({
        id: msg.id,
        index: turnNum,
        prompt: msg.content.trim(),
        answerLead: answerLead || undefined,
        groupLabel: msg.createdAt ? msg.createdAt.slice(0, 10) : undefined,
        targetSelector: `[data-turn-id="${msg.id}"]`,
      });
    }
    return items;
  }, [messages]);

  const completedLiveSteps = useMemo<CompletedStepEntry[]>(() => {
    const entries: CompletedStepEntry[] = [];
    const seen = new Set<string>();
    for (const act of liveActivities) {
      if (act.state === "running") continue;
      const key = `act:${act.callId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        id: key,
        label: act.summary
          ? `${act.labelZh} · ${act.summary.split(/\r?\n/)[0]?.slice(0, 56) ?? ""}`
          : act.labelZh,
        elapsedMs: act.elapsedMs,
        ok: act.state === "done",
      });
    }
    if (entries.length === 0) {
      for (const step of liveSteps) {
        if (step.status !== "done" && step.status !== "failed") continue;
        entries.push({
          id: `step:${step.id}`,
          label: step.title,
          elapsedMs: step.elapsedMs,
          ok: step.status === "done",
        });
      }
    }
    return entries;
  }, [liveActivities, liveSteps]);

  const liveCurveState: AgentCurveState = visiblePendingGrant
    ? "waiting"
    : runningToolLabel || liveSteps.some((step) => step.status === "in_progress")
      ? "working"
      : "thinking";

  const activeModeTab: "chat" | "work" | "watches" =
    subview === "work" ? "work" : subview === "watches" ? "watches" : "chat";

  function disengageAutoFollow() {
    if (!stickToBottomRef.current) return;
    stickToBottomRef.current = false;
    setAutoFollowPaused(true);
  }

  function jumpToLatestReply() {
    stickToBottomRef.current = true;
    setAutoFollowPaused(false);
    log.current?.scrollTo({
      top: log.current.scrollHeight,
      behavior: "smooth",
    });
  }

  const livePaperIds = useMemo(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const a of liveArtifacts) {
      for (const pid of a.paperIds) {
        if (!seen.has(pid)) {
          seen.add(pid);
          ids.push(pid);
        }
      }
    }
    for (const act of liveActivities) {
      for (const item of act.displayItems ?? []) {
        if (item.paperId && !seen.has(item.paperId)) {
          seen.add(item.paperId);
          ids.push(item.paperId);
        }
      }
    }
    return ids;
  }, [liveActivities, liveArtifacts]);

  return (
    <div
      className={`steward ${styles.stewardRoot}`}
      aria-label={t("assistant")}
      data-steward-panel="true"
    >
      <header className={styles.header}>
        <Sparkles className="accent" aria-hidden="true" />
        <strong className={styles.headerTitle}>{t("assistant")}</strong>

        <button
          type="button"
          className={`ml-auto ${styles.headerAction}`}
          aria-expanded={subview === "artifacts"}
          aria-label={t("artifacts")}
          title={t("history")}
          data-steward-artifacts-btn="true"
          onClick={() =>
            setSubview((prev) => (prev === "artifacts" ? "chat" : "artifacts"))
          }
        >
          <FileStack aria-hidden="true" />
          <span>{t("results")}</span>
          {artifacts.length > 0 && (
            <span className={v7Styles.subviewBadge}>{artifacts.length}</span>
          )}
        </button>

        <button
          type="button"
          className={styles.headerAction}
          aria-expanded={subview === "memory"}
          aria-label={t("researchMemory")}
          title={t("memoryDetails")}
          data-steward-memory-btn="true"
          onClick={() =>
            setSubview((prev) => (prev === "memory" ? "chat" : "memory"))
          }
        >
          <Brain aria-hidden="true" />
          <span>{t("memory")}</span>
        </button>

        <button
          type="button"
          className={styles.headerAction}
          aria-expanded={Boolean(
            subview === "chat" && showGuide && history && !pending,
          )}
          aria-label={t("help")}
          title={t("help")}
          disabled={!history || Boolean(pending)}
          onClick={() => {
            setSubview("chat");
            setGuideOpen(!showGuide);
          }}
        >
          <CircleHelp aria-hidden="true" />
          <span>{t("help")}</span>
        </button>

        <button
          type="button"
          className={styles.headerAction}
          aria-label={t("clear")}
          title={t("clearHint")}
          disabled={!messages?.length || Boolean(pending) || clearing}
          onClick={() => setConfirmClear(true)}
        >
          <MessageSquarePlus aria-hidden="true" />
          <span>{t("newChat")}</span>
        </button>

        <span className={styles.headerDivider} aria-hidden="true" />

        <button
          type="button"
          className="icon"
          aria-label={t("closeAssistant")}
          onClick={close}
        >
          <X />
        </button>
      </header>

      <div className={workStyles.stewardModeBar}>
        <SegmentedCapsule
          role="tablist"
          fullWidth
          ariaLabel={t("mode")}
          value={activeModeTab}
          onChange={(next) => setSubview(next)}
          items={[
            {
              id: "chat",
              label: <span>{t("chat")}</span>,
              dataAttrs: { "data-steward-tab": "chat" },
            },
            {
              id: "work",
              label: <span>{t("tasks")}</span>,
              badge:
                openGateCount > 0 ? (
                  <span
                    className={workStyles.gateDotBadge}
                    data-steward-gate-badge={openGateCount}
                    aria-label={t("decisions", { count: openGateCount })}
                  >
                    {openGateCount}
                  </span>
                ) : undefined,
              dataAttrs: { "data-steward-tab": "work" },
            },
            {
              id: "watches",
              label: <span>{t("watches")}</span>,
              dataAttrs: { "data-steward-tab": "watches" },
            },
          ]}
        />
      </div>

      {subview === "work" ? (
        <WorkItemsView onNavigate={go} />
      ) : subview === "watches" ? (
        <WatchesView onNavigate={go} />
      ) : subview === "artifacts" ? (
        <ArtifactHistory
          client={client}
          artifacts={artifacts}
          loading={!artifactsRes.data && !artifactsRes.error}
          onBack={() => setSubview("chat")}
          onOpen={(item) => setOpenArtifact(item)}
          onRefresh={() => artifactsRes.mutate()}
        />
      ) : subview === "memory" ? (
        <MemoryManager
          variant="drawer"
          onBack={() => setSubview("chat")}
        />
      ) : (
        <>
          {showUnconfiguredBanner && (
            <div
              className={styles.unconfiguredBanner}
              data-ai-unconfigured-banner="true"
              role="status"
            >
              <span className={styles.unconfiguredText}>
                {t("noAi")}
              </span>
              <button
                type="button"
                className={styles.unconfiguredAction}
                onClick={() => go("/settings#models")}
              >
                {t("setup")}
              </button>
              <button
                type="button"
                className={styles.paperClear}
                aria-label={t("dismiss")}
                onClick={() => setSetupHintDismissed(true)}
              >
                <X aria-hidden="true" />
              </button>
            </div>
          )}

          {paperForTurn && (
            <section
              className={styles.paperBanner}
              aria-label={t("discussing")}
              data-focused-paper-id={paperForTurn.id}
            >
              <div className={styles.paperBannerTop}>
                <span className={styles.paperEyebrow}>
                  <FileText aria-hidden="true" />
                  {t("discussing")}
                </span>
                {(paperForTurn.venue || paperForTurn.year != null) && (
                  <span className={styles.paperMeta}>
                    {[
                      paperForTurn.venue?.trim(),
                      paperForTurn.year != null
                        ? String(paperForTurn.year).trim()
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                )}
                {onClearFocusedPaper && (
                  <button
                    type="button"
                    className={styles.paperClear}
                    aria-label={t("clearPaper")}
                    title={t("clearPaper")}
                    onClick={onClearFocusedPaper}
                  >
                    <X aria-hidden="true" />
                  </button>
                )}
              </div>
              <p className={styles.paperTitle} title={paperForTurn.title}>
                {paperForTurn.title}
              </p>
              <div
                className={styles.paperStarters}
                role="group"
                aria-label={t("quickQuestions")}
              >
                {paperStarters.map((promptText) => (
                  <button
                    key={promptText}
                    type="button"
                    className={styles.paperStarterBtn}
                    disabled={Boolean(pending) || clearing}
                    onClick={() => void send(promptText)}
                  >
                    {promptText}
                  </button>
                ))}
              </div>
            </section>
          )}

          {focusedArtifact && (
            <div
              className={v7Styles.artifactBanner}
              data-focused-artifact={focusedArtifact.id}
            >
              <span className={v7Styles.artifactBannerMain}>
                <FileStack size={13} className="accent shrink-0" />
                <span className={v7Styles.artifactBannerTitle}>
                  {t("about")}{focusedArtifact.title}
                </span>
              </span>
              <button
                type="button"
                className={styles.paperClear}
                aria-label={t("clearOutput")}
                onClick={() => setFocusedArtifact(null)}
              >
                <X aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Sticky Live Step Checklist (only for multi-step runs, never clutters simple Q&A) */}
          {pending && isMultiStepPlan(liveSteps) && (
            <StepChecklist
              steps={liveSteps}
              elapsedMs={liveElapsedMs}
              live={true}
            />
          )}

          <div className={styles.streamWrap} data-reviewing={Boolean(visiblePendingGrant?.review)}>
            <div
              ref={log}
              className={`${styles.stream} ${hideNativeScrollbarClass}`}
              role="log"
              aria-label={t("conversation")}
              onWheel={(event) => {
                if (event.deltaY < 0) disengageAutoFollow();
              }}
              onTouchStart={(event) => {
                lastTouchYRef.current = event.touches[0]?.clientY ?? null;
              }}
              onTouchMove={(event) => {
                const y = event.touches[0]?.clientY;
                if (
                  y !== undefined &&
                  lastTouchYRef.current !== null &&
                  y > lastTouchYRef.current + 6
                ) {
                  disengageAutoFollow();
                }
                lastTouchYRef.current = y ?? null;
              }}
              onScroll={(event) => {
                const el = event.currentTarget;
                if (isNearScrollBottom(el, 24)) {
                  stickToBottomRef.current = true;
                  setAutoFollowPaused(false);
                } else if (
                  el.scrollHeight - el.scrollTop - el.clientHeight >
                  140
                ) {
                  setAutoFollowPaused(true);
                }
              }}
            >
            {error && !history && (
              <div className={styles.loading} role="alert">
                {t("chatFailed")}
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void updateHistory()}
                >
                  {t("retry")}
                </button>
              </div>
            )}
            {!error && !history && (
              <div className={styles.loading} role="status">
                <AgentCurveLoader state="thinking" size={18} tone="accent" />
                {t("loadingChat")}
              </div>
            )}

            {messages?.map((message) => {
              if (message.role === "user") {
                return (
                  <Fragment key={message.id}>
                    <p className={styles.user} data-turn-id={message.id}>
                      {message.content}
                    </p>
                    {history?.recoveredDirections?.map(({ messageId, review }) =>
                      messageId === message.id && (
                        <DirectionReceipt key={review.planId} client={client} review={review} refresh={refreshDirections} />
                      ),
                    )}
                  </Fragment>
                );
              }
              if (message.role !== "assistant") return null;

              const turnMeta =
                turnMetaMap[message.id] ?? persistedTurnMeta[message.id];
              const modelInfo = message.modelInfo ?? turnMeta?.modelInfo;
              const activities = turnMeta?.toolActivities ?? [];
              const stepList = turnMeta?.steps ?? [];
              const turnArtifacts = (turnMeta?.artifactIds ?? [])
                .map((aid) => artifactMap.get(aid))
                .filter((a): a is ResearchArtifact => Boolean(a));
              const turnPaperIds: string[] = [];
              const seenPaperIds = new Set<string>();
              for (const a of turnArtifacts) {
                for (const pid of a.paperIds) {
                  if (!seenPaperIds.has(pid)) {
                    seenPaperIds.add(pid);
                    turnPaperIds.push(pid);
                  }
                }
              }
              for (const act of activities) {
                for (const item of act.displayItems ?? []) {
                  if (item.paperId && !seenPaperIds.has(item.paperId)) {
                    seenPaperIds.add(item.paperId);
                    turnPaperIds.push(item.paperId);
                  }
                }
              }
              const lastToolName = turnMeta?.toolTrace?.at(-1)?.tool;
              const view =
                turnMeta?.viewLink ??
                (lastToolName ? viewLinks[lastToolName] : undefined);

              return (
                <div key={message.id} className={styles.assistant}>
                  {isMultiStepPlan(stepList) && (
                    <StepChecklist
                      steps={stepList}
                      elapsedMs={turnMeta?.elapsedMs}
                      archived={true}
                    />
                  )}

                  {activities.length > 0 && (
                    <ToolActivityGroup
                      activities={activities}
                      onNavigate={go}
                    />
                  )}

                  {turnMeta?.uiActions && turnMeta.uiActions.length > 0 && (
                    <div
                      className={styles.traceStrip}
                      role="group"
                      aria-label={t("viewActions")}
                    >
                      {turnMeta.uiActions.map((act, aIdx) => (
                        <span
                          key={`${act.type}-${aIdx}`}
                          className={styles.uiActionChip}
                          data-ui-action-chip={act.type}
                          title={act.label}
                        >
                          <Zap size={11} aria-hidden="true" />
                          <span className={styles.traceChipText}>
                            {act.label}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}

                  <MarkdownTableView
                    content={message.content}
                    compact={true}
                    paperIds={turnPaperIds.length > 0 ? turnPaperIds : undefined}
                    onOpenPaper={(paperId) => go(`/reader/${paperId}`)}
                  />

                  {(persistedTurnMeta[message.id]?.directionReviews ??
                    turnMeta?.directionReviews)?.map((review) => (
                      <DirectionReceipt key={review.planId} client={client} review={review} refresh={refreshDirections} />
                    ))}

                  {turnArtifacts.map((artifact) => (
                    <ArtifactCard
                      client={client}
                      key={artifact.id}
                      artifact={artifact}
                      onOpen={(item) => setOpenArtifact(item)}
                    />
                  ))}

                  {(view || modelInfo) && (
                    <div className={styles.assistantFooter}>
                      {view && (
                        <div role="status">
                          <button
                            type="button"
                            className={styles.view}
                            onClick={() => go(view.path)}
                          >
                            {view.label}
                            <ArrowUpRight aria-hidden="true" />
                          </button>
                        </div>
                      )}
                      {modelInfo && <TurnBadge info={modelInfo} />}
                    </div>
                  )}
                </div>
              );
            })}

            {liveSuggestions.length > 0 && (
              <MemorySuggestionBar
                suggestions={liveSuggestions}
                onResolved={(id) => {
                  setLiveSuggestions((prev) =>
                    prev.filter((item) => item.id !== id),
                  );
                  void revalidate("/api/memory");
                }}
              />
            )}

            {history && showGuide && !pending && (
              <section
                ref={guide}
                className={styles.guide}
                aria-label={t("capabilities")}
              >
                <h2>{t("whatCanIDo")}</h2>
                <div className={styles.capabilities}>
                  {capabilities.map(
                    ({ icon: Icon, title, description, prompt }) => (
                      <button
                        type="button"
                        key={title}
                        disabled={clearing}
                        onClick={() => void send(prompt)}
                      >
                        <Icon size={16} aria-hidden="true" />
                        <strong>{title}</strong>
                        <span>{description}</span>
                      </button>
                    ),
                  )}
                </div>
                <h3>{t("tryHere")}</h3>
                <div
                  className={styles.starters}
                  role="group"
                  aria-label={t("shortcuts")}
                  data-route-starters={pathname}
                >
                  {starters.map((value) => (
                    <button
                      type="button"
                      key={value}
                      disabled={clearing}
                      onClick={() => void send(value)}
                    >
                      {value}
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {pending && (
              <>
                <p className={styles.user}>{pending.text}</p>
                {liveModel && (
                  <span className={styles.modelTurnTag} role="status" data-active-recipient>
                    {liveModel.executionMode === "online"
                      ? t("handling", { value: recipientLabel(liveModel, t) })
                      : t("handlingLocal")}
                  </span>
                )}
                {liveActivities.some((a) => a.state !== "running" && (a.displayItems?.length || a.filterSummaryZh)) && (
                  <ToolActivityGroup
                    activities={liveActivities.filter((a) => a.state !== "running")}
                    onNavigate={go}
                    suppressRunningSpinner={true}
                  />
                )}
                {streamText && (
                  <div
                    className={styles.assistant}
                    data-steward-streaming="true"
                  >
                    <MarkdownTableView
                      content={streamText}
                      compact={true}
                      streaming={true}
                      paperIds={
                        livePaperIds.length > 0 ? livePaperIds : undefined
                      }
                      onOpenPaper={(paperId) => go(`/reader/${paperId}`)}
                    />
                  </div>
                )}
                {liveArtifacts.map((artifact) => (
                  <ArtifactCard
                    client={client}
                    key={artifact.id}
                    artifact={artifact}
                    onOpen={(item) => setOpenArtifact(item)}
                  />
                ))}
                {(runningToolLabel || !streamText || Boolean(visiblePendingGrant)) && (
                  <AgentStepStatus
                    state={liveCurveState}
                    completedSteps={completedLiveSteps}
                    loaderSize={20}
                    tone="accent"
                    statusText={
                      stopping
                        ? t("stopping")
                        : visiblePendingGrant
                          ? t("waiting")
                          : runningToolLabel
                            ? t("working", { value: runningToolLabel })
                            : t("processing")
                    }
                  />
                )}
              </>
            )}
            </div>

            <TurnScrollbar
              scrollRef={log}
              turns={turnScrollbarItems}
              recomputeKey={`${messages?.length ?? 0}:${pending ? 1 : 0}:${streamText.length}`}
              ariaLabel={t("turnNavAria")}
              turnBadgeLabel={(idx) => t("turnBadge", { value: idx })}
              jumpToTurnLabel={(idx, promptText) =>
                t("jumpToTurn", { value: idx, other: promptText.slice(0, 48) })
              }
              onJumpToTurn={() => disengageAutoFollow()}
            />

            {autoFollowPaused && (Boolean(pending) || (messages?.length ?? 0) > 0) && (
              <button
                type="button"
                className={styles.scrollToBottomBtn}
                data-steward-scroll-bottom="true"
                onClick={jumpToLatestReply}
              >
                <ArrowDown size={13} aria-hidden="true" />
                <span>{pending ? t("generating") : t("latest")}</span>
              </button>
            )}
          </div>

          {visiblePendingGrant?.review ? (
            <DirectionPicker
              key={visiblePendingGrant.grantId}
              review={visiblePendingGrant.review}
              expiresAt={visiblePendingGrant.expiresAt}
              busy={grantBusy}
              decide={decideGrant}
            />
          ) : visiblePendingGrant && (
            <div
              className={v7Styles.grantCard}
              role="alertdialog"
              aria-label={t("confirm")}
              data-steward-grant-card="true"
            >
              <div className={v7Styles.grantHead}>
                <ShieldAlert aria-hidden="true" />
                <span>{t("confirmHint")}</span>
              </div>
              <p className={v7Styles.grantPreview}>
                {visiblePendingGrant.previewZh}
              </p>
              <div className={v7Styles.grantActions}>
                <button
                  type="button"
                  className="secondary"
                  disabled={grantBusy}
                  data-grant-deny="true"
                  onClick={() => void decideGrant("deny")}
                >
                  {t("deny")}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={grantBusy}
                  data-grant-approve="true"
                  onClick={() => void decideGrant("approve")}
                >
                  {t("allow")}
                </button>
              </div>
            </div>
          )}

          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            <textarea
              ref={composer}
              rows={2}
              maxLength={1000}
              aria-label={t("compose")}
              placeholder={
                focusedArtifact
                  ? t("followUp", { value: focusedArtifact.title })
                  : focusedPaper
                    ? t("askPaper")
                    : t("ask")
              }
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <div className={styles.composerBar}>
              <ModelPillSwitcher
                role="chat"
                align="left"
                placement="up"
                onNavigateSettings={() => go("/settings?tab=models")}
                dataBtnAttr="steward"
                dataMenuAttr="steward"
              />
              <ExploreButton query={draft} compact />
              {pending ? (
                <button
                  type="button"
                  className={`secondary ${craftTactile.tactilePress}`}
                  disabled={stopping}
                  data-steward-stop-btn="true"
                  onClick={stop}
                >
                  <Square size={12} aria-hidden="true" /> {t("stop")}
                </button>
              ) : (
                <button
                  type="submit"
                  aria-label={t("send")}
                  disabled={!draft.trim() || clearing}
                  className={`send ${craftTactile.tactilePress}`}
                >
                  <ArrowUp />
                </button>
              )}
            </div>
          </form>
        </>
      )}

      {confirmClear && (
        <Dialog
          title={t("clear")}
          close={() => {
            setConfirmClear(false);
          }}
        >
          <p className="muted">
            {t("clearConfirm")}
          </p>
          <footer>
            <button
              type="button"
              className="secondary"
              disabled={clearing}
              onClick={() => setConfirmClear(false)}
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              className="danger"
              disabled={clearing}
              onClick={() => void clearHistory()}
            >
              {t("clear")}
            </button>
          </footer>
        </Dialog>
      )}

      {openArtifact &&
        typeof document !== "undefined" &&
        createPortal(
          <ArtifactPanel
            client={client}
            artifact={openArtifact}
            dockWidth={dockWidth}
            onClose={() => setOpenArtifact(null)}
            onUpdated={(updated) => {
              setOpenArtifact(updated);
              void artifactsRes.mutate();
            }}
            onAskArtifact={(item) => {
              setFocusedArtifact(item);
              setSubview("chat");
              requestAnimationFrame(() => composer.current?.focus());
            }}
            onNavigate={go}
          />,
          document.body,
        )}
    </div>
  );
}

export const StewardPanel = Steward;
