import {modelRoutingConfig,type ModelRole,type ModelRoutingConfig} from "@/shared/model-routing";
import "../desktop/runtime";
import { outboundFetch, outboundUrl, publicUrl } from "../outbound";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import {
  deepSeekFlash,
  modelDisplayName,
  modelId,
  providerDisplayNames,
} from "@/components/steward/chat-contract";
import type { Locale } from "@/i18n/core/locale";
import { abortable } from "../connectors/types";

export { modelDisplayName };

export const AI_PROVIDER_IDS = ["deepseek", "openai", "gemini"] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];
export type AiRole = ModelRole;

export interface AiProviderDefinition {
  id: AiProviderId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  availableModels: string[];
}

export const AI_PROVIDERS: readonly AiProviderDefinition[] = [
  {
    id: "deepseek",
    label: providerDisplayNames.deepseek,
    baseUrl: "https://api.deepseek.com",
    defaultModel: deepSeekFlash,
    availableModels: [deepSeekFlash, "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"],
  },
  {
    id: "openai",
    label: providerDisplayNames.openai,
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o",
    availableModels: ["gpt-4o", "gpt-4.1", "gpt-5", "o3-mini"],
  },
  {
    id: "gemini",
    label: providerDisplayNames.gemini,
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-pro",
    availableModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
];

const providerById = new Map<string, AiProviderDefinition>(
  AI_PROVIDERS.map((provider) => [provider.id, provider]),
);

export function getProviderDefinition(id: string): AiProviderDefinition | undefined {
  return providerById.get(id);
}

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === "string" && providerById.has(value);
}

const providerIdSchema = z.enum(AI_PROVIDER_IDS);

const storedProviderSchema = z.object({
  apiKey: z.string().optional(),
  keyBaseUrl: z.string().optional(),
  baseUrl: z.string().optional(),
  model: z.string().optional(),
  customModels: z.array(z.string()).optional(),
  discoveredModels: z.array(z.string()).optional(),
});

const storedConfigSchema = z.object({
  routing:modelRoutingConfig.optional(),
  activeChatProvider: providerIdSchema.optional(),
  activeChatModel: z.string().optional(),
  activeReaderProvider: providerIdSchema.optional(),
  activeReaderModel: z.string().optional(),
  providers: z.record(z.string(), storedProviderSchema).optional(),
});

type StoredProviderConfig = z.infer<typeof storedProviderSchema>;

interface InternalModelsConfig {
  routing?:ModelRoutingConfig;
  activeChatProvider?: AiProviderId;
  activeChatModel?: string;
  activeReaderProvider?: AiProviderId;
  activeReaderModel?: string;
  providers: Partial<Record<AiProviderId, StoredProviderConfig>>;
}

export interface PublicProviderStatus {
  id: AiProviderId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  availableModels: string[];
  hasKey: boolean;
  maskedKey: string | null;
  source: "saved" | "env" | "none";
  configured: boolean;
}

export interface PublicActiveModel {
  provider: AiProviderId;
  model: string;
  label: string;
}

export interface PublicModelsPayload {
  activeChat: PublicActiveModel;
  activeReader: PublicActiveModel;
  providers: PublicProviderStatus[];
}

export interface ResolvedAiRuntime {
  provider: AiProviderId;
  providerLabel: string;
  modelLabel: string;
  model: string;
  baseUrl: string;
  apiKey: string | undefined;
}

export interface ProviderUpdateInput {
  id: AiProviderId;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  clearKey?: boolean;
  // Credential forms require a usable key. Metadata-only edits and removal do not.
  requireKey?: boolean;
}

export interface ModelsUpdateInput {
  allowPlaintextDev?: boolean;
  activeChatProvider?: AiProviderId;
  activeChatModel?: string;
  activeReaderProvider?: AiProviderId;
  activeReaderModel?: string;
  providerUpdate?: ProviderUpdateInput;
}

export interface ModelTestInput {
  provider: AiProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface ModelTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  message: string;
}

export class ModelConfigError extends Error {}

