"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  ArrowUpRight,
  CheckCircle2,
  CircleAlert,
  Cpu,
  Download,
  Globe,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import type { AiModelProviderId } from "@/shared";
import {
  DesktopAiPanel,
  describeProxyBanner,
  type DesktopMigrationNotice,
  type DesktopSnapshot,
} from "./desktop-ai-panel";
import { useDesktopUpdate } from "../update/update-context";
import { libraryFetch } from "../api";
import {
  OPENFOLIO_BRAND_NAME,
  OPENFOLIO_SLOGAN_EN,
  OPENFOLIO_SLOGAN_ZH,
  OpenFolioMark,
} from "../brand/openfolio-mark";
import styles from "./desktop-ai.module.css";

export type {
  DesktopSnapshot,
  DesktopAccount,
  DesktopMigrationNotice,
} from "./desktop-ai-panel";

export function useDesktop() {
  return useSWR<
    | DesktopSnapshot
    | {
        desktop: false;
        personalDiscovery?: boolean;
        onboardingCompleted?: boolean;
        totalPapersCount?: number;
        migrationNotice?: DesktopMigrationNotice | null;
      }
  >("/api/desktop", async (url) => (await libraryFetch(url)).json(), {
    revalidateOnFocus: false,
  });
}

export function VaultStatusBanner({
  vaultStatus,
}: {
  vaultStatus?: "ok" | "denied";
}) {
  const t = useT("settings");
  if (vaultStatus !== "denied") return null;
  return (
    <div
      role="alert"
      className={styles.vaultAlert}
      data-vault-status-banner="denied"
    >
      <ShieldAlert aria-hidden="true" />
      <div className={styles.vaultAlertBody}>
        <strong className={styles.vaultAlertTitle}>
          {t("vaultDeniedTitle")}
        </strong>
        <span>{t("vaultDeniedBody")}</span>
      </div>
    </div>
  );
}

export function NextGenerationUpdateBanner({
  latest,
  releaseUrl,
}: {
  latest: string;
  releaseUrl?: string;
}) {
  const t = useT("settings");
  return (
    <div
      role="status"
      className={styles.nextGenBanner}
      data-desktop-next-generation-banner="true"
    >
      <span>{t("nextGenerationNotice", { version: latest })}</span>
      <a
        href={
          releaseUrl ?? "https://github.com/DK-berry/openFOLIO/releases/latest"
        }
        target="_blank"
        rel="noreferrer"
        className={styles.nextGenLink}
        data-desktop-next-generation-link="true"
      >
        {t("nextGenerationLinkBtn")}
        <ArrowUpRight size={13} aria-hidden="true" />
      </a>
    </div>
  );
}

/**
 * Group 2 (AI Models & Routing): Official CLI accounts & Keychain API credentials.
 */
export function DesktopAiCredentialsCard({ initialApiProvider }: { initialApiProvider?: AiModelProviderId }) {
  const t = useT("settings");
  const { data, mutate } = useDesktop();
  if (!data?.desktop) return null;

  return (
    <div id="channel-credentials" className={styles.card} data-desktop-settings="true">
      <div className={styles.cardHeader}>
        <div className={styles.cardTitleGroup}>
          <strong className={styles.cardTitle}>
            <Cpu aria-hidden="true" />
            {t("credentialsTitle")}
          </strong>
          <span className={styles.cardSubtitle}>
            {t("credentialsSubtitle")}
          </span>
        </div>
      </div>

      <VaultStatusBanner vaultStatus={data.vaultStatus} />

      <DesktopAiPanel
        desktop={data}
        mutateDesktop={() => mutate()}
        variant="settings"
        initialApiProvider={initialApiProvider}
      />
    </div>
  );
}

/**
 * Group 1 (Appearance & Language): System / custom HTTP proxy override affecting sync, AI, and updater.
 */
