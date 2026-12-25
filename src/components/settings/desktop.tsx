"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  CheckCircle2,
  CircleAlert,
  Compass,
  Cpu,
  Download,
  Globe,
  KeyRound,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import {
  DesktopAiPanel,
  describeProxyBanner,
  type DesktopSnapshot,
} from "./desktop-ai-panel";
import { useDesktopUpdate } from "../update/update-context";
import {
  OPENFOLIO_BRAND_NAME,
  OPENFOLIO_SLOGAN_ZH,
  OpenFolioMark,
} from "../brand/openfolio-mark";
import styles from "./desktop-ai.module.css";

export type { DesktopSnapshot, DesktopAccount } from "./desktop-ai-panel";

export function useDesktop() {
  return useSWR<DesktopSnapshot | { desktop: false; onboardingCompleted?: boolean; totalPapersCount?: number }>(
    "/api/desktop",
    async (url) => (await fetch(url)).json(),
    { revalidateOnFocus: false },
  );
}

export function DesktopSettings({
  onOpenOnboarding,
}: {
  onOpenOnboarding?: () => void;
} = {}) {
  const { data, mutate } = useDesktop();
  const updater = useDesktopUpdate();
  const [proxyInput, setProxyInput] = useState<string>();
  const [proxyFeedback, setProxyFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const [pairCode, setPairCode] = useState("");
  const [busyAction, setBusyAction] = useState<"proxy" | "pair" | null>(null);

  if (!data?.desktop) return null;

  const proxyInfo = describeProxyBanner(data.proxy);

  async function saveProxy() {
    if (busyAction || proxyInput === undefined) return;
    setBusyAction("proxy");
    setProxyFeedback(null);
    try {
      const res = await fetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "proxy", url: proxyInput.trim() }),
      });
      const reply = (await res.json()) as { ok: boolean; message?: string };
      if (!reply.ok) {
        setProxyFeedback({
          tone: "error",
          text:
            reply.message ||
            "代理地址格式无效，请输入无凭据的 http(s)://host:port、direct 或留空自动继承。",
        });
        return;
      }
      await mutate();
      setProxyFeedback({
        tone: "ok",
        text: "代理配置已保存，重启 openFOLIO 后生效。",
      });
    } catch {
      setProxyFeedback({ tone: "error", text: "保存代理失败，请重试。" });
    } finally {
      setBusyAction(null);
    }
  }

  async function fetchPairCode() {
    if (busyAction) return;
    setBusyAction("pair");
    try {
      const res = await fetch("/api/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "pair" }),
      });
      const reply = (await res.json()) as { ok: boolean; code?: string };
      if (reply.ok && reply.code) {
        setPairCode(reply.code);
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function checkUpdates() {
    if (busyAction || updater.phase === "checking") return;
    await updater.checkUpdate(true);
  }

  const versionText = data.app?.version ?? "0.7.0";
  const buildShort = (data.app?.build || "dev").slice(0, 7);
  const hasReadyUpdate =
    updater.phase === "available" ||
    updater.phase === "downloading" ||
    updater.phase === "verifying" ||
    updater.phase === "verified";

  return (
    <div className={styles.panel} data-desktop-settings="true">
      {/* Dual-Mode AI Card */}
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <div className={styles.cardTitleGroup}>
            <strong className={styles.cardTitle}>
              <Cpu aria-hidden="true" />
              桌面大模型接入（双模式）
            </strong>
            <span className={styles.cardSubtitle}>
              支持官方账号免密钥快速接入（Google Antigravity / OpenAI Codex 等），或使用系统钥匙串托管的 API Key 与本地 Ollama。
            </span>
          </div>
          {onOpenOnboarding && (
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

        <DesktopAiPanel
          desktop={data}
          mutateDesktop={() => mutate()}
          variant="settings"
        />
      </div>

      {/* System Proxy Override Card */}
      <div className={styles.card} data-desktop-proxy-card="true">
        <div className={styles.cardTitleGroup}>
          <strong className={styles.cardTitle}>
            <Globe aria-hidden="true" />
            网络与系统代理
          </strong>
          <span className={styles.cardSubtitle}>
            {proxyInfo.label} · {proxyInfo.note}
          </span>
        </div>

        <div className={styles.proxyInputRow}>
          <input
            aria-label="手动代理"
            className={styles.input}
            placeholder="留空自动继承系统代理，输入 direct 直连，或填写 http://127.0.0.1:7890"
            value={proxyInput ?? data.proxy.override}
            onChange={(e) => setProxyInput(e.target.value)}
          />
          <button
            type="button"
            className="secondary"
            disabled={busyAction !== null || proxyInput === undefined}
            onClick={() => void saveProxy()}
          >
            {busyAction === "proxy" ? "保存中…" : "保存代理"}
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

      {/* Desktop App, Connector Pair & On-Demand Update Check */}
      <div className={styles.card} data-desktop-about-card="true">
        <div className={styles.aboutRow}>
          <div className={styles.aboutIdentity}>
            <OpenFolioMark size={28} />
            <div className={styles.aboutMeta}>
              <strong className={styles.cardTitle}>
                {OPENFOLIO_BRAND_NAME} 桌面端
              </strong>
              <span className={styles.aboutSlogan}>
                {OPENFOLIO_SLOGAN_ZH}
                <span className={styles.aboutVersion}>
                  {" "}
                  · v{versionText} · 构建 {buildShort}
                </span>
              </span>
            </div>
          </div>
          <div className={styles.actionGroup}>
            <button
              type="button"
              className="secondary"
              disabled={busyAction !== null}
              onClick={() => void fetchPairCode()}
            >
              <KeyRound size={14} aria-hidden="true" />
              获取本次 Connector 配对码
            </button>
            {hasReadyUpdate ? (
              <button
                type="button"
                className="primary"
                data-open-update-sheet-btn="true"
                onClick={() => updater.setSheetOpen(true)}
              >
                <Download size={14} aria-hidden="true" />
                {updater.phase === "verified"
                  ? "安装新版本"
                  : `查看新版本 v${updater.info?.latest ?? ""}`}
              </button>
            ) : (
              <button
                type="button"
                className="secondary"
                disabled={busyAction !== null || updater.phase === "checking"}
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
                检查更新
              </button>
            )}
          </div>
        </div>

        <span className={styles.cardSubtitle}>
          仅在你主动点击「检查更新」时匿名查询公开正式版信息，支持应用内实时进度下载与 SHA-256 完整性校验。
        </span>

        {pairCode && (
          <label className={styles.field}>
            <span>本次会话扩展配对码（重启应用后自动刷新）</span>
            <input
              aria-label="一次会话配对码"
              className={styles.pairInput}
              readOnly
              value={pairCode}
              onFocus={(e) => e.target.select()}
            />
          </label>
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
              <span>当前已是最新正式版（v{updater.info.current}）。</span>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
