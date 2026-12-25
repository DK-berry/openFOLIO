"use client";

import { useEffect, useRef, useState } from "react";
import {
  Brain,
  CheckCircle2,
  Compass,
  LoaderCircle,
  SlidersHorizontal,
  Zap,
} from "lucide-react";
import type { AiModelsResponse } from "@/shared";
import {
  modelChannelId,
  modelRoutingConfig,
  modelRoutingStatus,
  type ModelEndpointRef,
  type ModelRoutingConfig,
} from "@/shared/model-routing";
import { request, useResource } from "../api";
import {
  modelDisplayName,
  stewardModelsResponse,
} from "../steward/chat-contract";
import { useToast } from "../ui/feedback";
import { useDesktop } from "./desktop";
import {
  CHANNEL_META,
  EFFORT_LABELS,
  ORDERED_CHANNELS,
  defaultModelForChannel,
  describeEndpointReadiness,
  modelsForChannel,
  type EffortLevel,
} from "./model-routing-utils";
import styles from "./model-routing.module.css";

function RoleSlotCard({
  tier,
  title,
  tag,
  description,
  value,
  desktop,
  models,
  agyModels,
  disabled,
  onChange,
}: {
  tier: "fast" | "deep";
  title: string;
  tag: string;
  description: string;
  value: ModelEndpointRef;
  desktop: ReturnType<typeof useDesktop>["data"];
  models: AiModelsResponse | undefined;
  agyModels: readonly string[];
  disabled: boolean;
  onChange: (next: ModelEndpointRef) => void;
}) {
  const isDesktop = Boolean(desktop?.desktop);
  const meta = CHANNEL_META[value.channel];
  const availableModels = modelsForChannel(
    value.channel,
    desktop,
    models,
    agyModels,
  );
  const readiness = describeEndpointReadiness(value, desktop, models);
  const showCustomModelInput =
    value.channel === "ollama" ||
    (value.channel !== "agy" &&
      meta.group === "account" &&
      availableModels.length === 0);

  const accountChannels = ORDERED_CHANNELS.filter(
    (id) => CHANNEL_META[id].group === "account",
  );
  const apiChannels = ORDERED_CHANNELS.filter(
    (id) => CHANNEL_META[id].group === "api",
  );

  return (
    <article
      className={styles.roleCard}
      data-tier={tier}
      data-model-role-card={tier}
    >
      <div className={styles.roleTop}>
        <div className={styles.roleTitleRow}>
          <span
            className={`${styles.roleIcon} ${
              tier === "fast" ? styles.roleIconFast : styles.roleIconDeep
            }`}
            aria-hidden="true"
          >
            {tier === "fast" ? <Zap /> : <Brain />}
          </span>
          <strong className={styles.roleName}>{title}</strong>
        </div>
        <span className={styles.roleTag}>{tag}</span>
      </div>

      <p className={styles.roleDesc}>{description}</p>

      <label className={styles.field}>
        <span>选择通道</span>
        <select
          className={styles.select}
          aria-label={`${title}通道`}
          data-role-channel={tier}
          disabled={disabled}
          value={value.channel}
          onChange={(event) => {
            const nextChannel = modelChannelId.parse(event.target.value);
            const nextMeta = CHANNEL_META[nextChannel];
            const nextDefaultModel = defaultModelForChannel(
              nextChannel,
              models,
            );
            onChange({
              channel: nextChannel,
              model: nextDefaultModel,
              ...(nextMeta.supportsEffort
                ? { effort: tier === "fast" ? "low" : "high" }
                : {}),
            });
          }}
        >
          {isDesktop && (
            <optgroup label="官方账号登录（免密钥）">
              {accountChannels.map((ch) => {
                const info = desktop?.desktop
                  ? desktop.accounts.find(
                      (a) => a.id === CHANNEL_META[ch].accountId,
                    )
                  : undefined;
                return (
                  <option key={ch} value={ch}>
                    {CHANNEL_META[ch].label}
                    {info?.installed ? "" : "（未安装）"}
                  </option>
                );
              })}
            </optgroup>
          )}
          <optgroup label="API 密钥（系统钥匙串托管）">
            {apiChannels.map((ch) => {
              const p = models?.providers.find(
                (item) => item.id === CHANNEL_META[ch].apiProviderId,
              );
              return (
                <option key={ch} value={ch}>
                  {CHANNEL_META[ch].label}
                  {p?.configured ? "（已就绪）" : "（待填密钥）"}
                </option>
              );
            })}
          </optgroup>
          <optgroup label="本机离线模型">
            <option value="ollama">{CHANNEL_META.ollama.label}</option>
          </optgroup>
        </select>
      </label>

      {availableModels.length > 0 ? (
        <label className={styles.field}>
          <span>选择模型</span>
          <select
            className={styles.select}
            aria-label={`${title}模型`}
            data-role-model={tier}
            disabled={disabled}
            value={value.model}
            onChange={(event) =>
              onChange({ ...value, model: event.target.value })
            }
          >
            {meta.group === "account" && (
              <option value="">跟随官方默认推荐</option>
            )}
            {value.model && !availableModels.includes(value.model) && (
              <option value={value.model}>{modelDisplayName(value.model)}</option>
            )}
            {availableModels.map((modelName) => (
              <option key={modelName} value={modelName}>
                {modelDisplayName(modelName)}
              </option>
            ))}
          </select>
        </label>
      ) : showCustomModelInput ? (
        <label className={styles.field}>
          <span>模型名称（可选）</span>
          <input
            className={styles.input}
            aria-label={`${title}模型名称`}
            data-role-model={tier}
            disabled={disabled}
            placeholder={
              value.channel === "ollama"
                ? "例如：llama3.2 / qwen2.5:14b"
                : "留空使用官方默认模型"
            }
            value={value.model}
            onChange={(event) =>
              onChange({ ...value, model: event.target.value })
            }
          />
        </label>
      ) : null}

      {meta.supportsEffort && (
        <div className={styles.field}>
          <span>推理深度</span>
          <div
            className={styles.effortGroup}
            role="group"
            aria-label={`${title}推理深度`}
            data-role-effort={tier}
          >
            {(["low", "medium", "high"] as readonly EffortLevel[]).map(
              (level) => (
                <button
                  key={level}
                  type="button"
                  className={styles.effortBtn}
                  aria-pressed={(value.effort ?? "low") === level}
                  disabled={disabled}
                  onClick={() => onChange({ ...value, effort: level })}
                >
                  {EFFORT_LABELS[level]}
                </button>
              ),
            )}
          </div>
        </div>
      )}

      <div className={styles.readinessRow}>
        <span className={styles.readinessLead}>
          <span
            className={styles.readinessDot}
            data-ready={readiness.ready ? "true" : "false"}
            aria-hidden="true"
          />
          <span>{readiness.text}</span>
        </span>
      </div>
    </article>
  );
}