export function getModelsDataDir(): string {
  const custom = process.env.FOLIO_DATA_DIR?.trim();
  return custom
    ? resolve(/*turbopackIgnore: true*/ custom)
    : join(/*turbopackIgnore: true*/ process.cwd(), "data");
}

export function getModelsConfigPath(): string {
  return join(getModelsDataDir(), "ai-models.json");
}

export function maskApiKey(apiKey: string | null | undefined): string | null {
  const trimmed = apiKey?.trim();
  if (!trimmed) return null;
  if (trimmed.length<8) return "••••";
  return (trimmed.startsWith("sk-")?"sk-":"")+"••••"+trimmed.slice(-4);
}

function readRawConfig(): InternalModelsConfig {
  const file = getModelsConfigPath();
  if (!existsSync(file)) return { providers: {} };
  try {
    const parsed = storedConfigSchema.safeParse(
      JSON.parse(readFileSync(file, "utf8")) as unknown,
    );
    if (!parsed.success) return { providers: {} };
    const providers: InternalModelsConfig["providers"] = {};
    for (const id of AI_PROVIDER_IDS) {
      const entry = parsed.data.providers?.[id];
      if (!entry) continue;
      const clean: StoredProviderConfig = {};
      const native = globalThis.openfolio;
      if (native) {
        const saved = native.keys[id];
        if (saved && entry.keyBaseUrl === saved.keyBaseUrl) clean.apiKey = saved.apiKey;
      } else if (typeof entry.apiKey === "string" && entry.apiKey.trim()) {
        clean.apiKey = entry.apiKey.trim();
      }
      if (typeof entry.baseUrl === "string" && entry.baseUrl.trim()) {
        clean.baseUrl = entry.baseUrl
          .trim()
          .replace(/\/+$/, "");
      }
      if (typeof entry.model === "string" && entry.model.trim()) {
        clean.model = entry.model.trim();
      }
      if (entry.keyBaseUrl) clean.keyBaseUrl = entry.keyBaseUrl;
      if (entry.customModels) clean.customModels = entry.customModels;
      if (entry.discoveredModels) clean.discoveredModels = entry.discoveredModels;
      if (Object.keys(clean).length > 0) providers[id] = clean;
    }
    return {
      routing:parsed.data.routing,
      activeChatProvider: parsed.data.activeChatProvider,
      activeChatModel: parsed.data.activeChatModel?.trim() || undefined,
      activeReaderProvider: parsed.data.activeReaderProvider,
      activeReaderModel: parsed.data.activeReaderModel?.trim() || undefined,
      providers,
    };
  } catch {
    return { providers: {} };
  }
}

function writeSecuredConfig(config: InternalModelsConfig) {
  const file = getModelsConfigPath();
  mkdirSync(dirname(file), { recursive: true });
  const payload = {
    routing:config.routing,
    activeChatProvider: config.activeChatProvider,
    activeChatModel: config.activeChatModel,
    activeReaderProvider: config.activeReaderProvider,
    activeReaderModel: config.activeReaderModel,
    providers: config.providers,
  };
  const tmpPath = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(payload, (key, value) => globalThis.openfolio && key === "apiKey" ? undefined : value, 2), { mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // The write mode already restricts the file on POSIX systems.
  }
  renameSync(tmpPath, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best-effort permission tightening after atomic rename.
  }
}

function genericKeyAttribution(): "openai" | "gemini" | "deepseek" {
  const base = (process.env.AI_BASE_URL?.trim() || "").toLowerCase();
  if (/openai\.com/.test(base)) return "openai";
  if (/googleapis\.com|generativelanguage|gemini/.test(base)) return "gemini";
  return "deepseek";
}

function envApiKeyFor(id: AiProviderId): string | undefined {
  if (id === "deepseek") {
    const specific = process.env.DEEPSEEK_API_KEY?.trim();
    if (specific) return specific;
    const generic = process.env.AI_API_KEY?.trim();
    if (generic && genericKeyAttribution() === "deepseek") return generic;
    return undefined;
  }
  if (id === "openai") {
    const specific = process.env.OPENAI_API_KEY?.trim();
    if (specific) return specific;
    const generic = process.env.AI_API_KEY?.trim();
    if (generic && genericKeyAttribution() === "openai") return generic;
    return undefined;
  }
  const specific =
    process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
  if (specific) return specific;
  const generic = process.env.AI_API_KEY?.trim();
  if (generic && genericKeyAttribution() === "gemini") return generic;
  return undefined;
}

