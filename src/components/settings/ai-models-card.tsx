"use client";

import { DesktopSettings } from "./desktop";
import { useEffect, useState } from "react";
import {
  Check,
  Cpu,
  Eye,
  EyeOff,
  LoaderCircle,
  PlugZap,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import { z } from "zod";
import { type AiModelConfigItem, type AiModelProviderId } from "@/shared";
import { request, useResource } from "../api";
import { LoadError, Loading, useToast } from "../ui/feedback";
import {
  modelDisplayName,
  modelIdMaxLength,
  modelsDiscoveryResponse,
  stewardModelsResponse,
} from "../steward/chat-contract";
import styles from "./settings-cards.module.css";

const modelTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number(),
  model: z.string(),
  message: z.string(),
});

type ProviderDraft = {
  apiKey: string;
  baseUrl: string;
  model: string;
  customModel?: string;
  showKey: boolean;
};

type TestStatus = {
  ok: boolean;
  latencyMs: number;
  message: string;
};

function statusLabel(provider: AiModelConfigItem): {
  text: string;
  state: "ready" | "saved" | "none";
} {
  if (provider.source === "env") {
    return { text: "已就绪 · 系统配置", state: "ready" };
  }
  if (provider.source === "saved") {
    return { text: "已配置 · 本地保存", state: "saved" };
  }
  return { text: "未配置", state: "none" };
}

