"use client";

import { libraryFetch } from "../api";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSWRConfig } from "swr";
import { z } from "zod";
import {
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  BookOpen,
  Check,
  CheckCircle2,
  ExternalLink,
  Globe,
  LoaderCircle,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import {
  PAPER_COUNT_URL,
  paper,
  scholar as scholarSchema,
  scholarSearchCandidate,
  type Scholar,
  type ScholarSearchCandidate,
} from "@/shared";
import { useToast } from "../ui/feedback";
import {
  normalizeOpenAlexId,
  useScholarDrawer,
  type OpenScholarRequest,
} from "./scholar-context";
import styles from "./scholar-drawer.module.css";

const recentWorkSchema = z.object({
  title: z.string(),
  venue: z.string().nullable().optional(),
  year: z.number().int().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  citedByCount: z.number().int().nonnegative().nullable().optional(),
  url: z.string().nullable().optional(),
  doi: z.string().nullable().optional(),
  pdfUrl: z.string().nullable().optional(),
  abstract: z.string().nullable().optional(),
  inLibrary: z.boolean().optional().default(false),
  paperId: z.string().nullable().optional(),
  radarItemId: z.string().nullable().optional(),
});

type RecentWork = z.infer<typeof recentWorkSchema>;

type CompatibleScholar = z.infer<typeof scholarSchema>;

const scholarDetailSchema = z.object({
  scholar: scholarSchema,
  works: z.array(recentWorkSchema).default([]),
});

const followResponseSchema = z.object({
  scholar: scholarSchema,
});

const searchResponseSchema = z.array(scholarSearchCandidate);

const importPaperSchema = z.object({
  paper,
  created: z.boolean().optional(),
});

const deleteScholarSchema = z.object({
  ok: z.literal(true),
  deleted: z.string().optional(),
});

type ScholarCategory = "primary" | "general" | "other";

function normalizeScholarCategory(raw: string | undefined): ScholarCategory {
  if (raw === "primary" || raw === "general" || raw === "other") return raw;
  return "other";
}

function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value >= 10000) return `${(value / 1000).toFixed(1)}k`;
  return value.toLocaleString("en-US");
}

