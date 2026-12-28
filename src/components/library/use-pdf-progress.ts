"use client";

import { useEffect, useEffectEvent, useMemo } from "react";
import { paper, type Paper } from "@/shared";
import { ApiFault, LibraryChanged, request } from "../api";

// A search import can finish after the library or either reader pane opened.
// Check only the active attachments. Revalidate the owning view on completion
// so a late status response cannot replace newer edits or bypass its filters.
export function usePdfProgress(
  data: Paper | Paper[] | undefined,
  session: string,
  refresh: () => Promise<unknown>,
) {
  const revalidate = useEffectEvent(refresh);
  const ids = useMemo(
    () => (Array.isArray(data) ? data : data ? [data] : [])
      .filter((row) => row.pdfStatus === "downloading")
      .map((row) => row.id),
    [data],
  );

  useEffect(() => {
    if (!ids.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    let delay = 1000;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        if (document.hidden) return;
        for (const id of ids) {
          try {
            const current = await request(
              "/api/papers/" + encodeURIComponent(id), paper, "GET", undefined,
              { signal, timeoutMs: 10_000, headers: { "X-Library-Session": session } },
            );
            if (signal.aborted) return;
            if (current.pdfStatus === "downloading") continue;
          } catch (error) {
            if (signal.aborted) return;
            if (error instanceof LibraryChanged ||
                (error instanceof ApiFault && error.fault.status === 403)) {
              controller.abort();
              return;
            }
            // A deleted paper also invalidates the current list. An offline
            // or slow request must not block the rest of the attachments.
            if (!(error instanceof ApiFault && error.fault.status === 404)) continue;
          }
          await revalidate();
          return;
        }
      } catch {
        // A transient failure must not take the note editor off screen.
      } finally {
        delay = Math.min(5000, delay + 500);
        if (!signal.aborted) timer = setTimeout(check, delay);
      }
    }
    timer = setTimeout(check, delay);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [ids, session]);
}
