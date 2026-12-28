"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { researchArtifactSchema, type ResearchArtifact } from "@/shared/steward-v7";
import { readResponseJson } from "../api";
import { useToast } from "../ui/feedback";
import { useStewardT } from "./messages";
import type { StewardClient } from "./session";

export const ARTIFACT_SOURCE_CHANNEL = "openfolio:artifact-source";
export const ARTIFACT_SOURCE_EVENT = "openfolio:artifact-source-changed";

export type ArtifactSourceChangeDetail = {
  session?: string;
  paperId?: string;
  artifactId?: string;
  reason?: "attachment_changed" | "source_revoked" | "artifact_changed";
  at?: number;
};

export function notifyArtifactSourceChanged(detail: ArtifactSourceChangeDetail = {}) {
  if (typeof window === "undefined") return;
  const payload: ArtifactSourceChangeDetail = {
    ...detail,
    session:
      detail.session ??
      (typeof document !== "undefined"
        ? document.documentElement.dataset.librarySession
        : undefined),
    at: detail.at ?? Date.now(),
  };
  try {
    window.dispatchEvent(new CustomEvent(ARTIFACT_SOURCE_EVENT, { detail: payload }));
  } catch {
    /* ignore synthetic environment failures */
  }
  if (typeof BroadcastChannel === "function") {
    try {
      const channel = new BroadcastChannel(ARTIFACT_SOURCE_CHANNEL);
      channel.postMessage(payload);
      channel.close();
    } catch {
      /* private browsing may restrict channels */
    }
  }
  try {
    window.localStorage?.setItem(ARTIFACT_SOURCE_CHANNEL, JSON.stringify(payload));
  } catch {
    /* storage may be unavailable */
  }
}

function matchesArtifactScope(
  detail: unknown,
  session: string,
  artifact: Pick<ResearchArtifact, "id" | "paperIds">,
) {
  if (!detail || typeof detail !== "object") return true;
  const record = detail as ArtifactSourceChangeDetail;
  if (record.session && record.session !== session) return false;
  if (record.artifactId && record.artifactId !== artifact.id) return false;
  if (
    record.paperId &&
    artifact.paperIds.length > 0 &&
    !artifact.paperIds.includes(record.paperId)
  ) {
    return false;
  }
  return true;
}

export function subscribeArtifactInvalidation(
  session: string,
  artifact: Pick<ResearchArtifact, "id" | "paperIds">,
  onInvalidated: () => void,
) {
  if (typeof window === "undefined") return () => {};
  const handleDetail = (detail: unknown) => {
    if (matchesArtifactScope(detail, session, artifact)) onInvalidated();
  };
  const onWindowEvent = (event: Event) => {
    handleDetail((event as CustomEvent).detail);
  };
  const onPapersChanged = () => {
    onInvalidated();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== ARTIFACT_SOURCE_CHANNEL || !event.newValue) return;
    try {
      handleDetail(JSON.parse(event.newValue));
    } catch {
      onInvalidated();
    }
  };
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel === "function") {
    try {
      channel = new BroadcastChannel(ARTIFACT_SOURCE_CHANNEL);
      channel.onmessage = (event) => handleDetail(event.data);
    } catch {
      channel = null;
    }
  }
  window.addEventListener(ARTIFACT_SOURCE_EVENT, onWindowEvent);
  window.addEventListener("folio:papers-changed", onPapersChanged);
  window.addEventListener("storage", onStorage);
  return () => {
    channel?.close();
    window.removeEventListener(ARTIFACT_SOURCE_EVENT, onWindowEvent);
    window.removeEventListener("folio:papers-changed", onPapersChanged);
    window.removeEventListener("storage", onStorage);
  };
}