function envBaseUrlFor(id: AiProviderId): string | undefined {
  const raw =
    id === "deepseek"
      ? process.env.AI_BASE_URL
      : id === "openai"
        ? process.env.OPENAI_BASE_URL
        : process.env.GEMINI_BASE_URL;
  const trimmed = raw?.trim().replace(/\/+$/, "");
  return trimmed || undefined;
}

function envModelFor(id: AiProviderId, role: AiRole): string | undefined {
  if (id === "deepseek") {
    if (role === "reader") {
      return (
        process.env.AI_MODEL_STRONG?.trim() ||
        process.env.AI_MODEL?.trim() ||
        process.env.AI_MODEL_FAST?.trim() ||
        undefined
      );
    }
    if (role === "scorer") {
      return (
        process.env.AI_MODEL_FAST?.trim() ||
        process.env.AI_MODEL?.trim() ||
        process.env.AI_MODEL_STRONG?.trim() ||
        undefined
      );
    }
    return (
      process.env.AI_MODEL?.trim() ||
      process.env.AI_MODEL_FAST?.trim() ||
      process.env.AI_MODEL_STRONG?.trim() ||
      undefined
    );
  }
  if (id === "openai") {
    return (
      process.env.OPENAI_MODEL?.trim() ||
      (genericKeyAttribution() === "openai"
        ? process.env.AI_MODEL?.trim()
        : undefined) ||
      undefined
    );
  }
  return (
    process.env.GEMINI_MODEL?.trim() ||
    (genericKeyAttribution() === "gemini"
      ? process.env.AI_MODEL?.trim()
      : undefined) ||
    undefined
  );
}

function effectiveKey(
  config: InternalModelsConfig,
  id: AiProviderId,
): { apiKey: string | undefined; source: "saved" | "env" | "none" } {
  const saved = config.providers[id]?.apiKey?.trim();
  const endpoint = effectiveBaseUrl(config, id);
  const record = config.providers[id];
  const envEndpoint = envBaseUrlFor(id) ?? getProviderDefinition(id)!.baseUrl;
  const savedEndpoint = record?.keyBaseUrl ?? record?.baseUrl ?? getProviderDefinition(id)!.baseUrl;
  if (saved && comparableUrl(savedEndpoint) === comparableUrl(endpoint))
    return { apiKey: saved, source: "saved" };
  const env = envApiKeyFor(id);
  if (env && comparableUrl(envEndpoint) === comparableUrl(endpoint))
    return { apiKey: env, source: "env" };
  return { apiKey: undefined, source: "none" };
}

function effectiveBaseUrl(
  config: InternalModelsConfig,
  id: AiProviderId,
): string {
  return (
    config.providers[id]?.baseUrl?.trim().replace(/\/+$/, "") ||
    envBaseUrlFor(id) ||
    getProviderDefinition(id)!.baseUrl
  );
}

export function inferProviderFromModel(
  model: string | null | undefined,
): AiProviderId | undefined {
  const value = model?.trim().toLowerCase();
  if (!value) return undefined;
  if (value.startsWith("deepseek")) return "deepseek";
  if (value.startsWith("gemini")) return "gemini";
  if (value.startsWith("gpt-") || /^o\d/.test(value) || value.startsWith("chatgpt"))
    return "openai";
  for (const provider of AI_PROVIDERS) {
    if (provider.availableModels.some((m) => m.toLowerCase() === value)) {
      return provider.id;
    }
  }
  return undefined;
}

export function modelCompatibleWithProvider(
  model: string,
  provider: AiProviderId,
): boolean {
  const inferred = inferProviderFromModel(model);
  return !inferred || inferred === provider || availableModels(readRawConfig(), provider).includes(model);
}

