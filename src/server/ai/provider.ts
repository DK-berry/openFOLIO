import type { OutputContext } from "@/i18n/core/locale";
import { type ModelEndpointRef, tier } from "@/shared/model-routing";
import { webRouting } from "./models";
import {
  desktopModel,
  selected,
  desktopRouting,
  selectionFor,
  type Selection,
} from "../desktop/runtime";
import { complete } from "../desktop/accounts";
import { outboundFetch, readBounded } from "../outbound";
import { AsyncLocalStorage } from "node:async_hooks";
import { abortable } from "../connectors/types";
import { z } from "zod";
import { resolveModelRuntime, type AiProviderId, type AiRole } from "./models";

export type { AiProviderId, AiRole };

export interface ResolvedAiConfig {
  selection?: Selection;
  effort?: ModelEndpointRef["effort"];
  provider: AiProviderId | "ollama";
  providerLabel: string;
  modelLabel: string;
  model: string;
  baseUrl: string;
  apiKey: string | undefined;
}

/**
 * Resolve the effective AI endpoint/key/model for a role or explicit override.
 * Falls back cleanly to `.env.private` when no local `data/ai-models.json` entry exists.
 */
export function resolveAiConfig(override?: {
  channel?: ModelEndpointRef["channel"];
  effort?: ModelEndpointRef["effort"];
  provider?: string;
  model?: string;
  role?: AiRole;
}): ResolvedAiConfig {
  const role = override?.role ?? "chat";
  if (process.env.FOLIO_DISABLE_LLM === "1")
    return { ...resolveModelRuntime(override), apiKey: undefined };
  const route = globalThis.openfolio ? desktopRouting() : webRouting();
  const ref = override?.channel
    ? {
        channel: override.channel,
        effort: override.effort,
        model: override.model ?? "",
      }
    : override?.provider
      ? undefined
      : route?.[route.unified ? "deep" : tier(role)];
  if (!ref)
    return (!override?.provider && desktopModel()) || resolveModelRuntime(override);
  const model = override?.model?.trim() || ref.model;
  const effort = override?.effort ?? ref.effort;
  const choice = selectionFor({ ...ref, model, effort });
  if (choice.mode !== "api") {
    const local = desktopModel(choice);
    if (!local) throw new Error("此模型通道需要桌面应用");
    return { ...local, effort };
  }
  return {
    ...resolveModelRuntime({
      role: tier(role) === "fast" ? "scorer" : role === "chat" ? "chat" : "reader",
      provider: ref.channel.replace(/_api$/, ""),
      model,
    }),
    effort,
  };
}

export function getAiConfig() {
  const disabled = process.env.FOLIO_DISABLE_LLM === "1";
  const scorer = resolveAiConfig({ role: "scorer" });
  const reader = resolveAiConfig({ role: "reader" });
  const apiKey = disabled ? undefined : (scorer.apiKey ?? reader.apiKey);
  return {
    apiKey,
    baseUrl:
      !disabled && scorer.apiKey === undefined && reader.apiKey
        ? reader.baseUrl
        : scorer.baseUrl,
    fastModel: scorer.model,
    strongModel: reader.model,
  };
}

// Tools that use the shared provider inherit the assistant's remaining budget.
export const aiRequestSignal = new AsyncLocalStorage<AbortSignal>();

export class AiUpstreamError extends Error {
  constructor(readonly status: number, readonly rejectedImage = false) {
    super("AI upstream request failed");
  }
}

export function aiFailureReason(error: unknown, signal: AbortSignal, output?: OutputContext) {
  const en = output?.locale === "en-US";
  const timeout = en ? "Request timed out" : "请求超时";
  if (signal.aborted)
    return signal.reason?.name === "TimeoutError" ? timeout : (en ? "Stopped" : "已手动停止");
  if (error instanceof Error && error.name === "TimeoutError") return timeout;
  if (error instanceof AiUpstreamError) {
    if (error.status === 401) return en ? "Invalid API key (401)" : "API Key 无效 (401)";
    if (error.status === 403) return en ? "Access denied (403)" : "上游拒绝访问 (403)";
    if (error.status === 429) return en ? "Rate limit reached (429)" : "上游限流 (429)";
    if (error.status === 408 || error.status === 504) return timeout;
    return en ? `Provider request failed (${error.status})` : `上游请求失败 (${error.status})`;
  }
  return en ? "Connection interrupted or invalid response" : "上游连接中断或返回异常";
}

