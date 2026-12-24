"use client";
import { useDesktop } from "../settings/desktop";

import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Cpu,
  FileText,
  LoaderCircle,
  Library,
  MessageSquarePlus,
  Radar,
  Settings2,
  Sparkles,
  Square,
  Users,
  X,
  Zap,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSWRConfig } from "swr";
import { z } from "zod";
import {
  aiModelProviderId,
  type AiModelProviderId,
  type StewardMessage,
  type UiAction,
} from "@/shared";
import { request, useResource } from "../api";
import { Dialog, useToast } from "../ui/feedback";
import {
  chatAction,
  chatEvent,
  chatHistory,
  chatInput,
  chatTurn,
  clearedChat,
  deepSeekFlash,
  modelId,
  modelIdMaxLength,
  modelDisplayName,
  modelsDiscoveryResponse,
  providerDisplayNames,
  stewardModelsResponse,
  type ChatEvent,
  type ChatTurn,
  type ModelInfo,
  type PaperContext,
  type ToolTraceItem,
} from "./chat-contract";
import styles from "./panel.module.css";

const endpoint = "/api/steward/chat";

async function readChat(
  input: StewardRequest,
  signal: AbortSignal,
  onEvent: (event: ChatEvent) => void,
): Promise<ChatTurn> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok) throw new Error("消息没能发送，请重试");
  if (!response.headers.get("content-type")?.includes("application/x-ndjson"))
    return chatTurn.parse(await response.json());
  const reader = response.body?.getReader();
  if (!reader) throw new Error("连接已中断，请重试");
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("连接已中断，请重试");
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const event = chatEvent.parse(JSON.parse(buffer.slice(0, newline)));
        buffer = buffer.slice(newline + 1);
        if (event.type === "done") return event.turn;
        if (event.type === "error") {
          if (event.turn) return event.turn;
          throw new Error(event.reason);
        }
        onEvent(event);
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const ROUTE_LABELS: Record<string, string> = {
  "/triage": "待审阅",
  "/library": "我的文献",
  "/pulse": "学术热点",
  "/scholars": "学术洞察",
  "/venues": "会议与期刊",
  "/directions": "研究兴趣",
  "/backfill": "历史补档",
  "/settings": "偏好与设置",
};

function formatRouteLabel(path: string): string {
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
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  if (!qs) return rawPath;
  return rawPath.includes("?") ? `${rawPath}&${qs}` : `${rawPath}?${qs}`;
}

export function getRouteStarters(pathname: string): string[] {
  if (pathname.startsWith("/reader/")) return readerStarters;
  if (pathname.startsWith("/pulse")) {
    return [
      "总结今日最值得关注的 3 条动态",
      "总结今日热点与锐评",
    ];
  }
  if (pathname.startsWith("/library")) {
    return [
      "梳理收藏核心文献的联系与空白",
      "按方法分类整理我的收藏文献",
    ];
  }
  if (pathname.startsWith("/venues")) {
    return [
      "查看最新刊会覆盖状态",
      "只保留顶会来源",
      "查看最近一次巡检报告",
    ];
  }
  if (pathname.startsWith("/scholars")) {
    return [
      "列出我当前关注的核心学者",
      "总结学者高产方向与合作脉络",
    ];
  }
  if (pathname.startsWith("/settings")) {
    return [
      "查看当前科研画像与研究主线",
      "查看最新刊会覆盖状态",
      "总结今日热点与锐评",
    ];
  }
  if (!/^\/(triage|backfill)(\/|$)/.test(pathname)) {
    return ["总结今日热点与锐评", "看看今天最值得读的新论文"];
  }
  return [
    "挑 3 篇最值得精读的待看论文",
    "按方法聚类当前待审阅论文",
    "查看当前研究方向与巡检配置",
    "看看今天最值得读的新论文",
  ];
}

const readerStarters = [
  "拆解这篇论文的核心方法与启发",
  "这篇论文的实验设计与局限是什么？",
];
const paperStarters = [
  "这篇的核心方法和最大局限是什么？",
  "它能怎么用到我的研究里？",
  "挑一挑这篇的实验漏洞",
];