function validModel(model: string) {
  const parsed = modelId.safeParse(model);
  if (!parsed.success) throw new ModelConfigError("模型 ID 格式无效或过长");
  return parsed.data;
}

function availableModels(config: InternalModelsConfig, provider: AiProviderId) {
  const stored = config.providers[provider];
  return [...new Set([
    ...getProviderDefinition(provider)!.availableModels,
    ...(stored?.discoveredModels ?? []),
    ...(stored?.customModels ?? []),
    stored?.model,
    envModelFor(provider, "chat"),
    envModelFor(provider, "reader"),
    config.activeChatProvider === provider ? config.activeChatModel : undefined,
    config.activeReaderProvider === provider ? config.activeReaderModel : undefined,
  ].filter((model): model is string => Boolean(model)))];
}

function rememberModel(config: InternalModelsConfig, provider: AiProviderId, model: string) {
  const stored = (config.providers[provider] ??= {});
  if (!getProviderDefinition(provider)!.availableModels.includes(model)) {
    stored.customModels = [...new Set([...(stored.customModels ?? []), model])];
  }
}

function comparableUrl(value: string) {
  return URL.parse(value)?.href.replace(/\/+$/, "") ?? value;
}

function normalizedBaseUrl(value: string) {
  try {
    const url = outboundUrl(value, { localModel: true });
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error();
    }
    return url.href.replace(/\/+$/, "");
  } catch {
    throw new ModelConfigError("Base URL 必须是无凭据、查询参数及片段的 HTTP 或 HTTPS 地址");
  }
}

function assertKeyDestination(config: InternalModelsConfig, key: string, endpoint: string) {
  const target = comparableUrl(endpoint);
  for (const id of AI_PROVIDER_IDS) {
    const saved = config.providers[id];
    const defaultEndpoint = getProviderDefinition(id)!.baseUrl;
    if ((key === saved?.apiKey && target !== comparableUrl(saved.keyBaseUrl ?? saved.baseUrl ?? defaultEndpoint)) ||
        (key === envApiKeyFor(id) && target !== comparableUrl(envBaseUrlFor(id) ?? defaultEndpoint))) {
      throw new ModelConfigError("此 API Key 已绑定其他模型地址，请填写新地址的 API Key");
    }
  }
}

function roleConfigKey(role: AiRole): "chat" | "reader" {
  return role === "reader" ? "reader" : "chat";
}

function activeProviderForRole(
  config: InternalModelsConfig,
  role: AiRole,
): { provider: AiProviderId; explicit: boolean } {
  const key = roleConfigKey(role);
  const configured =
    key === "reader" ? config.activeReaderProvider : config.activeChatProvider;
  if (configured) return { provider: configured, explicit: true };
  const withKey = AI_PROVIDER_IDS.find(
    (id) => effectiveKey(config, id).apiKey !== undefined,
  );
  if (withKey) return { provider: withKey, explicit: false };
  return { provider: "deepseek", explicit: false };
}

function roleSavedModel(
  config: InternalModelsConfig,
  role: AiRole,
): string | undefined {
  return role === "reader" ? config.activeReaderModel : config.activeChatModel;
}

function effectiveModelFor(
  config: InternalModelsConfig,
  provider: AiProviderId,
  role: AiRole,
): string {
  const roleModel = roleSavedModel(config, role);
  if (roleModel) {
    return roleModel;
  }
  const providerModel = config.providers[provider]?.model;
  if (providerModel) {
    return providerModel;
  }
  return (
    envModelFor(provider, role) || getProviderDefinition(provider)!.defaultModel
  );
}

function activeModelInfo(
  config: InternalModelsConfig,
  role: "chat" | "reader",
): PublicActiveModel {
  const { provider } = activeProviderForRole(config, role);
  const model=effectiveModelFor(config, provider, role);
  return {
    provider,
    model,
    label: modelDisplayName(model),
  };
}

