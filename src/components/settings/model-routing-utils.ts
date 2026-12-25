import type {
  ModelEndpointRef,
  ModelRoutingConfig,
} from "@/shared/model-routing";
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
    group: "account" | "api" | "local";
    supportsEffort: boolean;
    apiProviderId?: "deepseek" | "gemini" | "openai";
    accountId?: "agy" | "codex" | "gemini" | "claude";
  }
> = {
  agy: {
    label: "Google Antigravity",
    group: "account",
    supportsEffort: true,
    accountId: "agy",
  },
  codex: {
    label: "OpenAI 账号",
    group: "account",
    supportsEffort: true,
    accountId: "codex",
  },
  gemini: {
    label: "Google Gemini CLI",
    group: "account",
    supportsEffort: false,
    accountId: "gemini",
  },
  claude: {
    label: "Anthropic Claude CLI",
    group: "account",
    supportsEffort: false,
    accountId: "claude",
  },
  deepseek_api: {
    label: "DeepSeek API",
    group: "api",
    supportsEffort: false,
    apiProviderId: "deepseek",
  },
  gemini_api: {
    label: "Google Gemini API",
    group: "api",
    supportsEffort: false,
    apiProviderId: "gemini",
  },
  openai_api: {
    label: "OpenAI 兼容 API",
    group: "api",
    supportsEffort: true,
    apiProviderId: "openai",
  },
  ollama: {
    label: "本地 Ollama",
    group: "local",
    supportsEffort: false,
  },
};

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

export function formatEndpointLabel(ref: ModelEndpointRef): string {
  const meta = CHANNEL_META[ref.channel];
  const modelText = ref.model.trim()
    ? modelDisplayName(ref.model.trim())
    : ref.channel === "ollama"
      ? "llama3.2"
      : "默认模型";
  if (meta.group === "api") {
    return modelText;
  }
  if (!ref.model.trim()) return meta.label;
  return `${meta.label} · ${modelText}`;
}

export type OllamaTagsState = {
  reachable: boolean;
  models: readonly string[];
};

export function describeEndpointReadiness(
  ref: ModelEndpointRef,
  desktop?: DesktopSnapshot | { desktop: false },
  models?: z.infer<typeof stewardModelsResponse>,
  ollamaStatus?: OllamaTagsState,
): { ready: boolean; text: string } {
  const meta = CHANNEL_META[ref.channel];
  if (meta.group === "account") {
    if (!desktop || !desktop.desktop) {
      return { ready: false, text: "仅桌面应用可用" };
    }
    const acc = desktop.accounts.find((a) => a.id === meta.accountId);
    if (!acc?.installed) return { ready: false, text: "本机未安装对应命令行" };
    if (acc.authorized === false) return { ready: false, text: "待完成官方登录" };
    return { ready: true, text: "已就绪 · 官方账号免密钥通道" };
  }
  if (ref.channel === "ollama") {
    if (!ollamaStatus) {
      return { ready: false, text: "正在检测本机 Ollama…" };
    }
    if (!ollamaStatus.reachable) {
      return {
        ready: false,
        text: "本机 Ollama 未启动（127.0.0.1:11434）",
      };
    }
    return {
      ready: true,
      text:
        ollamaStatus.models.length > 0
          ? `已连接本机 Ollama（${ollamaStatus.models.length} 个模型）`
          : "已连接本机 Ollama（请先拉取本地模型）",
    };
  }
  const provider = models?.providers.find((p) => p.id === meta.apiProviderId);
  if (!provider) return { ready: false, text: "正在读取凭据状态…" };
  if (provider.configured) {
    return {
      ready: true,
      text:
        desktop && desktop.desktop
          ? "已就绪 · 系统钥匙串加密保存"
          : "已就绪 · 本地配置生效",
    };
  }
  return { ready: false, text: "尚未填写 API 密钥" };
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
    return [...new Set(["llama3.2", ...(ollamaModels ?? [])])];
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