// Decode incrementally so multibyte characters and SSE lines may span chunks.
export async function* streamLines(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await abortable(signal, () => reader.read());
      buffer += decoder.decode(value, { stream: !done });
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, "");
        buffer = buffer.slice(end + 1);
        yield line;
      }
      if (buffer.length > 1_000_000) throw new Error("AI stream line too large");
      if (done) {
        if (buffer) yield buffer;
        return;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const completion = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable().optional() }),
      }),
    )
    .min(1),
  usage: z.object({ total_tokens: z.int().nonnegative() }).optional(),
});

const MAX_RETRIES = 2;
const BASE_BACKOFF_MS = 300;
const MAX_BACKOFF_MS = 3_000;
const JITTER_MS = 100;

function fastRetryMode(): boolean {
  return (
    process.env.VITEST === "true" ||
    process.env.NODE_ENV === "test" ||
    process.env.FOLIO_FAST_RETRY === "1"
  );
}

function retryDelayMs(
  attempt: number,
  retryAfterHeader?: string | null,
  fast = false,
): number {
  if (fast) return 0;
  const backoff = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, attempt));
  const immediate =
    retryAfterHeader && /^\d+(?:\.\d+)?$/.test(retryAfterHeader.trim())
      ? Number(retryAfterHeader.trim()) * 1000
      : undefined;
  const base =
    immediate !== undefined && Number.isFinite(immediate)
      ? Math.min(MAX_BACKOFF_MS, Math.max(0, immediate))
      : backoff;
  return Math.min(MAX_BACKOFF_MS, base + Math.floor(Math.random() * JITTER_MS));
}

function isTransientFetchError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError" || error.name === "AbortError") return true;
  return /timeout|timed out|aborted|fetch failed|econnreset|network error/i.test(
    error.message,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class IncompleteStream extends Error {}
async function streamCompletion(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  emit: (delta: string) => void,
) {
  let content = "",
    tokens = 0,
    finished = false;
  try {
    for await (const line of streamLines(body, signal)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") {
        finished = true;
        break;
      }
      const chunk = JSON.parse(data);
      if (chunk.error) throw new IncompleteStream();
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) {
        if (choice.finish_reason !== "stop") throw new IncompleteStream();
        finished = true;
      }
      const delta = choice?.delta?.content;
      if (typeof delta === "string" && delta) {
        if (content.length + delta.length > 128_000) throw new IncompleteStream();
        content += delta;
        emit(delta);
      }
      if (
        Number.isSafeInteger(chunk.usage?.total_tokens) &&
        chunk.usage.total_tokens >= 0
      )
        tokens = chunk.usage.total_tokens;
    }
  } catch (error) {
    signal.throwIfAborted();
    if (content) throw new IncompleteStream();
    throw error;
  }
  if (!finished) throw new IncompleteStream();
  return { content, tokens };
}

type ClipImage = { mimeType: "image/png" | "image/webp"; bytes: Buffer };

