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
        toast("已生成本次 Connector 配对码");
      } else {
        toast("生成配对码失败，请重试", true);
      }
    } catch {
      toast("生成配对码失败，请重试", true);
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
        toast("图书馆入口已保存");
      }
      if (input.action === "scan") {
        toast(
          result.imported.length
            ? `已入库 ${result.imported.length} 篇论文`
            : "本次扫描没有找到匹配的 PDF",
        );
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : "操作失败，请重试", true);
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
      toast("复制失败，请选中下方路径手动复制", true);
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
          PDF 获取与浏览器插件
        </h2>
      </div>

      <section
        className={styles.connectorCard}
        aria-labelledby="connector-title"
      >
        <h3 id="connector-title">openFOLIO Connector（Edge / Chrome）</h3>
        <ol className={styles.connectorSteps}>
          <li>
            在 Edge 或 Chrome 地址栏打开 <code>edge://extensions</code> /{" "}
            <code>chrome://extensions</code>，开启「开发人员模式」。
          </li>
          <li>点击「加载解压缩的扩展」，选择下方插件目录。</li>
          <li>
            在桌面端设置获取「本次 Connector 配对码」，粘贴到浏览器右上角
            openFOLIO Connector 弹窗中即可完成配对。
          </li>
        </ol>
        <div className={styles.connectorPath}>
          <code>
            {connectorError
              ? "无法读取插件目录"
              : (connector?.extensionDir ?? "正在读取插件目录…")}
          </code>
          {connectorError ? (
            <button
              type="button"
              className="secondary"
              onClick={() => void mutateConnector()}
            >
              <RotateCcw aria-hidden="true" />
              重试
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
                {copied ? "已复制" : "复制插件目录路径"}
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
              {pairBusy ? "获取中…" : "获取配对码"}
            </button>
          )}
        </div>
        {pairCode && (
          <div className={styles.testFeedback} data-ok="true" role="status">
            <span>本次配对码：</span>
            <code>{pairCode}</code>
          </div>
        )}
        <p className="muted">
          在日常已登录机构账号的浏览器里打开 ScienceDirect、Springer、IEEE 或
          ACM 的论文，点右上角 openFOLIO Connector 图标即可一键入库精读。
        </p>
      </section>

      <section
        className={styles.connectorCard}
        aria-labelledby="downloads-title"
      >
        <div className={styles.downloadsBridgeHeader}>
          <div className={styles.downloadsBridgeInfo}>
            <h3 id="downloads-title">下载目录自动入库</h3>
            <p className="muted">
              {downloadsError
                ? "无法读取下载目录状态"
                : downloads
                  ? `${downloads.watchDir} · ${downloads.pendingPaperCount} 篇待补全文 · ${
                      downloads.watching
                        ? "监听中"
                        : !downloads.enabled
                          ? "已关闭"
                          : !downloads.available
                            ? "目录不可用"
                            : "等待监听"
                    }`
                  : "正在读取状态…"}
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
                重试
              </button>
            )}
            <label
              className={styles.switchControl}
              data-disabled={!downloads || busy ? "true" : undefined}
            >
              <span>自动监听下载目录</span>
              <button
                type="button"
                role="switch"
                aria-label="自动监听下载目录"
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
              立即扫描一次
            </button>
          </div>
        </div>
        {Boolean(downloads?.recentImports.length) && (
          <ul className={styles.downloadsImportList} aria-label="最近自动入库">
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
                  <span>{item.pageCount} 页</span>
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
        <h3>学校图书馆入口</h3>
        <label className={styles.field}>
          <span>学校图书馆入口网址</span>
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
            保存入口
          </button>
          {libraryUrl && (
            <a
              href={libraryUrl}
              target="_blank"
              rel="noreferrer"
              className="secondary"
            >
              在浏览器打开 ↗
            </a>
          )}
        </div>
      </form>
    </section>
  );
}