export function ModelRoutingCard({
  onOpenOnboarding,
}: {
  onOpenOnboarding?: () => void;
}) {
  const toast = useToast();
  const desktopRes = useDesktop();
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const routingRes = useResource("/api/models/routing", modelRoutingConfig);

  const [draft, setDraft] = useState<ModelRoutingConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [agyModels, setAgyModels] = useState<string[]>([]);
  const loadedAgyRef = useRef(false);

  const agyInstalled = Boolean(
    desktopRes.data?.desktop &&
      desktopRes.data.accounts.find((a) => a.id === "agy")?.installed,
  );

  useEffect(() => {
    if (!agyInstalled || loadedAgyRef.current) return;
    loadedAgyRef.current = true;
    const ctrl = new AbortController();
    fetch("/api/desktop", {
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
  }, [agyInstalled]);

  const activeConfig = draft ?? routingRes.data;
  const dirty = Boolean(
    draft &&
      routingRes.data &&
      JSON.stringify(draft) !== JSON.stringify(routingRes.data),
  );

  function updateDraft(patch: (prev: ModelRoutingConfig) => ModelRoutingConfig) {
    const base = draft ?? routingRes.data;
    if (!base) return;
    setSavedNotice(false);
    setDraft(patch(base));
  }

  async function saveConfig(nextConfig?: ModelRoutingConfig) {
    const payload = nextConfig ?? activeConfig;
    if (!payload || saving) return;
    setSaving(true);
    try {
      const normalized: ModelRoutingConfig = payload.unified
        ? { ...payload, fast: payload.deep }
        : payload;
      const saved = await request(
        "/api/models/routing",
        modelRoutingStatus,
        "PUT",
        normalized,
      );
      await routingRes.mutate(modelRoutingConfig.parse(saved), false);
      await modelsRes.mutate();
      setDraft(null);
      setSavedNotice(saved.ready);
      toast(
        saved.ready ? "模型智能分工已保存并生效" : (saved.reason ?? "部分通道尚未就绪"),
        !saved.ready,
      );
      window.setTimeout(() => setSavedNotice(false), 3000);
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "保存模型分工失败，请重试",
        true,
      );
    } finally {
      setSaving(false);
    }
  }

  if (!activeConfig) {
    return null;
  }

  return (
    <div className={styles.routingCard} data-model-routing-card="true">
      <div className={styles.routingHeader}>
        <div className={styles.routingTitleGroup}>
          <strong className={styles.routingTitle}>
            <SlidersHorizontal aria-hidden="true" />
            模型智能分工（快速 / 深度自由混搭）
          </strong>
          <span className={styles.routingSub}>
            按科研任务轻重自动分配模型，支持将官方账号与 API 密钥、本地 Ollama 自由混搭。
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className={styles.unifiedToggle}>
            <span>统一使用同一模型</span>
            <button
              type="button"
              role="switch"
              className="switch"
              aria-label="统一使用同一模型处理全部任务"
              aria-checked={activeConfig.unified}
              disabled={saving}
              data-routing-unified-switch="true"
              onClick={() => {
                const nextUnified = !activeConfig.unified;
                const next: ModelRoutingConfig = {
                  ...activeConfig,
                  unified: nextUnified,
                  fast: nextUnified ? activeConfig.deep : activeConfig.fast,
                };
                setDraft(next);
              }}
            />
          </label>
          {desktopRes.data?.desktop && onOpenOnboarding && (
            <button
              type="button"
              className="secondary"
              onClick={onOpenOnboarding}
            >
              <Compass size={14} aria-hidden="true" />
              3 步快速引导
            </button>
          )}
        </div>
      </div>

      <div
        className={
          activeConfig.unified
            ? `${styles.roleGrid} ${styles.roleGridSingle}`
            : styles.roleGrid
        }
      >
        {!activeConfig.unified && (
          <RoleSlotCard
            tier="fast"
            title="快速模型"
            tag="响应快 · 省额度"
            description="用于待审阅中文看点、刊会并发核验、每日热点提炼与摘要速译。"
            value={activeConfig.fast}
            desktop={desktopRes.data}
            models={modelsRes.data}
            agyModels={agyModels}
            disabled={saving}
            onChange={(fast) => updateDraft((prev) => ({ ...prev, fast }))}
          />
        )}

        <RoleSlotCard
          tier="deep"
          title={activeConfig.unified ? "主力模型（全部任务）" : "深度推理模型"}
          tag="推理深 · 质量优先"
          description={
            activeConfig.unified
              ? "统一负责待审阅看点、PDF 全文精读、多篇综述与 Steward 自主规划。"
              : "用于 PDF 全文精读、多篇对比矩阵、选题空白报告与 Steward 自主工具规划。"
          }
          value={activeConfig.deep}
          desktop={desktopRes.data}
          models={modelsRes.data}
          agyModels={agyModels}
          disabled={saving}
          onChange={(deep) =>
            updateDraft((prev) => ({
              ...prev,
              deep,
              ...(prev.unified ? { fast: deep } : {}),
            }))
          }
        />
      </div>

      <div className={styles.footerRow}>
        <div>
          {savedNotice && (
            <span className={styles.savingHint} role="status">
              <CheckCircle2 aria-hidden="true" />
              已应用到全部科研工作流
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {dirty && (
            <button
              type="button"
              className="secondary"
              disabled={saving}
              onClick={() => setDraft(null)}
            >
              还原
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={!dirty || saving}
            data-save-routing-btn="true"
            onClick={() => void saveConfig()}
          >
            {saving && <LoaderCircle size={14} className="animate-spin" />}
            {saving ? "保存中…" : "保存智能分工"}
          </button>
        </div>
      </div>
    </div>
  );
}
