"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { z } from "zod";
import {
  updateInfo as checkResponseSchema,
  digest,
  progress as progressSchema,
  updateEvent,
  verified as verifiedSchema,
} from "@/shared/desktop-update";
import { libraryFetch } from "../api";
import { useDesktop } from "../settings/desktop";

const IGNORED_VERSION_KEY = "openfolio:ignored-update-version";

const statusResponseSchema = z.object({
  phase: z.string(),
  info: checkResponseSchema.optional(),
  runId: digest.optional(),
  event: z.unknown().optional(),
});

export type UpdateInfo = z.infer<typeof checkResponseSchema>;
export type UpdateProgress = z.infer<typeof progressSchema>;
export type UpdateVerified = z.infer<typeof verifiedSchema>;
export type UpdatePhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "verifying"
  | "verified"
  | "installing"
  | "installed"
  | "error";

type UpdateContextValue = {
  supported: boolean;
  phase: UpdatePhase;
  info: UpdateInfo | null;
  progress: UpdateProgress | null;
  verified: UpdateVerified | null;
  errorMessage: string | null;
  installMessage: string | null;
  sheetOpen: boolean;
  badgeDismissed: boolean;
  setSheetOpen: (open: boolean) => void;
  dismissBadge: () => void;
  ignoreVersion: (version: string) => void;
  checkUpdate: (openSheet?: boolean) => Promise<UpdateInfo | null>;
  startDownload: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  triggerInstall: () => Promise<void>;
};

const UpdateContext = createContext<UpdateContextValue | null>(null);

function readIgnoredVersion(): string | null {
  try {
    return window.localStorage.getItem(IGNORED_VERSION_KEY);
  } catch {
    return null;
  }
}

