"use client";

import { useState } from "react";
import { paper as schema, type Paper } from "@/shared";
import {
  fieldLabels,
  getReview,
  pendingCount,
  reviewFields,
  type Field,
  type ReviewAction,
} from "@/shared/paper-review";
import { identifiers } from "@/shared/identifiers";
import {
  doiLink,
  kindLabel,
  publicationStatus,
  type Evidence,
  type SourcePaper,
} from "@/shared/publication-status";
import { noteLibraryHeader } from "@/app/api/papers/[id]/notes/contract";
import { Dialog } from "../ui/feedback";
import { scopedRequest } from "./library-session";
import styles from "./paper-review.module.css";

function show(value: string | string[] | null) {
  return (Array.isArray(value) ? value.join("\n") : value) || "暂无";
}

export function PublicationHint({
  paper,
  onOpen,
  always,
}: {
  paper: SourcePaper;
  onOpen?: () => void;
  always?: boolean;
}) {
  const { text, evidence } = publicationStatus(paper);
  const count = pendingCount(paper);
  const hint =
    text ||
    (count
      ? count + " 项待核对"
      : evidence.some((item) => item.role === "version")
        ? "关联版本"
        : "");
  if (!hint && !always) return null;
  const className = text ? styles.warning : styles.hint;
  return onOpen ? (
    <button
      type="button"
      className={className}
      onClick={onOpen}
      title="版本与修订"
    >
      {hint || "核对"}
    </button>
  ) : (
    <span className={className}>{hint}</span>
  );
}