async function postCompletion<T>(input: {
  image?: ClipImage;
  resolved?: ResolvedAiConfig;
  onDelta?: (text: string) => void;
  system?: string;
  prompt: string;
  model?: string;
  provider?: string;
  role?: AiRole;
  timeoutMs?: number;
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: boolean;
  parse: (content: string) => T;
}): Promise<{
  data: T;
  tokens: number;
  provider: AiProviderId | "ollama";
  model: string;
}> {
  const config =
    input.resolved ??
    resolveAiConfig({
      provider: input.provider,
      model: input.model,
      role: input.role,
    });
  if (!config.apiKey && !config.selection && config.provider !== "ollama")
    throw new Error("未配置 AI 密钥");
  const url = config.baseUrl + "/chat/completions";
  const messages: Array<{ role: string; content: string }> = [];
  if (input.system) {
    messages.push({ role: "system", content: input.system });
  }
  messages.push({ role: "user", content: input.prompt });
  const body = JSON.stringify({
    model: config.model,
    ...(config.effort && config.provider === "openai" && !config.selection
      ? { reasoning_effort: config.effort }
      : {}),
    temperature: input.temperature ?? 0,
    ...(input.onDelta ? { stream: true } : {}),
    ...(input.responseFormat ? { response_format: { type: "json_object" } } : {}),
    ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
    messages: input.image
      ? [...messages.slice(0, -1), {
          role: "user",
          content: [
            { type: "text", text: input.prompt },
            { type: "image_url", image_url: {
              url: `data:${input.image.mimeType};base64,${input.image.bytes.toString("base64")}`,
            } },
          ],
        }]
      : messages,
  });
  const fast = fastRetryMode();
  let lastError: unknown;
  const inherited = aiRequestSignal.getStore();
  const requestSignal =
    inherited && input.signal
      ? AbortSignal.any([inherited, input.signal])
      : (inherited ?? input.signal);
  const retries = requestSignal ? 0 : MAX_RETRIES;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const timeout = AbortSignal.timeout(input.timeoutMs ?? 30000);
    const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
    if (config.baseUrl.startsWith("https://cli.invalid/")) {
      if (input.image && config.selection?.mode !== "codex" && config.selection?.mode !== "agy")
        throw new AiUpstreamError(415, true);
      const answer = await complete(
        config.selection ?? selected(),
        messages.map((m) => m.role + "\n" + m.content).join("\n\n"),
        signal,
        input.onDelta,
        input.image,
      );
      return {
        data: input.parse(answer),
        tokens: 0,
        provider: config.provider,
        model: config.model,
      };
    }
    let response: Response;
    try {
      response = await abortable(signal, () =>
        outboundFetch(
          url,
          {
            method: "POST",
            headers: {
              ...(config.apiKey ? { authorization: "Bearer " + config.apiKey } : {}),
              "content-type": "application/json",
            },
            signal,
            body,
          },
          { localModel: true },
        ),
      );
    } catch (error) {
      lastError = error;
      if (attempt < retries && isTransientFetchError(error)) {
        const delay = retryDelayMs(attempt, undefined, fast);
        if (delay > 0) await sleep(delay);
        continue;
      }
      throw error;
    }
    if (!response.ok) {
      const status = response.status;
      // Generic 400s also cover invalid model options. Only a specific
      // rejection of image input is evidence about this adapter.
      let rejectedImage = false;
      if (input.image && [400, 415, 422].includes(status)) {
        const detail = await readBounded(response.body, 8192, signal).catch(() => null);
        rejectedImage = /(?:image|vision|multimodal).{0,60}(?:unsupported|not supported|not allowed)|(?:does not support|unsupported|cannot accept).{0,60}(?:image|vision|multimodal)|only supports text/i.test(
          detail?.toString("utf8") ?? "",
        );
      }
      lastError = new AiUpstreamError(status, rejectedImage);
      if (attempt < retries && (status === 429 || status >= 500)) {
        const delay = retryDelayMs(attempt, response.headers.get("retry-after"), fast);
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cancellation failures; the retry still proceeds.
        }
        if (delay > 0) await sleep(delay);
        continue;
      }
      void response.body?.cancel().catch(() => undefined);
      throw lastError;
    }
    if (
      input.onDelta &&
      response.body &&
      !response.headers.get("content-type")?.includes("application/json")
    ) {
      const { content, tokens } = await streamCompletion(
        response.body,
        signal,
        input.onDelta,
      );
      return {
        data: input.parse(content),
        tokens,
        provider: config.provider,
        model: config.model,
      };
    }
    const result = completion.parse(
      JSON.parse(
        (await readBounded(response.body, 8 * 1024 * 1024, signal)).toString("utf8"),
      ),
    );
    const tokens = result.usage?.total_tokens ?? 0;
    const parsed = input.parse(result.choices[0]!.message.content ?? "");
    return {
      data: parsed,
      tokens,
      provider: config.provider,
      model: config.model,
    };
  }
  throw lastError instanceof Error ? lastError : new Error("AI 请求失败");
}

export async function chatJson<T>(options: {
  image?: ClipImage;
  maxTokens?: number;
  resolved?: ResolvedAiConfig;
  onDelta?: (text: string) => void;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  model?: string;
  provider?: string;
  role?: AiRole;
  timeoutMs?: number;
  signal?: AbortSignal;
}) {
  const result = await postCompletion({
    image: options.image,
    maxTokens: options.maxTokens,
    system: options.system,
    prompt: options.prompt,
    model: options.model,
    provider: options.provider,
    role: options.role,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    onDelta: options.onDelta,
    resolved: options.resolved,
    responseFormat: true,
    parse: (content) => {
      const cleaned = content.trim().replace(/^```(?:json)?([\s\S]*)```$/i, "$1");
      return options.schema.parse(JSON.parse(cleaned));
    },
  });
  return {
    data: result.data,
    tokens: result.tokens,
  };
}

export async function chatText(options: {
  system?: string;
  prompt: string;
  model?: string;
  provider?: string;
  role?: AiRole;
  timeoutMs?: number;
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
}): Promise<{
  text: string;
  tokens: number;
  provider: AiProviderId | "ollama";
  model: string;
}> {
  const result = await postCompletion({
    system: options.system,
    prompt: options.prompt,
    model: options.model,
    provider: options.provider,
    role: options.role,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    temperature: options.temperature,
    maxTokens: options.maxTokens,
    parse: (content) => content.trim(),
  });
  return {
    text: result.data,
    tokens: result.tokens,
    provider: result.provider,
    model: result.model,
  };
}