function readFingerprint(headers: Headers): string | null {
  const direct = headers.get("X-OpenFOLIO-Artifact-Fingerprint")?.trim();
  if (direct) return direct;
  const etag = headers.get("ETag")?.trim();
  if (!etag) return null;
  return etag.replace(/^W\//i, "").replace(/^"|"$/g, "") || null;
}

async function fetchArtifactSnapshot(
  client: StewardClient,
  path: string,
  signal?: AbortSignal,
  ifMatch?: string | null,
) {
  signal?.throwIfAborted();
  client.signal.throwIfAborted();
  const headers: Record<string, string> = {};
  if (ifMatch) headers["If-Match"] = `"${ifMatch}"`;
  const response = await client.fetch(path, {
    method: "GET",
    headers,
    signal,
  });
  signal?.throwIfAborted();
  client.signal.throwIfAborted();
  if (response.status === 409 || response.status === 412) {
    throw new Error("ARTIFACT_CHANGED");
  }
  const body = await readResponseJson(response);
  if (!response.ok || !body.ok) {
    throw new Error(`ARTIFACT_FETCH_${response.status}`);
  }
  return {
    artifact: researchArtifactSchema.parse(body.value),
    fingerprint: readFingerprint(response.headers),
  };
}

function matchesDisplayed(
  client: StewardClient,
  displayed: ResearchArtifact,
  fresh: ResearchArtifact,
) {
  return (
    document.documentElement.dataset.librarySession === client.session &&
    fresh.id === displayed.id &&
    fresh.title === displayed.title &&
    fresh.markdown === displayed.markdown
  );
}

export type CopyArtifactOptions = {
  signal?: AbortSignal;
  expectedFingerprint?: string | null;
  verify?: boolean;
};

// A visible card may outlive its attachment. Re-read under the original
// library session, re-verify the server fingerprint immediately before
// writing to the clipboard so a delayed pre-change 200 cannot leak withdrawn
// text, and never substitute unseen text for the user's selection.
export async function copyCurrentArtifact(
  client: StewardClient,
  displayed: ResearchArtifact,
  current: () => boolean,
  options?: CopyArtifactOptions,
) {
  const signal = options?.signal;
  signal?.throwIfAborted();
  client.signal.throwIfAborted();
  if (!current()) return;

  const path = `/api/steward/artifacts/${encodeURIComponent(displayed.id)}`;
  const first = await fetchArtifactSnapshot(client, path, signal, options?.expectedFingerprint);
  signal?.throwIfAborted();
  client.signal.throwIfAborted();
  if (!current()) return;
  if (
    !matchesDisplayed(client, displayed, first.artifact) ||
    (options?.expectedFingerprint &&
      first.fingerprint &&
      first.fingerprint !== options.expectedFingerprint)
  ) {
    throw new Error("ARTIFACT_CHANGED");
  }

  // Commit-time revalidation against the live server state: closes the window
  // where the first GET produced an old 200 before an attachment replacement,
  // same-path overwrite, or version bump and arrived after the withdrawal.
  if (first.fingerprint || options?.verify) {
    const second = await fetchArtifactSnapshot(client, path, signal, first.fingerprint);
    signal?.throwIfAborted();
    client.signal.throwIfAborted();
    if (!current()) return;
    if (
      !matchesDisplayed(client, displayed, second.artifact) ||
      (first.fingerprint && second.fingerprint !== first.fingerprint)
    ) {
      throw new Error("ARTIFACT_CHANGED");
    }
  }

  signal?.throwIfAborted();
  client.signal.throwIfAborted();
  if (!current()) return;
  if (document.documentElement.dataset.librarySession !== client.session) {
    throw new Error("ARTIFACT_CHANGED");
  }
  await navigator.clipboard.writeText(`# ${first.artifact.title}\n\n${first.artifact.markdown}`);
}

type ActiveCopy = {
  attempt: symbol;
  controller: AbortController;
  invalidated: boolean;
};

export function useArtifactCopy(client: StewardClient, artifact: ResearchArtifact) {
  const toast = useToast();
  const t = useStewardT();
  const snapshotKey = `${client.session}\u0000${artifact.id}\u0000${artifact.title}\u0000${artifact.markdown}`;
  const [copiedFor, setCopiedFor] = useState<string | null>(null);
  const [staleFor, setStaleFor] = useState<string | null>(null);
  const active = useRef<ActiveCopy | null>(null);
  const paperKey = artifact.paperIds.join("\u0000");

  const copied = copiedFor === snapshotKey;
  const stale = staleFor === snapshotKey;

  const markStale = useCallback(() => {
    setStaleFor(snapshotKey);
    setCopiedFor(null);
    const currentAttempt = active.current;
    if (currentAttempt) {
      currentAttempt.invalidated = true;
      currentAttempt.controller.abort(new Error("ARTIFACT_CHANGED"));
    }
  }, [snapshotKey]);

  useEffect(() => {
    const scoped = { id: artifact.id, paperIds: paperKey ? paperKey.split("\u0000") : [] };
    const unsubscribe = subscribeArtifactInvalidation(client.session, scoped, markStale);
    const checkOnFocus = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (client.signal.aborted) return;
      const path = `/api/steward/artifacts/${encodeURIComponent(artifact.id)}`;
      void fetchArtifactSnapshot(client, path)
        .then(({ artifact: fresh }) => {
          if (
            fresh.id !== artifact.id ||
            fresh.title !== artifact.title ||
            fresh.markdown !== artifact.markdown
          ) {
            markStale();
          }
        })
        .catch((error) => {
          if (error instanceof Error && error.message === "ARTIFACT_CHANGED") {
            markStale();
          }
        });
    };
    const onVisibility = () => {
      if (!document.hidden) checkOnFocus();
    };
    window.addEventListener("focus", checkOnFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", checkOnFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      const currentAttempt = active.current;
      active.current = null;
      currentAttempt?.controller.abort();
    };
  }, [client, artifact.id, artifact.title, artifact.markdown, paperKey, markStale]);

  async function handleCopy() {
    const previous = active.current;
    if (previous) {
      active.current = null;
      previous.controller.abort();
    }
    const attempt = Symbol();
    const controller = new AbortController();
    const entry: ActiveCopy = { attempt, controller, invalidated: false };
    active.current = entry;
    const current = () =>
      active.current?.attempt === attempt &&
      !entry.invalidated &&
      !controller.signal.aborted &&
      !client.signal.aborted;
    setCopiedFor(null);
    try {
      await copyCurrentArtifact(client, artifact, current, {
        signal: controller.signal,
      });
      if (!current()) return;
      setCopiedFor(snapshotKey);
      toast(t("copiedOutput"));
      window.setTimeout(() => {
        if (active.current?.attempt === attempt && !entry.invalidated && !client.signal.aborted) {
          setCopiedFor((prev) => (prev === snapshotKey ? null : prev));
        }
      }, 1800);
    } catch (error) {
      const changed =
        entry.invalidated ||
        (error instanceof Error && error.message === "ARTIFACT_CHANGED");
      if (changed) setStaleFor(snapshotKey);
      if (
        (active.current?.attempt === attempt && !client.signal.aborted) ||
        (entry.invalidated && !client.signal.aborted)
      ) {
        toast(t("copyFailed"), true);
      }
    }
  }

  return {
    copied,
    stale,
    clearStale: useCallback(() => setStaleFor(null), []),
    handleCopy,
  };
}