export function getModelsPayload(): PublicModelsPayload {
  const config = readRawConfig();
  const providers: PublicProviderStatus[] = AI_PROVIDERS.map((definition) => {
    const keyInfo = effectiveKey(config, definition.id);
    return {
      id: definition.id,
      label: definition.label,
      baseUrl: publicUrl(effectiveBaseUrl(config, definition.id))?.replace(/\/+$/, "") ?? definition.baseUrl,
      defaultModel: config.providers[definition.id]?.model ?? definition.defaultModel,
      availableModels: availableModels(config, definition.id),
      hasKey: keyInfo.apiKey !== undefined,
      maskedKey: globalThis.openfolio && keyInfo.apiKey ? "••••" : maskApiKey(keyInfo.apiKey),
      source: keyInfo.source,
      configured: keyInfo.apiKey !== undefined,
    };
  });
  return {
    activeChat: activeModelInfo(config, "chat"),
    activeReader: activeModelInfo(config, "reader"),
    providers,
  };
}

function prepareModelsConfig(input: ModelsUpdateInput, locale?: Locale) {
  const config = readRawConfig();
  if (input.providerUpdate) {
    const update = input.providerUpdate;
    const current: StoredProviderConfig = {
      ...(config.providers[update.id] ?? {}),
    };
    const previousUrl = effectiveBaseUrl(config, update.id);
    if (update.clearKey) {
      delete current.apiKey;
      delete current.keyBaseUrl;
    } else if (update.apiKey !== undefined) {
      const key = update.apiKey.trim();
      if (!key) throw new ModelConfigError("API Key 不能为空");
      if (key.length > 4096) throw new ModelConfigError("API Key 过长");
      current.apiKey = key;
    }
    if (update.baseUrl !== undefined) {
      if (update.baseUrl.trim()) {
        current.baseUrl = normalizedBaseUrl(update.baseUrl.trim());
      } else {
        delete current.baseUrl;
      }
    }
    const newUrl = current.baseUrl ?? envBaseUrlFor(update.id) ?? getProviderDefinition(update.id)!.baseUrl;
    if (!update.clearKey && update.apiKey !== undefined) {
      current.keyBaseUrl = normalizedBaseUrl(newUrl);
      assertKeyDestination(config, current.apiKey!, current.keyBaseUrl);
    } else if (comparableUrl(previousUrl) !== comparableUrl(newUrl)) {
      delete current.apiKey;
      delete current.keyBaseUrl;
    }
    if (update.model !== undefined) {
      const model = update.model.trim();
      if (model) current.model = validModel(model);
      else delete current.model;
    }
    if (Object.keys(current).length > 0) {
      config.providers[update.id] = current;
    } else {
      delete config.providers[update.id];
    }
    if (update.requireKey && !effectiveKey(config, update.id).apiKey) {
      throw new ModelConfigError(locale === "en-US"
        ? "Enter a key for this address before saving." : "请先填写该地址的 API 密钥再保存。");
    }
    if (current.model) rememberModel(config, update.id, current.model);
    // Propagate an updated provider model to roles already pinned to it.
    const chatProvider = config.activeChatProvider ?? activeProviderForRole(config, "chat").provider;
    const readerProvider = config.activeReaderProvider ?? activeProviderForRole(config, "reader").provider;
    if (update.model !== undefined) {
      if (input.activeChatModel === undefined && chatProvider === update.id) {
        config.activeChatModel = update.model.trim() || undefined;
      }
      if (input.activeReaderModel === undefined && readerProvider === update.id) {
        config.activeReaderModel = update.model.trim() || undefined;
      }
    }
  }

  if (input.activeChatProvider !== undefined) {
    if (
      config.activeChatProvider !== undefined &&
      config.activeChatProvider !== input.activeChatProvider &&
      input.activeChatModel === undefined
    ) {
      config.activeChatModel = undefined;
    }
    config.activeChatProvider = input.activeChatProvider;
  }
  if (input.activeChatModel !== undefined) {
    config.activeChatModel = validModel(input.activeChatModel);
    config.activeChatProvider ??= activeProviderForRole(config, "chat").provider;
    rememberModel(config, config.activeChatProvider, config.activeChatModel);
  }
  if (input.activeReaderProvider !== undefined) {
    if (
      config.activeReaderProvider !== undefined &&
      config.activeReaderProvider !== input.activeReaderProvider &&
      input.activeReaderModel === undefined
    ) {
      config.activeReaderModel = undefined;
    }
    config.activeReaderProvider = input.activeReaderProvider;
  }
  if (input.activeReaderModel !== undefined) {
    config.activeReaderModel = validModel(input.activeReaderModel);
    config.activeReaderProvider ??= activeProviderForRole(config, "reader").provider;
    rememberModel(config, config.activeReaderProvider, config.activeReaderModel);
  }

  // Persist fully resolved active selections so the stored file is self-describing.
  // An untouched role stays on the DeepSeek default instead of freezing an
  // auto-detected provider just because a key was saved for another provider.
  const activeChatProvider = config.activeChatProvider ?? "deepseek";
  const activeReaderProvider = config.activeReaderProvider ?? "deepseek";
  config.activeChatProvider = activeChatProvider;
  config.activeChatModel = effectiveModelFor(config, activeChatProvider, "chat");
  config.activeReaderProvider = activeReaderProvider;
  config.activeReaderModel = effectiveModelFor(
    config,
    activeReaderProvider,
    "reader",
  );
  return config;
}

