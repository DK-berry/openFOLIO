"use client";

import { useCallback, useState } from "react";
import useSWR from "swr";
import {
  noteConflict,
  noteLibraryHeader,
  revisionedNote,
  revisionedNoteEnvelope,
} from "@/app/api/papers/[id]/notes/contract";
import { errors, libraryFetch } from "../api";

export const EMPTY_NOTE = { revision: 0, markdown: "" };

class ChangedLibrary extends Error {}

// Pin the page's original library even when a new engine reuses the origin,
// issues another cookie or causes SWR to revalidate an open tab.
async function read(
  url: string,
  libraryScope: string,
  method: "GET" | "HEAD",
  signal?: AbortSignal,
) {
  const response = await libraryFetch(url, {
    method,
    signal,
    cache: "no-store",
    headers: { [noteLibraryHeader]: libraryScope },
  });
  if (
    response.status === 412 ||
    (response.ok && response.headers.get(noteLibraryHeader) !== libraryScope)
  )
    throw new ChangedLibrary();
  if (!response.ok) throw new Error(errors()("noteRead"));
  return response;
}

export function useLibraryNote(paperId: string, libraryScope: string) {
  const url = `/api/papers/${encodeURIComponent(paperId)}/notes`;
  const [blocked, setBlocked] = useState(false);
  const { data, error, mutate } = useSWR(
    [url, libraryScope],
    async () => {
      const response = await read(url, libraryScope, "GET");
      return revisionedNoteEnvelope.parse(await response.json());
    },
    { keepPreviousData: false, shouldRetryOnError: false },
  );

  const save = useCallback(
    async (markdown: string, expectedRevision: number, signal: AbortSignal) => {
      try {
        // Don't send draft text to a known different library. The PUT checks
        // the same binding again in case the switch happens after this probe.
        await read(url, libraryScope, "HEAD", signal);
        const response = await libraryFetch(url, {
          method: "PUT",
          signal,
          // Notes enforce persistent per-SQLite ownership via X-Note-Library
          // and libraryScope so an open tab can reconnect after a same-library
          // restart and still receive 412 if the library actually switched.
          skipLibraryProbe: true,
          headers: { "Content-Type": "application/json" },
          // A pre-scope engine rejects unknown JSON fields, unlike headers.
          body: JSON.stringify({ markdown, expectedRevision, libraryScope }),
        });
        if (response.status === 412 || response.status === 428)
          throw new ChangedLibrary();
        const json = await response.json();
        signal.throwIfAborted();
        if (response.status === 409) {
          const { note } = noteConflict.parse(json);
          await mutate({ note }, false);
          return { conflict: note ?? EMPTY_NOTE };
        }
        if (!response.ok) throw new Error(errors()("noteSave"));
        const saved = revisionedNote.parse(json);
        await mutate({ note: saved }, false);
        return { saved };
      } catch (error) {
        if (!signal.aborted && error instanceof ChangedLibrary) setBlocked(true);
        throw error;
      }
    },
    [libraryScope, mutate, url],
  );
  return {
    data,
    error,
    mutate,
    save,
    changed: blocked || error instanceof ChangedLibrary,
  };
}
