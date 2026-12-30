import { useCallback, useSyncExternalStore } from "react";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { capabilityLifetimeMs, capabilityRoutes, type ModelCapabilities } from "@/shared/model-capabilities";
import type { ModelEndpointRef } from "@/shared/model-routing";
import { useResource } from "../api";

// Only the server can match credentials, tool installation and destination.
// Never transfer evidence across roles or infer it from a successful login.
export function matchesAssignment(ref: ModelEndpointRef, result: ModelCapabilities | undefined, now: number) {
  if (!result?.checkedAt || result.request !== "succeeded" || result.text !== "verified") return false;
  const age = now - Date.parse(result.checkedAt);
  const model = ref.model || (ref.channel === "ollama" ? "llama3.2" : ref.channel);
  return result.channel === ref.channel && result.model === model && result.effort === ref.effort &&
    age >= 0 && age < capabilityLifetimeMs;
}

export function useAssignmentCheck(tier: "fast" | "deep", ref: ModelEndpointRef) {
  const { data, error } = useResource("/api/models/capabilities", capabilityRoutes);
  const result = data?.[tier];
  const checkedAt = result?.checkedAt;
  const subscribe = useCallback((notify: () => void) => {
    if (!checkedAt) return () => {};
    const remaining = Date.parse(checkedAt) + capabilityLifetimeMs - Date.now();
    const timer = window.setTimeout(notify, Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [checkedAt]);
  const current = useSyncExternalStore(subscribe,
    () => matchesAssignment(ref, result, Date.now()), () => false);
  return !error && current ? result : undefined;
}

export function ValidUntil({ checkedAt }: { checkedAt: string }) {
  const t = useT("settings");
  const { locale } = useLocale();
  const expiry = new Date(Date.parse(checkedAt) + capabilityLifetimeMs);
  const time = expiry.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
  return <time data-check-expires dateTime={expiry.toISOString()}>{t("checkUntil", { time })}</time>;
}

export function AssignmentEvidence({ result }: { result: ModelCapabilities }) {
  const t = useT("settings");
  return <span data-assignment-evidence>
    {t("checkText")}{result.image === "verified" && " · " + t("checkImage")}
    {result.checkedAt && <> · <ValidUntil checkedAt={result.checkedAt} /></>}
  </span>;
}