export function updateModelsConfig(input: ModelsUpdateInput, locale?: Locale) {
  if (globalThis.openfolio && input.providerUpdate) throw new ModelConfigError("请通过系统凭据库更新");
  if (!globalThis.openfolio && input.providerUpdate?.apiKey?.trim() && input.allowPlaintextDev !== true) {
    throw new ModelConfigError(
      "自托管 Web 模式默认禁止静默明文落盘 API 密钥，请使用环境变量、桌面端系统钥匙串，或在界面勾选确认后重试",
    );
  }
  writeSecuredConfig(prepareModelsConfig(input, locale));
  return getModelsPayload();
}

export async function saveModels(input: ModelsUpdateInput, locale?: Locale) {
  const native = globalThis.openfolio;
  if (!native || !input.providerUpdate) {
    const saved = updateModelsConfig(input, locale);
    if (!native && input.providerUpdate?.apiKey?.trim() && !input.providerUpdate.clearKey)
      return { ...saved, plaintextDevWarning: true };
    return saved;
  }
  const config = prepareModelsConfig(input, locale);
  const id = input.providerUpdate.id;
  const item = config.providers[id];
  const key = item?.apiKey && item.keyBaseUrl ? {apiKey:item.apiKey,keyBaseUrl:item.keyBaseUrl} : null;
  if (key?.apiKey !== native.keys[id]?.apiKey || input.providerUpdate.clearKey) {
    try { await native.persist(id,key); }
    catch { throw new ModelConfigError("系统凭据库不可用，未保存密钥"); }
    if(key) native.keys[id]=key;
    else delete native.keys[id];
  }
  writeSecuredConfig(config);
  return getModelsPayload();
}

export function resolveModelRuntime(override?: {
  provider?: string;
  model?: string;
  role?: AiRole;
}): ResolvedAiRuntime {
  const config = readRawConfig();
  const role: AiRole = override?.role ?? "chat";
  const modelOverride = override?.model?.trim() || undefined;

  let provider: AiProviderId | undefined;
  if (override?.provider !== undefined && override.provider.trim() !== "") {
    const normalized = override.provider.trim().toLowerCase();
    if (!isAiProviderId(normalized)) {
      throw new ModelConfigError(`未知的 AI 提供商：${override.provider}`);
    }
    provider = normalized;
  }

  const activeRoleProvider = activeProviderForRole(config, role).provider;
  if (!provider && modelOverride) {
    const readerProvider = activeProviderForRole(config, "reader").provider;
    // Legacy reader calls pass the resolved strong model without a role.
    if (!override?.role && effectiveModelFor(config, readerProvider, "reader") === modelOverride) {
      provider = readerProvider;
    }
    provider ??= [activeRoleProvider, ...AI_PROVIDER_IDS].find((id) =>
      availableModels(config, id).includes(modelOverride),
    ) ?? inferProviderFromModel(modelOverride);
  }
  if (!provider) provider = activeRoleProvider;

  let model: string;
  if (modelOverride) {
    model = modelOverride;
  } else if (provider === activeRoleProvider) {
    model = effectiveModelFor(config, provider, role);
  } else {
    const providerModel = config.providers[provider]?.model;
    if (providerModel) {
      model = providerModel;
    } else {
      model = envModelFor(provider, role) || getProviderDefinition(provider)!.defaultModel;
    }
  }

  const disabled = process.env.FOLIO_DISABLE_LLM === "1";
  return {
    provider,
    providerLabel: modelDisplayName(model),
    modelLabel: modelDisplayName(model),
    model,
    baseUrl: effectiveBaseUrl(config, provider),
    apiKey: disabled ? undefined : effectiveKey(config, provider).apiKey,
  };
}

