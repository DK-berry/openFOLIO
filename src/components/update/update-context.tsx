"use client";
import { useT } from "@/i18n/client/use-t";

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
import {
  getClientPref,
  hydrateClientPrefs,
  setClientPref,
  subscribeClientPref,
} from "@/lib/client-prefs";
import { libraryFetch } from "../api";
import { useDesktop } from "../settings/desktop";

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
  return getClientPref("ignoredUpdateVersion", null);
}

function responseIsNextGeneration(res: Response, raw: unknown): boolean {
  if (res.headers.get("X-OpenFOLIO-Reason") === "UPDATE_NEXT_GENERATION") {
    return true;
  }
  if (raw && typeof raw === "object") {
    const obj = raw as {
      nextGeneration?: unknown;
      error?: { code?: unknown; message?: unknown };
    };
    if (obj.nextGeneration === true) return true;
    if (
      typeof obj.error?.code === "string" &&
      obj.error.code.includes("UPDATE_NEXT_GENERATION")
    ) {
      return true;
    }
    if (
      typeof obj.error?.message === "string" &&
      obj.error.message.includes("UPDATE_NEXT_GENERATION")
    ) {
      return true;
    }
  }
  return false;
}

export function UpdateProvider({ children }: { children: ReactNode }) {
  const t = useT("shell");
  const desktopRes = useDesktop();
  const supported = Boolean(desktopRes.data?.desktop);

  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [verified, setVerified] = useState<UpdateVerified | null>(null);
  type StatusKey =
    | "offline"
    | "expired"
    | "downloadFailed"
    | "cleanup"
    | "interrupted"
    | "tokenExpired"
    | "installFailed"
    | "launchFailed"
    | "nextGeneration";
  const [errorKey, setErrorMessage] = useState<StatusKey | null>(null);
  const errorMessage = errorKey && t(errorKey);
  const [installKey, setInstallMessage] = useState<
    "restarting" | "installerOpened" | null
  >(null);
  const installMessage = installKey && t(installKey);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [badgeDismissed, setBadgeDismissed] = useState(false);

  const checkStarted = useRef(false);
  const downloadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void hydrateClientPrefs();
  }, []);

  useEffect(() => {
    if (!info?.latest) return;
    const syncIgnored = () => {
      if (readIgnoredVersion() === info.latest) {
        setBadgeDismissed(true);
      }
    };
    syncIgnored();
    return subscribeClientPref("ignoredUpdateVersion", syncIgnored);
  }, [info?.latest]);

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
            setErrorMessage("cleanup");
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
          if (responseIsNextGeneration(res, raw)) {
            setPhase("error");
            setErrorMessage("nextGeneration");
            if (openSheet) setSheetOpen(true);
            return null;
          }
          const msg = "offline";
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
        setErrorMessage("offline");
        if (openSheet) setSheetOpen(true);
        return null;
      }
    },
    [],
  );

  const startDownload = useCallback(async () => {
    if (info?.nextGeneration) {
      setPhase("available");
      setErrorMessage(null);
      return;
    }
    if (!info?.runId) {
      setPhase("error");
      setErrorMessage("expired");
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
        const raw: unknown = await res.json().catch(() => null);
        if (responseIsNextGeneration(res, raw)) {
          setInfo((prev) => (prev ? { ...prev, nextGeneration: true } : prev));
          setPhase(info ? "available" : "error");
          setErrorMessage(info ? null : "nextGeneration");
          return;
        }
        setPhase("error");
        setErrorMessage("downloadFailed");
        return;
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
              setErrorMessage("cleanup");
            }
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }

      if (!reachedTerminal && !controller.signal.aborted) {
        setPhase("error");
        setErrorMessage("interrupted");
      }
    } catch {
      if (controller.signal.aborted) {
        setPhase(info.available ? "available" : "idle");
        setProgress(null);
        return;
      }
      setPhase("error");
      setErrorMessage("cleanup");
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
    if (info?.nextGeneration) {
      setPhase("available");
      setErrorMessage(null);
      return;
    }
    if (!verified?.installToken) {
      setPhase("error");
      setErrorMessage("tokenExpired");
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
      if (!res.ok) {
        const raw: unknown = await res.json().catch(() => null);
        if (responseIsNextGeneration(res, raw)) {
          setInfo((prev) => (prev ? { ...prev, nextGeneration: true } : prev));
          setVerified(null);
          setPhase(info ? "available" : "error");
          setErrorMessage(info ? null : "nextGeneration");
          return;
        }
        setPhase("error");
        setErrorMessage("installFailed");
        return;
      }
      setPhase("installed");
      setInstallMessage(
        info?.channel === "signed" ? "restarting" : "installerOpened",
      );
    } catch {
      setPhase("error");
      setErrorMessage("launchFailed");
    }
  }, [info, verified]);

  const ignoreVersion = useCallback((version: string) => {
    setClientPref("ignoredUpdateVersion", version);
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
