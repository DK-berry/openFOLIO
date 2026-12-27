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
import { LazyScope } from "@/i18n/client/lazy-scope";
import { useT } from "@/i18n/client/use-t";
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
  const t = useT("scholars");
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
            res.status === 404 ? t("drawerNotFound") : t("drawerLoadFailed"),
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
        setErrorText(t("drawerUnavailable"));
        setDetail(null);
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
          setWorksLoading(false);
        }
      }
    },
    [recordFollowState, t],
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
                  ? t("drawerNotFound")
                  : t("drawerLoadFailed"),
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
            setErrorText(t("drawerUnavailable"));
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
        const res = await libraryFetch(
          `/api/scholars/search?${params.toString()}`,
          { signal: controller.signal },
        );
        if (cancelled || controller.signal.aborted) return;
        if (!res.ok) {
          setErrorText(t("drawerSearchFailed"));
          return;
        }
        const list = searchResponseSchema.parse(await res.json());
        if (cancelled || controller.signal.aborted) return;

        if (list.length === 0) {
          setErrorText(t("drawerNoMatch", { name: request.name }));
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
            setErrorText(t("drawerNotFound"));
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
          setErrorText(t("drawerSearchUnavailable"));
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
  }, [recordFollowState, request, t]);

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
      toast(
        updated.followedAt
          ? t("followedToast", { name: updated.displayName })
          : t("unfollowedSimpleToast"),
      );
    } catch {
      toast(t("followUpdateFailedToast"), true);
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
      toast(t("savedPaperToast"));
    } catch {
      toast(t("savePaperFailedToast"), true);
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
      setProfileError(t("nameEmptyError"));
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
      toast(t("noChangesToast"));
      return;
    }

    setProfileError(null);
    setSavingProfile(true);
    try {
      const res = await libraryFetch(
        `/api/scholars/${encodeURIComponent(cleanId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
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
            : t("updateFailedError");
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
      toast(t("updatedProfileToast", { name: updated.displayName }));
    } catch {
      setProfileError(t("updateFormatError"));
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
      const res = await libraryFetch(
        `/api/scholars/${encodeURIComponent(cleanId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error("delete failed");
      deleteScholarSchema.parse(await res.json());
      window.dispatchEvent(new Event("folio:scholars-updated"));
      void mutate(
        (key) => typeof key === "string" && key.startsWith("/api/scholars"),
      );
      closeScholar();
      toast(t("deletedScholarToast", { name: s.displayName }));
    } catch {
      toast(t("deleteFailedToast"), true);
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
        toast(t("linksApiUnavailableToast"), true);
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
      toast(t("linksSavedToast"));
    } catch {
      toast(t("linksSaveFailedToast"), true);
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
        toast(t("enrichApiUnavailableToast"), true);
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
      toast(t("enrichSingleDoneToast"));
    } catch {
      toast(t("enrichSingleFailedToast"), true);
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
    ("name" in request && request.name ? request.name : t("drawerTitleFallback"));

  return (
    <>
      <button
        type="button"
        className={styles.scrim}
        aria-label={t("dismissDrawerAria")}
        data-scholar-scrim="true"
        onClick={closeScholar}
      />
      <aside
        className={styles.drawer}
        aria-label={t("drawerAria")}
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
              {t("switchHomonymBtn")}
            </button>
          )}
          <strong className={styles.headerTitle}>
            {canReturnToCandidates ? "" : headerName}
          </strong>
          <button
            type="button"
            className="icon ml-auto"
            aria-label={t("closeDrawerAria")}
            onClick={closeScholar}
          >
            <X />
          </button>
        </header>

        <div className={styles.body}>
          {loading ? (
            <div className={styles.centerState} role="status">
              <LoaderCircle className="animate-spin" size={22} />
              <span>{t("loadingProfile")}</span>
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
                {t("goToScholarsBtn")}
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
                          title={t("verifiedAffiliationTitle")}
                        >
                          <CheckCircle2 size={11} aria-hidden="true" />
                          {t("verifiedBadge")}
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
                      {t("followed")}
                    </>
                  ) : (
                    <>
                      <Plus size={14} />
                      {t("follow")}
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
                  {editingProfile
                    ? t("collapseProfileEdit")
                    : t("editProfileBtn")}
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
                  {t("deleteScholarBtn")}
                </button>
              </div>

              {confirmDelete && (
                <div
                  className={styles.deleteConfirmBox}
                  role="alertdialog"
                  aria-label={t("confirmDeleteAria")}
                  data-delete-scholar-confirm="true"
                >
                  <span className={styles.deleteConfirmText}>
                    {t("confirmDeletePrompt", {
                      name: detail.scholar.displayName,
                    })}
                  </span>
                  <div className={styles.deleteConfirmActions}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      {t("cancel")}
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
                      {deleting ? t("deletingBtn") : t("confirmDeleteBtn")}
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
                  <div className={styles.profileEditorTitle}>
                    {t("profileEditorTitle")}
                  </div>
                  {profileError && (
                    <p className={styles.profileEditorError} role="alert">
                      {profileError}
                    </p>
                  )}

                  <label className={styles.linkField}>
                    <span>{t("fieldName")}</span>
                    <input
                      type="text"
                      required
                      aria-label={t("editNameAria")}
                      value={profileDraft.name}
                      onChange={(e) =>
                        setProfileDraft((d) => ({ ...d, name: e.target.value }))
                      }
                    />
                  </label>

                  <label className={styles.linkField}>
                    <span>{t("fieldInstitution")}</span>
                    <input
                      type="text"
                      aria-label={t("editInstitutionAria")}
                      placeholder={t("fieldInstitutionPlaceholder")}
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
                    <span>{t("fieldCategory")}</span>
                    <div className={styles.catSegRow} role="group">
                      {(
                        [
                          { id: "primary", label: t("catPrimary") },
                          { id: "general", label: t("catGeneral") },
                          { id: "other", label: t("catOther") },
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
                    <span>{t("fieldBioLabel")}</span>
                    <textarea
                      rows={3}
                      aria-label={t("editBioAria")}
                      placeholder={t("fieldBioPlaceholder")}
                      value={profileDraft.bio}
                      onChange={(e) =>
                        setProfileDraft((d) => ({ ...d, bio: e.target.value }))
                      }
                    />
                  </label>

                  <label className={styles.linkField}>
                    <span>{t("fieldHomepageUrl")}</span>
                    <input
                      type="url"
                      aria-label={t("editHomepageAria")}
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
                      aria-label={t("editScholarUrlAria")}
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
                      aria-label={t("editOrcidAria")}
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
                      aria-label={t("editGithubAria")}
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
                      aria-label={t("editDblpAria")}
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
                      {t("cancel")}
                    </button>
                    <button
                      type="submit"
                      className="primary"
                      disabled={savingProfile}
                      data-save-scholar-profile="true"
                    >
                      {savingProfile ? t("savingBtn") : t("saveChangesBtn")}
                    </button>
                  </div>
                </form>
              )}

              {detail.scholar.bio?.trim() && (
                <section
                  className={styles.bioSection}
                  aria-label={t("bioSectionTitle")}
                  data-scholar-bio="true"
                >
                  <div
                    className={styles.sectionTitle}
                    style={{ marginBottom: 4 }}
                  >
                    {t("bioSectionTitle")}
                  </div>
                  <p className={styles.bioText}>{detail.scholar.bio}</p>
                </section>
              )}

              <div
                className={styles.metricsStrip}
                aria-label={t("metricsStripAria")}
              >
                <div className={styles.metricCell}>
                  <span className={styles.metricValue}>
                    {formatNumber(detail.scholar.worksCount)}
                  </span>
                  <span className={styles.metricLabel}>
                    {t("metricTotalPapers")}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricValue}>
                    {formatNumber(detail.scholar.citedByCount)}
                  </span>
                  <span className={styles.metricLabel}>
                    {t("metricTotalCitations")}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricValue}>
                    {formatNumber(detail.scholar.hIndex)}
                  </span>
                  <span className={styles.metricLabel}>h-index</span>
                </div>
              </div>

              <section
                className={styles.linksSection}
                aria-label={t("linksSectionAria")}
              >
                <div className={styles.linksHeader}>
                  <span
                    className={styles.sectionTitle}
                    style={{ marginBottom: 0 }}
                  >
                    {t("linksSectionTitle")}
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
                      {t("autoDetectLinksBtn")}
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
                      {editingLinks
                        ? t("collapseLinksEdit")
                        : t("editLinksBtn")}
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
                      {t("personalHomepage")}
                      <ExternalLink size={11} />
                    </a>
                  ) : (
                    <button
                      type="button"
                      className={styles.missingLinkPill}
                      onClick={() => openLinkEditor(detail.scholar)}
                    >
                      {t("badgeMissingHomepage")}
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
                      {t("badgeMissingScholar")}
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
                      {t("missingOrcidPill")}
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
                      <span>{t("fieldHomepageUrl")}</span>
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
                          setLinkDraft((d) => ({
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
                        onClick={() => setEditingLinks(false)}
                      >
                        {t("cancel")}
                      </button>
                      <button
                        type="submit"
                        className="primary"
                        disabled={savingLinks}
                      >
                        {savingLinks ? t("savingBtn") : t("saveLinksBtn")}
                      </button>
                    </div>
                  </form>
                )}
              </section>

              {detail.scholar.topics.length > 0 && (
                <section>
                  <div className={styles.sectionTitle}>
                    {t("topicsSectionTitle")}
                  </div>
                  <div className={styles.topics}>
                    {detail.scholar.topics.slice(0, 6).map((topic) => (
                      <span key={topic} className={styles.topicChip}>
                        {topic}
                      </span>
                    ))}
                  </div>
                </section>
              )}

              <section aria-label={t("recentWorksTitle")}>
                <div className={styles.sectionTitle}>
                  {t("recentWorksTitle")}
                  {worksLoading ? "" : ` (${detail.works.length})`}
                </div>
                {worksLoading ? (
                  <div
                    className={styles.worksSkeleton}
                    role="status"
                    aria-label={t("loadingWorksAria")}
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
                  <p className="muted">{t("noRecentWorks")}</p>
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
                              <span>
                                {t("citationsCount", {
                                  count: work.citedByCount,
                                })}
                              </span>
                            )}
                          </div>
                          <div className={styles.workActions}>
                            {work.inLibrary && work.paperId ? (
                              <>
                                <span className={styles.inLibraryBadge}>
                                  <Check size={12} />
                                  {t("inLibraryBadge")}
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
                                  {t("openReaderBtn")}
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
                                {t("saveBtn")}
                              </button>
                            )}
                            {work.url && (
                              <a
                                href={work.url}
                                target="_blank"
                                rel="noreferrer"
                                className={styles.smallAction}
                              >
                                {t("originalLink")}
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
                <h3>{t("disambigTitle")}</h3>
                <p className="muted">{t("disambigDesc")}</p>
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
                        <span className={styles.inLibraryBadge}>
                          {t("followed")}
                        </span>
                      )}
                    </div>
                    {cand.affiliation && (
                      <span className={styles.affiliation}>
                        {cand.affiliation}
                      </span>
                    )}
                    <span className={styles.candidateStats}>
                      {t("candidateMetrics", {
                        works: formatNumber(cand.worksCount),
                        cites: formatNumber(cand.citedByCount),
                        hIndex: formatNumber(cand.hIndex),
                      })}
                    </span>
                    {cand.representativeWorks?.[0] && (
                      <span className={styles.repWork}>
                        {t("representativeWorkPrefix", {
                          title: cand.representativeWorks[0].title,
                        })}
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
    <LazyScope ns="scholars">
      <ScholarDrawerContent
        key={requestKey}
        request={request}
        cachedScholar={cachedScholar}
        closeScholar={closeScholar}
        recordFollowState={recordFollowState}
      />
    </LazyScope>
  );
}
