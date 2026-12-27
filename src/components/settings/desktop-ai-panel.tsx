"use client";

import { useEffect, useRef, useState } from "react";
import { useSWRConfig } from "swr";
import {
  CheckCircle2,
  CircleAlert,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  LoaderCircle,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Terminal,
  UserCheck,
  X,
} from "lucide-react";
import { z } from "zod";
import type { Account, Selection } from "@/server/desktop/runtime";
import type { AiModelProviderId } from "@/shared";
import { libraryFetch, request, useResource } from "../api";
import {
  modelDisplayName,
  stewardModelsResponse,
} from "../steward/chat-contract";
import { Select } from "../ui/select";
import styles from "./desktop-ai.module.css";

export type DesktopAccount = {
  id: Account;
  installed: boolean;
  version?: string | null;
  authorized?: boolean | null;
  modelCount?: number | null;
  models?: string[];
};

export type DesktopSnapshot = {
  desktop: true;
  onboardingCompleted?: boolean;
  totalPapersCount?: number;
  app?: { version: string; build: string };
  selection: Selection;
  accounts: DesktopAccount[];
  proxy: {
    system: string | null;
    effective: string | null;
    override: string;
  };
};

type AccountMeta = {
  id: Account;
  title: string;
  subtitle: string;
  featured?: boolean;
};

export const ORDERED_ACCOUNTS: readonly AccountMeta[] = [
  {
    id: "agy",
    title: "Google Antigravity",
    subtitle: "官方多模型快速通道",
    featured: true,
  },
  {
    id: "codex",
    title: "OpenAI 账号",
    subtitle: "Codex CLI 官方登录",
    featured: true,
  },
  {
    id: "gemini",
    title: "Google Gemini CLI",
    subtitle: "Gemini 官方命令行",
  },
  {
    id: "claude",
    title: "Anthropic Claude CLI",
    subtitle: "Claude 官方命令行",
  },
];

type ApiPresetId = AiModelProviderId | "ollama";

const API_PRESETS: ReadonlyArray<{
  id: ApiPresetId;
  label: string;
  sub: string;
}> = [
  { id: "deepseek", label: "DeepSeek", sub: "性价比首选" },
  { id: "gemini", label: "Google Gemini API", sub: "Gemini 2.5" },
  { id: "openai", label: "OpenAI 兼容", sub: "官方及中转接口" },
  { id: "ollama", label: "本地 Ollama", sub: "本机免费离线" },
];

const modelTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number(),
  model: z.string(),
  message: z.string(),
});

