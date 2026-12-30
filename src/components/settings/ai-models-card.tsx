"use client";
import { apiKeyIssue, isCapabilityRequest } from "./api-key";
import { BusyIcon, BusyLabel } from "../ui/timing";
import { InlineError } from "../ui/feedback";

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
import { useT } from "@/i18n/client/use-t";
import type { Translator } from "@/i18n/core/types";
import type { Spec as SettingsSpec } from "@/i18n/messages/settings/spec";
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
import { CHANNEL_META, type ChannelId } from "./model-routing-utils";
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

function statusLabel(
  provider: AiModelConfigItem,
  t: Translator<SettingsSpec>,
): {
  text: string;
  state: "ready" | "saved" | "none";
} {
  if (provider.source === "env") {
    return { text: t("statusEnvReady"), state: "ready" };
  }
  if (provider.source === "saved") {
    return { text: t("statusLocalSaved"), state: "saved" };
  }
  return { text: t("statusNotConfigured"), state: "none" };
}

export function AiModelsCard({ inReader = false, connection }: { inReader?: boolean; connection?: ChannelId }) {
  const t = useT("settings");
  const toast = useToast();
  const { mutate: mutateGlobal } = useSWRConfig();
  const desktopRes = useDesktop();
  const isDesktop = Boolean(desktopRes.data?.desktop);
  const { data, error, mutate } = useResource(
    "/api/models",
    stewardModelsResponse,
  );

  const providerId = connection && CHANNEL_META[connection].apiProviderId;
  const [expandedId, setExpandedId] = useState<AiModelProviderId | null>(providerId ?? null);
  const [drafts, setDrafts] = useState<
    Partial<Record<AiModelProviderId, ProviderDraft>>
  >({});
  const [failure, setFailure] = useState<{ id: string; message: string }>();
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
    if (patch.apiKey !== undefined || patch.baseUrl !== undefined || patch.model !== undefined) {
      setFailure(undefined);
      setTestResults((prev) => ({ ...prev, [provider.id]: undefined }));
    }
    setDrafts((prev) => ({
      ...prev,
      [provider.id]: { ...current, ...patch },
    }));
  }

  async function saveProvider(provider: AiModelConfigItem) {
    if (savingId) return;
    const draft = getDraft(provider);
    if (apiKeyIssue(provider, draft)) return;
    const hasNewKey = Boolean(draft.apiKey.trim());
    if (!isDesktop && hasNewKey && !draft.allowPlaintextDev) {
      toast(t("plaintextConsentRequiredToast"), true);
      return;
    }
    setFailure(undefined);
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
            requireKey: true,
            ...(hasNewKey ? { apiKey: draft.apiKey.trim() } : {}),
            baseUrl: draft.baseUrl.trim(),
            model: draft.model,
          },
        },
      );
      await mutate(updated, false);
      void mutateGlobal("/api/models/routing");
      void mutateGlobal(isCapabilityRequest);
      updateDraft(provider, { apiKey: "", allowPlaintextDev: false });
      toast(t("providerSavedToast", { provider: provider.label }));
    } catch (err) {
      setFailure({
        id: provider.id,
        message: err instanceof Error ? err.message : t("providerSaveFailedToast", { provider: provider.label }),
      });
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
      void mutateGlobal(isCapabilityRequest);
      updateDraft(provider, { apiKey: "" });
      toast(t("providerKeyClearedToast", { provider: provider.label }));
    } catch {
      toast(t("clearKeyFailedToast"), true);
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
    } catch (err) {
      toast(
        err instanceof Error ? err.message : t("discoverFailedToast"),
        true,
      );
    } finally {
      setDiscoveringId(undefined);
    }
  }

  async function testProvider(provider: AiModelConfigItem) {
    if (testingId) return;
    const draft = getDraft(provider);
    const issue = apiKeyIssue(provider, draft);
    if (issue) {
      document.getElementById(`api-key-${provider.id}`)?.focus();
      return;
    }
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
          ? t("providerTestOkToast", {
              provider: provider.label,
              latencyMs: res.latencyMs,
            })
          : t("providerTestFailToast", {
              provider: provider.label,
              message: res.message,
            }),
        !res.ok,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : t("providerTestErrorToast");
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
      aria-label={t("modelsSectionAria")}
      data-settings-models="true"
    >
      <div className={styles.sectionLead}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2>
            <Cpu aria-hidden="true" />
            {t("modelsSectionTitle")}
          </h2>
          {isDesktop && !inReader && (
            <button
              type="button"
              className="secondary"
              data-open-onboarding-btn="true"
              onClick={openOnboarding}
            >
              <Compass size={14} aria-hidden="true" />
              {t("quickOnboardingBtn")}
            </button>
          )}
        </div>
        <p className="muted">{t("modelsSectionDesc")}</p>
      </div>

      {!connection && <ModelRoutingCard />}

      {isDesktop ? (
        <details className={routingStyles.advanced} data-connection-details open={connection ? true : undefined}
          ref={(el) => {
            if (el && (location.hash === "#channel-credentials" ||
              new URLSearchParams(location.search).get("tab") === "channel-credentials")) el.open = true;
          }}>
          <summary>{t("checkHelp")}</summary>
          <DesktopSettings initialApiProvider={providerId} />
        </details>
      ) : error ? (
        <LoadError retry={() => void mutate()} />
      ) : !data ? (
        <Loading />
      ) : (
        <div id="channel-credentials" className={routingStyles.routingCard}>
          <div className={routingStyles.routingTitleGroup}>
            <strong className={routingStyles.routingTitle}>
              {t("credentialsTitle")}
            </strong>
            <span className={routingStyles.routingSub}>
              {t("webCredentialsSub")}
            </span>
          </div>

          <div className={routingStyles.channelAccordion}>
            {data.providers.map((provider) => {
              const draft = getDraft(provider);
              const badge = statusLabel(provider, t);
              const issue = apiKeyIssue(provider, draft);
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
                              id={`api-key-${provider.id}`}
                              aria-describedby={`key-help-${provider.id}`}
                              type={draft.showKey ? "text" : "password"}
                              className={styles.input}
                              aria-label={`${provider.label} API Key`}
                              placeholder={
                                provider.hasKey
                                  ? t("providerKeyConfiguredPlaceholder", {
                                      masked: provider.maskedKey ?? "****",
                                    })
                                  : t("enterKeyPlaceholder", {
                                      provider: provider.label,
                                    })
                              }
                              value={draft.apiKey}
                              onChange={(e) =>
                                updateDraft(provider, {
                                  apiKey: e.target.value,
                                })
                              }
                            />
                            <button
                              type="button"
                              className="icon"
                              aria-label={
                                draft.showKey
                                  ? t("hideKeyAria")
                                  : t("showKeyAria")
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
                          <span>{t("defaultModelLabel")}</span>
                          <Select
                            size="lg"
                            fullWidth
                            aria-label={t("providerDefaultModelAria", {
                              provider: provider.label,
                            })}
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
                            <option value="">{t("customModelOption")}</option>
                            {provider.availableModels.map((m) => (
                              <option key={m} value={m}>
                                {modelDisplayName(m)}
                              </option>
                            ))}
                          </Select>
                        </label>

                        <label className={styles.field}>
                          <span>{t("customModelIdLabel")}</span>
                          <input
                            className={styles.input}
                            aria-label={t("providerCustomModelAria", {
                              provider: provider.label,
                            })}
                            placeholder={t("customModelIdPlaceholder")}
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
                          <span>{t("baseUrlOptionalLabel")}</span>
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

                      <p className={routingStyles.routingSub} id={`key-help-${provider.id}`} role={issue ? "status" : undefined}>
                        {issue && <strong>{t(issue)} </strong>}
                        {t("apiTestHint")} {t("apiSaveHint")}
                      </p>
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
                          <span>{t("plaintextConsentText")}</span>
                        </label>
                      )}

                      <div className="folio-feedback-line">
                      {failure?.id === provider.id ? (
                        <InlineError message={failure.message} retry={() => void saveProvider(provider)} disabled={isSaving || saveBlockedByConsent || Boolean(issue)} />
                      ) : isTesting && (
                        <div
                          className={styles.testFeedback}
                          role="status"
                          aria-live="polite"
                        >
                          <LoaderCircle size={13} className="animate-spin" />
                          <span>
                            {t("testingConnectivityLive", {
                              sec: (testElapsedMs / 1000).toFixed(1),
                            })}
                          </span>
                        </div>
                      )}

                      {failure?.id !== provider.id && !isTesting && testRes && (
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

                      </div>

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
                              {t("clearLocalKeyBtn")}
                            </button>
                          )}
                        </div>

                        <div className={styles.actionGroup}>
                          <button
                            type="button"
                            className="secondary"
                            disabled={Boolean(discoveringId) || Boolean(issue)}
                            onClick={() => void discoverModels(provider)}
                          >
                            <BusyLabel pending={discoveringId === provider.id} idle={t("fetchLatestModelsBtn")} busy={t("fetchingLatestModels")} />
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            disabled={isTesting}
                            data-test-model-btn={provider.id}
                            onClick={() => void testProvider(provider)}
                          >
                            <BusyIcon pending={isTesting}><PlugZap size={14} /></BusyIcon>
                            {t("testConnectivityBtn")}
                          </button>
                          <button
                            type="button"
                            className="primary"
                            disabled={isSaving || saveBlockedByConsent || Boolean(issue)}
                            data-save-model-btn={provider.id}
                            onClick={() => void saveProvider(provider)}
                          >
                            <BusyIcon pending={isSaving}><Save size={14} /></BusyIcon>
                            {t("saveCredentialsBtn")}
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
      {connection && <ModelRoutingCard />}
    </section>
  );
}
