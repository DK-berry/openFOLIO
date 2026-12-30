"use client";
import { BusyLabel } from "../ui/timing";
import { InlineError } from "../ui/feedback";

import { useState } from "react";
import { useSWRConfig } from "swr";
import {
  Brain,
  CheckCircle2,
  SlidersHorizontal,
  Zap,
} from "lucide-react";
import { z } from "zod";
import type { AiModelsResponse } from "@/shared";
import {
  modelChannelId,
  modelRoutingConfig,
  modelRoutingStatus,
  type ModelEndpointRef,
  type ModelRoutingConfig,
} from "@/shared/model-routing";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { request, useResource } from "../api";
import {
  modelDisplayName,
  stewardModelsResponse,
} from "../steward/chat-contract";
import { useToast } from "../ui/feedback";
import { Select } from "../ui/select";
import { AssignmentEvidence, useAssignmentCheck } from "./assignment-evidence";
import { ModelCheck } from "./model-check";
import { useDesktop } from "./desktop";
import {
  CHANNEL_META,
  ORDERED_CHANNELS,
  channelLabel,
  defaultModelForChannel,
  describeEndpointReadiness,
  modelsForChannel,
  type EffortLevel,
  type OllamaTagsState,
} from "./model-routing-utils";
import styles from "./model-routing.module.css";

const ollamaTagsSchema = z.object({
  reachable: z.boolean(),
  problem: z.enum(["timeout", "invalid", "cancelled"]).optional(),
  models: z.array(z.string()),
});

