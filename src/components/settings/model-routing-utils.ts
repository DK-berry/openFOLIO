import type {
  ModelEndpointRef,
  ModelRoutingConfig,
} from "@/shared/model-routing";
import { ollamaProblem, type OllamaTagsState } from "@/shared/ollama";
import type { Locale } from "@/i18n/core/locale";
import type { ModelCapabilities } from "@/shared/model-capabilities";
import type { DesktopSnapshot } from "./desktop-ai-panel";
import type { z } from "zod";
import {
  modelDisplayName,
  type stewardModelsResponse,
} from "../steward/chat-contract";

export type ChannelId = ModelEndpointRef["channel"];
export type EffortLevel = NonNullable<ModelEndpointRef["effort"]>;

export const CHANNEL_META: Record<
  ChannelId,
  {
    label: string;
    labelEn: string;
    group: "account" | "api" | "local";
    supportsEffort: boolean;
    apiProviderId?: "deepseek" | "gemini" | "openai";
    accountId?: "agy" | "codex" | "gemini" | "claude";
  }
> = {
  agy: {
    label: "Google Antigravity",
    labelEn: "Google Antigravity",
    group: "account",
    supportsEffort: true,
    accountId: "agy",
  },
  codex: {
    label: "OpenAI Codex",
    labelEn: "OpenAI Codex",
    group: "account",
    supportsEffort: true,
    accountId: "codex",
  },
  gemini: {
    label: "Google Gemini CLI",
    labelEn: "Google Gemini CLI",
    group: "account",
    supportsEffort: false,
    accountId: "gemini",
  },
  claude: {
    label: "Anthropic Claude CLI",
    labelEn: "Anthropic Claude CLI",
    group: "account",
    supportsEffort: false,
    accountId: "claude",
  },
  deepseek_api: {
    label: "DeepSeek API",
    labelEn: "DeepSeek API",
    group: "api",
    supportsEffort: false,
    apiProviderId: "deepseek",
  },
  gemini_api: {
    label: "Google Gemini API",
    labelEn: "Google Gemini API",
    group: "api",
    supportsEffort: false,
    apiProviderId: "gemini",
  },
  openai_api: {
    label: "OpenAI 兼容 API",
    labelEn: "OpenAI-compatible API",
    group: "api",
    supportsEffort: true,
    apiProviderId: "openai",
  },
  ollama: {
    label: "本地 Ollama",
    labelEn: "Local Ollama",
    group: "local",
    supportsEffort: false,
  },
};

export function channelLabel(channel: ChannelId, locale: Locale = "zh-CN"): string {
  const meta = CHANNEL_META[channel];
  return locale === "en-US" ? meta.labelEn : meta.label;
}

export const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: "轻量",
  medium: "标准",
  high: "深度",
};

export const ORDERED_CHANNELS: readonly ChannelId[] = [
  "agy",
  "codex",
  "gemini",
  "claude",
  "deepseek_api",
  "gemini_api",
  "openai_api",
  "ollama",
];

export function formatEndpointLabel(
  ref: ModelEndpointRef,
  locale: Locale = "zh-CN",
): string {
  const meta = CHANNEL_META[ref.channel];
  const label = channelLabel(ref.channel, locale);
  const modelText = ref.model.trim()
    ? modelDisplayName(ref.model.trim())
    : ref.channel === "ollama"
      ? "llama3.2"
      : locale === "en-US"
        ? "Default model"
        : "默认模型";
  if (meta.group === "api") {
    return modelText;
  }
  if (!ref.model.trim()) return label;
  return `${label} · ${modelText}`;
}

export type { OllamaTagsState } from "@/shared/ollama";

