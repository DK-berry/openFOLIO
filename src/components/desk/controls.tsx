"use client";

import Link from "next/link";
import { leaveWorkspace } from "../reader/return-point";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { useState, useEffect } from "react";
import type { DeskReference } from "@/shared/desk";
import { useToast } from "../ui/feedback";
import { useDesk, type ReaderHere } from "./provider";
import styles from "./desk.module.css";

export function Leaves({ size = 20 }: { size?: number }) {
  return (
    <svg
      className={styles.leaves}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M5.5 18 3.4 5.8Q3.2 4.4 4.6 4.2L14 2.6Q15.4 2.4 15.6 3.8L16 6" />
      <g transform="rotate(6 14 14)">
        <path
          d="M8 6.5Q8 5 9.5 5H17l4 4v10.5q0 1.5-1.5 1.5h-10Q8 21 8 19.5Z"
          fill="var(--surface)"
        />
        <path d="M16.7 5.2v3q0 1.2 1.2 1.2h2.8M11.5 13h6m-6 3h4" />
      </g>
    </svg>
  );
}

export function PutAside({
  source,
  onAdded,
  variant = "inline",
  className,
  disabled,
}: {
  source: DeskReference;
  onAdded?: () => void;
  variant?: "inline" | "rail" | "icon";
  className?: string;
  disabled?: boolean;
}) {
  const { data, edit, busy } = useDesk();
  const toast = useToast();
  const [sending, setSending] = useState(false);
  async function add() {
    if (!data || busy || sending) return;
    setSending(true);
    try {
      const next = await edit({ action: "add", source });
      toast(next.revision === data.revision ? "已在手边" : "已放到手边");
      onAdded?.();
    } catch (reason) {
      toast(
        reason instanceof Error ? reason.message : "未能放到手边，请重试",
        true,
      );
    } finally {
      setSending(false);
    }
  }
  return (
    <button
      type="button"
      data-put-aside={variant}
      aria-label="放到手边"
      title="放到手边"
      className={className ?? styles.put}
      disabled={disabled || busy || !data}
      onClick={() => void add()}
    >
      <span>
        {sending ? (
          <LoaderCircle className="animate-spin" />
        ) : (
          <Leaves size={17} />
        )}
      </span>
      {variant !== "icon" && <span>{"放到手边"}</span>}
    </button>
  );
}

export function ContinueReading() {
  const { data, close, session } = useDesk();
  const recent = data?.recent;
  if (!recent) return null;
  return (
    <Link
      prefetch={false}
      className={styles.resume}
      href={"/reader/" + encodeURIComponent(recent.paperId)}
      onNavigate={() => {
        leaveWorkspace(session, recent.paperId, false);
        close();
      }}
      title={recent.title}
    >
      <span className={styles.line}>
        <b>继续阅读</b>
        <span>{recent.changed ? "PDF 已更换" : `第 ${recent.page} 页`}</span>
      </span>
      <strong>{recent.title}</strong>
      {recent.pages && !recent.changed && (
        <progress
          aria-label="阅读位置"
          max={recent.pages}
          value={recent.page}
        />
      )}
    </Link>
  );
}

export function DeskButton({
  paperId,
  page,
  rail = false,
}: Partial<ReaderHere> & { rail?: boolean }) {
  const { data, open, syncPage } = useDesk();
  const pageNumber = page?.page,
    version = page?.version;
  useEffect(() => {
    if (paperId)
      syncPage(
        paperId,
        pageNumber && version ? { page: pageNumber, version } : undefined,
      );
  }, [syncPage, paperId, pageNumber, version]);
  const count = data?.items.length;
  return (
    <button
      type="button"
      aria-label="手边"
      title="手边"
      data-desk-trigger={rail ? "rail" : "bar"}
      className={rail ? styles.rail : styles.compact}
      onClick={() => open(paperId ? { paperId, page } : undefined)}
    >
      <Leaves />
      <span>手边</span>
      {count ? <small>{count}</small> : null}
      {rail && <ChevronRight size={14} />}
    </button>
  );
}

export function ReadingRail() {
  return (
    <section className={styles.dock} aria-label="阅读">
      <ContinueReading />
      <DeskButton rail />
    </section>
  );
}