const capabilities = [
  { icon: FileText, title: "挑文献与归纳方向", description: "筛选待审阅与补档文献，归纳方法演进。", prompt: "看看今天最值得读的新论文" },
  { icon: Users, title: "关注学者与科研雷达", description: "查找关注学者，调整研究方向与刊会。", prompt: "列出我关注的学者" },
  { icon: Library, title: "精读库检索与研究建议", description: "检索收藏文献与笔记，梳理研究切入点。", prompt: "对比我收藏的论文" },
  { icon: Radar, title: "后台巡检与补档调度", description: "查看巡检报告，发起增量巡检或补档。", prompt: "查看最近一次巡检报告" },
];
type StewardRequest = z.input<typeof chatInput> & { focusedPaperId?: string };

const viewLinks: Record<string, { label: string; path: string }> = {
  list_venues: { label: "查看关注来源", path: "/venues" },
  list_directions: { label: "查看研究兴趣", path: "/directions" },
  get_research_profile: { label: "编辑科研画像", path: "/settings?tab=profile" },
  set_tracking_scope: { label: "查看关注来源", path: "/venues" },
  search_library_papers: { label: "打开我的文献", path: "/library" },
  list_scholars: { label: "打开学术洞察", path: "/scholars" },
  follow_scholar: { label: "打开学术洞察", path: "/scholars" },
  unfollow_scholar: { label: "打开学术洞察", path: "/scholars" },
  get_academic_pulse: { label: "查看学术热点", path: "/pulse" },
  start_backfill: { label: "查看历史补档", path: "/backfill" },
  check_venue_coverage: { label: "查看刊会覆盖率", path: "/venues" },
  compare_library_matrix: { label: "打开我的文献", path: "/library" },
};

const REFRESH_SCOPE_PREFIXES: Record<string, readonly string[]> = {
  venues: ["/api/venues"],
  directions: ["/api/directions"],
  profile: ["/api/profile"],
  radar: ["/api/radar"],
  papers: ["/api/papers", "/api/matrix"],
  library: ["/api/papers", "/api/matrix"],
  matrix: ["/api/papers", "/api/matrix"],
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
};

const ALL_REFRESHABLE_API_PATTERN =
  /^\/api\/(venues|directions|profile|radar|papers|matrix|scholars|insights|pulse|news|backfill|jobs|patrol|publishers|models|backup)(?:[/?]|$)/;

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

export function matchesRefreshScope(swrKey: string, scopes: string[]): boolean {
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
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= threshold;
}

const httpUrl = z.httpUrl();