export function describeEndpointReadiness(
  ref: ModelEndpointRef,
  desktop?: DesktopSnapshot | { desktop: false },
  models?: z.infer<typeof stewardModelsResponse>,
  ollamaStatus?: OllamaTagsState,
  locale: Locale = "zh-CN",
): { ready: boolean; text: string } {
  const en = locale === "en-US";
  const meta = CHANNEL_META[ref.channel];
  if (meta.group === "account") {
    if (!desktop || !desktop.desktop) {
      return { ready: false, text: en ? "Desktop app only" : "仅桌面应用可用" };
    }
    const acc = desktop.accounts.find((a) => a.id === meta.accountId);
    if (!acc?.installed) {
      return {
        ready: false,
        text: en ? "CLI not installed locally" : "本机未安装对应命令行",
      };
    }
    if (acc.authorized === false) {
      return {
        ready: false,
        text: en ? "Official sign-in required" : "待完成官方登录",
      };
    }
    return {
      ready: acc.authorized === true,
      text: acc.authorized === true
        ? (en ? "Installed · Signed in" : "已安装 · 已登录")
        : (en ? "Sign-in unknown. This tool did not provide a separate sign-in status." : "登录状态未知。此工具未提供独立的登录确认。"),
    };
  }
  if (ref.channel === "ollama") {
    if (!ollamaStatus) {
      return {
        ready: false,
        text: en ? "Checking local Ollama…" : "正在检测本机 Ollama…",
      };
    }
    const problem = ollamaProblem(ollamaStatus, ref.model, locale);
    if (problem) return { ready: false, text: problem };
    return {
      ready: true,
      text: en
        ? `Connected to Ollama (${ollamaStatus.models.length} ${ollamaStatus.models.length === 1 ? "model" : "models"})`
        : `已连接本机 Ollama（${ollamaStatus.models.length} 个模型）`,
    };
  }
  const provider = models?.providers.find((p) => p.id === meta.apiProviderId);
  if (!provider) {
    return {
      ready: false,
      text: en ? "Checking credentials…" : "正在读取凭据状态…",
    };
  }
  if (provider.configured) {
    return {
      ready: true,
      text: en ? "API key configured" : "已配置 API 密钥",
    };
  }
  return {
    ready: false,
    text: en ? "API key not configured" : "尚未填写 API 密钥",
  };
}

export function modelsForChannel(
  channel: ChannelId,
  desktop?: DesktopSnapshot | { desktop: false },
  models?: z.infer<typeof stewardModelsResponse>,
  agyModels?: readonly string[],
  ollamaModels?: readonly string[],
): string[] {
  const meta = CHANNEL_META[channel];
  if (meta.apiProviderId) {
    return (
      models?.providers.find((p) => p.id === meta.apiProviderId)
        ?.availableModels ?? []
    );
  }
  if (channel === "agy") {
    const fromDesktop =
      desktop && desktop.desktop
        ? (desktop.accounts.find((a) => a.id === "agy")?.models ?? [])
        : [];
    return [...new Set([...(agyModels ?? []), ...fromDesktop])];
  }
  if (channel === "ollama") {
    return [...new Set(ollamaModels ?? [])];
  }
  return [];
}

export function defaultModelForChannel(
  channel: ChannelId,
  models?: z.infer<typeof stewardModelsResponse>,
): string {
  const meta = CHANNEL_META[channel];
  if (meta.apiProviderId) {
    return (
      models?.providers.find((p) => p.id === meta.apiProviderId)
        ?.defaultModel ?? ""
    );
  }
  if (channel === "ollama") return "llama3.2";
  return "";
}

export function effectiveRoleEndpoint(
  routing: ModelRoutingConfig | undefined,
  tier: "fast" | "deep",
): ModelEndpointRef | null {
  if (!routing) return null;
  return routing.unified ? routing.deep : routing[tier];
}

export const checkReasons = {
  offline: "checkOffline", credentials: "checkKey", login: "checkLogin", auth: "checkAuth",
  missing: "checkMissing", timeout: "checkTimeout", unreachable: "checkUnreachable",
  rate: "checkRate", request: "checkRequest", cli: "checkCli", changed: "checkChanged",
  textMismatch: "checkBadText", imageMismatch: "checkBadImage", expired: "checkExpired",
  imageUnsupported: "checkAdapter", adapter: "checkAdapter",
} as const;

export function capabilityLabels(
  last: Pick<ModelCapabilities, "text" | "image" | "checkedAt" | "reason"> | undefined,
  textOnly: boolean,
) {
  const expired = last?.reason === "expired";
  const textLabel = last?.text === "verified" ? "checkText"
    : expired ? "checkTextExpired"
    : last?.checkedAt ? "checkTextUnknown" : "checkTextUntested";
  const imageLabel = last?.image === "verified" ? "checkImage"
    : last?.image === "unsupported" || textOnly ? "checkNoImage"
    : expired ? "checkImageExpired"
    : last?.text === "verified" ? "checkImageUnknown" : "checkImageUntested";
  return { textLabel, imageLabel } as const;
}
