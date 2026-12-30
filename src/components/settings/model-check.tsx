"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Image as ImageIcon, RefreshCw, Type } from "lucide-react";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { AiModelsResponse } from "@/shared";
import { capabilityLifetimeMs, capabilityRoutes, type ModelCapabilities } from "@/shared/model-capabilities";
import type { ModelEndpointRef, ModelRoutingConfig } from "@/shared/model-routing";
import { libraryFetch, useResource } from "../api";
import { testTool } from "../check-capabilities";
import { BusyLabel } from "../ui/timing";
import { Select } from "../ui/select";
import { AssignmentEvidence, useAssignmentCheck, ValidUntil } from "./assignment-evidence";
import type { DesktopSnapshot } from "./desktop-ai-panel";
import { CHANNEL_META, capabilityLabels, channelLabel, checkReasons, describeEndpointReadiness, formatEndpointLabel, type OllamaTagsState } from "./model-routing-utils";
import styles from "./model-routing.module.css";

function id(ref: ModelEndpointRef) {
  return JSON.stringify([ref.channel, ref.model, ref.effort]);
}

type Props = {
  saved: ModelRoutingConfig;
  draft: ModelRoutingConfig | null;
  desktop: DesktopSnapshot | { desktop: false };
  models: AiModelsResponse;
  ollama?: OllamaTagsState;
  disabled: boolean;
  onApply: (config: ModelRoutingConfig) => void;
  onManage: () => void;
  onRefresh: () => Promise<unknown>;
};

