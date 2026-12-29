"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, BookOpen, Columns2, Compass, ScanSearch, Search, X } from "lucide-react";
import {
  discoverSource,
  type DiscoverHit,
  type DiscoverResponse,
  type DiscoverSource,
  type LocalQuery,
  type Mode,
} from "@/shared/discover";
import { TemporaryAside } from "./aside";
import { LibraryClipImage } from "../clip-image";
import { location, lookup, prepare } from "./api";
import { useCopy } from "./copy";
import type { QueryOrigin } from "./selection-query";
import { OriginalPage, located, type Original } from "./originals";
import { PublicResults } from "./public-results";
import styles from "./discover.module.css";

type Start = { source?: DiscoverSource; query?: string; scope?: LocalQuery["scope"] };
type Step = Start & { pages?: Original[] };
type Navigate = (step: Step) => void;
const modes = ["similar", "origin", "later", "transfer"] as const;
const scopes = ["all", "visual", "figure", "table", "formula"] as const;

function Hit({
  hit,
  source,
  next,
  sessionId,
}: {
  hit: DiscoverHit;
  source?: DiscoverSource;
  next: Navigate;
  sessionId: string;
}) {
  const t = useCopy();
  const target = useMemo(() => ({ ...location(hit), temporarySessionId: sessionId }), [hit, sessionId]);
  const label =
    hit.relation === "later"
      ? t.laterCandidate
      : hit.relation === "similar"
        ? t.candidate
        : hit.relation
          ? t[hit.relation]
          : "";
  const open = () => {
    if (located(target)) next({ pages: [target] });
  };
  return (
    <article className={styles.hit} data-discover-hit={hit.kind} data-page={hit.page}>
      <div className={styles.row}>
        {(hit.imageUrl || located(target)) && (
          <button
            type="button"
            className={styles.thumbnail}
            disabled={!located(target)}
            onClick={open}
            aria-label={t.open + " · " + hit.title}
          >
            {hit.imageUrl ? (
              <LibraryClipImage src={hit.imageUrl} alt={t.clip} loading="lazy" />
            ) : (
              located(target) && <OriginalPage source={target} thumbnail />
            )}
          </button>
        )}
        <div className={styles.body}>
          <div className={styles.meta}>
            <b>
              {t[hit.kind]}
              {hit.page && " · " + t.p + hit.page}
            </b>
            {label && <span>{label}</span>}
            {[
              hit.field,
              hit.venue,
              hit.preprint ? "arXiv " + hit.year : hit.year,
              hit.history && t[hit.history],
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <h3>{hit.title}</h3>
          {hit.citation && <p className={styles.citation}>{hit.citation}</p>}
          <p className={styles.excerpt}>
            <small>
              {hit.clipId
                ? hit.clipStatus === "ready"
                  ? t.generated
                  : t.manual
                : hit.page
                  ? hit.kind === "formula"
                    ? t.equationText
                    : t.excerpt
                  : t.abstract}
            </small>
            {hit.excerpt.replace(/[\p{Co}\p{Cc}]+/gu, "…")}
          </p>
          {hit.definition && <small>{hit.definition}</small>}
          {(hit.terms.length > 0 || hit.layout) && (
            <div className={styles.terms}>
              {t.matched}
              {hit.layout && <span>{t.hint}</span>}
              {hit.terms.slice(0, 6).map((term) => (
                <span key={term}>{term}</span>
              ))}
            </div>
          )}
          <div className={styles.actions}>
            {located(target) ? (
              <>
                <button type="button" onClick={open}>
                  <BookOpen />
                  {t.open}
                </button>
                {located(source) && (
                  <button type="button" onClick={() => next({ pages: [source, target] })}>
                    <Columns2 />
                    {t.pair}
                  </button>
                )}
              </>
            ) : (
              <small>{t.noPage}</small>
            )}
            <button type="button" onClick={() => next({ source: target, query: hit.excerpt.slice(0, 512) })}>
              <Compass />
              {t.explore}
            </button>
            <TemporaryAside source={target} sessionId={sessionId} />
          </div>
        </div>
      </div>
    </article>
  );
}

function SearchStep({ start, next, sessionId }: { start: Start; next: Navigate; sessionId: string }) {
  const t = useCopy();
  const [source, setSource] = useState(start.source);
  const [text, setText] = useState(start.query ?? start.source?.text ?? start.source?.caption ?? "");
  const [scope, setScope] = useState<LocalQuery["scope"]>(start.scope ?? "all");
  const [mode, setMode] = useState<Mode>(start.source ? "similar" : "recall");
  const [result, setResult] = useState<DiscoverResponse>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"failed" | "changed">();
  const [origin, setOrigin] = useState<QueryOrigin>();
  const edited = useRef(false);
  const [submitted, setSubmitted] = useState<{ query?: string }>({});
  const [limit, setLimit] = useState(8);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    void (async () => {
      const prepared = start.source && (await prepare(start.source, signal));
      if (signal.aborted) return;
      const query = (submitted.query ?? start.query ?? prepared?.query ??
        (prepared?.source.text || prepared?.source.caption || ""))
        .trim()
        .slice(0, 8192);
      setSource(prepared?.source);
      if (submitted.query === undefined && !start.query && prepared && !edited.current) {
        setOrigin(prepared.origin);
        setText(query);
      }
      if (!query) {
        setLoading(false);
        return;
      }
      async function run(attempt: number) {
        try {
          const data = await lookup<DiscoverResponse>(
            { query, source: prepared?.source, scope, mode },
            signal,
            sessionId,
          );
          if (signal.aborted) return;
          setResult(data);
          setLoading(false);
          if (data.warming && attempt < 4)
            timer = window.setTimeout(() => void run(attempt + 1), 350 * 2 ** attempt);
        } catch (e) {
          if (!signal.aborted) {
            setResult(undefined);
            setError(e instanceof Error && ["403", "409"].includes(e.message) ? "changed" : "failed");
            setLoading(false);
          }
        }
      }
      await run(0);
    })().catch(() => {
      if (!signal.aborted) {
        setError("changed");
        setLoading(false);
      }
    });
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [mode, scope, submitted, start, sessionId]);

  function search(query: string, lens = mode, filter = scope) {
    setLoading(true);
    setResult(undefined);
    setError(undefined);
    setSubmitted({ query: query.trim() });
    setLimit(8);
    setMode(lens);
    setScope(filter);
    if (list.current) list.current.scrollTop = 0;
  }
  const temporal = mode === "origin" || mode === "later";
  return (
    <div className={styles.searchStep}>
      <div className={styles.controls}>
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            search(text);
          }}
        >
          <label>
            <Search />
            <input
              type="search"
              value={text}
              placeholder={t.example}
              aria-label={t.input}
              onChange={(e) => {
                edited.current = true;
                setOrigin(undefined);
                setText(e.target.value);
              }}
              maxLength={8192}
            />
          </label>
          <select
            aria-label={t.scope}
            value={scope}
            onChange={(e) => search(text, mode, e.target.value as LocalQuery["scope"])}
          >
            {scopes.map((type) => (
              <option key={type} value={type}>
                {t[type]}
              </option>
            ))}
          </select>
          <button type="submit" className="primary" disabled={!text.trim()}>
            {t.search}
          </button>
        </form>
        {source && (
          <div className={styles.tabs}>
            {modes.map((lens) => (
              <button
                type="button"
                key={lens}
                aria-pressed={lens === mode}
                onClick={() => search(text, lens)}
              >
                {t[lens]}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={styles.list} ref={list}>
        {source && (
          <div className={styles.origin}>
            <div className={styles.meta}>
              <b>{t.source}</b>
              {source.page && (
                <button type="button" onClick={() => located(source) && next({ pages: [source] })}>
                  {t.original} · {t.p}
                  {source.page}
                </button>
              )}
              {result?.title}
            </div>
            {origin && <p data-query-origin={origin}>{t[origin]}</p>}
            <p>{source.caption || source.text || t.missing}</p>
            <small>
              {temporal
                ? result && !result.year
                  ? t.noYear
                  : t.chronology
                : mode === "transfer"
                  ? t.transferHint
                  : t.similarity}
            </small>
          </div>
        )}
        {error && (
          <p role="alert">
            {t[error]}{" "}
            <button type="button" onClick={() => search(text)}>
              {t.again}
            </button>
          </p>
        )}
        {loading && <p role="status">{t.working}</p>}
        {!result && !loading && !error && (
          <div className={styles.start}>
            <ScanSearch />
            <p>{source ? t.missing : t.start}</p>
            {t.ideas.map((idea) => (
              <button
                type="button"
                key={idea}
                onClick={() => {
                  setText(idea);
                  search(idea);
                }}
              >
                {idea}
              </button>
            ))}
          </div>
        )}
        {result && (
          <>
            {!!result.references?.length && (
              <div className={styles.origin}>
                <b>{t.refs}</b>
                {result.references.map((ref) => (
                  <p key={ref}>{ref}</p>
                ))}
              </div>
            )}
            <PublicResults
              key={mode + scope + (submitted.query ?? "")}
              suggestion={result.suggestion}
              sessionId={sessionId}
              year={result.year}
              fieldCues={result.fieldCues}
              mode={mode}
              next={(query) => next({ query })}
            />
            <div className={styles.count} role="status">
              {t.results} · {result.items.length}
              {result.warming ? " · " + t.warming : result.limited ? " · " + t.limited : ""}
              {result.warming && (
                <button type="button" onClick={() => search(text)}>
                  {t.again}
                </button>
              )}
            </div>
            {!result.warming && !result.items.length && <p className={styles.empty}>{t.empty}</p>}
            {result.items.slice(0, limit).map((hit) => (
              <Hit
                hit={hit}
                source={source}
                next={next}
                sessionId={sessionId}
                key={[hit.paperId, hit.page, hit.kind, hit.clipId].join("/")}
              />
            ))}
            {limit < result.items.length && (
              <button type="button" className={styles.more} onClick={() => setLimit((n) => n + 8)}>
                {t.more}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function Exploration({ start, close }: { start: Step; close: () => void }) {
  const t = useCopy();
  const [sessionId] = useState(
    () => start.source?.temporarySessionId || start.pages?.[0].temporarySessionId || crypto.randomUUID(),
  );
  const stamp = (step: Step) => ({
    ...step,
    source: step.source && { ...step.source, temporarySessionId: sessionId },
    pages: step.pages?.map((page) => ({ ...page, temporarySessionId: sessionId })),
  });
  const [stack, setStack] = useState<Step[]>(() => [stamp(start)]);
  const current = stack[stack.length - 1];
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    const broadcast = (action: "enter" | "leave") =>
      window.dispatchEvent(
        new CustomEvent("folio:temporary-session", { detail: { action, temporarySessionId: sessionId } }),
      );
    broadcast("enter");
    modal.showModal();
    return () => {
      modal.close();
      broadcast("leave");
    };
  }, [sessionId]);
  const back = () => (stack.length > 1 ? setStack(stack.slice(0, -1)) : close());
  const next = (step: Step) => setStack([...stack, stamp(step)]);
  const title = current.pages
    ? current.pages.length > 1
      ? t.parallel
      : t.original
    : current.source
      ? t.explore
      : t.recall;
  return createPortal(
    <dialog
      className={styles.dialog}
      ref={dialog}
      data-discover-dialog=""
      data-temporary-session={sessionId}
      aria-label={title}
      data-wide={!!current.pages}
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className={styles.head}>
        {stack.length > 1 && (
          <button type="button" onClick={back}>
            <ArrowLeft />
            {t.back}
          </button>
        )}
        <strong>{title}</strong>
        <small>{t.temporary}</small>
        <button type="button" aria-label={t.close} onClick={close}>
          <X />
        </button>
      </div>
      {stack.map((step, index) => (
        <div className={styles.step} key={index} hidden={index !== stack.length - 1}>
          {step.pages ? (
            <div className={styles.pages}>
              {step.pages.map((source) => (
                <OriginalPage
                  key={source.paperId}
                  source={source}
                  shown={index === stack.length - 1}
                  explore={(item) => next({ source: item })}
                />
              ))}
            </div>
          ) : (
            <SearchStep start={step} next={next} sessionId={sessionId} />
          )}
        </div>
      ))}
    </dialog>,
    document.body,
  );
}

export function ExploreHost() {
  const [source, setSource] = useState<DiscoverSource>();
  useEffect(() => {
    const receive = (event: Event) => {
      const parsed = discoverSource.safeParse((event as CustomEvent).detail);
      if (parsed.success) setSource(parsed.data);
    };
    window.addEventListener("folio:explore", receive);
    return () => window.removeEventListener("folio:explore", receive);
  }, []);
  return source ? <Exploration start={{ source }} close={() => setSource(undefined)} /> : null;
}

export function ExploreButton({ source, query, scope, compact }: Start & { compact?: boolean }) {
  const t = useCopy();
  const [open, setOpen] = useState(false);
  const label = source ? t.explore : t.recall;
  return (
    <>
      <button
        type="button"
        className={styles.launch}
        data-discover-open=""
        title={label}
        aria-label={label}
        onClick={() => setOpen(true)}
      >
        {source ? <Compass /> : <ScanSearch />}
        {!compact && <span>{label}</span>}
      </button>
      {open && <Exploration start={{ source, query, scope }} close={() => setOpen(false)} />}
    </>
  );
}
