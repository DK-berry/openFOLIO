"use client";
import { getTemporarySessionHeaders } from "../interests/signal-adapter";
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
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import {
  deskSnapshot,
  type Anchor,
  type DeskChange,
  type DeskSnapshot,
} from "@/shared/desk";
import {
  formatHttpErrorMessage,
  libraryFetch,
  probeLibrarySession,
} from "../api";
import { PanelErrorBoundary } from "../ui/panel-error-boundary";
import { readReturnPoint, forgetReturnPoint } from "../reader/return-point";
import { consumePresentationReturn } from "./audience-session";

const DeskSheet = dynamic(
  () => import("./sheet").then((mod) => mod.DeskSheet),
  { ssr: false },
);

export type ReaderHere = { paperId: string; page?: Anchor };
type Desk = {
  session: string;
  data?: DeskSnapshot;
  error: string;
  busy: boolean;
  refresh: () => Promise<void>;
  edit: (change: DeskChange) => Promise<DeskSnapshot>;
  open: (here?: ReaderHere) => void;
  close: () => void;
  syncPage: (paperId: string, page: Anchor | undefined) => void;
};
const Context = createContext<Desk | null>(null);
export function useDesk() {
  const value = useContext(Context);
  if (!value) throw new Error("DeskProvider missing");
  return value;
}

export function DeskProvider({
  session,
  children,
}: {
  session: string;
  children: ReactNode;
}) {
  const t = useT("core");
  const switched = t("switched");
  const path = usePathname();
  const [data, setData] = useState<DeskSnapshot>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<{ here?: ReaderHere; restore?: number }>();
  const readerPage = useRef<ReaderHere | undefined>(undefined);
  const generation = useRef(0);
  const writing = useRef(false);
  const published = useRef<DeskSnapshot | undefined>(undefined);
  const broadcast = useRef<BroadcastChannel | null>(null);

  const publish = useCallback((snapshot?: DeskSnapshot, message = "") => {
    published.current = snapshot;
    setData(snapshot);
    setError(message);
  }, []);
  const refresh = useCallback(async () => {
    if (writing.current) return;
    const ticket = ++generation.current;
    try {
      const response = await libraryFetch("/api/desk", {
        cache: "no-store",
        headers: { "X-Library-Session": session },
      });
      if (response.status === 403) {
        if (ticket === generation.current) publish(undefined, switched);
        return;
      }
      if (!response.ok) throw new Error();
      const next = deskSnapshot.parse(await response.json());
      if (ticket === generation.current) publish(next);
    } catch {
      if (ticket === generation.current)
        publish(undefined, t("deskUnavailable"));
    }
  }, [session, publish, switched, t]);

  useEffect(() => {
    if (path === "/present" || document.documentElement.dataset.audienceCover)
      return;
    const check = () => {
      if (!document.hidden) void refresh();
    };
    const channel =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("folio-desk")
        : null;
    broadcast.current = channel;
    if (channel) channel.onmessage = check;
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("folio:papers-changed", check);
    document.addEventListener("visibilitychange", check);
    let active = true;
    const frame = requestAnimationFrame(() => {
      const returning = consumePresentationReturn(session);
      if (returning) {
        void refresh().then(() => {
          if (active)
            setSheet({
              here: returning.paper
                ? readerPage.current?.paperId === returning.paper
                  ? readerPage.current
                  : { paperId: returning.paper }
                : undefined,
              restore: returning.scroll,
            });
        });
        return;
      }
      const origin = readReturnPoint(session);
      if (origin?.route === "workspace" && origin.path === path) {
        forgetReturnPoint();
        if (origin.reopen) {
          void refresh().then(() => {
            if (active) setSheet({});
          });
          return;
        }
      }
      check();
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      channel?.close();
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("folio:papers-changed", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [path, refresh, session]);

  const edit = useCallback(
    async (change: DeskChange) => {
      const temporaryHeaders = getTemporarySessionHeaders();
      const current = published.current;
      if (!current || writing.current) throw new Error(t("tryLater"));
      writing.current = true;
      setBusy(true);
      generation.current++;
      try {
        if (change.action === "add") {
          // Do not send even a selected line to a recycled loopback port.
          const check = await probeLibrarySession();
          if (!check.ok || check.session !== session) {
            publish(undefined, switched);
            throw new Error(switched);
          }
        }
        const response = await libraryFetch("/api/desk", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "X-Library-Session": session,
            ...temporaryHeaders,
          },
          body: JSON.stringify({ revision: current.revision, change }),
          keepalive: change.action === "focus",
          skipLibraryProbe: true,
        });
        const json: unknown = await response.json();
        if (!response.ok)
          throw new Error(
            formatHttpErrorMessage(response.status, json, response.headers),
          );
        const result = deskSnapshot.parse(json);
        publish(result);
        broadcast.current?.postMessage("changed");
        return result;
      } catch (reason) {
        writing.current = false;
        void refresh();
        throw reason;
      } finally {
        writing.current = false;
        setBusy(false);
      }
    },
    [publish, refresh, session, switched, t],
  );
  const syncPage = useCallback((paperId: string, page: Anchor | undefined) => {
    readerPage.current = { paperId, page };
    setSheet((prev) =>
      prev?.restore !== undefined && prev.here?.paperId === paperId
        ? { ...prev, here: { paperId, page } }
        : prev,
    );
  }, []);
  const close = useCallback(() => setSheet(undefined), []);
  const open = useCallback(
    (here?: ReaderHere) => {
      void refresh().then(() => setSheet({ here }));
    },
    [refresh],
  );
  const contextValue = useMemo(
    () => ({
      session,
      data,
      busy,
      error,
      edit,
      open,
      close,
      refresh,
      syncPage,
    }),
    [session, data, busy, error, edit, open, close, refresh, syncPage],
  );
  return (
    <Context.Provider value={contextValue}>
      {children}
      {sheet && (
        <PanelErrorBoundary
          panelId="desk"
          panelName={t("deskPanel")}
          onClose={close}
        >
          <DeskSheet here={sheet.here} restore={sheet.restore} />
        </PanelErrorBoundary>
      )}
    </Context.Provider>
  );
}