export function ModelCheck({ saved, draft, desktop, models, ollama, disabled, onApply, onManage, onRefresh }: Props) {
  const t = useT("settings");
  const fastCheck = useAssignmentCheck("fast", saved.fast);
  const deepCheck = useAssignmentCheck("deep", saved.deep);
  const { locale } = useLocale();
  const [picked, pick] = useState<string>();
  const [report, setReport] = useState<{ id: string; result: ModelCapabilities }>();
  const [busy, setBusy] = useState<"check" | "refresh">();
  const [error, setError] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const candidates = new Map<string, ModelEndpointRef>();
  const add = (ref: ModelEndpointRef) => candidates.set(id(ref), ref);
  const accounts = desktop.desktop ? desktop.accounts.filter((a) => a.installed) : [];
  for (const model of ollama?.models ?? []) add({ channel: "ollama", model });
  for (const { id: channel } of accounts) add({ channel, model: "", ...(CHANNEL_META[channel].supportsEffort && { effort: "low" }) });
  for (const p of models.providers) {
    if (p.configured) add({ channel: `${p.id}_api`, model: p.defaultModel });
  }
  const status = (ref: ModelEndpointRef) => describeEndpointReadiness(ref, desktop, models, ollama, locale);
  function usable(ref: ModelEndpointRef) {
    return status(ref).ready || accounts.some((a) => a.id === ref.channel && a.authorized == null);
  }
  if (usable(saved.deep) || !saved.deep.channel.endsWith("_api")) add(saved.deep);
  if (!saved.unified && usable(saved.fast)) add(saved.fast);
  if (draft) {
    add(draft.deep);
    if (!draft.unified) add(draft.fast);
  }
  const choices = [...candidates.values()];
  const selected = (picked && candidates.get(picked)) ||
    (usable(saved.deep) ? saved.deep : choices.find((ref) => status(ref).ready) ?? choices.find(usable) ?? choices[0]);
  const key = selected && id(selected);
  const provider = selected && models.providers.find((p) => p.id === CHANNEL_META[selected.channel].apiProviderId);
  const destination = provider && URL.parse(provider.baseUrl)?.host;
  const tier = key === id(saved.deep) ? "deep" : key === id(saved.fast) ? "fast" : undefined;
  const query = !tier && selected ? "?" + new URLSearchParams({
    channel: selected.channel,
    model: selected.model,
    ...(selected.effort && { effort: selected.effort }),
  }) : "";
  const caps = useResource("/api/models/capabilities" + query, capabilityRoutes);
  const previous = caps.data?.[tier ?? "selected"];
  const savedCheck = previous && previous.channel === selected?.channel && (!selected.model || selected.model === previous.model)
    ? previous : undefined;
  const last = report && report.id === key ? report.result : savedCheck;
  const { mutate: refreshCache } = caps;
  const checkedAt = last?.checkedAt;
  useEffect(() => {
    if (!checkedAt) return;
    // Expiry only re-reads local evidence. A probe always requires a click.
    const remaining = Date.parse(checkedAt) + capabilityLifetimeMs - Date.now();
    const timer = window.setTimeout(() => void refreshCache(), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [checkedAt, refreshCache]);
  const offline = caps.data?.deep.reason === "offline";
  const reason = offline ? "offline" : last?.reason;
  const signedIn = accounts.some((a) => a.id === selected?.channel && a.authorized === true);
  const canTest = selected && usable(selected) && !offline;
  const active = key === id(saved.deep) && (saved.unified || key === id(saved.fast));
  const verified = canTest && last?.text === "verified";
  const split = !saved.unified && id(saved.fast) !== id(saved.deep);
  const locked = disabled || Boolean(busy);
  const textOnly = selected && CHANNEL_META[selected.channel].group === "account" && selected.channel !== "codex" && selected.channel !== "agy";
  const { textLabel, imageLabel } = capabilityLabels(last, textOnly);
  function label(ref: ModelEndpointRef) {
    const base = formatEndpointLabel(ref, locale) +
      (!ref.model && CHANNEL_META[ref.channel].group === "account" ? " · " + t("checkToolDefault") : "");
    const name = CHANNEL_META[ref.channel].group === "api" ? channelLabel(ref.channel, locale) + " · " + base : base;
    return ref.effort ? name + " · " + t(({ low: "effortLow", medium: "effortMedium", high: "effortHigh" } as const)[ref.effort]) : name;
  }

  async function run(action: "check" | "refresh") {
    if (locked) return;
    setBusy(action);
    setError(false);
    const ctrl = new AbortController();
    controller.current = ctrl;
    try {
      if (action === "check" && selected) {
        const result = await testTool(selected, ctrl);
        setReport(result.checkedAt ? undefined : { id: id(selected), result });
      } else {
        if (desktop.desktop) {
          const status = await libraryFetch("/api/desktop", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "refresh" }), signal: ctrl.signal,
          });
          if (!status.ok || !(await status.json()).ok) throw Error("Refresh failed");
        }
        setReport(undefined);
      }
      await onRefresh();
      await caps.mutate();
    } catch {
      if (!ctrl.signal.aborted) setError(true);
    } finally {
      controller.current = null;
      setBusy(undefined);
    }
  }

  const connection = selected && (
    <div className={styles.checkMeta}>
      <span>{status(selected).text}</span>
      {last && last.request !== "untested" && <span>{t(last.request === "succeeded" ? "checkSucceeded" : "checkFailed")}</span>}
      {last?.checkedAt && <time dateTime={last.checkedAt}>{t("checkTime", { time: new Date(last.checkedAt).toLocaleString(locale) })}</time>}
    </div>
  );
  const apply = selected && verified && !active && (
    <button className="primary" type="button" data-apply-model disabled={locked || Boolean(draft)}
      onClick={() => onApply({ version: 2, unified: true, fast: selected, deep: selected })}>
      <CheckCircle2 aria-hidden size={15} />{t("checkApply")}
    </button>
  );

  return (
    <div className={styles.check} data-model-check>
      <div className={styles.routingHeader}>
        <strong className={styles.routingTitle}>{t("checkPick")}</strong>
        <button type="button" className="secondary" disabled={locked} onClick={() => void run("refresh")}>
          <RefreshCw size={14} aria-hidden />
          <BusyLabel pending={busy === "refresh"} busy={t("checkLoading")} idle={t("checkAvailable")} />
        </button>
      </div>
      {selected ? (
        <>
          <Select fullWidth size="lg" aria-label={t("checkPick")} value={key} disabled={locked} data-tool-picker
            onChange={(event) => { pick(event.target.value); setError(false); setReport(undefined); }}>
            {choices.map((ref) => <option value={id(ref)} key={id(ref)}>{label(ref)}</option>)}
          </Select>
          <div role="status" aria-live="polite" className={styles.checkStatus}>
            <div className={styles.checkFacts}>
              <span data-capability="text" data-verified={last?.text === "verified"}>
                <Type aria-hidden size={15} />{t(textLabel)}
              </span>
              <span data-capability="image" data-verified={last?.image === "verified"}>
                <ImageIcon aria-hidden size={15} />{t(imageLabel)}
              </span>
            </div>
            {verified && last?.checkedAt && <span className={styles.routingSub}><ValidUntil checkedAt={last.checkedAt} /></span>}
            {destination && <span className={styles.routingSub}>{destination}</span>}
            {selected.channel === "ollama" && <span className={styles.routingSub}>{t("checkLocal")}</span>}
            {reason && <span data-probe-reason={reason}>
              {t(reason === "timeout" && signedIn ? "checkSignedInTimeout" : checkReasons[reason])}
            </span>}
            {verified || accounts.some((a) => a.id === selected.channel && a.authorized == null) ? (
              <details className={styles.checkDetails} data-check-details key={key}>
                <summary>{t(verified ? "checkDetails" : "connectionDetails")}</summary>
                {connection}
              </details>
            ) : connection}
          </div>
          {canTest && <p className={styles.roleDesc} id="probe-notice">{t(verified ? "checkRetestNotice" : textOnly ? "checkNoticeText" : "checkNotice")}</p>}
          <div className={styles.checkActions}>
            {!split && apply}
            <button className={verified ? "secondary" : "primary"} type="button" data-probe-model disabled={locked || !canTest} aria-describedby={canTest ? "probe-notice" : undefined}
              onClick={() => void run("check")}>
              <BusyLabel pending={busy === "check"} busy={t("checkBusy")} idle={t(textOnly ? "checkTryText" : "checkTry")} />
            </button>
            {busy === "check" && <button className="secondary" type="button" onClick={() => controller.current?.abort()}>{t("checkCancel")}</button>}
            <button className="secondary" type="button" disabled={locked} onClick={onManage}>{t("checkManage")}</button>
          </div>
          {apply && draft && <span className={styles.routingSub}>{t("checkPending")}</span>}
          {apply && split && !draft && (
            <details className={styles.checkDetails} data-replace-assignments key={key}>
              <summary>{t("checkReplace")}</summary>
              <p className={styles.roleDesc}>{t("checkApplyHint", { tool: label(selected) })}</p>
              {apply}
            </details>
          )}
        </>
      ) : (
        <div className={styles.checkStatus}>
          <p className={styles.roleDesc}>{t(offline ? "checkOffline" : desktop.desktop ? "checkEmpty" : "checkEmptyWeb")}</p>
          <div><button type="button" className="primary" onClick={onManage}>{t("checkManage")}</button></div>
        </div>
      )}
      {(error || caps.error) && <span role="alert">{t("checkLoadError")}</span>}
      <div className={styles.assignments} aria-label={t("checkCurrent")} role="group">
        {(saved.unified || id(saved.fast) === id(saved.deep) ? ["deep"] as const : ["fast", "deep"] as const).map((role, _, roles) => (
          <div key={role}>
            <strong>{t(roles.length === 1 ? "checkAll" : role === "fast" ? "checkFast" : "checkDeep")}</strong>
            <span>{offline || !usable(saved[role])
              ? (saved[role].channel.endsWith("_api") && !usable(saved[role]) ? t(verified ? "checkNotAssigned" : "checkNone") : label(saved[role]) + " · " + t("checkNone"))
              : label(saved[role])}</span>
            {split && !offline && usable(saved[role]) && (
              role === "fast" ? fastCheck && <AssignmentEvidence result={fastCheck} />
                : deepCheck && <AssignmentEvidence result={deepCheck} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
