"use client";

import { useState } from "react";
import { Undo2 } from "lucide-react";
import { useT } from "@/i18n/client/use-t";
import { deskSnapshot, type DeskChange } from "@/shared/desk";
import type { DiscoverSource } from "@/shared/discover";
import { libraryFetch } from "../api";
import { Leaves } from "../desk/controls";
import { useDesk } from "../desk/provider";
import { useToast } from "../ui/feedback";
import { check } from "./api";
import { useCopy } from "./copy";
import { located } from "./originals";

// Keep the temporary session on the actual write, including completion
// after a dialog was closed. The ordinary desk mutation remains unchanged.
export function TemporaryAside({ source, sessionId }: { source: DiscoverSource; sessionId: string }) {
  const t = useT("core");
  const copy = useCopy();
  const toast = useToast();
  const { data, busy, session, refresh } = useDesk();
  const [adding, setAdding] = useState(false);
  const [undo, setUndo] = useState<string>();
  const label = undo ? copy.undo : t("addDesk");
  async function update() {
    if (!data || busy || adding) return;
    setAdding(true);
    try {
      const { paperId, clipId } = source;
      const checked = !undo && located(source) && (await check(source, new AbortController().signal));
      const change: DeskChange = undo
        ? { action: "remove", id: undo }
        : {
            action: "add",
            source: clipId
              ? { paperId, clipId }
              : {
                  paperId,
                  anchor: checked && source.page ? { page: source.page, version: checked.digest } : undefined,
                },
          };
      const response = await libraryFetch("/api/desk", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "X-Library-Session": session,
          "X-Folio-Temporary-Session": sessionId,
        },
        body: JSON.stringify({ revision: data.revision, change }),
      });
      if (!response.ok) throw Error();
      const next = deskSnapshot.parse(await response.json());
      const added = next.items.find((row) => !data.items.some((old) => old.id === row.id));
      setUndo(undo ? undefined : added?.id);
      toast(undo ? copy.undone : added ? t("putOnDesk") : t("onDesk"));
      if (typeof BroadcastChannel === "function") {
        const channel = new BroadcastChannel("folio-desk");
        channel.postMessage("changed");
        channel.close();
      }
    } catch {
      toast(t("putFailed"), true);
    } finally {
      await refresh();
      setAdding(false);
    }
  }
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={!data || busy || adding}
      data-discover-aside=""
      onClick={() => void update()}
    >
      {undo ? (
        <>
          <Undo2 />
          {copy.undo}
        </>
      ) : (
        <Leaves size={16} />
      )}
    </button>
  );
}