const discoveryLimit = 500;
const discoveryBytes = 1024 * 1024;

async function readDiscoveredModels(response: Response, signal: AbortSignal, keys: string[]) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await abortable(signal, () => reader.read());
      if (done) break;
      size += value.byteLength;
      if (size > discoveryBytes) return null;
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const { data } = z.object({ data: z.array(z.unknown()) })
    .parse(JSON.parse(Buffer.concat(chunks, size).toString("utf8")));
  if (data.length > discoveryLimit) return null;
  const entrySchema = z.object({ id: modelId });
  return [...new Set(data.flatMap((entry) => {
    const parsed = entrySchema.safeParse(entry);
    if (!parsed.success || keys.some((key) => parsed.data.id.includes(key))) return [];
    return [parsed.data.id];
  }))];
}

export async function discoverProviderModels(
  input: Omit<ModelTestInput, "model">,
  options?: { signal?: AbortSignal },
) {
  const config = readRawConfig();
  const result = (ok: boolean, message: string) => ({ ok, message, models: getModelsPayload() });
  const { provider } = input;
  const configuredUrl = effectiveBaseUrl(config, provider);
  const savedKey = effectiveKey(config, provider).apiKey;
  const overrideKey = input.apiKey?.trim();
  const key = overrideKey || savedKey;
  if (process.env.FOLIO_DISABLE_LLM === "1") return result(false, "离线模式下无法拉取 API 模型");
  if (!key) return result(false, "请先配置 API Key");
  const baseUrl = normalizedBaseUrl(input.baseUrl?.trim() || configuredUrl);
  if (!overrideKey && baseUrl !== normalizedBaseUrl(configuredUrl)) {
    return result(false, "使用临时 Base URL 时，请同时填写该地址的 API Key");
  }
  if (overrideKey) assertKeyDestination(config, overrideKey, baseUrl);
  const keys = [...AI_PROVIDER_IDS.map((id) => effectiveKey(config, id).apiKey), key]
    .filter((value): value is string => Boolean(value));
  const timeout = AbortSignal.timeout(10_000);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let models: string[] | null;
  try {
    const response = await abortable(signal, () => outboundFetch(`${baseUrl}/models`, {
      headers: { authorization: `Bearer ${key}` },
      redirect: "error",
      cache: "no-store",
      signal,
    }, { localModel: true }));
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403)
        return result(false, "API Key 无效或没有模型列表权限，请检查配置");
      if (response.status === 429)
        return result(false, "API 请求已达限额或频率上限，请稍后重试");
      return result(false, `拉取模型失败（HTTP ${response.status}）`);
    }
    models = await readDiscoveredModels(response, signal, keys);
  } catch (error) {
    return result(false, timeout.aborted || (error instanceof Error && error.name === "TimeoutError")
      ? "拉取模型超时，请稍后重试"
      : "无法读取供应商模型列表，请检查 Base URL 或网络连接");
  }
  if (models === null) return result(false, "供应商模型列表超出大小限制");
  if (models.length === 0) return result(false, "供应商未返回可用的模型 ID");

  // Discovery can overlap a settings save. Merge into the current file only once the request completes.
  const latest = readRawConfig();
  if (!overrideKey && (effectiveKey(latest, provider).apiKey !== savedKey ||
      effectiveBaseUrl(latest, provider) !== configuredUrl)) {
    return result(false, "供应商配置已更新，请重新拉取模型");
  }
  (latest.providers[provider] ??= {}).discoveredModels = models;
  writeSecuredConfig(latest);
  return result(true, `已拉取 ${models.length} 个模型`);
}

