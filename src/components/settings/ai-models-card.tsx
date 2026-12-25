"use client";

import { useEffect, useState } from "react";
import {
  ChevronDown,
  Compass,
  Cpu,
  Eye,
  EyeOff,
  LoaderCircle,
  PlugZap,
  Save,
  Trash2,
} from "lucide-react";
import { useSWRConfig } from "swr";
import { z } from "zod";
import { type AiModelConfigItem, type AiModelProviderId } from "@/shared";
import { request, useResource } from "../api";
import { LoadError, Loading, useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import {
  modelDisplayName,
  modelIdMaxLength,
  modelsDiscoveryResponse,
  stewardModelsResponse,
} from "../steward/chat-contract";
import { DesktopSettings, useDesktop } from "./desktop";
import { ModelRoutingCard } from "./model-routing-card";
import styles from "./settings-cards.module.css";
import routingStyles from "./model-routing.module.css";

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
  allowPlaintextDev: boolean;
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
  const { mutate: mutateGlobal } = useSWRConfig();
  const desktopRes = useDesktop();
  const isDesktop = Boolean(desktopRes.data?.desktop);
  const { data, error, mutate } = useResource(
    "/api/models",
    stewardModelsResponse,
  );

  const [expandedId, setExpandedId] = useState<AiModelProviderId | null>(null);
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
      allowPlaintextDev: false,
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
    const hasNewKey = Boolean(draft.apiKey.trim());
    if (!isDesktop && hasNewKey && !draft.allowPlaintextDev) {
      toast("请先勾选确认自托管 Web 开发模式的本地密钥保存说明", true);
      return;
    }
    setSavingId(provider.id);
    try {
      const updated = await request(
        "/api/models",
        stewardModelsResponse,
        "PUT",
        {
          ...(!isDesktop && hasNewKey ? { allowPlaintextDev: true } : {}),
          providerUpdate: {
            id: provider.id,
            ...(hasNewKey ? { apiKey: draft.apiKey.trim() } : {}),
            baseUrl: draft.baseUrl.trim(),
            model: draft.model,
          },
        },
      );
      await mutate(updated, false);
      void mutateGlobal("/api/models/routing");
      updateDraft(provider, { apiKey: "", allowPlaintextDev: false });
      toast(`${provider.label} 凭据已保存`);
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
      const updated = await request(
        "/api/models",
        stewardModelsResponse,
        "PUT",
        { providerUpdate: { id: provider.id, clearKey: true } },
      );
      await mutate(updated, false);
      void mutateGlobal("/api/models/routing");
      updateDraft(provider, { apiKey: "" });
      toast(`已清除 ${provider.label} 本地保存的 Key`);
    } catch {
      toast("清除 Key 失败，请重试", true);
    } finally {
      setSavingId(null);
    }
  }

  async function discoverModels(provider: AiModelConfigItem) {
    if (discoveringId) return;
    const draft = getDraft(provider);
    setDiscoveringId(provider.id);
    try {
      const result = await request(
        "/api/models/discover",
        modelsDiscoveryResponse,
        "POST",
        {
          provider: provider.id,
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
          ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
        },
      );
      await mutate(result.models, false);
      toast(result.message, !result.ok);
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "拉取模型失败，请重试",
        true,
      );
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

  const openOnboarding = () =>
    window.dispatchEvent(new Event("openfolio:open-onboarding"));

  return (
    <section
      id="models"
      className={styles.hubSection}
      aria-label="AI 多模型配置中心"
      data-settings-models="true"
    >
      <div className={styles.sectionLead}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2>
            <Cpu aria-hidden="true" />
            AI 模型与智能分工
          </h2>
          {isDesktop && (
            <button
              type="button"
              className="secondary"
              data-open-onboarding-btn="true"
              onClick={openOnboarding}
            >
              <Compass size={14} aria-hidden="true" />
              3 步快速引导
            </button>
          )}
        </div>
        <p className="muted">
          按科研任务轻重分配「快速模型」与「深度推理模型」，桌面端支持官方账号、系统钥匙串 API 密钥与本地 Ollama 自由混搭。
        </p>
      </div>

      {/* Tier 1: Dual-Role Fast / Deep Intelligent Model Routing */}
      <ModelRoutingCard />

      {/* Tier 2: Connected Channels & Credentials (no duplicate API cards in desktop mode!) */}
      {isDesktop ? (
        <DesktopSettings />
      ) : error ? (
        <LoadError retry={() => void mutate()} />
      ) : !data ? (
        <Loading />
      ) : (
        <div id="channel-credentials" className={routingStyles.routingCard}>
          <div className={routingStyles.routingTitleGroup}>
            <strong className={routingStyles.routingTitle}>
              通道授权与凭据管理
            </strong>
            <span className={routingStyles.routingSub}>
              点击任一渠道展开配置 API Key、自定义接口地址与模型列表。
            </span>
          </div>

          <div className={routingStyles.channelAccordion}>
            {data.providers.map((provider) => {
              const draft = getDraft(provider);
              const badge = statusLabel(provider);
              const isOpen = expandedId === provider.id;
              const isSaving = savingId === provider.id;
              const isTesting = testingId === provider.id;
              const testRes = testResults[provider.id];
              const needsPlaintextConsent =
                !isDesktop && Boolean(draft.apiKey.trim());
              const saveBlockedByConsent =
                needsPlaintextConsent && !draft.allowPlaintextDev;

              return (
                <article
                  key={provider.id}
                  className={routingStyles.channelRow}
                  data-model-provider-card={provider.id}
                >
                  <button
                    type="button"
                    className={routingStyles.channelSummary}
                    aria-expanded={isOpen}
                    onClick={() =>
                      setExpandedId((prev) =>
                        prev === provider.id ? null : provider.id,
                      )
                    }
                  >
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
                    <ChevronDown
                      size={15}
                      style={{
                        transform: isOpen ? "rotate(180deg)" : undefined,
                        transition: "transform 0.16s ease",
                      }}
                      aria-hidden="true"
                    />
                  </button>

                  {isOpen && (
                    <div className={routingStyles.channelBody}>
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
                              aria-label={
                                draft.showKey ? "隐藏 Key" : "显示 Key"
                              }
                              onClick={() =>
                                updateDraft(provider, {
                                  showKey: !draft.showKey,
                                })
                              }
                            >
                              {draft.showKey ? <EyeOff /> : <Eye />}
                            </button>
                          </div>
                        </label>

                        <label className={styles.field}>
                          <span>默认模型</span>
                          <Select
                            size="lg"
                            fullWidth
                            aria-label={`${provider.label} 默认模型`}
                            value={
                              draft.customModel === undefined ? draft.model : ""
                            }
                            onChange={(e) =>
                              updateDraft(provider, {
                                model: e.target.value,
                                customModel: e.target.value ? undefined : "",
                              })
                            }
                          >
                            <option value="">自定义模型</option>
                            {provider.availableModels.map((m) => (
                              <option key={m} value={m}>
                                {modelDisplayName(m)}
                              </option>
                            ))}
                          </Select>
                        </label>

                        <label className={styles.field}>
                          <span>自定义模型 ID</span>
                          <input
                            className={styles.input}
                            aria-label={`${provider.label} 自定义模型 ID`}
                            placeholder="输入模型 ID"
                            maxLength={modelIdMaxLength}
                            value={draft.customModel ?? ""}
                            onChange={(event) =>
                              updateDraft(provider, {
                                model: event.target.value,
                                customModel: event.target.value,
                              })
                            }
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

                      {needsPlaintextConsent && (
                        <label
                          className={styles.plaintextConsentBox}
                          data-plaintext-dev-consent={provider.id}
                        >
                          <input
                            type="checkbox"
                            checked={draft.allowPlaintextDev}
                            onChange={(e) =>
                              updateDraft(provider, {
                                allowPlaintextDev: e.target.checked,
                              })
                            }
                          />
                          <span>
                            我已知晓：自托管 Web 开发模式会将密钥以 0600 权限保存在本机数据目录（推荐使用环境变量或桌面端系统钥匙串）
                          </span>
                        </label>
                      )}

                      {isTesting && (
                        <div
                          className={styles.testFeedback}
                          role="status"
                          aria-live="polite"
                        >
                          <LoaderCircle size={13} className="animate-spin" />
                          <span>
                            正在校验密钥并探测连通性 (
                            {(testElapsedMs / 1000).toFixed(1)}s)…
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
                            {discoveringId === provider.id
                              ? "正在拉取…"
                              : "拉取 API 最新模型"}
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
                            disabled={isSaving || saveBlockedByConsent}
                            data-save-model-btn={provider.id}
                            onClick={() => void saveProvider(provider)}
                          >
                            {isSaving ? (
                              <LoaderCircle size={14} className="animate-spin" />
                            ) : (
                              <Save size={14} />
                            )}
                            保存凭据
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