function getMonogram(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

function formatOrcidUrl(orcid: string | null | undefined): string | null {
  if (!orcid?.trim()) return null;
  const trimmed = orcid.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://orcid.org/${trimmed}`;
}

function ScholarDrawerContent({
  request,
  cachedScholar,
  closeScholar,
  recordFollowState,
}: {
  request: OpenScholarRequest;
  cachedScholar: Scholar | null;
  closeScholar: () => void;
  recordFollowState: (scholar: Scholar) => void;
}) {
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const toast = useToast();

  const initialLocalScholar =
    "openAlexId" in request
      ? (request.initialScholar ?? cachedScholar ?? null)
      : null;
  const hasInitialRef = useRef(Boolean(initialLocalScholar));

  const [loading, setLoading] = useState(!initialLocalScholar);
  const [worksLoading, setWorksLoading] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<ScholarSearchCandidate[] | null>(
    null,
  );
  const [detail, setDetail] = useState<{
    scholar: CompatibleScholar;
    works: RecentWork[];
  } | null>(() =>
    initialLocalScholar ? { scholar: initialLocalScholar, works: [] } : null,
  );
  const [followBusy, setFollowBusy] = useState(false);
  const [savingWorkUrl, setSavingWorkUrl] = useState<string | null>(null);
  const [editingLinks, setEditingLinks] = useState(false);
  const [savingLinks, setSavingLinks] = useState(false);
  const [enrichingLinks, setEnrichingLinks] = useState(false);
  const [linkDraft, setLinkDraft] = useState({
    homepageUrl: "",
    googleScholarUrl: "",
    orcid: "",
    dblpUrl: "",
  });

  // V6 full profile edit & delete states
  const [editingProfile, setEditingProfile] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileDraft, setProfileDraft] = useState({
    name: "",
    institution: "",
    category: "primary" as ScholarCategory,
    bio: "",
    homepageUrl: "",
    googleScholarUrl: "",
    orcid: "",
    githubUrl: "",
    dblpUrl: "",
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort();
    };
  }, []);

  const loadByOpenAlexId = useCallback(
    async (openAlexId: string) => {
      const cleanId = normalizeOpenAlexId(openAlexId);
      const seq = ++loadSeqRef.current;
      loadAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      setLoading(true);
      setWorksLoading(true);
      setErrorText(null);
      try {
        const res = await libraryFetch(
          `/api/scholars/${encodeURIComponent(cleanId)}`,
          { signal: controller.signal },
        );
        if (seq !== loadSeqRef.current) return;
        if (!res.ok) {
          setErrorText(
            res.status === 404
              ? "暂未找到该学者的公开档案，稍后再试。"
              : "加载学者档案失败，请重试。",
          );
          setDetail(null);
          return;
        }
        const parsed = scholarDetailSchema.parse(await res.json());
        if (seq !== loadSeqRef.current) return;
        setDetail(parsed);
        recordFollowState(parsed.scholar);
      } catch (error) {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        if (seq !== loadSeqRef.current) return;
        setErrorText("暂时无法加载该学者的档案。");
        setDetail(null);
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
          setWorksLoading(false);
        }
      }
    },
    [recordFollowState],
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function resolve() {
      if ("openAlexId" in request) {
        const cleanId = normalizeOpenAlexId(request.openAlexId);
        const hasInitial = hasInitialRef.current;
        setWorksLoading(true);
        try {
          const res = await libraryFetch(
            `/api/scholars/${encodeURIComponent(cleanId)}`,
            { signal: controller.signal },
          );
          if (cancelled || controller.signal.aborted) return;
          if (!res.ok) {
            if (!hasInitial) {
              setErrorText(
                res.status === 404
                  ? "暂未找到该学者的公开档案，稍后再试。"
                  : "加载学者档案失败，请重试。",
              );
            }
            return;
          }
          const parsed = scholarDetailSchema.parse(await res.json());
          if (cancelled || controller.signal.aborted) return;
          setDetail(parsed);
          recordFollowState(parsed.scholar);
        } catch {
          if (!cancelled && !controller.signal.aborted && !hasInitial) {
            setErrorText("暂时无法加载该学者的档案。");
          }
        } finally {
          if (!cancelled && !controller.signal.aborted) {
            setLoading(false);
            setWorksLoading(false);
          }
        }
        return;
      }

      try {
        const params = new URLSearchParams({ q: request.name });
        if (request.doi) params.set("doi", request.doi);
        if (request.workKey) params.set("workKey", request.workKey);
        const res = await libraryFetch(`/api/scholars/search?${params.toString()}`, {
          signal: controller.signal,
        });
        if (cancelled || controller.signal.aborted) return;
        if (!res.ok) {
          setErrorText("暂未检索到学者信息，可前往「关注学者」手动搜索。");
          return;
        }
        const list = searchResponseSchema.parse(await res.json());
        if (cancelled || controller.signal.aborted) return;

        if (list.length === 0) {
          setErrorText(`未在学者库中匹配到「${request.name}」。`);
          return;
        }

        const matchedByWork = list.filter((c) => c.matchedWork);
        const autoTarget =
          matchedByWork.length === 1
            ? matchedByWork[0]
            : list.length === 1
              ? list[0]
              : null;

        if (autoTarget) {
          if (list.length > 1) setCandidates(list);
          const cleanId = normalizeOpenAlexId(autoTarget.openAlexId);
          const detailRes = await libraryFetch(
            `/api/scholars/${encodeURIComponent(cleanId)}`,
            { signal: controller.signal },
          );
          if (cancelled || controller.signal.aborted) return;
          if (!detailRes.ok) {
            setErrorText("暂未找到该学者的公开档案，稍后再试。");
            return;
          }
          const parsed = scholarDetailSchema.parse(await detailRes.json());
          if (cancelled || controller.signal.aborted) return;
          setDetail(parsed);
          recordFollowState(parsed.scholar);
          return;
        }

        setCandidates(list);
      } catch {
        if (!cancelled && !controller.signal.aborted) {
          setErrorText("学者检索暂时不可用，请稍后重试。");
        }
      } finally {
        if (!cancelled && !controller.signal.aborted) {
          setLoading(false);
          setWorksLoading(false);
        }
      }
    }

    void resolve();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [recordFollowState, request]);

  async function toggleFollow() {
    if (!detail || followBusy) return;
    const s = detail.scholar;
    const cleanId = normalizeOpenAlexId(s.openAlexId);
    const isFollowed = Boolean(s.followedAt);
    setFollowBusy(true);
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
                displayName: s.displayName,
                affiliation: s.affiliation,
                orcid: s.orcid,
                hIndex: s.hIndex,
                worksCount: s.worksCount,
                citedByCount: s.citedByCount,
                topics: s.topics,
              }),
        },
      );
      if (!res.ok) throw new Error("follow failed");
      const updated = followResponseSchema.parse(await res.json()).scholar;
      setDetail((prev) => (prev ? { ...prev, scholar: updated } : prev));
      recordFollowState(updated);
      void mutate(
        (key) => typeof key === "string" && key.startsWith("/api/scholars"),
      );
      toast(updated.followedAt ? `已关注 ${updated.displayName}` : "已取消关注");
    } catch {
      toast("更新关注状态失败，请重试", true);
    } finally {
      setFollowBusy(false);
    }
  }

  async function handleSaveWork(work: RecentWork, idx: number) {
    if (!detail) return;
    const workKey = work.url ?? `${work.title}-${idx}`;
    if (savingWorkUrl) return;
    setSavingWorkUrl(workKey);
    try {
      const payload: Record<string, unknown> = {
        title: work.title,
        authors: [detail.scholar.displayName],
        lookupRemote: false,
      };
      if (work.doi) payload.doi = work.doi;
      if (work.url) payload.externalUrl = work.url;
      if (work.pdfUrl) payload.oaPdfUrl = work.pdfUrl;
      if (work.abstract) payload.abstract = work.abstract;
      if (work.publishedAt && /^\d{4}-\d{2}-\d{2}/.test(work.publishedAt)) {
        payload.publishedAt = work.publishedAt.slice(0, 10);
      }

      const res = await libraryFetch("/api/papers/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("import failed");
      const imported = importPaperSchema.parse(await res.json());
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              works: prev.works.map((w, i) =>
                i === idx
                  ? { ...w, inLibrary: true, paperId: imported.paper.id }
                  : w,
              ),
            }
          : prev,
      );
      void mutate(
        (key) =>
          typeof key === "string" &&
          (key === "/api/papers" ||
            key.startsWith("/api/papers?") ||
            key === PAPER_COUNT_URL),
      );
      toast("已收藏到「我的文献」");
    } catch {
      toast("收藏论文失败，请重试", true);
    } finally {
      setSavingWorkUrl(null);
    }
  }

  function openProfileEditor(s: CompatibleScholar) {
    setProfileDraft({
      name: s.displayName,
      institution: s.affiliation ?? "",
      category: normalizeScholarCategory(s.group),
      bio: s.bio ?? "",
      homepageUrl: s.homepageUrl ?? "",
      googleScholarUrl: s.googleScholarUrl ?? "",
      orcid: s.orcid ?? "",
      githubUrl: s.githubUrl ?? "",
      dblpUrl: s.dblpUrl ?? "",
    });
    setProfileError(null);
    setConfirmDelete(false);
    setEditingLinks(false);
    setEditingProfile(true);
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || savingProfile) return;
    const current = detail.scholar;
    const cleanId = normalizeOpenAlexId(current.openAlexId);
    const trimmedName = profileDraft.name.trim();
    if (!trimmedName) {
      setProfileError("姓名不能为空");
      return;
    }

    const payload: Record<string, unknown> = {};
    if (trimmedName !== current.displayName) {
      payload.name = trimmedName;
    }
    const trimmedInst = profileDraft.institution.trim();
    if (trimmedInst !== (current.affiliation ?? "").trim()) {
      payload.institution = trimmedInst;
    }
    if (profileDraft.category !== normalizeScholarCategory(current.group)) {
      payload.category = profileDraft.category;
    }
    const trimmedBio = profileDraft.bio.trim();
    if (trimmedBio !== (current.bio ?? "").trim()) {
      payload.bio = trimmedBio;
    }
    const trimmedHomepage = profileDraft.homepageUrl.trim();
    if (trimmedHomepage !== (current.homepageUrl ?? "").trim()) {
      payload.homepageUrl = trimmedHomepage || null;
    }
    const trimmedScholar = profileDraft.googleScholarUrl.trim();
    if (trimmedScholar !== (current.googleScholarUrl ?? "").trim()) {
      payload.googleScholarUrl = trimmedScholar || null;
    }
    const trimmedOrcid = profileDraft.orcid.trim();
    if (trimmedOrcid !== (current.orcid ?? "").trim()) {
      payload.orcid = trimmedOrcid || null;
    }
    const trimmedGithub = profileDraft.githubUrl.trim();
    if (trimmedGithub !== (current.githubUrl ?? "").trim()) {
      payload.githubUrl = trimmedGithub || null;
    }
    const trimmedDblp = profileDraft.dblpUrl.trim();
    if (trimmedDblp !== (current.dblpUrl ?? "").trim()) {
      payload.dblpUrl = trimmedDblp || null;
    }

    if (Object.keys(payload).length === 0) {
      setEditingProfile(false);
      toast("学者信息未发生变更");
      return;
    }

    setProfileError(null);
    setSavingProfile(true);
    try {
      const res = await libraryFetch(`/api/scholars/${encodeURIComponent(cleanId)}`, {
        method: "PATCH",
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
            : "更新学者信息失败，请检查字段格式";
        setProfileError(msg);
        return;
      }
      const updated = followResponseSchema.parse(json).scholar;
      setDetail((prev) => (prev ? { ...prev, scholar: updated } : prev));
      recordFollowState(updated);
      setEditingProfile(false);
      window.dispatchEvent(new Event("folio:scholars-updated"));
      void mutate(
        (key) => typeof key === "string" && key.startsWith("/api/scholars"),
      );
      toast(`已更新 ${updated.displayName} 的学者信息`);
    } catch {
      setProfileError("更新学者信息失败，请检查链接或 ORCID 格式后重试");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleDeleteScholar() {
    if (!detail || deleting) return;
    const s = detail.scholar;
    const cleanId = normalizeOpenAlexId(s.openAlexId);
    setDeleting(true);
    try {
      const res = await libraryFetch(`/api/scholars/${encodeURIComponent(cleanId)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("delete failed");
      deleteScholarSchema.parse(await res.json());
      window.dispatchEvent(new Event("folio:scholars-updated"));
      void mutate(
        (key) => typeof key === "string" && key.startsWith("/api/scholars"),
      );
      closeScholar();
      toast(`已删除学者 ${s.displayName}`);
    } catch {
      toast("删除学者失败，请稍后重试", true);
    } finally {
      setDeleting(false);
    }
  }

  function openLinkEditor(s: Scholar) {
    setLinkDraft({
      homepageUrl: s.homepageUrl ?? "",
      googleScholarUrl: s.googleScholarUrl ?? "",
      orcid: s.orcid ?? "",
      dblpUrl: s.dblpUrl ?? "",
    });
    setEditingLinks(true);
  }

  async function handleSaveLinks(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || savingLinks) return;
    const cleanId = normalizeOpenAlexId(detail.scholar.openAlexId);
    setSavingLinks(true);
    try {
      const payload = {
        homepageUrl: linkDraft.homepageUrl.trim() || null,
        googleScholarUrl: linkDraft.googleScholarUrl.trim() || null,
        orcid: linkDraft.orcid.trim() || null,
        dblpUrl: linkDraft.dblpUrl.trim() || null,
      };
      const res = await libraryFetch(
        `/api/scholars/${encodeURIComponent(cleanId)}/links`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (res.status === 404) {
        toast("外链编辑接口尚未就绪", true);
        return;
      }
      if (!res.ok) throw new Error("save links failed");
      const updated = followResponseSchema.parse(await res.json()).scholar;
      setDetail((prev) => (prev ? { ...prev, scholar: updated } : prev));
      recordFollowState(updated);
      setEditingLinks(false);
      window.dispatchEvent(new Event("folio:scholars-updated"));
      void mutate(
        (key) => typeof key === "string" && key.startsWith("/api/scholars"),
      );
      toast("学者外链已保存");
    } catch {
      toast("保存外链失败，请检查链接格式后重试", true);
    } finally {
      setSavingLinks(false);
    }
  }

  async function handleEnrichScholarLinks() {
    if (!detail || enrichingLinks) return;
    const cleanId = normalizeOpenAlexId(detail.scholar.openAlexId);
    setEnrichingLinks(true);
    try {
      const res = await libraryFetch(
        `/api/scholars/${encodeURIComponent(cleanId)}/enrich`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      if (res.status === 404) {
        toast("自动探测外链接口尚未就绪", true);
        return;
      }
      if (!res.ok) throw new Error("enrich failed");
      const updated = followResponseSchema.parse(await res.json()).scholar;
      setDetail((prev) => (prev ? { ...prev, scholar: updated } : prev));
      recordFollowState(updated);
      window.dispatchEvent(new Event("folio:scholars-updated"));
      void mutate(
        (key) => typeof key === "string" && key.startsWith("/api/scholars"),
      );
      toast("已自动探测并更新学者外链");
    } catch {
      toast("自动探测外链失败，请稍后重试", true);
    } finally {
      setEnrichingLinks(false);
    }
  }

  const orcidUrl = formatOrcidUrl(detail?.scholar.orcid);
  const canReturnToCandidates = Boolean(
    detail && candidates && candidates.length > 1,
  );
  const headerName =
    detail?.scholar.displayName ??
    ("name" in request && request.name ? request.name : "学者档案");

  return (
    <>
      <button
        type="button"
        className={styles.scrim}
        aria-label="收起学者档案"
        data-scholar-scrim="true"
        onClick={closeScholar}
      />
      <aside
        className={styles.drawer}
        aria-label="学者档案"
        data-scholar-drawer="true"
      >
      <header className={styles.header}>
        {canReturnToCandidates && (
          <button
            type="button"
            className={styles.backBtn}
            onClick={() => setDetail(null)}
          >
            <ArrowLeft size={14} />
            切换同名学者
          </button>
        )}
        <strong className={styles.headerTitle}>
          {canReturnToCandidates ? "" : headerName}
        </strong>
        <button
          type="button"
          className="icon ml-auto"
          aria-label="关闭学者档案"
          onClick={closeScholar}
        >
          <X />
        </button>
      </header>

      <div className={styles.body}>
        {loading ? (
          <div className={styles.centerState} role="status">
            <LoaderCircle className="animate-spin" size={22} />
            <span>正在加载学者档案与近期代表作…</span>
          </div>
        ) : errorText ? (
          <div className={styles.centerState}>
            <User size={28} />
            <p>{errorText}</p>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                closeScholar();
                router.push("/scholars");
              }}
            >
              前往关注学者库
            </button>
          </div>
        ) : detail ? (
          <>
            <div className={styles.profileHero}>
              <div className={styles.monogram} aria-hidden="true">
                {getMonogram(detail.scholar.displayName)}
              </div>
              <div className={styles.heroInfo}>
                <div className={styles.nameRow}>
                  <h2 className={styles.displayName}>
                    {detail.scholar.displayName}
                  </h2>
                  {detail.scholar.displayNameZh && (
                    <span className={styles.nameZh}>
                      {detail.scholar.displayNameZh}
                    </span>
                  )}
                </div>
                {detail.scholar.affiliation && (
                  <div className={styles.affiliationLine}>
                    <p className={styles.affiliation}>
                      {detail.scholar.affiliation}
                    </p>
                    {detail.scholar.manualFields?.includes("institution") && (
                      <span
                        className={styles.verifiedBadge}
                        data-scholar-verified-affiliation="true"
                        title="所属机构已人工校准，自动同步不会覆盖"
                      >
                        <CheckCircle2 size={11} aria-hidden="true" />
                        已校准
                      </span>
                    )}
                  </div>
                )}
              </div>
              <button
                type="button"
                className={styles.followBtn}
                data-followed={Boolean(detail.scholar.followedAt)}
                aria-pressed={Boolean(detail.scholar.followedAt)}
                disabled={followBusy}
                onClick={() => void toggleFollow()}
              >
                {detail.scholar.followedAt ? (
                  <>
                    <Check size={14} />
                    已关注
                  </>
                ) : (
                  <>
                    <Plus size={14} />
                    关注
                  </>
                )}
              </button>
            </div>

            <div className={styles.profileActionBar}>
              <button
                type="button"
                className={styles.miniBtn}
                data-edit-scholar-btn="true"
                onClick={() =>
                  editingProfile
                    ? setEditingProfile(false)
                    : openProfileEditor(detail.scholar)
                }
              >
                <Pencil size={12} aria-hidden="true" />
                {editingProfile ? "收起信息编辑" : "编辑学者信息"}
              </button>
              <button
                type="button"
                className={styles.dangerMiniBtn}
                data-delete-scholar-btn="true"
                disabled={deleting}
                onClick={() => {
                  setEditingProfile(false);
                  setConfirmDelete((v) => !v);
                }}
              >
                <Trash2 size={12} aria-hidden="true" />
                删除学者
              </button>
            </div>

            {confirmDelete && (
              <div
                className={styles.deleteConfirmBox}
                role="alertdialog"
                aria-label="确认删除学者"
                data-delete-scholar-confirm="true"
              >
                <span className={styles.deleteConfirmText}>
                  确认删除「{detail.scholar.displayName}」？此操作不可撤销
                </span>
                <div className={styles.deleteConfirmActions}>
                  <button
                    type="button"
                    className="secondary"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={deleting}
                    data-confirm-delete-scholar="true"
                    onClick={() => void handleDeleteScholar()}
                  >
                    {deleting ? (
                      <LoaderCircle size={13} className="animate-spin" />
                    ) : (
                      <Trash2 size={13} />
                    )}
                    {deleting ? "删除中…" : "确认删除"}
                  </button>
                </div>
              </div>
            )}

            {editingProfile && (
              <form
                className={styles.profileEditorCard}
                data-scholar-profile-editor="true"
                onSubmit={(e) => void handleSaveProfile(e)}
              >
                <div className={styles.profileEditorTitle}>编辑学者档案</div>
                {profileError && (
                  <p className={styles.profileEditorError} role="alert">
                    {profileError}
                  </p>
                )}

                <label className={styles.linkField}>
                  <span>姓名</span>
                  <input
                    type="text"
                    required
                    aria-label="编辑学者姓名"
                    value={profileDraft.name}
                    onChange={(e) =>
                      setProfileDraft((d) => ({ ...d, name: e.target.value }))
                    }
                  />
                </label>

                <label className={styles.linkField}>
                  <span>所属高校 / 机构</span>
                  <input
                    type="text"
                    aria-label="编辑所属高校或机构"
                    placeholder="例如：Example Institute"
                    value={profileDraft.institution}
                    onChange={(e) =>
                      setProfileDraft((d) => ({
                        ...d,
                        institution: e.target.value,
                      }))
                    }
                  />
                </label>

                <div className={styles.linkField}>
                  <span>研究领域分类</span>
                  <div className={styles.catSegRow} role="group">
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
                        className={styles.catSegBtn}
                        aria-pressed={profileDraft.category === opt.id}
                        onClick={() =>
                          setProfileDraft((d) => ({ ...d, category: opt.id }))
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className={styles.linkField}>
                  <span>研究简介 / 备注</span>
                  <textarea
                    rows={3}
                    aria-label="编辑研究简介与备注"
                    placeholder="记录学者的核心研究方向、代表工作与关注备注…"
                    value={profileDraft.bio}
                    onChange={(e) =>
                      setProfileDraft((d) => ({ ...d, bio: e.target.value }))
                    }
                  />
                </label>

                <label className={styles.linkField}>
                  <span>个人主页 URL</span>
                  <input
                    type="url"
                    aria-label="编辑个人主页 URL"
                    placeholder="https://…"
                    value={profileDraft.homepageUrl}
                    onChange={(e) =>
                      setProfileDraft((d) => ({
                        ...d,
                        homepageUrl: e.target.value,
                      }))
                    }
                  />
                </label>

                <label className={styles.linkField}>
                  <span>Google Scholar URL</span>
                  <input
                    type="url"
                    aria-label="编辑 Google Scholar URL"
                    placeholder="https://scholar.google.com/citations?user=…"
                    value={profileDraft.googleScholarUrl}
                    onChange={(e) =>
                      setProfileDraft((d) => ({
                        ...d,
                        googleScholarUrl: e.target.value,
                      }))
                    }
                  />
                </label>

                <label className={styles.linkField}>
                  <span>ORCID</span>
                  <input
                    type="text"
                    aria-label="编辑 ORCID"
                    placeholder="0000-0002-1234-5678"
                    value={profileDraft.orcid}
                    onChange={(e) =>
                      setProfileDraft((d) => ({ ...d, orcid: e.target.value }))
                    }
                  />
                </label>

                <label className={styles.linkField}>
                  <span>GitHub URL</span>
                  <input
                    type="url"
                    aria-label="编辑 GitHub URL"
                    placeholder="https://github.com/…"
                    value={profileDraft.githubUrl}
                    onChange={(e) =>
                      setProfileDraft((d) => ({
                        ...d,
                        githubUrl: e.target.value,
                      }))
                    }
                  />
                </label>

                <label className={styles.linkField}>
                  <span>DBLP URL</span>
                  <input
                    type="url"
                    aria-label="编辑 DBLP URL"
                    placeholder="https://dblp.org/pid/…"
                    value={profileDraft.dblpUrl}
                    onChange={(e) =>
                      setProfileDraft((d) => ({
                        ...d,
                        dblpUrl: e.target.value,
                      }))
                    }
                  />
                </label>

                <div className={styles.linkEditorFooter}>
                  <button
                    type="button"
                    className="secondary"
                    disabled={savingProfile}
                    onClick={() => setEditingProfile(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="primary"
                    disabled={savingProfile}
                    data-save-scholar-profile="true"
                  >
                    {savingProfile ? "保存中…" : "保存修改"}
                  </button>
                </div>
              </form>
            )}

            {detail.scholar.bio?.trim() && (
              <section
                className={styles.bioSection}
                aria-label="研究简介与备注"
                data-scholar-bio="true"
              >
                <div className={styles.sectionTitle} style={{ marginBottom: 4 }}>
                  研究简介与备注
                </div>
                <p className={styles.bioText}>{detail.scholar.bio}</p>
              </section>
            )}

            <div className={styles.metricsStrip} aria-label="学术指标">
              <div className={styles.metricCell}>
                <span className={styles.metricValue}>
                  {formatNumber(detail.scholar.worksCount)}
                </span>
                <span className={styles.metricLabel}>论文数</span>
              </div>
              <div className={styles.metricCell}>
                <span className={styles.metricValue}>
                  {formatNumber(detail.scholar.citedByCount)}
                </span>
                <span className={styles.metricLabel}>总引用</span>
              </div>
              <div className={styles.metricCell}>
                <span className={styles.metricValue}>
                  {formatNumber(detail.scholar.hIndex)}
                </span>
                <span className={styles.metricLabel}>h-index</span>
              </div>
            </div>

            {/* External Academic Profile Links & Inline Editor */}
            <section className={styles.linksSection} aria-label="学者外链">
              <div className={styles.linksHeader}>
                <span className={styles.sectionTitle} style={{ marginBottom: 0 }}>
                  主页与学术外链
                </span>
                <div className={styles.linksHeaderActions}>
                  <button
                    type="button"
                    className={styles.miniBtn}
                    disabled={enrichingLinks}
                    onClick={() => void handleEnrichScholarLinks()}
                  >
                    {enrichingLinks ? (
                      <LoaderCircle size={12} className="animate-spin" />
                    ) : (
                      <Sparkles size={12} />
                    )}
                    自动探测外链
                  </button>
                  <button
                    type="button"
                    className={styles.miniBtn}
                    onClick={() =>
                      editingLinks
                        ? setEditingLinks(false)
                        : openLinkEditor(detail.scholar)
                    }
                  >
                    <Pencil size={12} />
                    {editingLinks ? "收起编辑" : "编辑/补充外链"}
                  </button>
                </div>
              </div>

              <div className={styles.profileLinksRow}>
                {detail.scholar.homepageUrl ? (
                  <a
                    href={detail.scholar.homepageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.profileLinkPill}
                  >
                    <Globe size={12} />
                    个人主页
                    <ExternalLink size={11} />
                  </a>
                ) : (
                  <button
                    type="button"
                    className={styles.missingLinkPill}
                    onClick={() => openLinkEditor(detail.scholar)}
                  >
                    待补充主页
                  </button>
                )}

                {detail.scholar.googleScholarUrl ? (
                  <a
                    href={detail.scholar.googleScholarUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.profileLinkPill}
                  >
                    Google Scholar
                    <ExternalLink size={11} />
                  </a>
                ) : (
                  <button
                    type="button"
                    className={styles.missingLinkPill}
                    onClick={() => openLinkEditor(detail.scholar)}
                  >
                    待补充 Scholar
                  </button>
                )}

                {orcidUrl ? (
                  <a
                    href={orcidUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.profileLinkPill}
                  >
                    ORCID
                    <ExternalLink size={11} />
                  </a>
                ) : (
                  <button
                    type="button"
                    className={styles.missingLinkPill}
                    onClick={() => openLinkEditor(detail.scholar)}
                  >
                    待补充 ORCID
                  </button>
                )}

                {detail.scholar.githubUrl && (
                  <a
                    href={detail.scholar.githubUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.profileLinkPill}
                  >
                    GitHub
                    <ExternalLink size={11} />
                  </a>
                )}

                {detail.scholar.dblpUrl && (
                  <a
                    href={detail.scholar.dblpUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.profileLinkPill}
                  >
                    DBLP
                    <ExternalLink size={11} />
                  </a>
                )}
              </div>

              {editingLinks && (
                <form
                  className={styles.linkEditorForm}
                  data-scholar-link-editor="true"
                  onSubmit={(e) => void handleSaveLinks(e)}
                >
                  <label className={styles.linkField}>
                    <span>个人主页 URL</span>
                    <input
                      type="url"
                      placeholder="https://…"
                      value={linkDraft.homepageUrl}
                      onChange={(e) =>
                        setLinkDraft((d) => ({
                          ...d,
                          homepageUrl: e.target.value,
                        }))
                      }
                    />
                  </label>
                  <label className={styles.linkField}>
                    <span>Google Scholar URL</span>
                    <input
                      type="url"
                      placeholder="https://scholar.google.com/citations?user=…"
                      value={linkDraft.googleScholarUrl}
                      onChange={(e) =>
                        setLinkDraft((d) => ({
                          ...d,
                          googleScholarUrl: e.target.value,
                        }))
                      }
                    />
                  </label>
                  <label className={styles.linkField}>
                    <span>ORCID</span>
                    <input
                      type="text"
                      placeholder="0000-0002-1234-5678"
                      value={linkDraft.orcid}
                      onChange={(e) =>
                        setLinkDraft((d) => ({ ...d, orcid: e.target.value }))
                      }
                    />
                  </label>
                  <label className={styles.linkField}>
                    <span>DBLP URL</span>
                    <input
                      type="url"
                      placeholder="https://dblp.org/pid/…"
                      value={linkDraft.dblpUrl}
                      onChange={(e) =>
                        setLinkDraft((d) => ({ ...d, dblpUrl: e.target.value }))
                      }
                    />
                  </label>
                  <div className={styles.linkEditorFooter}>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setEditingLinks(false)}
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="primary"
                      disabled={savingLinks}
                    >
                      {savingLinks ? "保存中…" : "保存外链"}
                    </button>
                  </div>
                </form>
              )}
            </section>

            {detail.scholar.topics.length > 0 && (
              <section>
                <div className={styles.sectionTitle}>研究主题</div>
                <div className={styles.topics}>
                  {detail.scholar.topics.slice(0, 6).map((topic) => (
                    <span key={topic} className={styles.topicChip}>
                      {topic}
                    </span>
                  ))}
                </div>
              </section>
            )}

            <section aria-label="近期代表作">
              <div className={styles.sectionTitle}>
                近期代表作{worksLoading ? "" : `（${detail.works.length}）`}
              </div>
              {worksLoading ? (
                <div
                  className={styles.worksSkeleton}
                  role="status"
                  aria-label="正在加载近期代表作"
                  data-scholar-works-skeleton="true"
                >
                  <div className={styles.skeletonCard}>
                    <div className={styles.skeletonLineWide} />
                    <div className={styles.skeletonLineMid} />
                  </div>
                  <div className={styles.skeletonCard}>
                    <div className={styles.skeletonLineWide} />
                    <div className={styles.skeletonLineShort} />
                  </div>
                </div>
              ) : detail.works.length === 0 ? (
                <p className="muted">暂未获取到该学者的近期论文记录。</p>
              ) : (
                <div className={styles.worksList}>
                  {detail.works.map((work, idx) => {
                    const workKey = work.url ?? `${work.title}-${idx}`;
                    const isSaving = savingWorkUrl === workKey;
                    const displayDate =
                      work.publishedAt?.slice(0, 10) ??
                      (work.year ? String(work.year) : null);

                    return (
                      <article key={workKey} className={styles.workCard}>
                        <h3 className={styles.workTitle}>{work.title}</h3>
                        <div className={styles.workMeta}>
                          {work.venue && <span>{work.venue}</span>}
                          {displayDate && <span>{displayDate}</span>}
                          {typeof work.citedByCount === "number" && (
                            <span>引用 {work.citedByCount}</span>
                          )}
                        </div>
                        <div className={styles.workActions}>
                          {work.inLibrary && work.paperId ? (
                            <>
                              <span className={styles.inLibraryBadge}>
                                <Check size={12} />
                                已在文献库
                              </span>
                              <button
                                type="button"
                                className={`${styles.smallAction} ${styles.smallActionPrimary}`}
                                onClick={() => {
                                  closeScholar();
                                  router.push(`/reader/${work.paperId}`);
                                }}
                              >
                                <BookOpen size={13} />
                                打开精读
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className={styles.smallAction}
                              disabled={isSaving}
                              onClick={() => void handleSaveWork(work, idx)}
                            >
                              {isSaving ? (
                                <LoaderCircle
                                  size={13}
                                  className="animate-spin"
                                />
                              ) : (
                                <Bookmark size={13} />
                              )}
                              收藏
                            </button>
                          )}
                          {work.url && (
                            <a
                              href={work.url}
                              target="_blank"
                              rel="noreferrer"
                              className={styles.smallAction}
                            >
                              原文
                              <ArrowUpRight size={13} />
                            </a>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : candidates && candidates.length > 0 ? (
          <>
            <div className={styles.disambigHeader}>
              <h3>匹配到多位同名学者</h3>
              <p className="muted">
                请根据机构与代表作确认要查看的学者，避免误关注同名作者。
              </p>
            </div>
            <div className={styles.candidateList}>
              {candidates.map((cand) => (
                <button
                  key={cand.openAlexId}
                  type="button"
                  className={styles.candidateCard}
                  onClick={() => void loadByOpenAlexId(cand.openAlexId)}
                >
                  <div className={styles.candidateTop}>
                    <strong>
                      {cand.displayName}
                      {cand.displayNameZh ? ` · ${cand.displayNameZh}` : ""}
                    </strong>
                    {cand.followedAt && (
                      <span className={styles.inLibraryBadge}>已关注</span>
                    )}
                  </div>
                  {cand.affiliation && (
                    <span className={styles.affiliation}>
                      {cand.affiliation}
                    </span>
                  )}
                  <span className={styles.candidateStats}>
                    论文 {formatNumber(cand.worksCount)} · 引用{" "}
                    {formatNumber(cand.citedByCount)} · h-index{" "}
                    {formatNumber(cand.hIndex)}
                  </span>
                  {cand.representativeWorks?.[0] && (
                    <span className={styles.repWork}>
                      代表作：{cand.representativeWorks[0].title}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
      </aside>
    </>
  );
}

export function ScholarProfileDrawer() {
  const { request, isOpen, closeScholar, recordFollowState, getCachedScholar } =
    useScholarDrawer();

  if (!isOpen || !request) return null;

  const requestKey =
    "openAlexId" in request
      ? `id:${request.openAlexId}`
      : `q:${request.name}:${request.doi ?? ""}:${request.workKey ?? ""}`;

  const cachedScholar =
    "openAlexId" in request ? getCachedScholar(request.openAlexId) : null;

  return (
    <ScholarDrawerContent
      key={requestKey}
      request={request}
      cachedScholar={cachedScholar}
      closeScholar={closeScholar}
      recordFollowState={recordFollowState}
    />
  );
}
