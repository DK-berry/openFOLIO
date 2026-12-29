"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Globe2 } from "lucide-react";
import { useSWRConfig } from "swr";
import { PAPER_COUNT_URL } from "@/shared";
import type { z } from "zod";
import type { paperSearchPublication } from "../library/paper-search-contract";
import { libraryFetch } from "../api";
import { lookup } from "./api";
import { useCopy } from "./copy";
import { otherField } from "@/shared/discover-fields";
import type { Mode } from "@/shared/discover";
import styles from "./discover.module.css";

type Publication = z.infer<typeof paperSearchPublication> & { inLibrary: boolean };
type Response = { items: Publication[]; unavailableSources: string[] };

function Save({ item, sessionId }: { item: Publication; sessionId: string }) {
  const t = useCopy();
  const { mutate } = useSWRConfig();
  const [state, setState] = useState(item.inLibrary ? "savedNow" : "save");
  async function save() {
    setState("saving");
    try {
      const response = await libraryFetch("/api/papers/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Folio-Temporary-Session": sessionId },
        body: JSON.stringify({ ...item, inLibrary: undefined, downloadOaPdf: false }),
      });
      if (!response.ok) throw Error();
      setState("savedNow");
      void mutate((key) => {
        const url = Array.isArray(key) ? key[0] : key;
        return (
          typeof url === "string" &&
          (url === PAPER_COUNT_URL ||
            url === "/api/collections" ||
            url.startsWith("/api/papers?q=") ||
            url.startsWith("/api/library-views/"))
        );
      });
      window.dispatchEvent(
        new CustomEvent("folio:papers-changed", { detail: { temporarySessionId: sessionId } }),
      );
    } catch {
      setState("saveError");
    }
  }
  return (
    <button type="button" onClick={() => void save()} disabled={state === "saving" || state === "savedNow"}>
      {state === "saving"
        ? "…"
        : state === "saveError"
          ? t.saveError
          : state === "savedNow"
            ? t.savedNow
            : t.save}
    </button>
  );
}

export function PublicResults({
  suggestion,
  sessionId,
  year,
  fieldCues,
  mode,
  next,
}: {
  suggestion: string;
  sessionId: string;
  year?: number;
  fieldCues?: string[];
  mode: Mode;
  next: (query: string) => void;
}) {
  const t = useCopy();
  const [query, setQuery] = useState(suggestion);
  const [result, setResult] = useState<Response>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function search() {
    controller.current?.abort();
    const current = (controller.current = new AbortController());
    setLoading(true);
    setResult(undefined);
    setFailed(false);
    try {
      const response = await lookup<Response>(
        { action: "public", consent: true, query: query.trim() },
        current.signal,
        sessionId,
      );
      if (!current.signal.aborted) setResult(response);
    } catch {
      if (!current.signal.aborted) setFailed(true);
    } finally {
      if (!current.signal.aborted) setLoading(false);
    }
  }
  const items = result?.items
    .filter((item) => {
      if (!year) return true;
      if (mode === "later") return item.year && item.year > year;
      if (mode === "origin") return item.year && item.year < year;
      return true;
    })
    .map((item) => ({
      item,
      field:
        mode === "transfer" && fieldCues
          ? otherField(fieldCues, item.title + " " + (item.abstract ?? "").slice(0, 2500))
          : undefined,
    }))
    .sort((a, b) => Number(!!b.field) - Number(!!a.field));
  return (
    <details className={styles.public}>
      <summary>
        <Globe2 /> {t.public}
      </summary>
      <p>{t.privacy}</p>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <input
          value={query}
          aria-label={t.terms}
          maxLength={512}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="primary" disabled={loading || !query.trim()}>
          {loading ? "…" : t.send}
        </button>
      </form>
      {failed && <p role="alert">{t.failed}</p>}
      {!!result?.unavailableSources.length && (
        <p role="status">
          {t.unavailable} · {result.unavailableSources.join(", ")}
        </p>
      )}
      {items?.length === 0 && <p role="status">{t.unavailablePublic}</p>}
      {items?.map(({ item, field }, index) => {
        const { title, url, doi, arxivId } = item;
        const href = doi
          ? "https://doi.org/" + doi
          : arxivId
            ? "https://arxiv.org/abs/" + arxivId
            : url?.startsWith("https://")
              ? url
              : undefined;
        return (
          <article className={styles.hit} key={index + title}>
            <div className={styles.meta}>
              {[field ? t.different : t.candidate, field, item.venueName, item.year]
                .filter(Boolean)
                .join(" · ")}
            </div>
            <h3>{title}</h3>
            <small>{item.authors.slice(0, 4).join(", ")}</small>
            {item.abstract && <p>{item.abstract.slice(0, 320)}</p>}
            <div className={styles.actions}>
              {href && (
                <a href={href} rel="noopener noreferrer" target="_blank">
                  {t.external}
                  <ArrowUpRight />
                </a>
              )}
              <Save item={item} sessionId={sessionId} />
              <button type="button" onClick={() => next(title)}>
                {t.explore}
              </button>
            </div>
          </article>
        );
      })}
    </details>
  );
}
