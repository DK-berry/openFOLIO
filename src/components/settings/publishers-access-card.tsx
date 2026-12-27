"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Copy,
  FileDown,
  KeyRound,
  RotateCcw,
} from "lucide-react";
import useSWR from "swr";
import { z } from "zod";
import { useT } from "@/i18n/client/use-t";
import { libraryFetch, request } from "@/components/api";
import { useToast } from "@/components/ui/feedback";
import { useDesktop } from "./desktop";
import styles from "./settings-cards.module.css";

const downloadsPath = "/api/publishers/downloads";
const downloadsStatus = z.object({
  enabled: z.boolean(),
  watching: z.boolean(),
  available: z.boolean(),
  watchDir: z.string(),
  libraryUrl: z.string(),
  pendingPaperCount: z.number(),
  recentImports: z.array(
    z.object({
      paperId: z.string(),
      title: z.string(),
      fileName: z.string(),
      pageCount: z.number(),
    }),
  ),
});
const scanResult = z.object({
  status: downloadsStatus,
  imported: z.array(z.unknown()),
});
const connectorHealth = z.object({ extensionDir: z.string() });

type DownloadsAction =
  | { action: "scan" | "start_watch" | "stop_watch" }
  | { action: "save_library"; libraryUrl: string };

export function PublishersAccessCard() {
  const t = useT("settings");
  const toast = useToast();
  const desktop = useDesktop().data;
  const isDesktop = Boolean(desktop?.desktop);
  const [pairCode, setPairCode] = useState("");
  const [pairBusy, setPairBusy] = useState(false);

  async function fetchPairCode() {
    if (pairBusy) return;
    setPairBusy(true);
    try {
      const res = await libraryFetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "pair" }),
      });
      const reply = (await res.json()) as { ok?: boolean; code?: string };
      if (reply.ok && reply.code) {
        setPairCode(reply.code);
        toast(t("pairCodeGeneratedToast"));
      } else {
        toast(t("pairCodeFailedToast"), true);
      }
    } catch {
      toast(t("pairCodeFailedToast"), true);
    } finally {
      setPairBusy(false);
    }
  }
  const {
    data: connector,
    error: connectorError,
    mutate: mutateConnector,
  } = useSWR("/api/connector/health", (path) => request(path, connectorHealth), {
    shouldRetryOnError: false,
  });
  const {
    data: downloads,
    error: downloadsError,
    mutate,
  } = useSWR(downloadsPath, (path) => request(path, downloadsStatus), {
    shouldRetryOnError: false,
    refreshInterval: (latest) => (latest?.watching ? 5000 : 0),
  });
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  const libraryUrl = downloads?.libraryUrl ?? "";

  async function updateDownloads(input: DownloadsAction) {
    if (busy || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await request(downloadsPath, scanResult, "POST", input);
      await mutate(result.status, false);
      if (input.action === "save_library") {
        setDraft(null);
        toast(t("libraryPortalSavedToast"));
      }
      if (input.action === "scan") {
        toast(
          result.imported.length
            ? t("scanImportedToast", { count: result.imported.length })
            : t("scanNoneToast"),
        );
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : t("actionFailedToast"), true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function copyExtensionDir() {
    if (!connector) return;
    try {
      await navigator.clipboard.writeText(connector.extensionDir);
      setCopied(true);
    } catch {
      toast(t("copyFailedToast"), true);
    }
  }

  return (
    <section
      id="publishers"
      className={styles.hubSection}
      aria-labelledby="pdf-access-title"
    >
      <div className={styles.sectionLead}>
        <h2 id="pdf-access-title">
          <FileDown aria-hidden="true" />
          {t("publishersTitle")}
        </h2>
      </div>

      <section
        className={styles.connectorCard}
        aria-labelledby="connector-title"
      >
        <h3 id="connector-title">{t("connectorTitle")}</h3>
        <ol className={styles.connectorSteps}>
          <li>
            {t("connectorStep1Before")} <code>edge://extensions</code> /{" "}
            <code>chrome://extensions</code>
            {t("connectorStep1After")}
          </li>
          <li>{t("connectorStep2")}</li>
          <li>{t("connectorStep3")}</li>
        </ol>
        <div className={styles.connectorPath}>
          <code>
            {connectorError
              ? t("connectorDirError")
              : (connector?.extensionDir ?? t("connectorDirLoading"))}
          </code>
          {connectorError ? (
            <button
              type="button"
              className="secondary"
              onClick={() => void mutateConnector()}
            >
              <RotateCcw aria-hidden="true" />
              {t("retry")}
            </button>
          ) : (
            <button
              type="button"
              className="secondary"
              disabled={!connector}
              onClick={() => void copyExtensionDir()}
            >
              {copied ? (
                <Check aria-hidden="true" />
              ) : (
                <Copy aria-hidden="true" />
              )}
              <span aria-live="polite">
                {copied ? t("copied") : t("copyExtensionDirBtn")}
              </span>
            </button>
          )}
          {isDesktop && (
            <button
              type="button"
              className="secondary"
              disabled={pairBusy}
              data-connector-pair-btn="true"
              onClick={() => void fetchPairCode()}
            >
              <KeyRound size={14} aria-hidden="true" />
              {pairBusy ? t("fetchingPairCode") : t("getPairCodeBtn")}
            </button>
          )}
        </div>
        {pairCode && (
          <div className={styles.testFeedback} data-ok="true" role="status">
            <span>{t("currentPairCodeLabel")}</span>
            <code>{pairCode}</code>
          </div>
        )}
        <p className="muted">{t("connectorFootnote")}</p>
      </section>

      <section
        className={styles.connectorCard}
        aria-labelledby="downloads-title"
      >
        <div className={styles.downloadsBridgeHeader}>
          <div className={styles.downloadsBridgeInfo}>
            <h3 id="downloads-title">{t("downloadsTitle")}</h3>
            <p className="muted">
              {downloadsError
                ? t("downloadsStatusError")
                : downloads
                  ? t("downloadsStatusLine", {
                      dir: downloads.watchDir,
                      count: downloads.pendingPaperCount,
                      state: downloads.watching
                        ? t("downloadsStateWatching")
                        : !downloads.enabled
                          ? t("downloadsStateOff")
                          : !downloads.available
                            ? t("downloadsStateUnavailable")
                            : t("downloadsStateWaiting"),
                    })
                  : t("downloadsStatusLoading")}
            </p>
          </div>
          <div className={styles.actionGroup}>
            {downloadsError && (
              <button
                type="button"
                className="secondary"
                onClick={() => void mutate()}
              >
                <RotateCcw aria-hidden="true" />
                {t("retry")}
              </button>
            )}
            <label
              className={styles.switchControl}
              data-disabled={!downloads || busy ? "true" : undefined}
            >
              <span>{t("autoWatchDownloads")}</span>
              <button
                type="button"
                role="switch"
                aria-label={t("autoWatchDownloads")}
                aria-checked={downloads?.enabled ?? false}
                className="switch"
                disabled={!downloads || busy}
                onClick={() =>
                  void updateDownloads({
                    action: downloads?.enabled ? "stop_watch" : "start_watch",
                  })
                }
              />
            </label>
            <button
              type="button"
              className="secondary"
              disabled={!downloads?.available || busy}
              onClick={() => void updateDownloads({ action: "scan" })}
            >
              {t("scanNowBtn")}
            </button>
          </div>
        </div>
        {Boolean(downloads?.recentImports.length) && (
          <ul
            className={styles.downloadsImportList}
            aria-label={t("recentAutoImportsAria")}
          >
            {downloads?.recentImports.map((item) => (
              <li key={item.paperId}>
                <Link
                  className={styles.downloadsImportItem}
                  href={`/reader/${encodeURIComponent(item.paperId)}`}
                  title={item.fileName}
                >
                  <Check size={14} aria-hidden="true" />
                  <span className={styles.downloadsImportTitle}>
                    {item.title}
                  </span>
                  <span>{t("pageCountLabel", { count: item.pageCount })}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form
        className={styles.connectorCard}
        onSubmit={(event) => {
          event.preventDefault();
          void updateDownloads({
            action: "save_library",
            libraryUrl: draft ?? libraryUrl,
          });
        }}
      >
        <h3>{t("libraryPortalTitle")}</h3>
        <label className={styles.field}>
          <span>{t("libraryPortalUrlLabel")}</span>
          <input
            type="url"
            className={styles.input}
            placeholder="https://library.example.org/resources"
            value={draft ?? libraryUrl}
            disabled={busy || !downloads}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <div className={styles.actionGroup}>
          <button
            type="submit"
            className="secondary"
            disabled={busy || !downloads || draft === null}
          >
            {t("savePortalBtn")}
          </button>
          {libraryUrl && (
            <a
              href={libraryUrl}
              target="_blank"
              rel="noreferrer"
              className="secondary"
            >
              {t("openInBrowserBtn")}
            </a>
          )}
        </div>
      </form>
    </section>
  );
}
