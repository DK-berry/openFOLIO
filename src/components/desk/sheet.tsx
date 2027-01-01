"use client";
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useT } from "@/i18n/client/use-t";

import { LibraryClipImage } from "../clip-image";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  LayoutDashboard,
  List,
  Minus,
  Play,
  X,
} from "lucide-react";
import { excerptContext, type DeskChange, type DeskEntry } from "@/shared/desk";
import type { DeskBoardStateV1, DeskViewModeV1 } from "@/shared/desk-board-v1";
import { libraryFetch } from "../api";
import { fetchDeskBoard, saveDeskBoardMode } from "./board-api";
import { useDesk, type ReaderHere } from "./provider";
import { ContinueReading, DeskReaderLink, Leaves } from "./controls";
import { beginPresentation } from "./audience-session";
import { useLocale } from "@/i18n/client/provider";
import { deskCaption, resolveDeskClipAttachment } from "./desk-clip-meta";
import { SourcePage } from "./source-page";
import { PanelErrorBoundary } from "../ui/panel-error-boundary";
import { MagneticSortableList, SegmentedCapsule } from "../ui-craft";
import styles from "./desk.module.css";

const DeskBoardCanvas = dynamic(
  () => import("./desk-board-canvas").then((mod) => mod.DeskBoardCanvas),
  {
    ssr: false,
    loading: function BoardLoading() {
      const t = useT("desk");
      return (
        <div className={styles.empty} role="status">
          {t("deskLoading")}
        </div>
      );
    },
  },
);

function Label({ item }: { item: DeskEntry }) {
  const { locale } = useLocale();
  const t = useT("desk");
  return (
    <span className={styles.label}>
      {locale === "en-US" ? (item.citationEn ?? item.citation) : item.citation}
      {item.anchor && " " + t("pageSuffix", { page: item.anchor.page })}
      {item.status &&
        ` · ${locale === "en-US" ? (item.statusEn ?? item.status) : item.status}`}
    </span>
  );
}

