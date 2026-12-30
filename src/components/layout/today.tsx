"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  Compass,
  Inbox,
  LibraryBig,
  Sparkle,
} from "lucide-react";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import { PAPER_COUNT_URL, paperCount } from "@/shared";
import { START_COOKIE, todayPreview } from "@/shared/today";
import { useResource } from "../api";
import { ContinueReading } from "../desk/controls";
import { useDesk } from "../desk/provider";
import { ImportPdfLink } from "../library/import-pdf-link";
import styles from "./today.module.css";

function opensToday() {
  try {
    return document.cookie.split(/;\s*/).includes(START_COOKIE + "=today");
  } catch {
    return false;
  }
}

function subscribeStart(change: () => void) {
  window.addEventListener("focus", change);
  window.addEventListener("pageshow", change);
  window.addEventListener("openfolio:start-page", change);
  return () => {
    window.removeEventListener("focus", change);
    window.removeEventListener("pageshow", change);
    window.removeEventListener("openfolio:start-page", change);
  };
}

function StartPreference() {
  const t = useT("shell");
  const checked = useSyncExternalStore(subscribeStart, opensToday, () => false);
  const [failed, setFailed] = useState(false);
  return (
    <label>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          const enable = event.target.checked;
          try {
            document.cookie =
              START_COOKIE +
              "=today; Path=/; SameSite=Lax; Max-Age=" +
              (enable ? 31536000 : 0);
            setFailed(opensToday() !== enable);
            window.dispatchEvent(new Event("openfolio:start-page"));
          } catch {
            setFailed(true);
          }
        }}
      />
      {t("todayStart")}
      {failed && <span role="alert">{t("todayStartFailed")}</span>}
    </label>
  );
}

export function Today() {
  const t = useT("shell");
  const core = useT("core");
  const { locale } = useLocale();
  const desk = useDesk();
  const { open } = desk;
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("desk") !== "1") return;
    url.searchParams.delete("desk");
    window.history.replaceState(null, "", url);
    open();
  }, [open]);
  const library = useResource(PAPER_COUNT_URL, paperCount);
  const { data, error, mutate } = useResource(
    "/api/radar/today",
    todayPreview,
    desk.session,
  );
  const day = data?.day;
  useEffect(() => {
    const refresh = () => void mutate();
    function restored(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }
    window.addEventListener("pageshow", restored);
    window.addEventListener("folio:sync-completed", refresh);
    const midnight = day && Date.parse(day + "T00:00:00+08:00") + 86_400_000;
    const timer =
      midnight &&
      window.setTimeout(refresh, Math.max(1000, midnight - Date.now()));
    return () => {
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("folio:sync-completed", refresh);
      if (timer) window.clearTimeout(timer);
    };
  }, [mutate, day]);

  const empty = library.data?.total === 0 && data?.next === null;
  return (
    <div className={styles.scroll}>
      <div className={styles.page}>
        <div className={styles.top}>
          {day && (
            <time dateTime={day}>
              {new Intl.DateTimeFormat(locale, {
                dateStyle: "full",
                timeZone: "Asia/Shanghai",
              }).format(new Date(day))}
            </time>
          )}
          <StartPreference />
        </div>

        {desk.data?.recent && <ContinueReading className={styles.resume} />}
        {desk.error && (
          <p role="status">
            {desk.error} <button onClick={desk.refresh}>{core("retry")}</button>
          </p>
        )}

        {empty && (
          <section className={styles.start}>
            <h2>{t("todayLibrary")}</h2>
            <p>{t("todayLibraryHint")}</p>
            <div>
              <ImportPdfLink />
              <Link prefetch={false} href="/venues">
                <LibraryBig />
                {t("todaySetup")}
              </Link>
              <Link prefetch={false} href="/directions">
                <Compass />
                {t("directions")}
              </Link>
            </div>
          </section>
        )}

        {error ? (
          <p role="status">
            {t("todayRefresh")}{" "}
            <button onClick={() => void mutate()}>{core("retry")}</button>
          </p>
        ) : !data ? (
          <p role="status">{core("loading")}</p>
        ) : (
          // A fresh document won't reuse a paginated snapshot of just-reviewed papers.
          <a
            className={styles.item}
            href="/triage?from=today"
          >
            <Inbox />
            <span>
              <b>
                {data.next
                  ? t(data.next.arrivedToday ? "todayLatest" : "todayPending")
                  : t("triage")}
              </b>
              {data.next ? (
                <strong>{data.next.title}</strong>
              ) : (
                <small>{t("todayCaughtUp")}</small>
              )}
            </span>
            <span className={styles.action}>
              {data.next && <span>{t("todayReview")}</span>}
              <ArrowRight />
            </span>
          </a>
        )}

        {!desk.data?.recent &&
          !empty &&
          library.data &&
          library.data.total > 0 && (
            <Link className={styles.item} href="/library" prefetch={false}>
              <BookOpen />
              <span>{t("todayChoose")}</span>
              <ArrowRight />
            </Link>
          )}

        <Link className={styles.item} href="/pulse" prefetch={false}>
          <Sparkle />
          <span>
            <b>{t("todayDaily")}</b>
            {data?.dailyTitle && <strong>{data.dailyTitle}</strong>}
            <small>{t("todayPulse")}</small>
          </span>
          <ArrowRight />
        </Link>
      </div>
    </div>
  );
}
