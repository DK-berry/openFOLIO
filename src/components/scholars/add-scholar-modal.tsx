"use client";

import { useEffect, useState } from "react";
import {
  Check,
  LoaderCircle,
  Plus,
  RotateCcw,
  Search,
  UserPlus,
} from "lucide-react";
import { z } from "zod";
import {
  scholar as scholarSchema,
  scholarSearchCandidate,
  type Scholar,
  type ScholarSearchCandidate,
} from "@/shared";
import { libraryFetch } from "../api";
import { Dialog, useToast } from "../ui/feedback";
import { normalizeOpenAlexId } from "./scholar-context";
import styles from "./scholars.module.css";

type AddTab = "search" | "manual";
type ScholarCategory = "primary" | "general" | "other";

const searchListSchema = z.array(scholarSearchCandidate);
const scholarWrapSchema = z.object({ scholar: scholarSchema });

function formatCompact(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString("en-US");
}

function getMonogram(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

export function AddScholarModal({
  onClose,
  onScholarAdded,
  onSelectScholar,
}: {
  onClose: () => void;
  onScholarAdded: (scholar: Scholar) => void;
  onSelectScholar: (scholar: Scholar) => void;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<AddTab>("search");

  // Tab 1: Search OpenAlex
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<ScholarSearchCandidate[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchRetryTick, setSearchRetryTick] = useState(0);
  const [busyFollowId, setBusyFollowId] = useState<string | null>(null);

  // Tab 2: Manual Creation
  const [name, setName] = useState("");
  const [institution, setInstitution] = useState("");
  const [category, setCategory] = useState<ScholarCategory>("primary");
  const [bio, setBio] = useState("");
  const [homepageUrl, setHomepageUrl] = useState("");
  const [googleScholarUrl, setGoogleScholarUrl] = useState("");
  const [orcid, setOrcid] = useState("");
  const [githubUrl, setGithubUrl] = useState("");
  const [dblpUrl, setDblpUrl] = useState("");
  const [openAlexId, setOpenAlexId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const res = await libraryFetch(
          `/api/scholars/search?q=${encodeURIComponent(trimmed)}`,
          { signal: controller.signal },
        );
        if (cancelled) return;
        if (!res.ok) {
          setCandidates([]);
          setSearchError(
            res.status >= 500
              ? `学者检索服务暂时不可用（HTTP ${res.status}），请重试`
              : `检索学者失败（HTTP ${res.status}），请重试`,
          );
          setHasSearched(false);
        } else {
          setCandidates(searchListSchema.parse(await res.json()));
          setSearchError(null);
          setHasSearched(true);
        }
      } catch (error) {
        if (
          cancelled ||
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        setCandidates([]);
        setSearchError("学者检索请求失败，请检查网络后重试");
        setHasSearched(false);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 320);

    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [searchQuery, searchRetryTick]);

  async function handleFollowCandidate(cand: ScholarSearchCandidate) {
    const cleanId = normalizeOpenAlexId(cand.openAlexId);
    if (busyFollowId) return;
    const isFollowed = Boolean(cand.followedAt);
    setBusyFollowId(cleanId);
    try {
      const res = await libraryFetch(
        `/api/scholars/${encodeURIComponent(cleanId)}/follow`,
        {
          method: isFollowed ? "DELETE" : "PUT",
          headers: isFollowed
            ? undefined
            : { "Content-Type": "application/json" },
          body: isFollowed
            ? undefined
            : JSON.stringify({
                displayName: cand.displayName,
                affiliation: cand.affiliation,
                orcid: cand.orcid,
                hIndex: cand.hIndex,
                worksCount: cand.worksCount,
                citedByCount: cand.citedByCount,
                topics: cand.topics,
              }),
        },
      );
      if (!res.ok) throw new Error("follow failed");
      const updated = scholarWrapSchema.parse(await res.json()).scholar;
      setCandidates((prev) =>
        prev.map((item) =>
          normalizeOpenAlexId(item.openAlexId) === cleanId
            ? { ...item, ...updated }
            : item,
        ),
      );
      onScholarAdded(updated);
      toast(
        updated.followedAt
          ? `已关注并添加 ${updated.displayName}`
          : `已取消关注 ${updated.displayName}`,
      );
    } catch {
      toast("更新学者关注状态失败，请稍后重试", true);
    } finally {
      setBusyFollowId(null);
    }
  }

  async function handleCreateManual(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;

    const cleanName = name.trim();
    const cleanInst = institution.trim();
    if (!cleanName) {
      setFormError("请填写学者姓名");
      return;
    }
    if (!cleanInst) {
      setFormError("请填写学者所属高校或机构");
      return;
    }

    setFormError(null);
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        name: cleanName,
        institution: cleanInst,
        category,
        followed: true,
      };
      if (bio.trim()) payload.bio = bio.trim();
      if (homepageUrl.trim()) payload.homepageUrl = homepageUrl.trim();
      if (googleScholarUrl.trim())
        payload.googleScholarUrl = googleScholarUrl.trim();
      if (orcid.trim()) payload.orcid = orcid.trim();
      if (githubUrl.trim()) payload.githubUrl = githubUrl.trim();
      if (dblpUrl.trim()) payload.dblpUrl = dblpUrl.trim();
      if (openAlexId.trim()) payload.openAlexId = openAlexId.trim();

      const res = await libraryFetch("/api/scholars", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        const msg =
          json &&
          typeof json === "object" &&
          "error" in json &&
          json.error &&
          typeof json.error === "object" &&
          "message" in json.error &&
          typeof json.error.message === "string"
            ? json.error.message
            : "新增学者失败，请检查输入格式";
        setFormError(msg);
        return;
      }

      const created = scholarWrapSchema.parse(json).scholar;
      onScholarAdded(created);
      toast(`已新增学者 ${created.displayName}`);
      onClose();
    } catch {
      setFormError("新增学者失败，请检查链接或 OpenAlex ID 格式后重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog title="新增学者" close={onClose}>
      <div className={styles.modalBody} data-add-scholar-modal="true">
        <div
          className={`tabs ${styles.modalTabs}`}
          role="group"
          aria-label="新增学者方式"
        >
          <button
            type="button"
            aria-pressed={tab === "search"}
            data-add-scholar-tab="search"
            onClick={() => setTab("search")}
          >
            <Search size={13} aria-hidden="true" />
            搜索 OpenAlex 添加
          </button>
          <button
            type="button"
            aria-pressed={tab === "manual"}
            data-add-scholar-tab="manual"
            onClick={() => setTab("manual")}
          >
            <UserPlus size={13} aria-hidden="true" />
            手动新建学者
          </button>
        </div>

        {tab === "search" ? (
          <div
            className={styles.modalTabPanel}
            data-add-scholar-panel="search"
          >
            <label className={styles.modalSearchBox}>
              {searching ? (
                <LoaderCircle size={15} className="animate-spin" />
              ) : (
                <Search size={15} />
              )}
              <input
                type="search"
                aria-label="搜索 OpenAlex 学者"
                placeholder="输入学者英文/中文姓名、高校或研究方向…"
                value={searchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  setSearchError(null);
                  if (!val.trim()) {
                    setSearching(false);
                    setCandidates([]);
                    setHasSearched(false);
                  }
                }}
                autoFocus
              />
            </label>

            {!searchQuery.trim() ? (
              <p className={styles.modalHint}>
                输入学者姓名即可从 OpenAlex 检索并一键关注；若 OpenAlex
                尚未收录或需要自定义机构，请切换到「手动新建学者」。
              </p>
            ) : searching ? (
              <div className={styles.modalStatus}>
                <LoaderCircle size={16} className="animate-spin" />
                正在检索 OpenAlex 学者库…
              </div>
            ) : searchError ? (
              <div className={styles.modalEmptyResult} role="alert">
                <p className="muted">{searchError}</p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSearchRetryTick((n) => n + 1)}
                >
                  <RotateCcw size={14} />
                  重试
                </button>
              </div>
            ) : hasSearched && candidates.length === 0 ? (
              <div className={styles.modalEmptyResult}>
                <p className="muted">
                  未检索到与「{searchQuery.trim()}」匹配的 OpenAlex 学者。
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setName(searchQuery.trim());
                    setTab("manual");
                  }}
                >
                  <UserPlus size={14} />
                  转为手动新建「{searchQuery.trim()}」
                </button>
              </div>
            ) : (
              <ul
                className={styles.modalCandidateList}
                aria-label="OpenAlex 学者检索结果"
              >
                {candidates.slice(0, 12).map((cand) => {
                  const cleanId = normalizeOpenAlexId(cand.openAlexId);
                  const isFollowed = Boolean(cand.followedAt);
                  const isBusy = busyFollowId === cleanId;
                  return (
                    <li key={cleanId} className={styles.modalCandidateRow}>
                      <button
                        type="button"
                        className={styles.modalCandidateMain}
                        onClick={() => {
                          onSelectScholar(cand);
                          onClose();
                        }}
                      >
                        <span className={styles.modalAvatar} aria-hidden="true">
                          {getMonogram(cand.displayName)}
                        </span>
                        <span className={styles.modalCandidateInfo}>
                          <strong>{cand.displayName}</strong>
                          {cand.affiliation && (
                            <span className={styles.modalCandidateSub}>
                              {cand.affiliation}
                            </span>
                          )}
                          <span className={styles.modalCandidateMeta}>
                            论文 {formatCompact(cand.worksCount)} · 引用{" "}
                            {formatCompact(cand.citedByCount)} · h-index{" "}
                            {formatCompact(cand.hIndex)}
                          </span>
                        </span>
                      </button>

                      <button
                        type="button"
                        className={styles.followToggle}
                        data-followed={isFollowed}
                        aria-pressed={isFollowed}
                        disabled={isBusy}
                        onClick={() => void handleFollowCandidate(cand)}
                      >
                        {isBusy ? (
                          <LoaderCircle size={13} className="animate-spin" />
                        ) : isFollowed ? (
                          <Check size={13} />
                        ) : (
                          <Plus size={13} />
                        )}
                        {isFollowed ? "已关注" : "关注"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : (
          <form
            className={styles.modalForm}
            data-add-scholar-panel="manual"
            onSubmit={(e) => void handleCreateManual(e)}
          >
            {formError && (
              <p className={styles.formError} role="alert">
                {formError}
              </p>
            )}

            <div className={styles.formRow2}>
              <label className={styles.formField}>
                <span>
                  姓名 <em>*</em>
                </span>
                <input
                  type="text"
                  required
                  aria-label="学者姓名"
                  placeholder="例如：Example Author One 或 张明"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>

              <label className={styles.formField}>
                <span>
                  所属高校 / 机构 <em>*</em>
                </span>
                <input
                  type="text"
                  required
                  aria-label="所属高校或机构"
                  placeholder="例如：示例研究机构"
                  value={institution}
                  onChange={(e) => setInstitution(e.target.value)}
                />
              </label>
            </div>

            <div className={styles.formField}>
              <span>研究领域分类</span>
              <div
                className={styles.categorySegRow}
                role="group"
                aria-label="研究领域分类"
              >
                {(
                  [
                    { id: "primary", label: "重点关注" },
                    { id: "general", label: "一般关注" },
                    { id: "other", label: "跨学科/其他" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={styles.categorySegBtn}
                    aria-pressed={category === opt.id}
                    data-category-option={opt.id}
                    onClick={() => setCategory(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <label className={styles.formField}>
              <span>研究方向与简介备注（可选）</span>
              <textarea
                rows={2}
                aria-label="研究方向与简介备注"
                placeholder="记录其代表性工作、关注理由或与你课题的关联…"
                value={bio}
                onChange={(e) => setBio(e.target.value)}
              />
            </label>

            <div className={styles.optionalLinksBox}>
              <span className={styles.optionalLinksTitle}>
                学术链接与标识（可选）
              </span>
              <div className={styles.formRow2}>
                <label className={styles.formField}>
                  <span>个人主页</span>
                  <input
                    type="url"
                    aria-label="个人主页 URL"
                    placeholder="https://…"
                    value={homepageUrl}
                    onChange={(e) => setHomepageUrl(e.target.value)}
                  />
                </label>

                <label className={styles.formField}>
                  <span>Google Scholar</span>
                  <input
                    type="url"
                    aria-label="Google Scholar URL"
                    placeholder="https://scholar.google.com/citations?user=…"
                    value={googleScholarUrl}
                    onChange={(e) => setGoogleScholarUrl(e.target.value)}
                  />
                </label>

                <label className={styles.formField}>
                  <span>ORCID</span>
                  <input
                    type="text"
                    aria-label="ORCID"
                    placeholder="0000-0002-1234-5678"
                    value={orcid}
                    onChange={(e) => setOrcid(e.target.value)}
                  />
                </label>

                <label className={styles.formField}>
                  <span>GitHub</span>
                  <input
                    type="url"
                    aria-label="GitHub URL"
                    placeholder="https://github.com/…"
                    value={githubUrl}
                    onChange={(e) => setGithubUrl(e.target.value)}
                  />
                </label>

                <label className={styles.formField}>
                  <span>DBLP</span>
                  <input
                    type="url"
                    aria-label="DBLP URL"
                    placeholder="https://dblp.org/pid/…"
                    value={dblpUrl}
                    onChange={(e) => setDblpUrl(e.target.value)}
                  />
                </label>

                <label className={styles.formField}>
                  <span>OpenAlex ID</span>
                  <input
                    type="text"
                    aria-label="OpenAlex ID"
                    placeholder="例如：A1000000001（留空自动生成）"
                    value={openAlexId}
                    onChange={(e) => setOpenAlexId(e.target.value)}
                  />
                </label>
              </div>
            </div>

            <footer>
              <button
                type="button"
                className="secondary"
                disabled={submitting}
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="submit"
                className="primary"
                disabled={submitting}
                data-submit-create-scholar="true"
              >
                {submitting ? (
                  <LoaderCircle size={14} className="animate-spin" />
                ) : (
                  <UserPlus size={14} />
                )}
                {submitting ? "创建中…" : "确认新增学者"}
              </button>
            </footer>
          </form>
        )}
      </div>
    </Dialog>
  );
}