type ContextMemory = Map<string, { before: string; after: string }>;
function Excerpt({ item, memory }: { item: DeskEntry; memory: ContextMemory }) {
  const t = useT("desk");
  const { session } = useDesk();
  const [expanded, setExpanded] = useState(() => memory.has(item.id));
  const [context, setContext] = useState(() => memory.get(item.id));
  const [failed, setFailed] = useState(false);
  const text = item.anchor?.selection?.text;
  useEffect(() => {
    if (!expanded || context) return;
    const controller = new AbortController();
    void libraryFetch("/api/desk", {
      method: "POST",
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-Library-Session": session,
      },
      body: JSON.stringify({ id: item.id }),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = excerptContext.parse(await response.json());
        if (!controller.signal.aborted) {
          memory.set(item.id, data);
          setContext(data);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [context, expanded, item.id, session, memory]);
  if (item.changed) return <p className={styles.caution}>{t("replaced")}</p>;
  const detail = item.anchor
    ? text
      ? t("context")
      : t("beginning")
    : t("abstract");
  return (
    <>
      {(text || expanded) && (
        <blockquote>
          {expanded && <span>{context?.before}</span>}
          {text && <strong>{text}</strong>}
          {expanded && <span>{context?.after}</span>}
        </blockquote>
      )}
      {expanded && !context?.before && !context?.after && (
        <p className={styles.hint}>
          {failed
            ? t("sourceFailed")
            : context
              ? t("noDetail", { detail })
              : t("reading")}
        </p>
      )}
      <button
        className={styles.expand}
        aria-expanded={expanded}
        onClick={() => {
          setFailed(false);
          if (expanded) memory.delete(item.id);
          else if (context) memory.set(item.id, context);
          setExpanded(!expanded);
        }}
      >
        {expanded ? t("less", { detail }) : t("more", { detail })}
      </button>
    </>
  );
}

const DESK_MODE_KEY = "openfolio:desk-view-mode";

function readStoredDeskMode(): DeskViewModeV1 {
  try {
    const raw = window.sessionStorage.getItem(DESK_MODE_KEY);
    if (raw === "board" || raw === "list") return raw;
  } catch {
    // Ignore storage access errors.
  }
  return "list";
}

function writeStoredDeskMode(mode: DeskViewModeV1) {
  try {
    window.sessionStorage.setItem(DESK_MODE_KEY, mode);
  } catch {
    // Ignore storage write errors.
  }
}

export function DeskSheet(props: React.ComponentProps<typeof DeskSheetBody>) {
  return (
    <LazyScope ns="desk">
      <DeskSheetBody {...props} />
    </LazyScope>
  );
}

function DeskSheetBody({
  here,
  restore,
}: {
  here?: ReaderHere;
  restore?: number;
}) {
  const t = useT("desk");
  const { data, error, close, edit, busy, refresh, session } = useDesk();
  const [viewMode, setViewMode] = useState<DeskViewModeV1>(() =>
    typeof window !== "undefined" ? readStoredDeskMode() : "list",
  );
  const boardSnapshotRef = useRef<DeskBoardStateV1 | null>(null);
  const modeSaveChainRef = useRef<Promise<DeskBoardStateV1 | null>>(
    Promise.resolve(null),
  );
  const userSwitchedModeRef = useRef(false);

  // Hydrate persisted list/board mode from SQLite desk_board_state.mode so
  // desktop restarts (across ephemeral ports) keep the user's last view mode.
  useEffect(() => {
    const controller = new AbortController();
    userSwitchedModeRef.current = false;
    boardSnapshotRef.current = null;
    void fetchDeskBoard(controller.signal, session)
      .then(({ board }) => {
        if (controller.signal.aborted) return;
        boardSnapshotRef.current = board;
        if (userSwitchedModeRef.current) return;
        if (restore !== undefined && board.mode !== "list") return;
        setViewMode(board.mode);
        writeStoredDeskMode(board.mode);
      })
      .catch(() => {
        // Offline or transient error: retain optimistic session cache cleanly.
      });
    return () => controller.abort();
  }, [session, restore]);

  const waitForModeSync = useCallback(
    () => modeSaveChainRef.current,
    [],
  );

  const handleBoardSynced = useCallback((board: DeskBoardStateV1) => {
    boardSnapshotRef.current = board;
  }, []);

  function switchMode(next: DeskViewModeV1) {
    userSwitchedModeRef.current = true;
    setViewMode(next);
    writeStoredDeskMode(next);
    modeSaveChainRef.current = modeSaveChainRef.current
      .catch(() => null)
      .then(() => saveDeskBoardMode(next, session, boardSnapshotRef.current))
      .then((saved) => {
        boardSnapshotRef.current = saved;
        return saved;
      })
      .catch(() => null);
  }
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");
  const [memory] = useState<ContextMemory>(() => new Map());
  const [undo, setUndo] = useState<string>();
  const [source, setSource] = useState<string>();
  const back = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const returnPoint = useRef<{ id: string; offset: number } | null>(null);
  const play = useRef<HTMLButtonElement>(null);
  const [current, setCurrent] = useState<string>();
  const lastScroll = useRef<number | undefined>(restore);
  const pending = useRef<string | undefined>(undefined);
  const initialized = useRef(false);
  const userScroll = useRef(false);
  const { locale } = useLocale();
  const focus = data?.items.some((item) => item.id === current)
    ? current
    : data?.focus;
  const original = data?.items.find((e) => e.id === source && !e.changed);
  const available = data?.items.filter((e) => !e.changed) ?? [];

  // Another window may remove the source. Undo must not reopen the preview.
  if (source && !original) {
    setSource(undefined);
    setCurrent(undefined);
  }

  useLayoutEffect(() => {
    if (source) {
      back.current?.focus({ preventScroll: true });
      return;
    }
    const point = returnPoint.current;
    const host = list.current;
    if (!point || !host) return;
    returnPoint.current = null;
    userScroll.current = false;
    const button = host.querySelector<HTMLButtonElement>(
      `[data-desk-id="${point.id}"] [data-source-jump]`,
    );
    if (button) {
      // Restore the button's position even if entries above it have moved.
      host.scrollTop +=
        button.getBoundingClientRect().top -
        host.getBoundingClientRect().top -
        point.offset;
      button.focus({ preventScroll: true });
    } else {
      const heading = host.querySelector<HTMLElement>(
        '[aria-current="true"] h3',
      );
      (heading ?? dismiss.current)?.focus();
    }
  }, [source]);

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 5000);
    return () => {
      modal.close();
      clearInterval(timer);
    };
  }, [refresh]);

  const locate = useCallback((id: string) => {
    const host = list.current;
    const row = host?.querySelector<HTMLElement>(`[data-desk-id="${id}"]`);
    userScroll.current = false;
    if (host && row)
      host.scrollTop +=
        row.getBoundingClientRect().top - host.getBoundingClientRect().top - 20;
  }, []);
  useEffect(() => {
    if (!data || original) return;
    const frame = requestAnimationFrame(() => {
      if (lastScroll.current !== undefined && list.current) {
        userScroll.current = false;
        list.current.scrollTop = lastScroll.current;
        lastScroll.current = undefined;
        // The sheet can open before its first snapshot supplies the play button,
        // and showModal() auto-focuses the first header control (list/board mode switch).
        const activeEl = document.activeElement;
        if (
          !activeEl ||
          activeEl === dismiss.current ||
          activeEl === dialog.current ||
          activeEl === document.body ||
          (activeEl instanceof Element &&
            activeEl.getAttribute("data-desk-mode-btn") === "list")
        )
          play.current?.focus({ preventScroll: true });
      } else if (!initialized.current && data.focus) locate(data.focus);
      initialized.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [data, original, locate]);

  async function change(action: DeskChange) {
    setMessage("");
    userScroll.current = false;
    try {
      const next = await edit(action);
      if (action.action === "remove") {
        memory.delete(action.id);
        setUndo(action.id);
        setCurrent(next.focus ?? undefined);
        setMessage(t("removed"));
      }
      if (action.action === "undo") {
        setUndo(undefined);
        requestAnimationFrame(() => locate(action.id));
      }
      if (action.action === "move")
        requestAnimationFrame(() => locate(action.id));
      if (action.action === "add")
        setMessage(
          next.revision === data?.revision ? t("onDesk") : t("putOnDesk"),
        );
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : t("saveFailed"));
    }
  }

  async function moveItemByDrag(id: string, fromIndex: number, toIndex: number) {
    const steps = Math.abs(toIndex - fromIndex);
    if (steps === 0) return;
    const by: -1 | 1 = toIndex > fromIndex ? 1 : -1;
    setMessage("");
    userScroll.current = false;
    try {
      for (let step = 0; step < steps; step += 1) {
        await edit({ action: "move", id, by });
      }
      requestAnimationFrame(() => locate(id));
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : t("saveFailed"));
    }
  }

  const remember = useCallback((id: string) => {
    setCurrent(id);
    pending.current = id;
  }, []);
  useEffect(() => {
    if (busy || !pending.current) return;
    const id = pending.current;
    pending.current = undefined;
    if (id !== data?.focus && data?.items.some((e) => e.id === id))
      void edit({ action: "focus", id }).catch(() =>
        setMessage(t("positionFailed")),
      );
  }, [busy, current, data, edit, t]);

  function scroll() {
    const host = list.current;
    if (!host || !initialized.current || !userScroll.current || source) return;
    const line = host.getBoundingClientRect().top + host.clientHeight * 0.28;
    const entries = Array.from(
      host.querySelectorAll<HTMLElement>("[data-desk-id]"),
    );
    const visible = (
      host.scrollTop > 0 &&
      host.scrollHeight - host.scrollTop - host.clientHeight < 2
        ? entries.at(-1)
        : entries.find((e) => e.getBoundingClientRect().bottom > line)
    )?.dataset.deskId;
    if (visible && visible !== focus) remember(visible);
  }

  function returnToSheet() {
    if (source) setSource(undefined);
    else close();
  }
  const isBoard = viewMode === "board" && !original;
  return createPortal(
    <dialog
      ref={dialog}
      className={styles.sheet}
      data-board-mode={isBoard ? "true" : undefined}
      aria-label={t("desk")}
      onCancel={(e) => {
        e.preventDefault();
        returnToSheet();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) returnToSheet();
      }}
    >
      {original?.anchor && original.paperId ? (
        <section className={styles.original}>
          <header>
            <button ref={back} onClick={returnToSheet}>
              <ArrowLeft />
              {t("returnList")}
            </button>
            <strong>{original.title}</strong>
            <Label item={original} />
          </header>
          <SourcePage
            key={original.id}
            paperId={original.paperId}
            anchor={original.anchor}
          />
        </section>
      ) : (
        <section className={isBoard ? styles.boardDocument : styles.document}>
          <header>
            <Leaves size={24} />
            <h2>{t("desk")}</h2>
            {data?.items.length ? (
              <small>
                {isBoard
                  ? t("boardItems", { total: data.items.length })
                  : t("readItems", { total: data.items.length })}
              </small>
            ) : null}
            <SegmentedCapsule
              role="group"
              ariaLabel={t("switchDesk")}
              value={viewMode}
              onChange={switchMode}
              className="ml-2"
              trackDataAttrs={{ "data-desk-mode-switch": "true" }}
              items={[
                {
                  id: "list",
                  label: (
                    <>
                      <List size={14} aria-hidden="true" />
                      <span>{t("list")}</span>
                    </>
                  ),
                  dataAttrs: { "data-desk-mode-btn": "list" },
                },
                {
                  id: "board",
                  label: (
                    <>
                      <LayoutDashboard size={14} aria-hidden="true" />
                      <span>{t("board")}</span>
                    </>
                  ),
                  dataAttrs: { "data-desk-mode-btn": "board" },
                },
              ]}
            />
            <div className={styles.spacer} />
            {!isBoard && available.length > 0 && (
              <button
                ref={play}
                className={styles.play}
                onClick={() => {
                  try {
                    beginPresentation(
                      session,
                      available.map((item) => item.id),
                      list.current?.scrollTop ?? 0,
                    );
                  } catch {
                    setMessage(t("unsafe"));
                  }
                }}
              >
                <Play />
                {t("present")}
              </button>
            )}
            <button
              ref={dismiss}
              onClick={close}
              aria-label={t("collapseDesk")}
            >
              <X />
            </button>
          </header>
          {isBoard ? (
            <PanelErrorBoundary
              panelId="desk-canvas"
              panelName={t("canvasPanel")}
              resetKey={session}
              onClose={() => switchMode("list")}
            >
              <DeskBoardCanvas
                session={session}
                items={data?.items ?? []}
                onCloseDesk={close}
                waitForModeSync={waitForModeSync}
                onBoardSynced={handleBoardSynced}
                onStartPresentation={(orderedIds) => {
                  try {
                    beginPresentation(session, orderedIds, 0, {
                      fromBoard: true,
                    });
                  } catch {
                    setMessage(t("unsafe"));
                  }
                }}
              />
            </PanelErrorBoundary>
          ) : (
            <>
              {here && (
                <div className={styles.here}>
                  <button
                    disabled={busy || !data}
                    onClick={() =>
                      void change({
                        action: "add",
                        source: { paperId: here.paperId },
                      })
                    }
                  >
                    {t("addPaper")}
                  </button>
                  {here.page && (
                    <button
                      disabled={busy || !data}
                      onClick={() =>
                        void change({
                          action: "add",
                          source: { paperId: here.paperId, anchor: here.page },
                        })
                      }
                    >
                      {t("addPage", { page: here.page.page })}
                    </button>
                  )}
                </div>
              )}
              {data?.recent && data.recent.paperId !== here?.paperId && (
                <div className={styles.mobileResume}>
                  <ContinueReading />
                </div>
              )}
              <div
                className={styles.flow}
                ref={list}
                onScroll={scroll}
                onWheel={() => {
                  userScroll.current = true;
                }}
                onTouchMove={() => {
                  userScroll.current = true;
                }}
                onPointerDown={(e) => {
                  userScroll.current = e.target === e.currentTarget;
                }}
              >
                {error ? (
                  <div className={styles.empty}>
                    {error}
                    <button onClick={() => void refresh()}>{t("retry")}</button>
                  </div>
                ) : !data ? (
                  <div className={styles.empty} role="status">
                    {t("opening")}
                  </div>
                ) : !data.items.length ? (
                  <div className={styles.empty}>
                    <Leaves size={44} />
                    <h3>{t("empty")}</h3>
                    <p>{t("hint")}</p>
                  </div>
                ) : (
                  <MagneticSortableList
                    as="div"
                    items={data.items}
                    getKey={(item) => item.id}
                    disabled={busy || data.items.length < 2}
                    dragHandleLabel={(item) =>
                      t("dragReorder", { title: item.title })
                    }
                    onReorder={({ item, fromIndex, toIndex }) =>
                      void moveItemByDrag(item.id, fromIndex, toIndex)
                    }
                    renderItem={({ item, index, handle }) => (
                      <article
                        className={styles.entry}
                        data-desk-id={item.id}
                        aria-current={focus === item.id}
                        onPointerDown={(e) => {
                          if (!(e.target as HTMLElement).closest("button,a"))
                            remember(item.id);
                        }}
                      >
                        <div className={styles.meta}>
                          {handle}
                          <b>{String(index + 1).padStart(2, "0")}</b>
                          <Label item={item} />
                          <div className={styles.spacer} />
                          <button
                            aria-label={t("moveUp")}
                            title={t("moveUp")}
                            disabled={busy || !index}
                            onClick={() =>
                              void change({ action: "move", id: item.id, by: -1 })
                            }
                          >
                            <ArrowUp />
                          </button>
                          <button
                            aria-label={t("moveDown")}
                            title={t("moveDown")}
                            disabled={busy || index === data.items.length - 1}
                            onClick={() =>
                              void change({ action: "move", id: item.id, by: 1 })
                            }
                          >
                            <ArrowDown />
                          </button>
                          <button
                            aria-label={t("remove")}
                            title={t("referenceOnly")}
                            disabled={busy}
                            onClick={() =>
                              void change({ action: "remove", id: item.id })
                            }
                          >
                            <Minus />
                          </button>
                        </div>
                        <h3 tabIndex={-1}>{item.title}</h3>
                        {(() => {
                          const clip = resolveDeskClipAttachment(item);
                          if (!clip) return null;
                          return (
                            <div className={styles.listClipPreview}>
                              <LibraryClipImage
                                src={clip.imageUrl}
                                loading="lazy"
                                alt={
                                  deskCaption(clip, locale) ||
                                  t("pageTitle", {
                                    title: clip.paperShortTitle,
                                    page: clip.page,
                                  })
                                }
                              />
                              <div className={styles.listClipMeta}>
                                <strong>
                                  {deskCaption(clip, locale) ||
                                    t("clip", { page: clip.page })}
                                </strong>
                                <span>
                                  {t("pageTitle", {
                                    title: clip.paperShortTitle,
                                    page: clip.page,
                                  })}
                                </span>
                              </div>
                            </div>
                          );
                        })()}
                        <Excerpt
                          key={String(item.changed)}
                          item={item}
                          memory={memory}
                        />
                        {item.anchor && item.paperId ? (
                          <button
                            data-source-jump=""
                            className={styles.jump}
                            onClick={(event) => {
                              returnPoint.current = {
                                id: item.id,
                                offset:
                                  event.currentTarget.getBoundingClientRect()
                                    .top -
                                  list.current!.getBoundingClientRect().top,
                              };
                              remember(item.id);
                              setSource(item.id);
                            }}
                          >
                            {t("backSource")}
                            <ArrowUpRight />
                          </button>
                        ) : (
                          item.paperId && (
                            <DeskReaderLink
                              className={styles.jump}
                              paperId={item.paperId}
                              reopen
                              onOpen={() => {
                                if (item.id !== focus)
                                  void edit({
                                    action: "focus",
                                    id: item.id,
                                  }).catch(() => {});
                              }}
                            >
                              {t("read")}
                              <ArrowUpRight />
                            </DeskReaderLink>
                          )
                        )}
                      </article>
                    )}
                  />
                )}
              </div>
              {(message || undo) && (
                <div className={styles.notice} role="status">
                  {message}
                  {undo && (
                    <button
                      disabled={busy}
                      onClick={() => void change({ action: "undo", id: undo })}
                    >
                      {t("undo")}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}
    </dialog>,
    document.body,
  );
}