export async function testProviderConnection(
  input: ModelTestInput,
  options?: { fetchImpl?: typeof fetch; signal?: AbortSignal; locale?: Locale },
): Promise<ModelTestResult> {
  const en = options?.locale === "en-US";
  const definition = getProviderDefinition(input.provider);
  if (!definition) {
    throw new ModelConfigError(`未知的 AI 提供商：${String(input.provider)}`);
  }
  const runtime = resolveModelRuntime({
    provider: input.provider,
    model: input.model,
  });
  const overrideKey = input.apiKey?.trim();
  const apiKey = overrideKey || runtime.apiKey;
  const requestedModel = input.model?.trim() || runtime.model;
  const model = apiKey && requestedModel.includes(apiKey) ? (en ? "[hidden]" : "[已隐藏]") : requestedModel;
  const startedAt = Date.now();
  const result = (ok: boolean, message: string) => ({
    ok,
    latencyMs: Math.max(0, Date.now() - startedAt),
    model,
    message,
  });
  let baseUrl: string;
  try {
    baseUrl = normalizedBaseUrl(input.baseUrl?.trim() || runtime.baseUrl);
    if (overrideKey) assertKeyDestination(readRawConfig(), overrideKey, baseUrl);
    if (!overrideKey && baseUrl !== normalizedBaseUrl(runtime.baseUrl))
      return result(false, en ? "Enter an API key for the new Base URL." : "使用临时 Base URL 时，请同时填写该地址的 API Key");
  } catch {
    return result(false, en ? "Check the Base URL and the key for this address." : "请检查 Base URL 和该地址对应的密钥。");
  }

  if (process.env.FOLIO_DISABLE_LLM === "1") {
    return result(false, en ? "Offline mode is on. No test was sent." : "离线模式下不会发送请求，连接状态未知");
  }

  if (!apiKey) {
    return result(false, en ? "Enter an API key to test this connection." : `未配置 ${definition.label} API Key`);
  }

  const timeout = AbortSignal.timeout(10_000);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const response = await outboundFetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: requestedModel,
        temperature: 0,
        max_tokens: 1,
        messages: [{ role: "user", content: "Reply OK" }],
      }),
      signal,
    }, { localModel: true }, options?.fetchImpl);
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    if (response.ok) return result(true, en ? "API responded" : "API 已响应");
    const status = response.status;
    if (status === 401 || status === 403) return result(false, en
      ? `Access denied (HTTP ${status}). Check the API key and model access.`
      : `访问被拒绝（HTTP ${status}）。请检查 API 密钥和模型权限。`);
    return result(false, en ? `API request failed (HTTP ${status}).` : `API 请求失败（HTTP ${status}）。`);
  } catch (error) {
    if (options?.signal?.aborted) return result(false, en ? "Test cancelled." : "已取消连通测试。");
    if (timeout.aborted || (error instanceof Error && error.name === "TimeoutError"))
      return result(false, en ? "API request timed out. Retry later." : "API 请求超时，请稍后重试。");
    return result(false, en ? "Check the Base URL and network connection." : "连接失败，请检查 Base URL 或网络连接");
  }
}

export function webRouting() {
  return readRawConfig().routing;
}

// Legacy clients use chat and reader for deep work. Fast always follows its own route.
export function syncRouting(config: ModelRoutingConfig) {
  const { channel, model } = config.deep;
  const provider = channel.replace(/_api$/, "");
  const web = !globalThis.openfolio;
  if (isAiProviderId(provider) && channel.endsWith("_api")) {
    const resolved = model || resolveModelRuntime({ provider, role: "reader" }).model;
    const next = prepareModelsConfig({
      activeChatProvider: provider,
      activeReaderProvider: provider,
      activeChatModel: resolved,
      activeReaderModel: resolved,
    });
    if (web) next.routing = config;
    writeSecuredConfig(next);
  } else if (web) {
    writeSecuredConfig({ ...readRawConfig(), routing: config });
  }
}