export function formatProxyHost(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

export function describeProxyBanner(proxy: DesktopSnapshot["proxy"]): {
  active: boolean;
  label: string;
  note: string;
} {
  if (proxy.override === "direct") {
    return {
      active: false,
      label: "当前网络：直连（已手动覆盖系统代理）",
      note: "本机回环始终直连",
    };
  }
  if (proxy.effective) {
    const host = formatProxyHost(proxy.effective);
    const inherited = !proxy.override || proxy.effective === proxy.system;
    return {
      active: true,
      label: inherited
        ? `已自动继承系统代理 ${host}`
        : `已启用手动代理 ${host}`,
      note: "本机回环始终直连",
    };
  }
  return {
    active: false,
    label: "当前网络：直连（未检测到系统代理）",
    note: "可在网络代理区手动指定 HTTP(S) 代理",
  };
}

function accountStatusDisplay(account: DesktopAccount, agyModelsCount: number): {
  text: string;
  tone: "ready" | "warn" | "idle";
} {
  if (!account.installed) return { text: "未安装", tone: "idle" };
  if (account.authorized === true) return { text: "已授权", tone: "ready" };
  if (account.id === "agy" && agyModelsCount > 0) {
    return { text: "已授权", tone: "ready" };
  }
  if (account.authorized === false) return { text: "待登录", tone: "warn" };
  return { text: "已检测", tone: "ready" };
}

function liveTestStageText(target: "account" | "ollama" | "api", elapsedMs: number): string {
  const sec = (elapsedMs / 1000).toFixed(1);
  if (target === "ollama") {
    return `正在连接本机 127.0.0.1:11434 → 读取本地模型列表 (${sec}s)…`;
  }
  if (target === "api") {
    if (elapsedMs < 500) {
      return `正在校验系统钥匙串凭据与接口地址 (${sec}s)…`;
    }
    return `正在校验密钥 → 发送轻量探测 (${sec}s)…`;
  }
  if (elapsedMs < 600) {
    return `正在检测本机 CLI 与代理 → 验证官方授权 (${sec}s)…`;
  }
  if (elapsedMs < 4000) {
    return `正在验证授权 → 发送轻量探测 (${sec}s)…`;
  }
  return `正在验证授权 → 等待模型返回首字响应 (${sec}s)…`;
}

export type DesktopAiSelectionDraft = {
  tab: "account" | "api_local";
  accountMode: Account;
  accountModel: string;
  accountEffort: Selection["effort"];
  apiPreset: ApiPresetId;
  ollamaModel: string;
  apiKey: string;
  apiBaseUrl: string;
  apiModel: string;
  apiHasKey: boolean;
  apiDirty: boolean;
};

export function DesktopAiPanel({
  desktop,
  mutateDesktop,
  variant = "settings",
  onDraftChange,
  onApplied,
}: {
  desktop: DesktopSnapshot;
  mutateDesktop: () => Promise<unknown>;
  variant?: "settings" | "onboarding";
  onDraftChange?: (draft: DesktopAiSelectionDraft) => void;
  onApplied?: (selection: Selection) => void;
}) {
  const { mutate: mutateGlobal } = useSWRConfig();
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const initialIsAccount = (
    ["agy", "codex", "gemini", "claude"] as readonly string[]
  ).includes(desktop.selection.mode);
  const initialAccount: Account = initialIsAccount
    ? (desktop.selection.mode as Account)
    : (desktop.accounts.find((a) => a.installed)?.id ?? "agy");

  const [tab, setTab] = useState<"account" | "api_local">(
    initialIsAccount
      ? "account"
      : variant === "onboarding" && desktop.accounts.some((a) => a.installed)
        ? "account"
        : "api_local",
  );
  const [accountMode, setAccountMode] = useState<Account>(initialAccount);
  const [accountModel, setAccountModel] = useState(
    initialIsAccount ? desktop.selection.model : "",
  );
  const [accountEffort, setAccountEffort] = useState<Selection["effort"]>(
    desktop.selection.effort ?? "low",
  );

  const [apiPreset, setApiPreset] = useState<ApiPresetId>(
    desktop.selection.mode === "ollama"
      ? "ollama"
      : (modelsRes.data?.activeChat.provider ?? "deepseek"),
  );
  const [ollamaModel, setOllamaModel] = useState(
    desktop.selection.mode === "ollama" && desktop.selection.model
      ? desktop.selection.model
      : "llama3.2",
  );
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);

  const initialAgyModels =
    desktop.accounts.find((a) => a.id === "agy")?.models ?? [];
  const [agyModels, setAgyModels] = useState<string[]>(initialAgyModels);
  const [loadingAgyModels, setLoadingAgyModels] = useState(false);
  const autoLoadedAgyRef = useRef(false);

  const [apiDrafts, setApiDrafts] = useState<
    Partial<
      Record<
        AiModelProviderId,
        { apiKey: string; baseUrl: string; model: string; showKey: boolean }
      >
    >
  >({});

  const [testingTarget, setTestingTarget] = useState<
    "account" | "ollama" | "api" | null
  >(null);
  const [testElapsedMs, setTestElapsedMs] = useState(0);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "error" | "info";
    text: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // Sync draft state upwards for Onboarding Step 2
  useEffect(() => {
    const providerObj =
      apiPreset !== "ollama"
        ? modelsRes.data?.providers.find((p) => p.id === apiPreset)
        : undefined;
    const savedDraft = apiPreset !== "ollama" ? apiDrafts[apiPreset] : undefined;
    const resolvedBaseUrl = savedDraft?.baseUrl ?? providerObj?.baseUrl ?? "";
    const resolvedModel = savedDraft?.model ?? providerObj?.defaultModel ?? "";
    const resolvedKey = savedDraft?.apiKey ?? "";
    const apiDirty =
      apiPreset !== "ollama" &&
      Boolean(
        resolvedKey.trim() ||
          (savedDraft &&
            (resolvedBaseUrl.trim() !== (providerObj?.baseUrl ?? "").trim() ||
              resolvedModel.trim() !== (providerObj?.defaultModel ?? "").trim())),
      );
    onDraftChange?.({
      tab,
      accountMode,
      accountModel,
      accountEffort,
      apiPreset,
      ollamaModel,
      apiKey: resolvedKey,
      apiBaseUrl: resolvedBaseUrl,
      apiModel: resolvedModel,
      apiHasKey: Boolean(providerObj?.hasKey),
      apiDirty,
    });
  }, [
    tab,
    accountMode,
    accountModel,
    accountEffort,
    apiPreset,
    ollamaModel,
    apiDrafts,
    modelsRes.data,
    onDraftChange,
  ]);

  // Smooth live stopwatch while testing connectivity
  useEffect(() => {
    if (!testingTarget) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      setTestElapsedMs(Date.now() - started);
    }, 100);
    return () => window.clearInterval(id);
  }, [testingTarget]);

  // Auto-load Antigravity models once in background when agy is installed
  const agyAccount = desktop.accounts.find((a) => a.id === "agy");
  useEffect(() => {
    if (
      autoLoadedAgyRef.current ||
      !agyAccount?.installed ||
      agyModels.length > 0
    ) {
      return;
    }
    autoLoadedAgyRef.current = true;
    const ctrl = new AbortController();
    libraryFetch("/api/desktop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "models" }),
      signal: ctrl.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((reply: { ok?: boolean; models?: string[] } | null) => {
        if (reply?.ok && Array.isArray(reply.models)) {
          setAgyModels(reply.models);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [agyAccount?.installed, agyModels.length]);

  const proxyInfo = describeProxyBanner(desktop.proxy);
  const accountMap = new Map(desktop.accounts.map((a) => [a.id, a]));
  const selectedAccount = accountMap.get(accountMode) ?? {
    id: accountMode,
    installed: false,
  };

  function getApiProvider(id: AiModelProviderId) {
    return modelsRes.data?.providers.find((p) => p.id === id);
  }

  function getApiDraft(id: AiModelProviderId) {
    const existing = apiDrafts[id];
    if (existing) return existing;
    const provider = getApiProvider(id);
    return {
      apiKey: "",
      baseUrl: provider?.baseUrl ?? "",
      model: provider?.defaultModel ?? "",
      showKey: false,
    };
  }

  function patchApiDraft(
    id: AiModelProviderId,
    patch: Partial<{
      apiKey: string;
      baseUrl: string;
      model: string;
      showKey: boolean;
    }>,
  ) {
    const base = getApiDraft(id);
    setApiDrafts((prev) => ({ ...prev, [id]: { ...base, ...patch } }));
  }

  async function refreshAgyModels() {
    if (loadingAgyModels) return;
    setLoadingAgyModels(true);
    setFeedback(null);
    try {
      const res = await libraryFetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "models" }),
      });
      const reply = (await res.json()) as {
        ok: boolean;
        models?: string[];
        elapsedMs?: number;
        message?: string;
      };
      if (!reply.ok || !Array.isArray(reply.models)) {
        setFeedback({
          tone: "error",
          text: reply.message || "无法获取 Antigravity 模型列表，请先完成官方登录",
        });
        return;
      }
      setAgyModels(reply.models);
      await mutateDesktop();
      setFeedback({
        tone: "ok",
        text: `已刷新 Antigravity 模型列表：共 ${reply.models.length} 个可用模型 · ${((reply.elapsedMs ?? 0) / 1000).toFixed(1)}s`,
      });
    } catch {
      setFeedback({
        tone: "error",
        text: "刷新模型失败，请检查 Antigravity 登录与代理设置",
      });
    } finally {
      setLoadingAgyModels(false);
    }
  }

  async function launchLogin(account: Account) {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await libraryFetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "login", account }),
      });
      const reply = (await res.json()) as { ok: boolean; message?: string };
      setFeedback({
        tone: reply.ok ? "info" : "error",
        text: reply.ok
          ? "已打开官方登录终端，完成授权后点击「测试连通」即可验证。"
          : reply.message || "无法启动官方登录终端，请确认本机已安装对应 CLI。",
      });
      await mutateDesktop();
    } catch {
      setFeedback({ tone: "error", text: "拉起官方登录终端失败，请重试。" });
    } finally {
      setSaving(false);
    }
  }

  async function testAccountOrOllama(target: "account" | "ollama") {
    const controller = new AbortController();
    abortRef.current = controller;
    setTestElapsedMs(0);
    setTestingTarget(target);
    setFeedback(null);
    const selectionPayload: Selection =
      target === "ollama"
        ? { mode: "ollama", model: ollamaModel.trim() || "llama3.2", effort: "low" }
        : {
            mode: accountMode,
            model: accountModel.trim(),
            effort: accountEffort,
          };
    try {
      const res = await libraryFetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test", selection: selectionPayload }),
        signal: controller.signal,
      });
      const reply = (await res.json()) as {
        ok: boolean;
        elapsedMs: number;
        authMs?: number;
        models?: string[];
        message?: string;
      };
      if (!reply.ok) {
        setFeedback({
          tone: "error",
          text:
            reply.message ||
            (target === "ollama"
              ? "未检测到本机 Ollama 服务（127.0.0.1:11434），请先启动 Ollama。"
              : "连通性未通过，请检查官方 CLI 授权与系统代理设置。"),
        });
        return;
      }
      if (target === "ollama" && Array.isArray(reply.models)) {
        setOllamaModels(reply.models);
        if (reply.models.length > 0 && !ollamaModel.trim()) {
          setOllamaModel(reply.models[0]!);
        }
      }
      await mutateDesktop();
      const totalSec = (reply.elapsedMs / 1000).toFixed(1);
      const detail =
        target === "ollama"
          ? `本机 Ollama 已连通 · 检测到 ${reply.models?.length ?? 0} 个本地模型 · ${totalSec}s`
          : reply.authMs !== undefined
            ? `连通成功 · 鉴权 ${reply.authMs} ms · 总耗时 ${totalSec}s`
            : `连通成功 · 响应耗时 ${totalSec}s`;
      setFeedback({ tone: "ok", text: detail });
    } catch {
      setFeedback({
        tone: "error",
        text: controller.signal.aborted
          ? "已取消连通测试"
          : "连通测试未完成，请检查网络或稍后重试。",
      });
    } finally {
      setTestingTarget(null);
      abortRef.current = null;
    }
  }

  async function testApiPreset(providerId: AiModelProviderId) {
    const controller = new AbortController();
    abortRef.current = controller;
    setTestElapsedMs(0);
    setTestingTarget("api");
    setFeedback(null);
    const draft = getApiDraft(providerId);
    try {
      const res = await libraryFetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: providerId,
          model: draft.model,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
          ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
        }),
        signal: controller.signal,
      });
      const json = modelTestResultSchema.parse(await res.json());
      setFeedback({
        tone: json.ok ? "ok" : "error",
        text: json.ok
          ? `连通成功 · ${json.message}（${(json.latencyMs / 1000).toFixed(2)}s）`
          : json.message,
      });
    } catch {
      setFeedback({
        tone: "error",
        text: controller.signal.aborted
          ? "已取消连通测试"
          : "API 连通性测试失败，请检查密钥与 Base URL。",
      });
    } finally {
      setTestingTarget(null);
      abortRef.current = null;
    }
  }

  async function applyAccountSelection() {
    setSaving(true);
    setFeedback(null);
    const nextSelection: Selection = {
      mode: accountMode,
      model: accountModel.trim(),
      effort: accountEffort,
    };
    try {
      const res = await libraryFetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", selection: nextSelection }),
      });
      const reply = (await res.json()) as {
        ok: boolean;
        elapsedMs?: number;
        message?: string;
      };
      if (!reply.ok) {
        setFeedback({
          tone: "error",
          text: reply.message || "保存模型模式失败，请重试。",
        });
        return;
      }
      await Promise.all([
        mutateDesktop(),
        mutateGlobal("/api/models/routing"),
        modelsRes.mutate(),
      ]);
      setFeedback({
        tone: "ok",
        text: "已应用到全部 AI 功能（精读、评分、中文看点、热点与 openFOLIO 助手）。",
      });
      onApplied?.(nextSelection);
    } catch {
      setFeedback({ tone: "error", text: "保存失败，请重试。" });
    } finally {
      setSaving(false);
    }
  }

  async function applyApiOrOllama() {
    setSaving(true);
    setFeedback(null);
    try {
      if (apiPreset === "ollama") {
        const nextSelection: Selection = {
          mode: "ollama",
          model: ollamaModel.trim() || "llama3.2",
          effort: "low",
        };
        const res = await libraryFetch("/api/desktop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "save", selection: nextSelection }),
        });
        const reply = (await res.json()) as { ok: boolean; message?: string };
        if (!reply.ok) {
          setFeedback({
            tone: "error",
            text: reply.message || "保存 Ollama 配置失败。",
          });
          return;
        }
        await Promise.all([
          mutateDesktop(),
          mutateGlobal("/api/models/routing"),
        ]);
        setFeedback({
          tone: "ok",
          text: `已切换到本地 Ollama（${nextSelection.model}）。`,
        });
        onApplied?.(nextSelection);
        return;
      }

      const draft = getApiDraft(apiPreset);
      const updated = await request(
        "/api/models",
        stewardModelsResponse,
        "PUT",
        {
          providerUpdate: {
            id: apiPreset,
            ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
            baseUrl: draft.baseUrl.trim(),
            model: draft.model.trim(),
          },
          activeChatProvider: apiPreset,
          activeChatModel: draft.model.trim() || undefined,
          activeReaderProvider: apiPreset,
          activeReaderModel: draft.model.trim() || undefined,
        },
      );
      await modelsRes.mutate(updated, false);
      patchApiDraft(apiPreset, { apiKey: "" });

      const nextSelection: Selection = { mode: "api", model: "", effort: "low" };
      await libraryFetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", selection: nextSelection }),
      });
      await Promise.all([
        mutateDesktop(),
        mutateGlobal("/api/models/routing"),
      ]);
      setFeedback({
        tone: "ok",
        text: updated.plaintextDevWarning
          ? "API 配置已保存并启用（当前非桌面开发模式，密钥存于本地开发配置目录）。"
          : "API 配置已加密写入系统钥匙串，并同步更新当前默认模型。",
      });
      onApplied?.(nextSelection);
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "保存 API 配置失败，请重试。",
      });
    } finally {
      setSaving(false);
    }
  }

  const activeApiProvider =
    apiPreset !== "ollama" ? getApiProvider(apiPreset) : undefined;
  const activeApiDraft =
    apiPreset !== "ollama" ? getApiDraft(apiPreset) : undefined;

  const statusBlock = testingTarget ? (
    <div
      role="status"
      aria-live="polite"
      className={styles.liveProgress}
      data-live-test-progress="true"
    >
      <span className={styles.liveProgressMain}>
        <LoaderCircle className="animate-spin" aria-hidden="true" />
        <span>{liveTestStageText(testingTarget, testElapsedMs)}</span>
      </span>
      <span className={styles.liveTimer}>
        {(testElapsedMs / 1000).toFixed(1)}s
      </span>
    </div>
  ) : feedback ? (
    <div
      role="status"
      aria-live="polite"
      className={styles.liveProgress}
      data-state={
        feedback.tone === "ok"
          ? "ok"
          : feedback.tone === "error"
            ? "error"
            : undefined
      }
      data-desktop-ai-feedback="true"
    >
      <span className={styles.liveProgressMain}>
        {feedback.tone === "ok" ? (
          <CheckCircle2 aria-hidden="true" />
        ) : (
          <CircleAlert aria-hidden="true" />
        )}
        <span>{feedback.text}</span>
      </span>
    </div>
  ) : null;

  return (
    <div className={styles.panel} data-desktop-ai-panel="true">
      {/* System Proxy Reassurance Banner */}
      <div
        className={styles.proxyBanner}
        data-active={proxyInfo.active ? "true" : "false"}
        data-desktop-proxy-banner="true"
      >
        <span className={styles.proxyLead}>
          <span className={styles.proxyDot} aria-hidden="true" />
          <Globe size={14} aria-hidden="true" />
          <span>{proxyInfo.label}</span>
        </span>
        <span className={styles.proxyNote}>{proxyInfo.note}</span>
      </div>

      {/* Dual-Mode Segmented Control */}
      <div
        className={styles.modeSegmented}
        role="group"
        aria-label="模型接入方式"
        data-desktop-mode-switcher="true"
      >
        <button
          type="button"
          className={styles.modeTab}
          aria-pressed={tab === "account"}
          data-ai-mode-tab="account"
          onClick={() => {
            setTab("account");
            setFeedback(null);
          }}
        >
          <UserCheck aria-hidden="true" />
          <span>官方账号登录</span>
        </button>
        <button
          type="button"
          className={styles.modeTab}
          aria-pressed={tab === "api_local"}
          data-ai-mode-tab="api_local"
          onClick={() => {
            setTab("api_local");
            setFeedback(null);
          }}
        >
          <KeyRound aria-hidden="true" />
          <span>API 密钥 / 本地</span>
        </button>
      </div>

      {tab === "account" ? (
        <>
          {desktop.accounts.every((a) => !a.installed) && (
            <div
              className={styles.keychainStrip}
              role="note"
              data-no-cli-hint="true"
            >
              <CircleAlert aria-hidden="true" />
              <span>
                未检测到本机 CLI 工具，普通用户推荐切换到「API 密钥 / 本地」填入密钥，或暂不配置直接离线使用。
              </span>
            </div>
          )}

          {/* Ordered Account Cards: Antigravity & OpenAI Codex first */}
          <div
            className={styles.accountGrid}
            role="radiogroup"
            aria-label="官方账号渠道"
            data-desktop-account-list="true"
          >
            {ORDERED_ACCOUNTS.map((meta) => {
              const info = accountMap.get(meta.id) ?? {
                id: meta.id,
                installed: false,
              };
              const modelCount =
                meta.id === "agy"
                  ? agyModels.length || info.modelCount || 0
                  : (info.modelCount ?? 0);
              const badge = accountStatusDisplay(info, agyModels.length);
              const isSelected = accountMode === meta.id;

              return (
                <button
                  key={meta.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className={styles.accountCard}
                  data-selected={isSelected ? "true" : "false"}
                  data-account-card={meta.id}
                  onClick={() => {
                    setAccountMode(meta.id);
                    setAccountModel(
                      desktop.selection.mode === meta.id
                        ? desktop.selection.model
                        : "",
                    );
                    setFeedback(null);
                  }}
                >
                  <div className={styles.accountCardTop}>
                    <div className={styles.accountTitleWrap}>
                      <span className={styles.accountNameRow}>
                        <span className={styles.accountName}>{meta.title}</span>
                        <span className={styles.cliTag}>{meta.id}</span>
                      </span>
                      <span className={styles.accountSub}>{meta.subtitle}</span>
                    </div>
                    <span
                      className={styles.statusBadge}
                      data-tone={badge.tone}
                      data-account-status={meta.id}
                    >
                      <span className={styles.statusDot} aria-hidden="true" />
                      {badge.text}
                    </span>
                  </div>

                  <div className={styles.accountMetaRow}>
                    {info.version ? (
                      <span className={styles.metaPill}>v{info.version}</span>
                    ) : (
                      <span className={styles.metaPill}>
                        {info.installed ? "CLI 已就绪" : "需本机安装 CLI"}
                      </span>
                    )}
                    {meta.id === "agy" &&
                      (loadingAgyModels && modelCount === 0 ? (
                        <span className={styles.metaPill}>读取模型中…</span>
                      ) : modelCount > 0 ? (
                        <span
                          className={`${styles.metaPill} ${styles.metaPillAccent}`}
                          data-agy-model-count={modelCount}
                        >
                          {modelCount} 个可用模型
                        </span>
                      ) : null)}
                    {desktop.selection.mode === meta.id && (
                      <span className={`${styles.metaPill} ${styles.metaPillAccent}`}>
                        当前启用
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Account Detail Controls */}
          <div className={styles.configBox}>
            <div className={styles.configGrid}>
              <label className={styles.field}>
                <span>
                  选择模型
                  {accountMode === "agy" && agyModels.length > 0
                    ? `（共 ${agyModels.length} 个）`
                    : ""}
                </span>
                {accountMode === "agy" && agyModels.length > 0 ? (
                  <Select
                    size="lg"
                    fullWidth
                    aria-label="模型 ID"
                    value={accountModel}
                    onChange={(e) => setAccountModel(e.target.value)}
                  >
                    <option value="">默认推荐模型（由官方 CLI 自动选择）</option>
                    {agyModels.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <input
                    aria-label="模型 ID"
                    className={styles.input}
                    placeholder="留空使用官方默认模型"
                    value={accountModel}
                    onChange={(e) => setAccountModel(e.target.value.trim())}
                  />
                )}
              </label>

              {accountMode === "agy" || accountMode === "codex" ? (
                <label className={styles.field}>
                  <span>推理强度</span>
                  <Select
                    size="lg"
                    fullWidth
                    aria-label="推理强度"
                    value={accountEffort}
                    onChange={(e) =>
                      setAccountEffort(e.target.value as Selection["effort"])
                    }
                  >
                    <option value="low">低推理（响应最快）</option>
                    <option value="medium">中推理（均衡）</option>
                    <option value="high">高推理（深度分析）</option>
                  </Select>
                </label>
              ) : (
                <div className={styles.field}>
                  <span>授权说明</span>
                  <span className="muted" style={{ fontSize: 12, paddingTop: 6 }}>
                    由本机官方 CLI 保管登录态，凭据不进入 openFOLIO 配置。
                  </span>
                </div>
              )}
            </div>

            <div className={styles.actionsRow}>
              <div className={styles.actionGroup}>
                <button
                  type="button"
                  className="secondary"
                  disabled={saving || Boolean(testingTarget) || !selectedAccount.installed}
                  onClick={() => void launchLogin(accountMode)}
                >
                  <Terminal size={14} aria-hidden="true" />
                  官方登录
                </button>
                {accountMode === "agy" && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={loadingAgyModels || Boolean(testingTarget) || !selectedAccount.installed}
                    onClick={() => void refreshAgyModels()}
                  >
                    <RefreshCw
                      size={14}
                      className={loadingAgyModels ? "animate-spin" : undefined}
                      aria-hidden="true"
                    />
                    {loadingAgyModels ? "获取模型中…" : "刷新模型"}
                  </button>
                )}
                <button
                  type="button"
                  className="secondary"
                  disabled={saving || Boolean(testingTarget) || !selectedAccount.installed}
                  data-desktop-test-btn="account"
                  onClick={() => void testAccountOrOllama("account")}
                >
                  {testingTarget === "account" ? (
                    <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <PlugZap size={14} aria-hidden="true" />
                  )}
                  测试连通
                </button>
                {testingTarget === "account" && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => abortRef.current?.abort()}
                  >
                    <X size={14} aria-hidden="true" />
                    取消
                  </button>
                )}
              </div>

              {variant === "settings" && (
                <button
                  type="button"
                  className="primary"
                  disabled={saving || Boolean(testingTarget) || !selectedAccount.installed}
                  data-desktop-apply-btn="account"
                  onClick={() => void applyAccountSelection()}
                >
                  {saving ? "应用中…" : "应用此账号"}
                </button>
              )}
            </div>
            {statusBlock}
          </div>
        </>
      ) : (
        <>
          {/* Keychain Trust Banner */}
          <div className={styles.keychainStrip} data-keychain-badge="true">
            <ShieldCheck aria-hidden="true" />
            <span>
              系统钥匙串安全托管：API Key 仅保存在操作系统凭据库（Keychain / Credential Manager），绝不写入明文文件。
            </span>
          </div>

          {/* 4 API / Local Presets */}
          <div
            className={styles.presetGrid}
            role="group"
            aria-label="API 与本地模型预设"
            data-desktop-api-presets="true"
          >
            {API_PRESETS.map((preset) => {
              const configured =
                preset.id === "ollama"
                  ? desktop.selection.mode === "ollama"
                  : Boolean(getApiProvider(preset.id)?.hasKey);
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={styles.presetBtn}
                  aria-pressed={apiPreset === preset.id}
                  data-api-preset={preset.id}
                  onClick={() => {
                    setApiPreset(preset.id);
                    setFeedback(null);
                  }}
                >
                  <span className={styles.presetName}>
                    <span>{preset.label}</span>
                    {configured && (
                      <span
                        className={styles.presetSavedDot}
                        title="已配置"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  <span className={styles.presetSub}>{preset.sub}</span>
                </button>
              );
            })}
          </div>

          <div className={styles.configBox}>
            {apiPreset === "ollama" ? (
              <>
                <div className={styles.configGrid}>
                  <label className={styles.field}>
                    <span>本机服务地址</span>
                    <input
                      aria-label="Ollama 本机地址"
                      className={styles.input}
                      readOnly
                      value="http://127.0.0.1:11434/v1"
                    />
                  </label>
                  <label className={styles.field}>
                    <span>本地模型名称</span>
                    {ollamaModels.length > 0 ? (
                      <Select
                        size="lg"
                        fullWidth
                        aria-label="模型 ID"
                        value={ollamaModel}
                        onChange={(e) => setOllamaModel(e.target.value)}
                      >
                        {ollamaModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <input
                        aria-label="模型 ID"
                        className={styles.input}
                        placeholder="llama3.2"
                        value={ollamaModel}
                        onChange={(e) => setOllamaModel(e.target.value.trim())}
                      />
                    )}
                  </label>
                </div>
                <div className={styles.actionsRow}>
                  <div className={styles.actionGroup}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving || Boolean(testingTarget)}
                      data-desktop-test-btn="ollama"
                      onClick={() => void testAccountOrOllama("ollama")}
                    >
                      {testingTarget === "ollama" ? (
                        <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <PlugZap size={14} aria-hidden="true" />
                      )}
                      测试连通
                    </button>
                    {testingTarget === "ollama" && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => abortRef.current?.abort()}
                      >
                        <X size={14} aria-hidden="true" />
                        取消
                      </button>
                    )}
                  </div>
                  {variant === "settings" && (
                    <button
                      type="button"
                      className="primary"
                      disabled={saving || Boolean(testingTarget)}
                      data-desktop-apply-btn="ollama"
                      onClick={() => void applyApiOrOllama()}
                    >
                      {saving ? "应用中…" : "应用本地 Ollama"}
                    </button>
                  )}
                </div>
              </>
            ) : activeApiProvider && activeApiDraft ? (
              <>
                <div className={styles.configGrid}>
                  <label className={styles.field}>
                    <span>
                      API Key
                      {activeApiProvider.hasKey ? "（已安全存于系统钥匙串）" : ""}
                    </span>
                    <div className={styles.inputRow}>
                      <input
                        type={activeApiDraft.showKey ? "text" : "password"}
                        aria-label={`${activeApiProvider.label} 密钥`}
                        className={styles.input}
                        placeholder={
                          activeApiProvider.hasKey
                            ? "已保存于系统钥匙串，留空保持不变"
                            : `输入 ${activeApiProvider.label} API Key…`
                        }
                        value={activeApiDraft.apiKey}
                        onChange={(e) =>
                          patchApiDraft(apiPreset, { apiKey: e.target.value })
                        }
                      />
                      <button
                        type="button"
                        className="icon"
                        aria-label={activeApiDraft.showKey ? "隐藏密钥" : "显示密钥"}
                        onClick={() =>
                          patchApiDraft(apiPreset, {
                            showKey: !activeApiDraft.showKey,
                          })
                        }
                      >
                        {activeApiDraft.showKey ? <EyeOff /> : <Eye />}
                      </button>
                    </div>
                  </label>

                  <label className={styles.field}>
                    <span>默认模型</span>
                    <Select
                      size="lg"
                      fullWidth
                      aria-label={`${activeApiProvider.label} 模型`}
                      value={activeApiDraft.model}
                      onChange={(e) =>
                        patchApiDraft(apiPreset, { model: e.target.value })
                      }
                    >
                      {activeApiProvider.availableModels.map((m) => (
                        <option key={m} value={m}>
                          {modelDisplayName(m)}
                        </option>
                      ))}
                    </Select>
                  </label>

                  {variant === "onboarding" ? (
                    <details
                      className={styles.fieldFull}
                      data-onboarding-advanced-url="true"
                    >
                      <summary
                        className="muted"
                        style={{
                          cursor: "pointer",
                          fontSize: 12,
                          fontWeight: 550,
                          userSelect: "none",
                        }}
                      >
                        高级设置（自定义接口地址）
                      </summary>
                      <label className={styles.field} style={{ marginTop: 8 }}>
                        <span>Base URL（支持官方及兼容中转地址）</span>
                        <input
                          type="url"
                          aria-label={`${activeApiProvider.label} 接口地址`}
                          className={styles.input}
                          value={activeApiDraft.baseUrl}
                          onChange={(e) =>
                            patchApiDraft(apiPreset, {
                              baseUrl: e.target.value,
                            })
                          }
                        />
                      </label>
                    </details>
                  ) : (
                    <label className={`${styles.field} ${styles.fieldFull}`}>
                      <span>Base URL（支持官方及兼容中转地址）</span>
                      <input
                        type="url"
                        aria-label={`${activeApiProvider.label} 接口地址`}
                        className={styles.input}
                        value={activeApiDraft.baseUrl}
                        onChange={(e) =>
                          patchApiDraft(apiPreset, { baseUrl: e.target.value })
                        }
                      />
                    </label>
                  )}
                </div>

                <div className={styles.actionsRow}>
                  <div className={styles.actionGroup}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving || Boolean(testingTarget)}
                      data-desktop-test-btn="api"
                      onClick={() => void testApiPreset(apiPreset)}
                    >
                      {testingTarget === "api" ? (
                        <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <PlugZap size={14} aria-hidden="true" />
                      )}
                      测试连通
                    </button>
                    {testingTarget === "api" && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => abortRef.current?.abort()}
                      >
                        <X size={14} aria-hidden="true" />
                        取消
                      </button>
                    )}
                  </div>
                  {variant === "settings" && (
                    <button
                      type="button"
                      className="primary"
                      disabled={saving || Boolean(testingTarget)}
                      data-desktop-apply-btn="api"
                      onClick={() => void applyApiOrOllama()}
                    >
                      {saving ? "保存中…" : "保存并启用 API 模式"}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <p className="muted">正在读取模型预设…</p>
            )}
            {statusBlock}
          </div>
        </>
      )}
    </div>
  );
}