export function AiModelsCard() {
  const toast = useToast();
  const { data, error, mutate } = useResource("/api/models", stewardModelsResponse);

  const [drafts, setDrafts] = useState<
    Partial<Record<AiModelProviderId, ProviderDraft>>
  >({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testElapsedMs, setTestElapsedMs] = useState(0);
  const [discoveringId, setDiscoveringId] = useState<AiModelProviderId>();
  const [testResults, setTestResults] = useState<
    Partial<Record<AiModelProviderId, TestStatus>>
  >({});

  useEffect(() => {
    if (!testingId) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      setTestElapsedMs(Date.now() - started);
    }, 100);
    return () => window.clearInterval(timer);
  }, [testingId]);

  function getDraft(provider: AiModelConfigItem): ProviderDraft {
    const existing = drafts[provider.id];
    if (existing) return existing;
    return {
      apiKey: "",
      baseUrl: provider.baseUrl,
      model: provider.defaultModel,
      showKey: false,
    };
  }

  function updateDraft(
    provider: AiModelConfigItem,
    patch: Partial<ProviderDraft>,
  ) {
    const current = getDraft(provider);
    setDrafts((prev) => ({
      ...prev,
      [provider.id]: { ...current, ...patch },
    }));
  }

  async function saveProvider(provider: AiModelConfigItem) {
    if (savingId) return;
    const draft = getDraft(provider);
    setSavingId(provider.id);
    try {
      const updated = await request("/api/models", stewardModelsResponse, "PUT", {
        providerUpdate: {
          id: provider.id,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
          baseUrl: draft.baseUrl.trim(),
          model: draft.model,
        },
      });
      await mutate(updated, false);
      updateDraft(provider, { apiKey: "" });
      toast(`${provider.label} 配置已保存`);
    } catch (err) {
      toast(
        err instanceof Error ? err.message : `保存 ${provider.label} 配置失败`,
        true,
      );
    } finally {
      setSavingId(null);
    }
  }

  async function clearSavedKey(provider: AiModelConfigItem) {
    if (savingId) return;
    setSavingId(provider.id);
    try {
      const updated = await request("/api/models", stewardModelsResponse, "PUT", {
        providerUpdate: { id: provider.id, clearKey: true },
      });
      await mutate(updated, false);
      updateDraft(provider, { apiKey: "" });
      toast(`已清除 ${provider.label} 本地保存的 Key`);
    } catch {
      toast("清除 Key 失败，请重试", true);
    } finally {
      setSavingId(null);
    }
  }

  async function setRoleDefault(
    provider: AiModelConfigItem,
    role: "chat" | "reader",
  ) {
    if (savingId) return;
    const draft = getDraft(provider);
    setSavingId(`${provider.id}:${role}`);
    try {
      const payload =
        role === "chat"
          ? { activeChatProvider: provider.id, activeChatModel: draft.model }
          : {
              activeReaderProvider: provider.id,
              activeReaderModel: draft.model,
            };
      const updated = await request(
        "/api/models",
        stewardModelsResponse,
        "PUT",
        payload,
      );
      await mutate(updated, false);
      toast(
        role === "chat"
          ? `已将 ${provider.label} (${draft.model}) 设为助手默认`
          : `已将 ${provider.label} (${draft.model}) 设为精读默认`,
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : "切换默认模型失败", true);
    } finally {
      setSavingId(null);
    }
  }

  async function discoverModels(provider: AiModelConfigItem) {
    if (discoveringId) return;
    const draft = getDraft(provider);
    setDiscoveringId(provider.id);
    try {
      const result = await request("/api/models/discover", modelsDiscoveryResponse, "POST", {
        provider: provider.id,
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
      });
      await mutate(result.models, false);
      toast(result.message, !result.ok);
    } catch (error) {
      toast(error instanceof Error ? error.message : "拉取模型失败，请重试", true);
    } finally {
      setDiscoveringId(undefined);
    }
  }

  async function testProvider(provider: AiModelConfigItem) {
    if (testingId) return;
    const draft = getDraft(provider);
    setTestElapsedMs(0);
    setTestingId(provider.id);
    try {
      const res = await request(
        "/api/models/test",
        modelTestResultSchema,
        "POST",
        {
          provider: provider.id,
          model: draft.model,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
          ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
        },
      );
      setTestResults((prev) => ({
        ...prev,
        [provider.id]: {
          ok: res.ok,
          latencyMs: res.latencyMs,
          message: res.message,
        },
      }));
      toast(
        res.ok
          ? `${provider.label} 连通性正常（${res.latencyMs} ms）`
          : `${provider.label} 测试失败：${res.message}`,
        !res.ok,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "连通性测试失败";
      setTestResults((prev) => ({
        ...prev,
        [provider.id]: { ok: false, latencyMs: 0, message: msg },
      }));
      toast(msg, true);
    } finally {
      setTestingId(null);
    }
  }

  return (
    <section
      id="models"
      className={styles.hubSection}
      aria-label="AI 多模型配置中心"
      data-settings-models="true"
    >
      <div className={styles.sectionLead}>
        <h2>
          <Cpu aria-hidden="true" />
          AI 多模型配置中心
        </h2>
        <p className="muted">
          支持 DeepSeek、OpenAI GPT 与 Google Gemini 多模型自由切换。桌面版 API Key 由系统凭据库保管，仅用于所选服务的鉴权。
        </p>
      </div>

      <DesktopSettings
        onOpenOnboarding={() =>
          window.dispatchEvent(new Event("openfolio:open-onboarding"))
        }
      />
      {error ? (
        <LoadError retry={() => void mutate()} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <div className={styles.activeSummaryStrip}>
            <span className={styles.activeSummaryItem}>
              <Sparkles size={13} className="accent" />
              <span>当前助手默认：</span>
              <span className={styles.activeSummaryValue}>
                {data.activeChat.label} ({data.activeChat.model})
              </span>
            </span>
            <span className={styles.activeSummaryItem}>
              <span>当前精读默认：</span>
              <span className={styles.activeSummaryValue}>
                {data.activeReader.label} ({data.activeReader.model})
              </span>
            </span>
          </div>

          <div className={styles.providerGrid}>
            {data.providers.map((provider) => {
              const draft = getDraft(provider);
              const badge = statusLabel(provider);
              const isChatDefault = data.activeChat.provider === provider.id;
              const isReaderDefault =
                data.activeReader.provider === provider.id;
              const isSaving =
                savingId === provider.id ||
                savingId === `${provider.id}:chat` ||
                savingId === `${provider.id}:reader`;
              const isTesting = testingId === provider.id;
              const testRes = testResults[provider.id];

              return (
                <article
                  key={provider.id}
                  className={styles.providerCard}
                  data-model-provider-card={provider.id}
                >
                  <div className={styles.providerHeader}>
                    <div className={styles.providerTitleWrap}>
                      <h3 className={styles.providerName}>{provider.label}</h3>
                      <span
                        className={styles.statusPill}
                        data-state={badge.state}
                      >
                        {badge.text}
                      </span>
                      {provider.maskedKey && (
                        <span className={styles.maskedKeyText}>
                          {provider.maskedKey}
                        </span>
                      )}
                    </div>

                    <div className={styles.roleBadges}>
                      {isChatDefault && (
                        <span className={styles.roleBadge}>
                          <Check size={11} />
                          助手默认
                        </span>
                      )}
                      {isReaderDefault && (
                        <span className={styles.roleBadge}>
                          <Check size={11} />
                          精读默认
                        </span>
                      )}
                    </div>
                  </div>

                  <div className={styles.formGrid}>
                    <label className={styles.field}>
                      <span>API Key</span>
                      <div className={styles.inputRow}>
                        <input
                          type={draft.showKey ? "text" : "password"}
                          className={styles.input}
                          aria-label={`${provider.label} API Key`}
                          placeholder={
                            provider.hasKey
                              ? `已配置（${provider.maskedKey ?? "****"}），留空则保持不变`
                              : `输入 ${provider.label} API Key…`
                          }
                          value={draft.apiKey}
                          onChange={(e) =>
                            updateDraft(provider, { apiKey: e.target.value })
                          }
                        />
                        <button
                          type="button"
                          className="icon"
                          aria-label={draft.showKey ? "隐藏 Key" : "显示 Key"}
                          onClick={() =>
                            updateDraft(provider, { showKey: !draft.showKey })
                          }
                        >
                          {draft.showKey ? <EyeOff /> : <Eye />}
                        </button>
                      </div>
                    </label>

                    <label className={styles.field}>
                      <span>默认模型</span>
                      <select
                        className={styles.select}
                        aria-label={`${provider.label} 默认模型`}
                        value={draft.customModel === undefined ? draft.model : ""}
                        onChange={(e) =>
                          updateDraft(provider, { model: e.target.value, customModel: e.target.value ? undefined : "" })
                        }
                      >
                        <option value="">自定义模型</option>
                        {provider.availableModels.map((m) => (
                          <option key={m} value={m}>
                            {modelDisplayName(m)}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className={styles.field}>
                      <span>自定义模型 ID</span>
                      <input
                        className={styles.input}
                        aria-label={`${provider.label} 自定义模型 ID`}
                        placeholder="输入模型 ID"
                        maxLength={modelIdMaxLength}
                        value={draft.customModel ?? ""}
                        onChange={(event) => updateDraft(provider, { model: event.target.value, customModel: event.target.value })}
                      />
                    </label>

                    <label className={`${styles.field} ${styles.fieldFull}`}>
                      <span>Base URL（可选，支持中转或兼容接口）</span>
                      <input
                        type="url"
                        className={styles.input}
                        aria-label={`${provider.label} Base URL`}
                        value={draft.baseUrl}
                        onChange={(e) =>
                          updateDraft(provider, { baseUrl: e.target.value })
                        }
                      />
                    </label>
                  </div>

                  {isTesting && (
                    <div
                      className={styles.testFeedback}
                      role="status"
                      aria-live="polite"
                    >
                      <LoaderCircle size={13} className="animate-spin" />
                      <span>
                        {testElapsedMs < 500
                          ? `正在校验密钥与接口地址 (${(testElapsedMs / 1000).toFixed(1)}s)…`
                          : `正在校验密钥 → 发送轻量探测 (${(testElapsedMs / 1000).toFixed(1)}s)…`}
                      </span>
                    </div>
                  )}

                  {!isTesting && testRes && (
                    <div
                      className={styles.testFeedback}
                      data-ok={testRes.ok ? "true" : "false"}
                      role="status"
                    >
                      <span>{testRes.message}</span>
                      {testRes.latencyMs > 0 && (
                        <span>· {testRes.latencyMs} ms</span>
                      )}
                    </div>
                  )}

                  <div className={styles.cardActions}>
                    <div className={styles.actionGroup}>
                      <button
                        type="button"
                        className={styles.roleToggleBtn}
                        aria-pressed={isChatDefault}
                        disabled={isSaving || !draft.model.trim()}
                        data-set-chat-default={provider.id}
                        onClick={() => void setRoleDefault(provider, "chat")}
                      >
                        设为助手默认
                      </button>
                      <button
                        type="button"
                        className={styles.roleToggleBtn}
                        aria-pressed={isReaderDefault}
                        disabled={isSaving || !draft.model.trim()}
                        data-set-reader-default={provider.id}
                        onClick={() => void setRoleDefault(provider, "reader")}
                      >
                        设为精读默认
                      </button>
                      {provider.source === "saved" && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={isSaving}
                          onClick={() => void clearSavedKey(provider)}
                        >
                          <Trash2 size={13} />
                          清除本地 Key
                        </button>
                      )}
                    </div>

                    <div className={styles.actionGroup}>
                      <button
                        type="button"
                        className="secondary"
                        disabled={Boolean(discoveringId)}
                        onClick={() => void discoverModels(provider)}
                      >
                        {discoveringId === provider.id ? "正在拉取…" : "拉取 API 最新模型"}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={isTesting}
                        data-test-model-btn={provider.id}
                        onClick={() => void testProvider(provider)}
                      >
                        {isTesting ? (
                          <LoaderCircle size={14} className="animate-spin" />
                        ) : (
                          <PlugZap size={14} />
                        )}
                        测试连通性
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={isSaving}
                        data-save-model-btn={provider.id}
                        onClick={() => void saveProvider(provider)}
                      >
                        {savingId === provider.id ? (
                          <LoaderCircle size={14} className="animate-spin" />
                        ) : (
                          <Save size={14} />
                        )}
                        保存配置
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