function RoleSlotCard({
  tier,
  title,
  tag,
  description,
  value,
  desktop,
  models,
  agyModels,
  ollamaStatus,
  disabled,
  onChange,
  onConfigureCredentials,
}: {
  tier: "fast" | "deep";
  title: string;
  tag: string;
  description: string;
  value: ModelEndpointRef;
  desktop: ReturnType<typeof useDesktop>["data"];
  models: AiModelsResponse | undefined;
  agyModels: readonly string[];
  ollamaStatus?: OllamaTagsState;
  disabled: boolean;
  onChange: (next: ModelEndpointRef) => void;
  onConfigureCredentials?: () => void;
}) {
  const t = useT("settings");
  const { locale } = useLocale();
  const isDesktop = Boolean(desktop?.desktop);
  const meta = CHANNEL_META[value.channel];
  const availableModels = modelsForChannel(
    value.channel,
    desktop,
    models,
    agyModels,
    ollamaStatus?.models,
  );
  const readiness = describeEndpointReadiness(
    value,
    desktop,
    models,
    ollamaStatus,
    locale,
  );
  const account = desktop?.desktop && desktop.accounts.find((a) => a.id === value.channel);
  const unconfirmed = Boolean(account && account.installed && account.authorized == null);
  const evidence = useAssignmentCheck(tier, value);
  const verified = (readiness.ready || unconfirmed) && evidence;
  const isOllama = value.channel === "ollama";
  const showCustomModelInput =
    isOllama ||
    (meta.group === "account" && availableModels.length === 0);
  const ollamaDatalistId = `ollama-models-${tier}`;

  const accountChannels = ORDERED_CHANNELS.filter(
    (id) => CHANNEL_META[id].group === "account",
  );
  const apiChannels = ORDERED_CHANNELS.filter(
    (id) => CHANNEL_META[id].group === "api",
  );

  const effortLabels: Record<EffortLevel, string> = {
    low: t("effortLow"),
    medium: t("effortMedium"),
    high: t("effortHigh"),
  };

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
        <span>{t("chooseChannelLabel")}</span>
        <Select
          size="lg"
          fullWidth
          aria-label={t("roleChannelAria", { role: title })}
          data-role-channel={tier}
          disabled={disabled}
          value={value.channel}
          onChange={(event) => {
            const nextChannel = modelChannelId.parse(event.target.value);
            const nextMeta = CHANNEL_META[nextChannel];
            const nextDefaultModel = nextChannel === "ollama" && ollamaStatus?.models[0]
              ? ollamaStatus.models[0]
              : defaultModelForChannel(nextChannel, models);
            onChange({
              channel: nextChannel,
              model: nextDefaultModel,
              ...(nextMeta.supportsEffort
                ? { effort: "low" }
                : {}),
            });
          }}
        >
          {isDesktop && (
            <optgroup label={t("channelGroupAccount")}>
              {accountChannels.map((ch) => {
                const info = desktop?.desktop
                  ? desktop.accounts.find(
                      (a) => a.id === CHANNEL_META[ch].accountId,
                    )
                  : undefined;
                return (
                  <option key={ch} value={ch}>
                    {channelLabel(ch, locale)}
                    {info?.installed ? "" : t("channelSuffixNotInstalled")}
                  </option>
                );
              })}
            </optgroup>
          )}
          <optgroup
            label={
              isDesktop ? t("channelGroupApiDesktop") : t("channelGroupApiWeb")
            }
          >
            {apiChannels.map((ch) => {
              const p = models?.providers.find(
                (item) => item.id === CHANNEL_META[ch].apiProviderId,
              );
              return (
                <option key={ch} value={ch}>
                  {channelLabel(ch, locale)}
                  {p?.configured
                    ? t("channelSuffixReady")
                    : t("channelSuffixNeedsKey")}
                </option>
              );
            })}
          </optgroup>
          <optgroup label={t("channelGroupLocal")}>
            <option value="ollama">{channelLabel("ollama", locale)}</option>
          </optgroup>
        </Select>
      </label>

      {!isOllama && availableModels.length > 0 ? (
        <label className={styles.field}>
          <span>{t("chooseModelLabel")}</span>
          <Select
            size="lg"
            fullWidth
            aria-label={t("roleModelAria", { role: title })}
            data-role-model={tier}
            disabled={disabled}
            value={value.model}
            onChange={(event) =>
              onChange({ ...value, model: event.target.value })
            }
          >
            {meta.group === "account" && (
              <option value="">{t("followOfficialDefault")}</option>
            )}
            {value.model && !availableModels.includes(value.model) && (
              <option value={value.model}>
                {modelDisplayName(value.model)}
              </option>
            )}
            {availableModels.map((modelName) => (
              <option key={modelName} value={modelName}>
                {modelDisplayName(modelName)}
              </option>
            ))}
          </Select>
        </label>
      ) : showCustomModelInput ? (
        <label className={styles.field}>
          <span>
            {isOllama
              ? t("ollamaModelCustomLabel")
              : t("optionalModelNameLabel")}
          </span>
          <input
            className={styles.input}
            aria-label={t("roleModelNameAria", { role: title })}
            data-role-model={tier}
            list={isOllama ? ollamaDatalistId : undefined}
            disabled={disabled}
            placeholder={
              isOllama
                ? t("ollamaModelPlaceholder")
                : t("leaveEmptyDefaultModel")
            }
            value={value.model}
            onChange={(event) =>
              onChange({ ...value, model: event.target.value })
            }
          />
          {isOllama && (
            <datalist id={ollamaDatalistId}>
              {availableModels.map((modelName) => (
                <option key={modelName} value={modelName} />
              ))}
            </datalist>
          )}
        </label>
      ) : null}

      {meta.supportsEffort && (
        <div className={styles.field}>
          <span>{t("reasoningDepthLabel")}</span>
          <div
            className={styles.effortGroup}
            role="group"
            aria-label={t("roleEffortAria", { role: title })}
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
                  {effortLabels[level]}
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
            data-ready={readiness.ready || verified ? "true" : "false"}
            aria-hidden="true"
          />
          {verified ? <AssignmentEvidence result={verified} />
            : <span>{unconfirmed ? t("checkInstalled") : readiness.text}</span>}
        </span>
        {!readiness.ready && !unconfirmed && !isOllama && onConfigureCredentials && (
          <button
            type="button"
            className={styles.readinessAction}
            onClick={onConfigureCredentials}
          >
            {t("configureBelowBtn")}
          </button>
        )}
      </div>
    </article>
  );
}

export function ModelRoutingCard() {
  const t = useT("settings");
  const toast = useToast();
  const { mutate } = useSWRConfig();
  const desktopRes = useDesktop();
  const modelsRes = useResource("/api/models", stewardModelsResponse);
  const routingRes = useResource("/api/models/routing", modelRoutingStatus);
  const ollamaRes = useResource("/api/models/ollama/tags", ollamaTagsSchema);

  const [draft, setDraft] = useState<ModelRoutingConfig | null>(null);
  const [saveError, setSaveError] = useState<{ message: string; payload: ModelRoutingConfig }>();
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const serverConfig = routingRes.data
    ? modelRoutingConfig.parse(routingRes.data)
    : undefined;

  const agyModels = desktopRes.data?.desktop
    ? desktopRes.data.accounts.find((a) => a.id === "agy")?.models ?? []
    : [];

  const activeConfig = draft ?? serverConfig;
  const dirty = Boolean(
    draft &&
      serverConfig &&
      JSON.stringify(draft) !== JSON.stringify(serverConfig),
  );

  function updateDraft(patch: (prev: ModelRoutingConfig) => ModelRoutingConfig) {
    const base = draft ?? serverConfig;
    if (!base) return;
    setSavedNotice(false);
    setSaveError(undefined);
    setDraft(patch(base));
  }

  function scrollToCredentials() {
    const target = document.getElementById("channel-credentials");
    if (target) {
      const details = target.closest("details");
      if (details) details.open = true;
      target.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
      target.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
    }
  }

  async function saveConfig(nextConfig?: ModelRoutingConfig) {
    const payload = nextConfig ?? activeConfig;
    if (!payload || saving) return;
    setSaveError(undefined);
    setSaving(true);
    try {
      // A saved split may have changed in another window since this card opened.
      const latest = modelRoutingConfig.parse(await routingRes.mutate());
      if (JSON.stringify(latest) !== JSON.stringify(serverConfig)) {
        setDraft(null);
        toast(t("checkRouteChanged"), true);
        return;
      }
      const normalized = modelRoutingConfig.parse(
        payload.unified ? { ...payload, fast: payload.deep } : payload,
      );
      const saved = await request(
        "/api/models/routing",
        modelRoutingStatus,
        "PUT",
        normalized,
      );
      await routingRes.mutate(saved, false);
      await Promise.all([modelsRes.mutate(), desktopRes.mutate(), mutate("/api/models/capabilities")]);
      setDraft(null);
      setSavedNotice(saved.ready);
      toast(
        saved.ready
          ? t("routingSavedToast")
          : t("routingPartialToast"),
        !saved.ready,
      );
      window.setTimeout(() => setSavedNotice(false), 3000);
    } catch (error) {
      setSaveError({ message: error instanceof Error ? error.message : t("routingSaveFailedToast"), payload });
    } finally {
      setSaving(false);
    }
  }

  if (routingRes.error || modelsRes.error || desktopRes.error)
    return <InlineError message={t("checkLoadError")} retry={() => void Promise.all([routingRes.mutate(), modelsRes.mutate(), desktopRes.mutate()])} />;
  if (!activeConfig || !serverConfig || !desktopRes.data || !modelsRes.data)
    return <span role="status">{t("checkLoading")}</span>;

  return (
    <div className={styles.routingCard} data-model-routing-card="true">
      <ModelCheck
        key={JSON.stringify([serverConfig, modelsRes.data.providers.map((p) => [p.id, p.baseUrl, p.maskedKey])])}
        saved={serverConfig}
        draft={dirty ? draft : null}
        desktop={desktopRes.data}
        models={modelsRes.data}
        ollama={ollamaRes.data}
        disabled={saving}
        onApply={(config) => void saveConfig(config)}
        onManage={scrollToCredentials}
        onRefresh={() => Promise.all([desktopRes.mutate(), modelsRes.mutate(), ollamaRes.mutate(), routingRes.mutate()])}
      />
      {saveError && <InlineError message={saveError.message} disabled={saving} retry={() => void saveConfig(saveError.payload)} />}
      {!saveError && savedNotice && (
        <span className={styles.savingHint} role="status">
          <CheckCircle2 aria-hidden="true" />
          {t("routingAppliedNotice")}
        </span>
      )}
      <details className={styles.advanced} data-routing-advanced>
        <summary>{t("checkAdvanced")}</summary>
        <div className={styles.routingHeader}>
          <div className={styles.routingTitleGroup}>
            <strong className={styles.routingTitle}>
              <SlidersHorizontal aria-hidden="true" />
              {t("routingTitle")}
            </strong>
            <span className={styles.routingSub}>{t("routingSub")}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className={styles.unifiedToggle}>
              <span>{t("unifiedSwitchLabel")}</span>
              <input
                type="checkbox"
                className="folio-check"
                aria-label={t("unifiedSwitchAria")}
                checked={activeConfig.unified}
                disabled={saving}
                data-routing-unified-switch="true"
                onChange={() => {
                  const nextUnified = !activeConfig.unified;
                  const next: ModelRoutingConfig = {
                    ...activeConfig,
                    unified: nextUnified,
                    fast: nextUnified ? activeConfig.deep : activeConfig.fast,
                  };
                  updateDraft(() => next);
                }}
              />
            </label>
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
              title={t("fastRoleTitle")}
              tag={t("fastRoleTag")}
              description={t("fastRoleDesc")}
              value={activeConfig.fast}
              desktop={desktopRes.data}
              models={modelsRes.data}
              agyModels={agyModels}
              ollamaStatus={ollamaRes.data}
              disabled={saving}
              onConfigureCredentials={scrollToCredentials}
              onChange={(fast) => updateDraft((prev) => ({ ...prev, fast }))}
            />
          )}

          <RoleSlotCard
            tier="deep"
            title={
              activeConfig.unified ? t("unifiedRoleTitle") : t("deepRoleTitle")
            }
            tag={t("deepRoleTag")}
            description={
              activeConfig.unified ? t("unifiedRoleDesc") : t("deepRoleDesc")
            }
            value={activeConfig.deep}
            desktop={desktopRes.data}
            models={modelsRes.data}
            agyModels={agyModels}
            ollamaStatus={ollamaRes.data}
            disabled={saving}
            onConfigureCredentials={scrollToCredentials}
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
          <div className="flex items-center gap-2">
            {dirty && (
              <button
                type="button"
                className="secondary"
                disabled={saving}
                onClick={() => { setSaveError(undefined); setDraft(null); }}
              >
                {t("revert")}
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={!dirty || saving}
              data-save-routing-btn="true"
              onClick={() => void saveConfig()}
            >
              <BusyLabel pending={saving} idle={t("saveRoutingBtn")} busy={t("saving")} />
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
