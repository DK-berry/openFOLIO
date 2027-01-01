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
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { Locale } from "@/i18n/core/locale";
import type { Translator } from "@/i18n/core/types";
import type { Spec as SettingsSpec } from "@/i18n/messages/settings/spec";
import { libraryFetch, request, useResource } from "../api";
import {
  modelDisplayName,
  stewardModelsResponse,
} from "../steward/chat-contract";
import { apiKeyIssue, isCapabilityRequest } from "./api-key";
import { selectedOllamaModel } from "@/shared/ollama";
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

export type DesktopMigrationNotice = {
  runId: string;
  kind: "upgrade" | "import" | "restore";
  clearedReadingPlans: number;
  pausedWatches: number;
  preservedTasks: number;
};

export type DesktopSnapshot = {
  desktop: true;
  personalDiscovery?: boolean;
  onboardingCompleted?: boolean;
  totalPapersCount?: number;
  vaultStatus?: "ok" | "denied";
  migrationNotice?: DesktopMigrationNotice | null;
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

export function describeProxyBanner(
  proxy: DesktopSnapshot["proxy"],
  locale: Locale = "zh-CN",
): {
  active: boolean;
  label: string;
  note: string;
} {
  const en = locale === "en-US";
  if (proxy.override === "direct") {
    return {
      active: false,
      label: en
        ? "Network: Direct (system proxy overridden)"
        : "当前网络：直连（已手动覆盖系统代理）",
      note: en ? "Local loopback always direct" : "本机回环始终直连",
    };
  }
  if (proxy.effective) {
    const host = formatProxyHost(proxy.effective);
    const inherited = !proxy.override || proxy.effective === proxy.system;
    return {
      active: true,
      label: inherited
        ? en
          ? `Inherited system proxy ${host}`
          : `已自动继承系统代理 ${host}`
        : en
          ? `Using manual proxy ${host}`
          : `已启用手动代理 ${host}`,
      note: en ? "Local loopback always direct" : "本机回环始终直连",
    };
  }
  return {
    active: false,
    label: en
      ? "Network: Direct (no system proxy detected)"
      : "当前网络：直连（未检测到系统代理）",
    note: en
      ? "Set a manual HTTP(S) proxy in Network settings if needed"
      : "可在网络代理区手动指定 HTTP(S) 代理",
  };
}

function accountStatusDisplay(
  account: DesktopAccount,
  t: Translator<SettingsSpec>,
): {
  text: string;
  tone: "ready" | "warn" | "idle";
} {
  if (!account.installed) return { text: t("statusNotInstalled"), tone: "idle" };
  if (account.authorized === true) return { text: t("statusAuthorized"), tone: "ready" };
  if (account.authorized === false) return { text: t("statusNeedsLogin"), tone: "warn" };
  return { text: t("statusDetected"), tone: "idle" };
}

function liveTestStageText(
  target: "account" | "ollama" | "api",
  elapsedMs: number,
  t: Translator<SettingsSpec>,
): string {
  const sec = (elapsedMs / 1000).toFixed(1);
  if (target === "ollama") {
    return t("testOllamaStage", { sec });
  }
  if (target === "api") {
    if (elapsedMs < 500) {
      return t("testApiKeychainStage", { sec });
    }
    return t("testApiProbeStage", { sec });
  }
  if (elapsedMs < 600) {
    return t("testAccountCliStage", { sec });
  }
  if (elapsedMs < 4000) {
    return t("testAccountProbeStage", { sec });
  }
  return t("testAccountWaitStage", { sec });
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

export type DesktopAiPanelProps = {
  desktop: DesktopSnapshot;
  mutateDesktop: () => Promise<unknown>;
  variant?: "settings" | "onboarding";
  initialApiProvider?: AiModelProviderId;
  onDraftChange?: (draft: DesktopAiSelectionDraft) => void;
  onApplied?: (selection: Selection) => void;
};

export function DesktopAiPanel(props: DesktopAiPanelProps) {
  return (
    <LazyScope ns="settings">
      <DesktopAiPanelBody {...props} />
    </LazyScope>
  );
}

function DesktopAiPanelBody({
  desktop,
  mutateDesktop,
  variant = "settings",
  initialApiProvider,
  onDraftChange,
  onApplied,
}: DesktopAiPanelProps) {
  const t = useT("settings");
  const { locale } = useLocale();
  const { mutate: mutateGlobal } = useSWRConfig();
  const modelsRes = useResource("/api/models", stewardModelsResponse);

  const orderedAccounts: readonly AccountMeta[] = [
    {
      id: "agy",
      title: "Google Antigravity",
      subtitle: t("accountAgySub"),
      featured: true,
    },
    {
      id: "codex",
      title: t("accountCodexTitle"),
      subtitle: t("accountCodexSub"),
      featured: true,
    },
    {
      id: "gemini",
      title: "Google Gemini CLI",
      subtitle: t("accountGeminiSub"),
    },
    {
      id: "claude",
      title: "Anthropic Claude CLI",
      subtitle: t("accountClaudeSub"),
    },
  ];

  const apiPresets: ReadonlyArray<{
    id: ApiPresetId;
    label: string;
    sub: string;
  }> = [
    { id: "deepseek", label: "DeepSeek", sub: t("presetDeepseekSub") },
    { id: "gemini", label: "Google Gemini API", sub: t("presetGeminiSub") },
    {
      id: "openai",
      label: t("presetOpenaiLabel"),
      sub: t("presetOpenaiSub"),
    },
    {
      id: "ollama",
      label: t("presetOllamaLabel"),
      sub: t("presetOllamaSub"),
    },
  ];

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
      : (initialApiProvider ?? modelsRes.data?.activeChat.provider ?? "deepseek"),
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

  useEffect(() => {
    if (!testingTarget) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      setTestElapsedMs(Date.now() - started);
    }, 100);
    return () => window.clearInterval(id);
  }, [testingTarget]);

  const proxyInfo = describeProxyBanner(desktop.proxy, locale);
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
    if (patch.showKey === undefined) setFeedback(null);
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
          text: reply.message || t("agyModelsFetchFailed"),
        });
        return;
      }
      setAgyModels(reply.models);
      await mutateDesktop();
      setFeedback({
        tone: "ok",
        text: t("agyModelsRefreshed", {
          count: reply.models.length,
          sec: ((reply.elapsedMs ?? 0) / 1000).toFixed(1),
        }),
      });
    } catch {
      setFeedback({
        tone: "error",
        text: t("agyModelsRefreshError"),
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
          ? t("loginTerminalOpened")
          : reply.message || t("loginTerminalFailed"),
      });
      await Promise.all([mutateDesktop(), mutateGlobal(isCapabilityRequest)]);
    } catch {
      setFeedback({ tone: "error", text: t("loginTerminalError") });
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
        ? {
            mode: "ollama",
            model: ollamaModel.trim() || "llama3.2",
            effort: "low",
          }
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
        reachable?: boolean;
        problem?: string;
        models?: string[];
        message?: string;
      };
      controller.signal.throwIfAborted();
      if (target === "ollama") {
        setOllamaModels(reply.models ?? []);
        await mutateGlobal("/api/models/ollama/tags", {
          reachable: reply.reachable ?? reply.ok, models: reply.models ?? [], problem: reply.problem,
        }, false);
      }
      if (!reply.ok) {
        setFeedback({
          tone: "error",
          text:
            reply.message ||
            (target === "ollama"
              ? t("ollamaNotDetected")
              : t("accountTestFailed")),
        });
        return;
      }
      if (target === "account") await mutateDesktop();
      controller.signal.throwIfAborted();
      const totalSec = (reply.elapsedMs / 1000).toFixed(1);
      const detail =
        target === "ollama"
          ? t("ollamaConnected", {
              count: reply.models?.length ?? 0,
              sec: totalSec,
            })
          : reply.authMs !== undefined
            ? t("accountConnectedAuth", { authMs: reply.authMs, sec: totalSec })
            : t("accountConnected", { sec: totalSec });
      setFeedback({ tone: "ok", text: detail });
    } catch {
      setFeedback({
        tone: "error",
        text: controller.signal.aborted
          ? t("testCancelled")
          : t("testIncomplete"),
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
      controller.signal.throwIfAborted();
      setFeedback({
        tone: json.ok ? "ok" : "error",
        text: json.ok
          ? t("apiConnected", {
              message: json.message,
              sec: (json.latencyMs / 1000).toFixed(2),
            })
          : json.message,
      });
    } catch {
      setFeedback({
        tone: "error",
        text: controller.signal.aborted
          ? t("testCancelled")
          : t("apiTestFailed"),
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
          text: reply.message || t("saveModeFailed"),
        });
        return;
      }
      await Promise.all([
        mutateDesktop(),
        mutateGlobal("/api/models/routing"),
        mutateGlobal(isCapabilityRequest),
        modelsRes.mutate(),
      ]);
      setFeedback({
        tone: "ok",
        text: t("appliedAllAiNotice"),
      });
      onApplied?.(nextSelection);
    } catch {
      setFeedback({ tone: "error", text: t("saveRetryFailed") });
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
            text: reply.message || t("ollamaSaveFailed"),
          });
          return;
        }
        await Promise.all([
          mutateDesktop(),
          mutateGlobal("/api/models/routing"),
          mutateGlobal(isCapabilityRequest),
        ]);
        setFeedback({
          tone: "ok",
          text: t("ollamaSwitchedNotice", { model: nextSelection.model }),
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
            requireKey: true,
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
      const applied = await libraryFetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", selection: nextSelection }),
      });
      if (!applied.ok || !(await applied.json()).ok) throw new Error(t("saveModeFailed"));
      await Promise.all([
        mutateDesktop(),
        mutateGlobal("/api/models/routing"),
        mutateGlobal(isCapabilityRequest),
      ]);
      setFeedback({
        tone: "ok",
        text: updated.plaintextDevWarning
          ? t("apiSavedPlaintextNotice")
          : t("apiSavedKeychainNotice"),
      });
      onApplied?.(nextSelection);
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : t("apiSaveFailed"),
      });
    } finally {
      setSaving(false);
    }
  }

  const activeApiProvider =
    apiPreset !== "ollama" ? getApiProvider(apiPreset) : undefined;
  const activeApiDraft =
    apiPreset !== "ollama" ? getApiDraft(apiPreset) : undefined;

  const keyIssue = activeApiProvider && activeApiDraft && apiKeyIssue(activeApiProvider, activeApiDraft);
  const installedModel = selectedOllamaModel(ollamaModels, ollamaModel);
  const statusBlock = testingTarget ? (
    <div
      role="status"
      aria-live="polite"
      className={styles.liveProgress}
      data-live-test-progress="true"
    >
      <span className={styles.liveProgressMain}>
        <LoaderCircle className="animate-spin" aria-hidden="true" />
        <span>{liveTestStageText(testingTarget, testElapsedMs, t)}</span>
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

      <div
        className={styles.modeSegmented}
        role="group"
        aria-label={t("modeSwitcherAria")}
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
          <span>{t("modeAccountTab")}</span>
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
          <span>{t("modeApiLocalTab")}</span>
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
              <span>{t("noCliHint")}</span>
            </div>
          )}

          <div
            className={styles.accountGrid}
            role="radiogroup"
            aria-label={t("accountListAria")}
            data-desktop-account-list="true"
          >
            {orderedAccounts.map((meta) => {
              const info = accountMap.get(meta.id) ?? {
                id: meta.id,
                installed: false,
              };
              const modelCount =
                meta.id === "agy"
                  ? agyModels.length || info.modelCount || 0
                  : (info.modelCount ?? 0);
              const badge = accountStatusDisplay(info, t);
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
                        {info.installed ? t("cliReady") : t("cliInstallNeeded")}
                      </span>
                    )}
                    {meta.id === "agy" &&
                      (loadingAgyModels && modelCount === 0 ? (
                        <span className={styles.metaPill}>
                          {t("loadingModels")}
                        </span>
                      ) : modelCount > 0 ? (
                        <span
                          className={`${styles.metaPill} ${styles.metaPillAccent}`}
                          data-agy-model-count={modelCount}
                        >
                          {t("availableModelsCount", { count: modelCount })}
                        </span>
                      ) : null)}
                    {desktop.selection.mode === meta.id && (
                      <span
                        className={`${styles.metaPill} ${styles.metaPillAccent}`}
                      >
                        {t("currentlyActive")}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <div className={styles.configBox}>
            <div className={styles.configGrid}>
              <label className={styles.field}>
                <span>
                  {t("selectModelLabel")}
                  {accountMode === "agy" && agyModels.length > 0
                    ? t("selectModelCountSuffix", { count: agyModels.length })
                    : ""}
                </span>
                {accountMode === "agy" && agyModels.length > 0 ? (
                  <Select
                    size="lg"
                    fullWidth
                    aria-label={t("modelIdAria")}
                    value={accountModel}
                    onChange={(e) => setAccountModel(e.target.value)}
                  >
                    <option value="">{t("defaultRecommendedModel")}</option>
                    {agyModels.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <input
                    aria-label={t("modelIdAria")}
                    className={styles.input}
                    placeholder={t("leaveEmptyDefaultModel")}
                    value={accountModel}
                    onChange={(e) => setAccountModel(e.target.value.trim())}
                  />
                )}
              </label>

              {accountMode === "agy" || accountMode === "codex" ? (
                <label className={styles.field}>
                  <span>{t("reasoningEffortLabel")}</span>
                  <Select
                    size="lg"
                    fullWidth
                    aria-label={t("reasoningEffortLabel")}
                    value={accountEffort}
                    onChange={(e) =>
                      setAccountEffort(e.target.value as Selection["effort"])
                    }
                  >
                    <option value="low">{t("effortLowDesc")}</option>
                    <option value="medium">{t("effortMediumDesc")}</option>
                    <option value="high">{t("effortHighDesc")}</option>
                  </Select>
                </label>
              ) : (
                <div className={styles.field}>
                  <span>{t("authInfoLabel")}</span>
                  <span
                    className="muted"
                    style={{ fontSize: 12, paddingTop: 6 }}
                  >
                    {t("authInfoDesc")}
                  </span>
                </div>
              )}
            </div>

            <div className={styles.actionsRow}>
              <div className={styles.actionGroup}>
                <button
                  type="button"
                  className="secondary"
                  disabled={
                    saving || Boolean(testingTarget) || !selectedAccount.installed
                  }
                  onClick={() => void launchLogin(accountMode)}
                >
                  <Terminal size={14} aria-hidden="true" />
                  {t("officialLoginBtn")}
                </button>
                {accountMode === "agy" && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={
                      loadingAgyModels ||
                      Boolean(testingTarget) ||
                      !selectedAccount.installed
                    }
                    onClick={() => void refreshAgyModels()}
                  >
                    <RefreshCw
                      size={14}
                      className={loadingAgyModels ? "animate-spin" : undefined}
                      aria-hidden="true"
                    />
                    {loadingAgyModels
                      ? t("fetchingModelsBtn")
                      : t("refreshModelsBtn")}
                  </button>
                )}
                <button
                  type="button"
                  className="secondary"
                  disabled={
                    saving || Boolean(testingTarget) || !selectedAccount.installed
                  }
                  data-desktop-test-btn="account"
                  onClick={() => void testAccountOrOllama("account")}
                >
                  {testingTarget === "account" ? (
                    <LoaderCircle
                      size={14}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <PlugZap size={14} aria-hidden="true" />
                  )}
                  {t("testConnectionBtn")}
                </button>
                {testingTarget === "account" && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => abortRef.current?.abort()}
                  >
                    <X size={14} aria-hidden="true" />
                    {t("cancel")}
                  </button>
                )}
              </div>

              {variant === "settings" && (
                <button
                  type="button"
                  className="primary"
                  disabled={
                    saving || Boolean(testingTarget) || !selectedAccount.installed
                  }
                  data-desktop-apply-btn="account"
                  onClick={() => void applyAccountSelection()}
                >
                  {saving ? t("applying") : t("applyAccountBtn")}
                </button>
              )}
            </div>
            {statusBlock}
          </div>
        </>
      ) : (
        <>
          <div className={styles.keychainStrip} data-keychain-badge="true">
            <ShieldCheck aria-hidden="true" />
            <span>{t("keychainBanner")}</span>
          </div>

          <div
            className={styles.presetGrid}
            role="group"
            aria-label={t("apiPresetsAria")}
            data-desktop-api-presets="true"
          >
            {apiPresets.map((preset) => {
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
                        title={t("configuredTitle")}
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
                    <span>{t("localServiceUrlLabel")}</span>
                    <input
                      aria-label={t("ollamaUrlAria")}
                      className={styles.input}
                      readOnly
                      value="http://127.0.0.1:11434/v1"
                    />
                  </label>
                  <label className={styles.field}>
                    <span>{t("localModelNameLabel")}</span>
                    {ollamaModels.length > 0 ? (
                      <Select
                        size="lg"
                        fullWidth
                        aria-label={t("modelIdAria")}
                        disabled={Boolean(testingTarget) || saving}
                        value={installedModel ?? ollamaModel}
                        onChange={(e) => { setFeedback(null); setOllamaModel(e.target.value); }}
                      >
                        {!installedModel && <option disabled value={ollamaModel}>{ollamaModel || "llama3.2"}</option>}
                        {ollamaModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <input
                        aria-label={t("modelIdAria")}
                        className={styles.input}
                        placeholder="llama3.2"
                        value={ollamaModel}
                        disabled={Boolean(testingTarget) || saving}
                        onChange={(e) => { setFeedback(null); setOllamaModel(e.target.value.trim()); }}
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
                        <LoaderCircle
                          size={14}
                          className="animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <PlugZap size={14} aria-hidden="true" />
                      )}
                      {t("testConnectionBtn")}
                    </button>
                    {testingTarget === "ollama" && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => abortRef.current?.abort()}
                      >
                        <X size={14} aria-hidden="true" />
                        {t("cancel")}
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
                      {saving ? t("applying") : t("applyOllamaBtn")}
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
                      {activeApiProvider.hasKey
                        ? t("apiKeyInKeychainSuffix")
                        : ""}
                    </span>
                    <div className={styles.inputRow}>
                      <input
                        aria-describedby="desktop-api-key-help"
                        type={activeApiDraft.showKey ? "text" : "password"}
                        aria-label={t("providerKeyAria", {
                          provider: activeApiProvider.label,
                        })}
                        className={styles.input}
                        placeholder={
                          activeApiProvider.hasKey
                            ? t("keySavedPlaceholder")
                            : t("enterKeyPlaceholder", {
                                provider: activeApiProvider.label,
                              })
                        }
                        value={activeApiDraft.apiKey}
                        onChange={(e) =>
                          patchApiDraft(apiPreset, { apiKey: e.target.value })
                        }
                      />
                      <button
                        type="button"
                        className="icon"
                        aria-label={
                          activeApiDraft.showKey
                            ? t("hideKeyAria")
                            : t("showKeyAria")
                        }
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
                    <span>{t("defaultModelLabel")}</span>
                    <Select
                      size="lg"
                      fullWidth
                      aria-label={t("providerModelAria", {
                        provider: activeApiProvider.label,
                      })}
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
                        {t("advancedBaseUrlSummary")}
                      </summary>
                      <label className={styles.field} style={{ marginTop: 8 }}>
                        <span>{t("baseUrlLabel")}</span>
                        <input
                          type="url"
                          aria-label={t("providerBaseUrlAria", {
                            provider: activeApiProvider.label,
                          })}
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
                      <span>{t("baseUrlLabel")}</span>
                      <input
                        type="url"
                        aria-label={t("providerBaseUrlAria", {
                          provider: activeApiProvider.label,
                        })}
                        className={styles.input}
                        value={activeApiDraft.baseUrl}
                        onChange={(e) =>
                          patchApiDraft(apiPreset, { baseUrl: e.target.value })
                        }
                      />
                    </label>
                  )}
                </div>

                <p className="muted" id="desktop-api-key-help">
                  {keyIssue && <strong>{t(keyIssue)} </strong>}
                  {t("apiTestHint")} {variant === "settings" && t("apiEnableHint")}
                </p>
                <div className={styles.actionsRow}>
                  <div className={styles.actionGroup}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={saving || Boolean(testingTarget) || Boolean(keyIssue)}
                      data-desktop-test-btn="api"
                      onClick={() => void testApiPreset(apiPreset)}
                    >
                      {testingTarget === "api" ? (
                        <LoaderCircle
                          size={14}
                          className="animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <PlugZap size={14} aria-hidden="true" />
                      )}
                      {t("testConnectionBtn")}
                    </button>
                    {testingTarget === "api" && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => abortRef.current?.abort()}
                      >
                        <X size={14} aria-hidden="true" />
                        {t("cancel")}
                      </button>
                    )}
                  </div>
                  {variant === "settings" && (
                    <button
                      type="button"
                      className="primary"
                      disabled={saving || Boolean(testingTarget) || Boolean(keyIssue)}
                      data-desktop-apply-btn="api"
                      onClick={() => void applyApiOrOllama()}
                    >
                      {saving ? t("saving") : t("saveEnableApiBtn")}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <p className="muted">{t("loadingPresets")}</p>
            )}
            {statusBlock}
          </div>
        </>
      )}
    </div>
  );
}