export function UpdateProvider({ children }: { children: ReactNode }) {
  const desktopRes = useDesktop();
  const supported = Boolean(desktopRes.data?.desktop);

  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [verified, setVerified] = useState<UpdateVerified | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [badgeDismissed, setBadgeDismissed] = useState(false);

  const checkStarted = useRef(false);
  const downloadAbortRef = useRef<AbortController | null>(null);

  // Sync any in-flight update status on mount (desktop only)
  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    libraryFetch("/api/desktop/update/status", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw: unknown) => {
        if (cancelled || checkStarted.current || !raw) return;
        const parsed = statusResponseSchema.safeParse(raw);
        if (!parsed.success) return;
        const { phase: p, info: previous, event } = parsed.data;
        if (previous) {
          setInfo(previous);
          setBadgeDismissed(readIgnoredVersion() === previous.latest);
          if (p === "available" || p === "cancelled") setPhase("available");
          if (p === "idle" && !previous.available) setPhase("up_to_date");
        }
        if (p === "verifying") setPhase("verifying");
        if (p === "failed") {
          const last = updateEvent.safeParse(event);
          if (last.success && last.data.type === "error") {
            setErrorMessage(last.data.reason);
            setPhase("error");
          }
        }
        if (p === "verified" && parsed.data.event) {
          const v = verifiedSchema.safeParse(parsed.data.event);
          if (v.success) {
            setVerified(v.data);
            setPhase("verified");
          }
        } else if (p === "downloading" && parsed.data.event) {
          const pr = progressSchema.safeParse(parsed.data.event);
          if (pr.success) {
            setProgress(pr.data);
            setPhase("downloading");
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [supported]);

  useEffect(() => () => downloadAbortRef.current?.abort(), []);

  const checkUpdate = useCallback(
    async (openSheet = false): Promise<UpdateInfo | null> => {
      checkStarted.current = true;
      setPhase("checking");
      setErrorMessage(null);
      setInstallMessage(null);
      try {
        const res = await libraryFetch("/api/desktop/update/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const raw: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const msg =
            raw &&
            typeof raw === "object" &&
            "error" in raw &&
            raw.error &&
            typeof raw.error === "object" &&
            "message" in raw.error &&
            typeof raw.error.message === "string"
              ? raw.error.message
              : "暂时无法连接更新服务，请检查网络或代理设置后重试。";
          setPhase("error");
          setErrorMessage(msg);
          if (openSheet) setSheetOpen(true);
          return null;
        }
        const parsed = checkResponseSchema.parse(raw);
        setInfo(parsed);
        setProgress(null);
        setVerified(null);
        if (parsed.available) {
          setPhase("available");
          const ignored = readIgnoredVersion();
          if (openSheet) {
            setBadgeDismissed(false);
            setSheetOpen(true);
          } else if (ignored === parsed.latest) {
            setBadgeDismissed(true);
          } else {
            setBadgeDismissed(false);
          }
        } else {
          setPhase("up_to_date");
          if (openSheet) setSheetOpen(true);
        }
        return parsed;
      } catch {
        setPhase("error");
        setErrorMessage("暂时无法连接更新服务，请检查网络或代理设置后重试。");
        if (openSheet) setSheetOpen(true);
        return null;
      }
    },
    [],
  );

  const startDownload = useCallback(async () => {
    if (!info?.runId) {
      setPhase("error");
      setErrorMessage("更新会话已过期，请重新检查更新。");
      return;
    }
    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setPhase("downloading");
    setProgress(null);
    setVerified(null);
    setErrorMessage(null);
    setInstallMessage(null);

    try {
      const res = await libraryFetch("/api/desktop/update/download", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({ runId: info.runId }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const raw = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(
          raw?.error?.message || "下载未能启动，请重新检查更新后重试。",
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let reachedTerminal = false;

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLine = frame
              .split(/\r?\n/)
              .find((line) => line.startsWith("data:"));
            if (!dataLine) continue;
            const ev = updateEvent.parse(JSON.parse(dataLine.slice(5).trim()));
            if (ev.type === "progress") {
              setPhase("downloading");
              setProgress(ev);
            } else if (ev.type === "stage" && ev.stage === "verifying") {
              setPhase("verifying");
            } else if (ev.type === "verified") {
              reachedTerminal = true;
              setVerified(ev);
              setPhase("verified");
            } else if (ev.type === "error") {
              reachedTerminal = true;
              setPhase("error");
              setErrorMessage(ev.reason);
            }
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }

      if (!reachedTerminal && !controller.signal.aborted) {
        setPhase("error");
        setErrorMessage("下载连接提前中断，请重试。");
      }
    } catch (error) {
      if (controller.signal.aborted) {
        setPhase(info.available ? "available" : "idle");
        setProgress(null);
        return;
      }
      setPhase("error");
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "下载或校验未完成，已自动清理临时文件。",
      );
    } finally {
      if (downloadAbortRef.current === controller) {
        downloadAbortRef.current = null;
      }
    }
  }, [info]);

  const cancelDownload = useCallback(async () => {
    downloadAbortRef.current?.abort();
    await libraryFetch("/api/desktop/update/cancel", { method: "POST" }).catch(
      () => {},
    );
    setProgress(null);
    setVerified(null);
    setPhase(info?.available ? "available" : "idle");
  }, [info]);

  const triggerInstall = useCallback(async () => {
    if (!verified?.installToken) {
      setPhase("error");
      setErrorMessage("校验凭证已过期，请重新下载安装包。");
      return;
    }
    setPhase("installing");
    setErrorMessage(null);
    try {
      const res = await libraryFetch("/api/desktop/update/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ installToken: verified.installToken }),
      });
      const raw = (await res.json().catch(() => null)) as {
        mode?: string;
        message?: string;
        error?: { message?: string };
      } | null;
      if (!res.ok) {
        throw new Error(
          raw?.error?.message || "启动安装失败，请重新下载后重试。",
        );
      }
      setPhase("installed");
      setInstallMessage(
        raw?.message ||
          (info?.channel === "signed"
            ? "已完成更新准备，正在自动重启 openFOLIO…"
            : "安装包已通过 SHA-256 校验并已打开，请按系统提示完成安装；本地文献库与钥匙串数据将完整保留。"),
      );
    } catch (error) {
      setPhase("error");
      setErrorMessage(
        error instanceof Error ? error.message : "启动安装程序失败，请重试。",
      );
    }
  }, [info, verified]);

  const ignoreVersion = useCallback((version: string) => {
    try {
      window.localStorage.setItem(IGNORED_VERSION_KEY, version);
    } catch {
      // Ignore storage errors
    }
    setBadgeDismissed(true);
    setSheetOpen(false);
  }, []);

  const dismissBadge = useCallback(() => {
    setBadgeDismissed(true);
  }, []);

  const value = useMemo<UpdateContextValue>(
    () => ({
      supported,
      phase,
      info,
      progress,
      verified,
      errorMessage,
      installMessage,
      sheetOpen,
      badgeDismissed,
      setSheetOpen,
      dismissBadge,
      ignoreVersion,
      checkUpdate,
      startDownload,
      cancelDownload,
      triggerInstall,
    }),
    [
      supported,
      phase,
      info,
      progress,
      verified,
      errorMessage,
      installMessage,
      sheetOpen,
      badgeDismissed,
      dismissBadge,
      ignoreVersion,
      checkUpdate,
      startDownload,
      cancelDownload,
      triggerInstall,
    ],
  );

  return (
    <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>
  );
}

export function useDesktopUpdate(): UpdateContextValue {
  const ctx = useContext(UpdateContext);
  if (!ctx) {
    throw new Error("useDesktopUpdate must be used inside UpdateProvider");
  }
  return ctx;
}
