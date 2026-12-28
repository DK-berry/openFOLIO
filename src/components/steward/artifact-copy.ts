"use client";

import { useEffect, useRef, useState } from "react";
import { researchArtifactSchema, type ResearchArtifact } from "@/shared/steward-v7";
import { useToast } from "../ui/feedback";
import { useStewardT } from "./messages";
import type { StewardClient } from "./session";

// A visible card may outlive its attachment. Re-read under the original
// library session and never substitute unseen text for the user's selection.
export async function copyCurrentArtifact(
  client: StewardClient,
  displayed: ResearchArtifact,
  current: () => boolean,
) {
  const fresh = await client.request(
    `/api/steward/artifacts/${encodeURIComponent(displayed.id)}`,
    researchArtifactSchema,
  );
  client.signal.throwIfAborted();
  if (!current()) return;
  if (
    document.documentElement.dataset.librarySession !== client.session ||
    fresh.id !== displayed.id ||
    fresh.title !== displayed.title ||
    fresh.markdown !== displayed.markdown
  ) {
    throw Error("ARTIFACT_CHANGED");
  }
  await navigator.clipboard.writeText(`# ${fresh.title}\n\n${fresh.markdown}`);
}

export function useArtifactCopy(client: StewardClient, artifact: ResearchArtifact) {
  const toast = useToast();
  const t = useStewardT();
  const [copied, setCopied] = useState(false);
  const latest = useRef<symbol | null>(null);
  useEffect(() => {
    return () => {
      latest.current = null;
    };
  }, [client, artifact.id, artifact.title, artifact.markdown]);

  async function handleCopy() {
    const attempt = Symbol();
    latest.current = attempt;
    const current = () => attempt === latest.current && !client.signal.aborted;
    setCopied(false);
    try {
      await copyCurrentArtifact(client, artifact, current);
      if (!current()) return;
      setCopied(true);
      toast(t("copiedOutput"));
      window.setTimeout(() => {
        if (current()) setCopied(false);
      }, 1800);
    } catch {
      if (current()) toast(t("copyFailed"), true);
    }
  }
  return { copied, handleCopy };
}