function Assertion({ item }: { item: Evidence }) {
  const notice = item.role === "notice";
  const version = item.role === "version";
  return (
    <li>
      <strong>
        {notice && "本篇是通知 · "}
        {kindLabel[item.kind]}
        {!notice && !version && item.source !== "OpenAlex" && "通知"}
      </strong>
      <div>
        {item.source}
        {item.record && " #" + item.record}
        {item.date && " · " + item.date}
      </div>
      {item.target && (
        <div>
          {notice && "指向原文 "}
          <a
            href={doiLink(item.target)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {item.target}
          </a>
        </div>
      )}
      {item.noticeId && (
        <div>
          <a
            href={"https://openalex.org/" + item.noticeId}
            target="_blank"
            rel="noopener noreferrer"
          >
            OpenAlex 通知记录
          </a>
        </div>
      )}
      <small>
        {item.seen
          ? "获取于 " + item.seen.slice(0, 10)
          : "本地记录 · 获取时间未知"}
      </small>
    </li>
  );
}

export function PaperReview({
  paper,
  scope,
  readerScope,
  onChange,
  close,
}: {
  paper: Paper;
  scope?: string;
  readerScope?: string;
  onChange: (value: Paper) => void;
  close: () => void;
}) {
  const [editing, setEditing] = useState<Field>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const review = getReview(paper);
  const { evidence, text } = publicationStatus(paper);
  // Retraction Watch can report a single DOI in both directions. Keep both
  // assertions in storage but display each self-referential event only once.
  const visible = evidence.filter(
    (item) =>
      !(
        item.role === "notice" &&
        item.target === item.subject &&
        evidence.some(
          (other) =>
            other.role === "original" &&
            other.source === item.source &&
            other.kind === item.kind &&
            other.target === item.target &&
            other.record === item.record &&
            other.date === item.date,
        )
      ),
  );
  const { doi, arxivId } = identifiers(paper);
  const path = "/api/papers/" + encodeURIComponent(paper.id);
  async function submit(change: ReviewAction) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      let session = scope;
      if (readerScope) {
        const res = await fetch(path + "/notes", {
          method: "HEAD",
          cache: "no-store",
          headers: { [noteLibraryHeader]: readerScope },
        });
        if (!res.ok || res.headers.get(noteLibraryHeader) !== readerScope)
          throw new Error("文库已切换，请刷新");
        const head = await fetch("/api/collections", {
          method: "HEAD",
          cache: "no-store",
        });
        session = head.headers.get("X-Library-Session") ?? undefined;
      }
      if (!session) throw new Error("请刷新后重试");
      const updated = await scopedRequest(
        session,
        path + "/review",
        schema,
        "POST",
        {
          change,
          revision: review.revision ?? null,
          readerScope,
        },
      );
      setEditing(undefined);
      onChange(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能保存，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="版本与修订" close={close}>
      <div className={styles.panel}>
        <section>
          <strong className={text ? styles.status : undefined}>
            {text || "出版状态未知"}
          </strong>
          {doi && (
            <div>
              DOI{" "}
              <a href={doiLink(doi)} target="_blank" rel="noopener noreferrer">
                {doi}
              </a>
            </div>
          )}
          {arxivId && <div>arXiv {arxivId}</div>}
          {!!visible.length && (
            <ul>
              {visible.map((item, i) => (
                <Assertion item={item} key={i} />
              ))}
            </ul>
          )}
          {review.check && (
            <p role="status">
              Crossref · {review.check.at.slice(0, 10)} ·{" "}
              {
                {
                  received: "已取得更新记录",
                  empty: "未返回更新，保留已有证据",
                  failed: "核查失败，保留已有证据",
                }[review.check.result]
              }
            </p>
          )}
          {doi ? (
            <div className={styles.line}>
              <small>仅向 Crossref 发送本篇 DOI</small>
              <button
                className="secondary"
                type="button"
                disabled={busy || !!editing}
                onClick={() => void submit({ action: "check", doi })}
              >
                核查本篇
              </button>
            </div>
          ) : (
            <small>没有 DOI，仅显示本地记录</small>
          )}
        </section>
        {error && (
          <p role="alert" className={styles.status}>
            {error}
          </p>
        )}
        {reviewFields.map((field) => {
          const state = review.fields[field];
          const offer = state?.offer;
          const label = fieldLabels[field];
          return (
            <section key={field} aria-label={label}>
              <div className={styles.line}>
                <strong>
                  {label} <small>{state?.source ?? "文库"}</small>
                </strong>
                <div>
                  {state?.undo && (
                    <button
                      disabled={busy || !!editing}
                      type="button"
                      onClick={() => void submit({ action: "undo", field })}
                    >
                      撤销
                    </button>
                  )}
                  {editing !== field && (
                    <button
                      disabled={busy || !!editing}
                      type="button"
                      onClick={() => setEditing(field)}
                    >
                      修订
                    </button>
                  )}
                </div>
              </div>
              {editing === field ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const raw = String(
                      new FormData(event.currentTarget).get("value") ?? "",
                    ).trim();
                    void submit({
                      action: "edit",
                      field,
                      value:
                        field === "authors"
                          ? raw
                              .split(/\n/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                          : raw,
                    });
                  }}
                >
                  <textarea
                    name="value"
                    aria-label={label}
                    required
                    rows={field === "abstract" ? 6 : 2}
                    placeholder={
                      field === "authors"
                        ? "每行一位作者"
                        : field === "publishedAt"
                          ? "YYYY-MM-DD"
                          : label
                    }
                    defaultValue={
                      Array.isArray(paper[field])
                        ? paper[field].join("\n")
                        : (paper[field] ?? "")
                    }
                  />
                  <button disabled={busy} type="submit">
                    保存
                  </button>
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => setEditing(undefined)}
                  >
                    取消
                  </button>
                </form>
              ) : (
                <p className={styles.value}>{show(paper[field])}</p>
              )}
              {offer && (
                <div className={styles.offer}>
                  <small>
                    {offer.source}
                    {offer.kept && " · 已保留文库值"}
                  </small>
                  <p className={styles.value}>{show(offer.value)}</p>
                  {!offer.kept && (
                    <button
                      disabled={busy || !!editing}
                      type="button"
                      onClick={() => void submit({ action: "keep", field })}
                    >
                      保留
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || !!editing}
                    onClick={() => void submit({ action: "accept", field })}
                  >
                    采纳
                  </button>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}
