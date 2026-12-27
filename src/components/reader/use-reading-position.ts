"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/i18n/client/use-t";
import { readerRestore, type ReaderSettings } from "@/shared/desk";
import { libraryFetch } from "../api";
import { useToast } from "../ui/feedback";
import { useDesk } from "../desk/provider";

type Point = {
  page: number;
  offset: number;
  horizontal: number;
  lead?: number;
};
type Restore = { key: string; point: Point };
const start: Point = { page: 1, offset: 0, horizontal: 0 };

export function useReadingPosition(
  paperId: string,
  version: string | null,
  settings: Omit<ReaderSettings, "horizontal">,
  apply: (settings: ReaderSettings) => void,
  preview: boolean,
) {
  const { session, refresh } = useDesk();
  const toast = useToast();
  const t = useT("reader");
  const key = paperId + ":" + version;
  const url = "/api/papers/" + encodeURIComponent(paperId) + "/position";
  const [restored, setRestored] = useState<Restore>();
  const state = useRef<{
    key: string;
    point: Point;
    settings: Omit<ReaderSettings, "horizontal">;
    epoch: number;
    sequence: number;
    pending: boolean;
    activity?: number;
    timer?: ReturnType<typeof setTimeout>;
  } | null>(null);
  const currentSettings = useRef(settings);
  const refreshRef = useRef(refresh);
  const tRef = useRef(t);
  useEffect(() => {
    currentSettings.current = settings;
    refreshRef.current = refresh;
    tRef.current = t;
  }, [settings, refresh, t]);

  const flush = useCallback(
    (preferencesOnly = false) => {
      const active = state.current;
      if (active?.key !== key || (!active.pending && !preferencesOnly)) return;
      clearTimeout(active.timer);
      active.timer = undefined;
      const sequence = ++active.sequence;
      const { page, offset, horizontal, lead } = active.point;
      const only = active.activity === undefined;
      active.pending = false;
      void libraryFetch(url, {
        method: "PUT",
        keepalive: true,
        skipLibraryProbe: true,
        headers: {
          "Content-Type": "application/json",
          "X-Library-Session": session,
        },
        body: JSON.stringify({
          pdfVersion: version,
          page,
          offset,
          settings: { ...active.settings, horizontal, lead },
          sequence,
          epoch: active.epoch,
          preferencesOnly: only,
          activity: active.activity,
        }),
      })
        .then((response) => {
          if (!response.ok) throw new Error();
          if (sequence === active.sequence && !active.pending)
            active.activity = undefined;
          if (!only && active !== state.current) void refreshRef.current();
        })
        .catch(() => {
          if (active === state.current && sequence === active.sequence) {
            toast(t("positionSaveFailed"), true);
          }
        });
    },
    [key, session, t, toast, url, version],
  );

  useEffect(() => {
    if (!version) return;
    const controller = new AbortController();
    const hide = () => flush();
    const visibility = () => {
      if (document.hidden) hide();
    };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    void libraryFetch(url + "?pdfVersion=" + version, {
      cache: "no-store",
      signal: controller.signal,
      headers: { "X-Library-Session": session },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const saved = readerRestore.parse(await response.json());
        controller.signal.throwIfAborted();
        const point =
          saved.position?.pdfVersion === version
            ? {
                page: saved.position.page,
                offset: saved.position.offset,
                horizontal: saved.settings?.horizontal ?? 0,
                lead: saved.settings?.lead,
              }
            : start;
        let initial = currentSettings.current;
        if (saved.settings) {
          const { horizontal, lead, ...panels } = saved.settings;
          initial = panels;
          apply({ ...panels, horizontal, lead });
        }
        state.current = {
          key,
          point,
          settings: initial,
          epoch: saved.epoch,
          sequence: 0,
          pending: false,
        };
        if (saved.changed) toast(tRef.current("positionPdfReplaced"));
        setRestored({ key, point });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        toast(tRef.current("positionRestoreFailed"), true);
        setRestored({ key, point: start });
      });
    return () => {
      controller.abort();
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
      hide();
      state.current = null;
    };
  }, [apply, flush, key, session, toast, url, version]);

  // Panel switches never promote a paper to the top of Continue Reading.
  useEffect(() => {
    const active = state.current;
    if (
      preview ||
      active?.key !== key ||
      restored?.key !== key ||
      JSON.stringify(active.settings) === JSON.stringify(settings)
    )
      return;
    active.settings = settings;
    flush(true);
  }, [key, settings, restored, flush, preview]);

  const save = useCallback(
    (point: Point, immediate = false) => {
      const active = state.current;
      if (active?.key !== key) return;
      active.point = point;
      active.pending = true;
      active.activity = Date.now();
      if (immediate) flush();
      else active.timer ??= setTimeout(flush, 350);
    },
    [flush, key],
  );

  return {
    initial: version
      ? restored?.key === key
        ? restored.point
        : undefined
      : start,
    save,
  };
}
