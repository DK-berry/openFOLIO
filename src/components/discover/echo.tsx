"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { Columns2 } from "lucide-react";
import type { Paper } from "@/shared";
import { annotationToken } from "@/shared/pdf-access";
import type { DiscoverResponse } from "@/shared/discover";
import { lookup, location } from "./api";
import { useCopy } from "./copy";
import { Exploration } from "./explore";
import { located, type Original } from "./originals";
import {
  getClientPref,
  hydrateClientPrefs,
  setClientPref,
  subscribeClientPref,
} from "@/lib/client-prefs";
import styles from "./discover.module.css";

type Pair = { pages: Original[]; title: string; terms: string[] };

// Subscribe to the same immutable SWR snapshot as the main reader. No
// secondary metadata fetch can silently promote a still-visible old edition.
export function usePageMatch(paperId: string, page: number, rendered?: string) {
  const paper = useSWR<Paper>("/api/papers/" + paperId, null).data;
  const attachment = rendered ?? (paper && annotationToken(paper));
  const [enabled, setEnabled] = useState<boolean>();
  const [pair, setPair] = useState<Pair>();
  const [open, setOpen] = useState<Pair>();
  useEffect(() => {
    void hydrateClientPrefs();
    const sync = () => {
      setEnabled(getClientPref("echoEnabled", true));
    };
    sync();
    const unsub = subscribeClientPref("echoEnabled", sync);
    window.addEventListener("storage", sync);
    return () => {
      unsub();
      window.removeEventListener("storage", sync);
    };
  }, []);
  useEffect(() => {
    if (!enabled || !attachment || !page) return;
    const controller = new AbortController();
    const { signal } = controller;
    let attempt = 0;
    async function run() {
      try {
        const data = await lookup<DiscoverResponse>(
          { mode: "echo", source: { paperId, attachment, page, kind: "text" } },
          signal,
        );
        if (signal.aborted) return;
        const hit = data.items[0];
        const right = hit && location(hit);
        setPair(
          located(data.source) && located(right)
            ? {
                pages: [data.source, right],
                title: hit.title,
                terms: hit.terms,
              }
            : undefined,
        );
        if (data.warming && ++attempt < 3) timer = window.setTimeout(run, 1200 * attempt);
      } catch {
        if (!signal.aborted) setPair(undefined);
      }
    }
    let timer = window.setTimeout(run, 950);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, attachment, page, paperId]);
  const current =
    enabled && pair && pair.pages[0].attachment === attachment && pair.pages[0].page === page
      ? pair
      : undefined;
  return {
    current,
    enabled,
    toggle() {
      const next = !enabled;
      setClientPref("echoEnabled", next);
      setPair(undefined);
      setEnabled(next);
    },
    launch() {
      setOpen(current);
    },
    modal: open ? <Exploration start={{ pages: open.pages }} close={() => setOpen(undefined)} /> : null,
  };
}

export function MatchShortcut({ state }: { state: ReturnType<typeof usePageMatch> }) {
  const t = useCopy();
  if (!state.current) return null;
  const label = [t.match, state.current.title, t.pair].join(" · ");
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-discover-pair=""
      className={styles.shortcut}
      onClick={state.launch}
    >
      <Columns2 size={14} />
    </button>
  );
}

export function PageMatch({
  state,
  dismiss,
}: {
  state: ReturnType<typeof usePageMatch>;
  dismiss: () => void;
}) {
  const t = useCopy();
  return (
    <>
      <label className={styles.setting}>
        {t.show}
        <input type="checkbox" checked={!!state.enabled} onChange={state.toggle} />
      </label>
      {state.current && (
        <button
          type="button"
          className={styles.nudge}
          data-page-match=""
          onClick={() => {
            state.launch();
            dismiss();
          }}
        >
          <Columns2 />
          <span>
            {t.pair} · {state.current.title}
            <br />
            {state.current.terms.slice(0, 3).join(" · ")}
          </span>
        </button>
      )}
    </>
  );
}
