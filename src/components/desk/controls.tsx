"use client";
import { useT } from "@/i18n/client/use-t";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { TODAY_PATH } from "@/shared/today";
import { forgetReturnPoint, leaveWorkspace } from "../reader/return-point";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { useState, useEffect, type ReactNode } from "react";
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
  label,
  className,
  disabled,
}: {
  source: DeskReference;
  onAdded?: () => void;
  variant?: "inline" | "rail" | "icon";
  label?: string;
  className?: string;
  disabled?: boolean;
}) {
  const t = useT("core");
  const buttonLabel = label ?? t("addDesk");
  const { data, edit, busy } = useDesk();
  const toast = useToast();
  const [sending, setSending] = useState(false);
  async function add() {
    if (!data || busy || sending) return;
    setSending(true);
    try {
      const next = await edit({ action: "add", source });
      toast(next.revision === data.revision ? t("onDesk") : t("putOnDesk"));
      onAdded?.();
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : t("putFailed"), true);
    } finally {
      setSending(false);
    }
  }
  return (
    <button
      type="button"
      data-put-aside={variant}
      aria-label={buttonLabel}
      title={buttonLabel}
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
      {variant !== "icon" ? (
        <span>{buttonLabel}</span>
      ) : (
        <span data-put-aside-label="true">{buttonLabel}</span>
      )}
    </button>
  );
}

export function DeskReaderLink({
  paperId,
  reopen = false,
  onOpen,
  children,
  ...props
}: {
  paperId: string;
  reopen?: boolean;
  onOpen?: () => void;
  className: string;
  title?: string;
  children: ReactNode;
}) {
  const today = usePathname() === TODAY_PATH;
  const { session, close } = useDesk();
  const pathname = "/reader/" + encodeURIComponent(paperId);
  // The desk saves top-level origins. Pass the Pulse subpage explicitly.
  const from = reopen ? TODAY_PATH + "?desk=1" : TODAY_PATH;
  return (
    <Link
      {...props}
      prefetch={false}
      href={today ? { pathname, query: { from } } : pathname}
      onNavigate={() => {
        if (today) forgetReturnPoint();
        else leaveWorkspace(session, paperId, reopen);
        onOpen?.();
        close();
      }}
    >
      {children}
    </Link>
  );
}

export function ContinueReading({ className }: { className?: string }) {
  const t = useT("core");
  const recent = useDesk().data?.recent;
  if (!recent) return null;
  return (
    <DeskReaderLink
      paperId={recent.paperId}
      className={className ?? styles.resume}
      title={recent.title}
    >
      <span className={styles.line}>
        <b>{t("resume")}</b>
        <span>
          {recent.changed ? t("changed") : t("page", { page: recent.page })}
        </span>
      </span>
      <strong>{recent.title}</strong>
      {recent.pages && !recent.changed && (
        <progress
          aria-label={t("position")}
          max={recent.pages}
          value={recent.page}
        />
      )}
    </DeskReaderLink>
  );
}

export function DeskButton({
  paperId,
  page,
  rail = false,
}: Partial<ReaderHere> & { rail?: boolean }) {
  const t = useT("core");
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
      aria-label={t("desk")}
      title={t("desk")}
      data-desk-trigger={rail ? "rail" : "bar"}
      className={rail ? styles.rail : styles.compact}
      onClick={() => open(paperId ? { paperId, page } : undefined)}
    >
      <Leaves />
      <span>{t("desk")}</span>
      {count ? <small>{count}</small> : null}
      {rail && <ChevronRight size={14} />}
    </button>
  );
}

export function ReadingRail() {
  const showResume = usePathname() !== TODAY_PATH;
  const t = useT("core");
  return (
    <section className={styles.dock} aria-label={t("read")}>
      {showResume && <ContinueReading />}
      <DeskButton rail />
    </section>
  );
}