export function formatModelDisplayName(
  provider: AiModelProviderId,
  model: string,
  fallbackLabel?: string,
): string {
  const providerLabel = providerDisplayNames[provider];
  return modelDisplayName(
    model,
    fallbackLabel?.trim() || `${providerLabel} · ${model}`,
  );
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
  const router = useRouter();
  const toast = useToast();
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const [menuOpen, setMenuOpen] = useState(false);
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
  const desktop=useDesktop().data;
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
      if (e.key === "Escape") setMenuOpen(false);
    }
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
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

  async function selectModel(provider: AiModelProviderId, model: string) {
    if (switching || discovering) return;
    const checked = modelId.safeParse(model);
    if (!checked.success) {
      setCatalogFeedback("请输入有效的模型 ID（最多 120 个字符）");
      return;
    }
    model = checked.data;
    const label = formatModelDisplayName(provider, model);
    const nextSel = { provider, model, label };
    setSwitching(true);
    try {
      const payload =
        role === "reader"
          ? { activeReaderProvider: provider, activeReaderModel: model }
          : { activeChatProvider: provider, activeChatModel: model };
      const updated = await request(
        "/api/models",
        stewardModelsResponse,
        "PUT",
        payload,
      );
      await modelsRes.mutate(updated, false);
      onModelSelected?.(nextSel);
      setCustomModel("");
      setCatalogFeedback("");
      setMenuOpen(false);
      toast(
        role === "reader"
          ? `已切换精读模型为 ${label}`
          : `已切换助手模型为 ${label}`,
      );
    } catch {
      toast(role === "chat" ? "助手模型保存失败，请重试" : "精读模型保存失败，请重试", true);
    } finally {
      setSwitching(false);
    }
  }

  async function discoverModels() {
    if (switching || discovering) return;
    setDiscovering(true);
    try {
      const result = await request("/api/models/discover", modelsDiscoveryResponse, "POST", {
        provider: selectedProvider,
      });
      await modelsRes.mutate(result.models, false);
      setCatalogFeedback(result.message);
    } catch (error) {
      setCatalogFeedback(error instanceof Error ? error.message : "拉取模型失败，请重试");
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
  if (dataMenuAttr === "synthesis") menuAttrs["data-synthesis-model-menu"] = "true";

  if (desktop?.desktop && desktop.selection.mode !== "api") {
    const {mode,model}=desktop.selection;
    return <button type="button" className={styles.modelPillBtn} onClick={openSettings} title="在设置中更改桌面模型" {...btnAttrs}>
      <Cpu size={12} aria-hidden="true" />
      <span className={styles.modelPillLabel}>{model || (mode === "ollama" ? "llama3.2" : mode)}</span>
      <Settings2 size={12} aria-hidden="true" />
    </button>;
  }
  const resolvedTitlePrefix =
    titlePrefix ?? (role === "reader" ? "当前精读模型" : "当前助手模型");
  const resolvedMenuTitle =
    menuTitle ?? (role === "reader" ? "切换精读模型" : "切换推理模型");
  const resolvedMenuAria =
    menuAriaLabel ?? (role === "reader" ? "切换精读 AI 模型" : "切换助手 AI 模型");

  return (
    <div ref={menuRef} className={styles.modelSwitcherWrap}>
      <button
        type="button"
        className={styles.modelPillBtn}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        disabled={switching}
        title={`${resolvedTitlePrefix}：${activeModel.label}`}
        onClick={() => {
          const next = !menuOpen;
          setMenuOpen(next);
          if (next) void modelsRes.mutate();
        }}
        {...btnAttrs}
      >
        <Cpu size={12} aria-hidden="true" />
        <span className={styles.modelPillLabel}>{activeModel.label}</span>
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
              管理 Key
            </button>
          </div>

          {providers.length === 0 ? (
            <p className={styles.modelMenuEmpty}>{modelsRes.error ? "模型列表暂时不可用" : "正在加载模型列表…"}</p>
          ) : (
            <div className={styles.modelMenuGroups}>
              {providers.map((provider) => (
                <div key={provider.id} className={styles.modelGroup}>
                  <div className={styles.modelGroupHead}>
                    <span className={styles.modelGroupName}>
                      {provider.label}
                    </span>
                    {provider.configured ? (
                      <span className={styles.modelStatusReady}>已就绪</span>
                    ) : (
                      <button
                        type="button"
                        className={styles.modelSetupLink}
                        data-setup-provider={provider.id}
                        onClick={openSettings}
                      >
                        去设置填 Key →
                      </button>
                    )}
                  </div>

                  <div className={styles.modelOptions}>
                    {provider.availableModels.map((modelName) => {
                      const isCurrent =
                        activeModel.provider === provider.id &&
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
              ))}
            </div>
          )}
          {providers.length > 0 && (
            <div className={styles.catalogControls}>
              <div className={styles.catalogRow}>
                <select
                  aria-label="模型供应商"
                  value={selectedProvider}
                  disabled={switching || discovering}
                  onChange={(event) => {
                    setCatalogProvider(aiModelProviderId.parse(event.target.value));
                    setCatalogFeedback("");
                  }}
                >
                  {providers.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
                <button type="button" disabled={switching || discovering} onClick={() => void discoverModels()}>
                  {discovering ? "正在拉取…" : "拉取 API 最新模型"}
                </button>
              </div>
              <div className={styles.catalogRow}>
                <input
                  aria-label="自定义模型 ID"
                  placeholder="自定义模型 ID"
                  maxLength={modelIdMaxLength}
                  value={customModel}
                  onChange={(event) => setCustomModel(event.target.value)}
                />
                <button type="button" disabled={!customModel.trim() || switching || discovering}
                  onClick={() => void selectModel(selectedProvider, customModel)}>
                  添加并切换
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

const INLINE_MD_TOKEN =
  /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))|(\*\*([^*]+)\*\*)|(`([^`]+)`)|(https?:\/\/[^\s)<>]+)/g;

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  const regex = new RegExp(INLINE_MD_TOKEN.source, "g");
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    if (match[1] && match[2] && match[3]) {
      const checked = httpUrl.safeParse(match[3]);
      if (checked.success) {
        nodes.push(
          <a
            key={`${keyPrefix}-a-${match.index}`}
            className={styles.paperLink}
            href={checked.data}
            target="_blank"
            rel="noreferrer"
          >
            {match[2]}
          </a>,
        );
      } else {
        nodes.push(match[2]);
      }
    } else if (match[4] && match[5]) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${match.index}`}>{match[5]}</strong>,
      );
    } else if (match[6] && match[7]) {
      nodes.push(
        <code key={`${keyPrefix}-c-${match.index}`} className={styles.inlineCode}>
          {match[7]}
        </code>,
      );
    } else if (match[8]) {
      const rawUrl = match[8].replace(/[.,;:!?。，；：！？]+$/, "");
      const trailing = match[8].slice(rawUrl.length);
      const checked = httpUrl.safeParse(rawUrl);
      if (checked.success) {
        nodes.push(
          <a
            key={`${keyPrefix}-u-${match.index}`}
            className={styles.paperLink}
            href={checked.data}
            target="_blank"
            rel="noreferrer"
          >
            {rawUrl}
          </a>,
        );
        if (trailing) nodes.push(trailing);
      } else {
        nodes.push(match[8]);
      }
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function Reply({ content }: { content: string }) {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Preserve single-line bare URL rendering as "看原文"
    const standaloneUrl = httpUrl.safeParse(trimmed);
    if (standaloneUrl.success) {
      blocks.push(
        <p key={`url-${i}`} className={styles.mdP}>
          <a
            className={styles.paperLink}
            href={standaloneUrl.data}
            target="_blank"
            rel="noreferrer"
          >
            看原文
          </a>
        </p>,
      );
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch?.[1]) {
      blocks.push(
        <h4 key={`h-${i}`} className={styles.mdHeading}>
          {renderInlineMarkdown(headingMatch[1], `h-${i}`)}
        </h4>,
      );
      i += 1;
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^[-*•]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^[-*•]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${start}`} className={styles.mdList}>
          {items.map((item, idx) => (
            <li key={`li-${start}-${idx}`}>
              {renderInlineMarkdown(item, `li-${start}-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^\d+[.)]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${start}`} className={styles.mdOrdered}>
          {items.map((item, idx) => (
            <li key={`oli-${start}-${idx}`}>
              {renderInlineMarkdown(item, `oli-${start}-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [trimmed];
    const start = i;
    i += 1;
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !httpUrl.safeParse(lines[i]!.trim()).success &&
      !/^(?:#{1,4}\s+|[-*•]\s+|\d+[.)]\s+)/.test(lines[i]!.trim())
    ) {
      paraLines.push(lines[i]!.trim());
      i += 1;
    }

    blocks.push(
      <p key={`p-${start}`} className={styles.mdP}>
        {paraLines.map((line, lIdx) => (
          <span key={`pl-${start}-${lIdx}`}>
            {lIdx > 0 && <br />}
            {renderInlineMarkdown(line, `pl-${start}-${lIdx}`)}
          </span>
        ))}
      </p>,
    );
  }

  return <div className={styles.mdContent}>{blocks}</div>;
}

function ToolPill({ message }: { message: StewardMessage }) {
  const parsed = chatAction.safeParse(message.toolResult);
  const obsolete = message.toolName === "schedule_patrol";
  const success = !obsolete && parsed.success && parsed.data.ok;
  const data = parsed.success ? parsed.data.data : null;
  const papers = data?.examples ?? data?.items;
  const summary = obsolete ? "当时的定时刷新没有执行" : message.content;
  return (
    <div className={styles.audit}>
      <p className={styles.pill}>
        {success ? (
          <Check className={styles.success} aria-label="成功" />
        ) : (
          <CircleAlert aria-label="未完成" />
        )}
        <span>{summary}</span>
      </p>
      {Boolean(
        data?.enabled?.length ||
        data?.paused?.length ||
        data?.failedVenueAbbrs?.length ||
        papers?.length,
      ) && (
        <details className={styles.details}>
          <summary>
            <ChevronRight aria-hidden="true" />
            查看执行明细
          </summary>
          {Boolean(data?.enabled?.length) && (
            <p>已启用 {data?.enabled?.join("、")}</p>
          )}
          {Boolean(data?.paused?.length) && (
            <p>已暂停 {data?.paused?.join("、")}</p>
          )}
          {Boolean(data?.failedVenueAbbrs?.length) && (
            <p>未能刷新 {data?.failedVenueAbbrs?.join("、")}</p>
          )}
          {Boolean(papers?.length) && (
            <ul>
              {papers?.map(({ title, externalUrl }, index) => (
                <li key={index}>
                  {externalUrl ? (
                    <a
                      className={styles.paperLink}
                      href={externalUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {title}
                    </a>
                  ) : (
                    title
                  )}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </div>
  );
}

type ExecutedUiActionBadge = {
  type: UiAction["type"];
  label: string;
};

function TurnBadge({ info }: { info: ModelInfo }) {
  const mode = info.executionMode;
  const model = formatModelDisplayName(
    info.provider,
    info.actualModel ?? info.model,
    info.label,
  );
  const requested = info.requestedModel
    ? formatModelDisplayName(info.provider, info.requestedModel)
    : model;
  const text =
    mode === "local_fallback"
      ? `本地降级 · 请求 ${requested}`
      : mode === "error"
        ? [
            info.actualModel ? model : `请求 ${requested}`,
            "失败",
            info.errorReason,
          ]
            .filter(Boolean)
            .join(" · ")
        : mode === "online"
          ? `${model} · 在线`
          : model;
  return (
    <span
      className={styles.modelTurnTag}
      data-assistant-model-label="true"
      data-execution-mode={mode}
      title={[info.providerLabel, `请求模型 ${requested}`]
        .filter(Boolean)
        .join(" · ")}
    >
      {text}
    </span>
  );
}

type TurnMeta = {
  modelInfo?: ModelInfo;
  toolTrace?: ToolTraceItem[];
  uiActions?: ExecutedUiActionBadge[];
};

export function Steward({
  close,
  go,
  initial,
  focusedPaper,
  onClearFocusedPaper,
}: {
  close: () => void;
  go: (path: string) => void;
  initial: string;
  focusedPaper?: PaperContext | null;
  onClearFocusedPaper?: () => void;
}) {
  const pathname = usePathname() ?? "/triage";
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState<string>();
  const [streamText, setStreamText] = useState("");
  const [activeTool, setActiveTool] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const live = useRef<AbortController>(null);
  const retry = useRef<StewardRequest | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [guideOpen, setGuideOpen] = useState<boolean>();
  const [turnMetaMap, setTurnMetaMap] = useState<Record<string, TurnMeta>>({});

  const busy = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const guide = useRef<HTMLElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const { mutate: revalidate } = useSWRConfig();
  const toast = useToast();

  const {
    data: history,
    error,
    mutate: updateHistory,
  } = useResource(endpoint, chatHistory);
  const modelsRes = useResource("/api/models", stewardModelsResponse);

  const messages = history?.messages;
  const showGuide = guideOpen ?? messages?.length === 0;
  const readerPaperId = /^\/reader\/([^/]+)$/.exec(pathname)?.[1];
  const paperForTurn = !readerPaperId || readerPaperId === focusedPaper?.id ? focusedPaper : null;
  const starters = paperForTurn ? readerStarters : getRouteStarters(pathname);

  const activeModel = useMemo(
    () => resolveActiveModel("chat", modelsRes.data),
    [modelsRes.data],
  );

  useEffect(() => {
    const element = log.current;
    if (!element) return;
    if (showGuide && guide.current) {
      element.scrollTop = guide.current.offsetTop;
      return;
    }
    if (stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages, pending, streamText, activeTool, showGuide]);

  useEffect(() => () => live.current?.abort(), []);

  useEffect(() => {
    if (focusedPaper?.id) {
      requestAnimationFrame(() => composer.current?.focus());
    }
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
    void revalidate(
      (key) => typeof key === "string" && matchesRefreshScope(key, scopes),
    );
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
              ? "已切换浅色主题"
              : theme === "dark"
                ? "已切换深色主题"
                : "已切换跟随系统主题";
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
          badges.push({
            type: "switch_model",
            label: `已切换模型 · ${displayLabel}`,
          });
        }
      } else if (action.type === "navigate") {
        const target = buildNavigateTarget(action.payload);
        if (target) {
          router.push(target);
          badges.push({
            type: "navigate",
            label: `已跳转至${formatRouteLabel(target)}`,
          });
        }
      } else if (action.type === "refresh_views") {
        const payloadScopes = extractRefreshScopes(
          action.payload,
          mutatedResources,
        );
        revalidateViews(payloadScopes);
        refreshed = true;
        badges.push({ type: "refresh_views", label: "已同步刷新视图" });
      } else if (action.type === "open_url") {
        const rawUrl =
          typeof action.payload.url === "string"
            ? action.payload.url.trim()
            : "";
        const checked = httpUrl.safeParse(rawUrl);
        if (checked.success) {
          window.open(checked.data, "_blank", "noopener,noreferrer");
          badges.push({ type: "open_url", label: "已打开外部链接" });
        }
      }
    }

    return { badges, refreshed };
  }

  async function send(value: string) {
    const message = value.trim();
    if (!message || busy.current) return;
    busy.current = true;
    stickToBottomRef.current = true;
    setGuideOpen(undefined);
    setDraft("");
    setPending(message);
    setStreamText("");
    setActiveTool(undefined);
    const controller = new AbortController();
    live.current = controller;
    const previous = retry.current;
    const input =
      previous?.message === message &&
      previous.paperContext?.id === paperForTurn?.id &&
      previous.focusedPaperId === (paperForTurn ? undefined : readerPaperId) &&
      previous.provider === (modelsRes.data ? activeModel.provider : undefined) &&
      previous.model === (modelsRes.data ? activeModel.model : undefined)
        ? previous
        : {
            turnId: crypto.randomUUID(),
            message,
            ...(paperForTurn ? { paperContext: paperForTurn } : { focusedPaperId: readerPaperId }),
            ...(modelsRes.data
              ? {
                  provider: activeModel.provider,
                  model: activeModel.model,
                }
              : {}),
          };
    try {
      const turn = await readChat(input, controller.signal, (event) => {
        if (event.type === "delta")
          setStreamText((current) =>
            event.reset ? event.text : current + event.text,
          );
        if (event.type === "tool_start") setActiveTool(event.labelZh);
        if (event.type === "tool_done") setActiveTool(undefined);
      });
      retry.current = null;
      const mutatedScopes = turn.mutatedResources ?? [];
      const { badges: executedBadges, refreshed } = turn.uiActions?.length
        ? executeUiActions(turn.uiActions, mutatedScopes)
        : { badges: [], refreshed: false };

      if (
        turn.modelInfo ||
        turn.toolTrace?.length ||
        executedBadges.length > 0
      ) {
        setTurnMetaMap((prev) => ({
          ...prev,
          [turn.assistantMessage.id]: {
            modelInfo: turn.modelInfo,
            toolTrace: turn.toolTrace,
            uiActions: executedBadges.length > 0 ? executedBadges : undefined,
          },
        }));
      }

      if (turn.mutated && !refreshed) {
        revalidateViews(mutatedScopes);
      }
      const added = [
        turn.userMessage,
        ...turn.toolCalls,
        turn.assistantMessage,
      ];
      await updateHistory(
        (snapshot) => {
          const current = snapshot ??
            history ?? { messages: [], llmConfigured: false };
          const ids = new Set(current.messages.map(({ id }) => id));
          return {
            ...current,
            messages: [
              ...current.messages,
              ...added.filter(({ id }) => !ids.has(id)),
            ],
          };
        },
        { revalidate: !history },
      );
    } catch {
      if (controller.signal.aborted) {
        retry.current = null;
        toast("已手动停止");
        // The server retains the partial reply and the audit of any committed tools.
        await updateHistory().catch(() => {});
        revalidateViews([]);
      } else {
        retry.current = input;
        toast("消息没能发送，请重试", true);
        setDraft((current) => current || message);
        void updateHistory();
      }
    } finally {
      live.current = null;
      busy.current = false;
      setPending(undefined);
      setStreamText("");
      setActiveTool(undefined);
      setStopping(false);
    }
  }

  function stop() {
    setStopping(true);
    live.current?.abort();
  }

  async function clearHistory() {
    if (busy.current || !history) return;
    busy.current = true;
    setClearing(true);
    try {
      await request(endpoint, clearedChat, "DELETE");
      await updateHistory({ ...history, messages: [] }, { revalidate: false });
      setTurnMetaMap({});
      setDraft("");
      setGuideOpen(undefined);
      retry.current = null;
      setConfirmClear(false);
      requestAnimationFrame(() => composer.current?.focus());
    } catch {
      toast("清空聊天记录失败，请重试", true);
    } finally {
      busy.current = false;
      setClearing(false);
    }
  }

  return (
    <div
      className={`steward ${styles.stewardRoot}`}
      aria-label="openFOLIO 助手"
      data-steward-panel="true"
    >
      <header className={styles.header}>
        <Sparkles className="accent" aria-hidden="true" />
        <strong className={styles.headerTitle}>openFOLIO 助手</strong>

        <button
          type="button"
          className={`ml-auto ${styles.headerAction}`}
          aria-expanded={Boolean(showGuide && history && !pending)}
          aria-label="能做什么"
          title="能做什么"
          disabled={!history || Boolean(pending)}
          onClick={() => setGuideOpen(!showGuide)}
        >
          <CircleHelp aria-hidden="true" />
          <span>能做什么</span>
        </button>
        <button
          type="button"
          className={styles.headerAction}
          aria-label="清空聊天记录"
          title="新对话 · 清空聊天记录"
          disabled={!messages?.length || Boolean(pending) || clearing}
          onClick={() => setConfirmClear(true)}
        >
          <MessageSquarePlus aria-hidden="true" />
          <span>新对话</span>
        </button>
        <button
          type="button"
          className="icon"
          aria-label="关闭助手"
          onClick={close}
        >
          <X />
        </button>
      </header>

      {paperForTurn && (
        <section
          className={styles.paperBanner}
          aria-label="正在讨论这篇论文"
          data-focused-paper-id={paperForTurn.id}
        >
          <div className={styles.paperBannerTop}>
            <span className={styles.paperEyebrow}>
              <FileText aria-hidden="true" />
              正在讨论这篇论文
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
                aria-label="清除当前论文上下文"
                title="清除当前论文上下文"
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
            aria-label="论文快捷提问"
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

      <div
        ref={log}
        className={styles.stream}
        role="log"
        aria-label="助手对话"
        onScroll={(event) => {
          stickToBottomRef.current = isNearScrollBottom(event.currentTarget);
        }}
      >
        {error && !history && (
          <div className={styles.loading} role="alert">
            无法载入对话
            <button
              type="button"
              className="secondary"
              onClick={() => void updateHistory()}
            >
              重试
            </button>
          </div>
        )}
        {!error && !history && (
          <div className={styles.loading} role="status">
            <LoaderCircle
              className="size-4 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            正在载入对话…
          </div>
        )}
        {messages?.map((message, index) => {
          if (message.role === "tool")
            return <ToolPill key={message.id} message={message} />;
          if (message.role === "user")
            return (
              <p className={styles.user} key={message.id}>
                {message.content}
              </p>
            );
          if (message.role !== "assistant") return null;
          const previous = messages[index - 1];
          const view = previous?.toolName && viewLinks[previous.toolName];
          const turnMeta = turnMetaMap[message.id];
          const modelInfo = message.modelInfo ?? turnMeta?.modelInfo;

          return (
            <div key={message.id} className={styles.assistant}>
              {((turnMeta?.toolTrace && turnMeta.toolTrace.length > 0) ||
                (turnMeta?.uiActions && turnMeta.uiActions.length > 0)) && (
                <div
                  className={styles.traceStrip}
                  role="group"
                  aria-label="工具与界面执行轨迹"
                  data-tool-trace="true"
                >
                  {turnMeta.toolTrace?.map((step, sIdx) => {
                    const fullTraceText = step.summary
                      ? `${step.labelZh} (${step.summary})`
                      : step.labelZh;
                    return (
                      <span
                        key={`${step.tool}-${sIdx}`}
                        className={styles.traceChip}
                        data-ok={step.ok ? "true" : "false"}
                        title={fullTraceText}
                      >
                        {step.ok ? (
                          <Check size={11} className={styles.success} />
                        ) : (
                          <CircleAlert size={11} />
                        )}
                        <span className={styles.traceChipText}>
                          {fullTraceText}
                        </span>
                      </span>
                    );
                  })}
                  {turnMeta.uiActions?.map((act, aIdx) => (
                    <span
                      key={`${act.type}-${aIdx}`}
                      className={styles.uiActionChip}
                      data-ui-action-chip={act.type}
                      title={act.label}
                    >
                      <Zap size={11} aria-hidden="true" />
                      <span className={styles.traceChipText}>{act.label}</span>
                    </span>
                  ))}
                </div>
              )}

              <Reply
                content={
                  previous?.toolName === "schedule_patrol"
                    ? "当时的定时刷新没有执行，你可以前往「会议与期刊」配置后台定时自动巡检。"
                    : message.content
                }
              />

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
        {history && showGuide && !pending && (
          <section ref={guide} className={styles.guide} aria-label="助手能力">
            <h2>openFOLIO 助手能做什么</h2>
            <div className={styles.capabilities}>
              {capabilities.map(({ icon: Icon, title, description, prompt }) => (
                <button type="button" key={title} disabled={clearing} onClick={() => void send(prompt)}>
                  <Icon size={16} aria-hidden="true" />
                  <strong>{title}</strong>
                  <span>{description}</span>
                </button>
              ))}
            </div>
            <h3>在当前页面试试</h3>
            <div className={styles.starters} role="group" aria-label="当前页面快捷提问" data-route-starters={pathname}>
              {starters.map((value) => (
                <button type="button" key={value} disabled={clearing} onClick={() => void send(value)}>
                  {value}
                  <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>
        )}
        {pending && (
          <>
            <p className={styles.user}>{pending}</p>
            {streamText && (
              <div className={styles.assistant} data-steward-streaming="true">
                <Reply content={streamText} />
              </div>
            )}
            {(activeTool || !streamText) && (
              <div className={styles.loading} role="status">
                <LoaderCircle
                  className="size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                {stopping
                  ? "正在停止…"
                  : activeTool
                    ? `正在${activeTool}…`
                    : "正在处理…"}
              </div>
            )}
          </>
        )}
      </div>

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
          aria-label="发消息给助手"
          placeholder={
            focusedPaper
              ? "围绕这篇论文提问…"
              : "向 openFOLIO 提问文献、学者或巡检任务…"
          }
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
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
          {pending ? (
            <button
              type="button"
              className="secondary"
              disabled={stopping}
              onClick={stop}
            >
              <Square size={12} aria-hidden="true" /> 停止生成
            </button>
          ) : (
            <button
              type="submit"
              aria-label="发送消息"
              disabled={!draft.trim() || clearing}
              className="send"
            >
              <ArrowUp />
            </button>
          )}
        </div>
      </form>
      {confirmClear && (
        <Dialog
          title="清空聊天记录"
          close={() => {
            setConfirmClear(false);
          }}
        >
          <p className="muted">清空聊天记录？已做的修改不会撤销。</p>
          <footer>
            <button
              type="button"
              className="secondary"
              disabled={clearing}
              onClick={() => setConfirmClear(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={clearing}
              onClick={() => void clearHistory()}
            >
              清空聊天记录
            </button>
          </footer>
        </Dialog>
      )}
    </div>
  );
}

export const StewardPanel = Steward;