export function DesktopProxyCard() {
  const t = useT("settings");
  const { locale } = useLocale();
  const { data, mutate } = useDesktop();
  const [proxyInput, setProxyInput] = useState<string>();
  const [proxyFeedback, setProxyFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  if (!data?.desktop) return null;
  const proxyInfo = describeProxyBanner(data.proxy, locale);

  async function saveProxy() {
    if (saving || proxyInput === undefined) return;
    setSaving(true);
    setProxyFeedback(null);
    try {
      const res = await libraryFetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "proxy", url: proxyInput.trim() }),
      });
      const reply = (await res.json()) as { ok: boolean; message?: string };
      if (!reply.ok) {
        setProxyFeedback({
          tone: "error",
          text: reply.message || t("proxyInvalidError"),
        });
        return;
      }
      await mutate();
      setProxyFeedback({
        tone: "ok",
        text: t("proxySavedNotice"),
      });
    } catch {
      setProxyFeedback({ tone: "error", text: t("proxySaveError") });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      id="desktop-proxy"
      className={styles.card}
      data-desktop-proxy-card="true"
    >
      <div className={styles.cardTitleGroup}>
        <strong className={styles.cardTitle}>
          <Globe aria-hidden="true" />
          {t("proxyTitle")}
        </strong>
        <span className={styles.cardSubtitle}>
          {proxyInfo.label} · {proxyInfo.note}
        </span>
      </div>

      <div className={styles.proxyInputRow}>
        <input
          aria-label={t("proxyInputAria")}
          className={styles.input}
          placeholder={t("proxyInputPlaceholder")}
          value={proxyInput ?? data.proxy.override}
          onChange={(e) => setProxyInput(e.target.value)}
        />
        <button
          type="button"
          className="secondary"
          disabled={saving || proxyInput === undefined}
          onClick={() => void saveProxy()}
        >
          {saving ? t("saving") : t("proxySaveBtn")}
        </button>
      </div>

      {proxyFeedback && (
        <div
          role="status"
          className={styles.liveProgress}
          data-state={proxyFeedback.tone}
        >
          <span className={styles.liveProgressMain}>
            {proxyFeedback.tone === "ok" ? (
              <CheckCircle2 aria-hidden="true" />
            ) : (
              <CircleAlert aria-hidden="true" />
            )}
            <span>{proxyFeedback.text}</span>
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Group 5 (Backup, Migration & Updates): Desktop version metadata & on-demand verified update check.
 */
export function DesktopAboutUpdateCard() {
  const t = useT("settings");
  const { locale } = useLocale();
  const { data } = useDesktop();
  const updater = useDesktopUpdate();

  if (!data?.desktop) return null;

  async function checkUpdates() {
    if (updater.phase === "checking") return;
    await updater.checkUpdate(true);
  }

  const versionText = data.app?.version ?? "0.19.2-beta.1";
  const buildShort = (data.app?.build || "dev").slice(0, 7);
  const hasReadyUpdate =
    updater.phase === "available" ||
    updater.phase === "downloading" ||
    updater.phase === "verifying" ||
    updater.phase === "verified";
  const slogan = locale === "en-US" ? OPENFOLIO_SLOGAN_EN : OPENFOLIO_SLOGAN_ZH;

  return (
    <div
      id="desktop-update"
      className={styles.card}
      data-desktop-about-card="true"
    >
      <div className={styles.aboutRow}>
        <div className={styles.aboutIdentity}>
          <OpenFolioMark size={28} />
          <div className={styles.aboutMeta}>
            <strong className={styles.cardTitle}>
              {t("aboutTitle", { brand: OPENFOLIO_BRAND_NAME })}
            </strong>
            <span className={styles.aboutSlogan}>
              {slogan}
              <span className={styles.aboutVersion}>
                {" "}
                · {t("aboutVersionMeta", { version: versionText, build: buildShort })}
              </span>
            </span>
          </div>
        </div>
        <div className={styles.actionGroup}>
          {hasReadyUpdate ? (
            <button
              type="button"
              className="primary"
              data-open-update-sheet-btn="true"
              onClick={() => updater.setSheetOpen(true)}
            >
              <Download size={14} aria-hidden="true" />
              {updater.phase === "verified"
                ? t("installUpdateBtn")
                : t("viewUpdateBtn", { version: updater.info?.latest ?? "" })}
            </button>
          ) : (
            <button
              type="button"
              className="secondary"
              disabled={updater.phase === "checking"}
              data-check-update-btn="true"
              onClick={() => void checkUpdates()}
            >
              {updater.phase === "checking" ? (
                <LoaderCircle
                  size={14}
                  className="animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <RefreshCw size={14} aria-hidden="true" />
              )}
              {t("checkUpdateBtn")}
            </button>
          )}
        </div>
      </div>

      <span className={styles.cardSubtitle}>{t("aboutPrivacyNote")}</span>

      <VaultStatusBanner vaultStatus={data.vaultStatus} />

      {updater.info?.nextGeneration && (
        <NextGenerationUpdateBanner
          latest={updater.info.latest}
          releaseUrl={updater.info.releaseUrl}
        />
      )}

      {updater.phase === "up_to_date" && updater.info && (
        <div
          role="status"
          className={styles.liveProgress}
          data-state="ok"
          data-update-status="true"
        >
          <span className={styles.liveProgressMain}>
            <CheckCircle2 aria-hidden="true" />
            <span>{t("upToDateNotice", { version: updater.info.current })}</span>
          </span>
        </div>
      )}
    </div>
  );
}

/** Backwards-compatible alias rendering AI credentials card inside AiModelsCard. */
export const DesktopSettings = DesktopAiCredentialsCard;
