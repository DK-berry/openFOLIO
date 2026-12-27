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
import { useT } from "@/i18n/client/use-t";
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
  const t = useT("scholars");
  const toast = useToast();
  const [tab, setTab] = useState<AddTab>("search");

  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<ScholarSearchCandidate[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchRetryTick, setSearchRetryTick] = useState(0);
  const [busyFollowId, setBusyFollowId] = useState<string | null>(null);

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
              ? t("searchServiceUnavailable", { status: res.status })
              : t("searchRequestFailedStatus", { status: res.status }),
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
        setSearchError(t("searchNetworkError"));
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
  }, [searchQuery, searchRetryTick, t]);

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
          ? t("followedAddedToast", { name: updated.displayName })
          : t("unfollowedToast", { name: updated.displayName }),
      );
    } catch {
      toast(t("followUpdateFailedToast"), true);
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
      setFormError(t("nameRequiredError"));
      return;
    }
    if (!cleanInst) {
      setFormError(t("institutionRequiredError"));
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
            : t("createFailedError");
        setFormError(msg);
        return;
      }

      const created = scholarWrapSchema.parse(json).scholar;
      onScholarAdded(created);
      toast(t("createdScholarToast", { name: created.displayName }));
      onClose();
    } catch {
      setFormError(t("createInvalidFormatError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog title={t("addScholarTitle")} close={onClose}>
      <div className={styles.modalBody} data-add-scholar-modal="true">
        <div
          className={`tabs ${styles.modalTabs}`}
          role="group"
          aria-label={t("addMethodAria")}
        >
          <button
            type="button"
            aria-pressed={tab === "search"}
            data-add-scholar-tab="search"
            onClick={() => setTab("search")}
          >
            <Search size={13} aria-hidden="true" />
            {t("tabSearchOpenAlex")}
          </button>
          <button
            type="button"
            aria-pressed={tab === "manual"}
            data-add-scholar-tab="manual"
            onClick={() => setTab("manual")}
          >
            <UserPlus size={13} aria-hidden="true" />
            {t("tabManualCreate")}
          </button>
        </div>

        {tab === "search" ? (
          <div className={styles.modalTabPanel} data-add-scholar-panel="search">
            <label className={styles.modalSearchBox}>
              {searching ? (
                <LoaderCircle size={15} className="animate-spin" />
              ) : (
                <Search size={15} />
              )}
              <input
                type="search"
                aria-label={t("searchOpenAlexAria")}
                placeholder={t("searchOpenAlexPlaceholder")}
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
              <p className={styles.modalHint}>{t("searchHint")}</p>
            ) : searching ? (
              <div className={styles.modalStatus}>
                <LoaderCircle size={16} className="animate-spin" />
                {t("searchingOpenAlex")}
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
                  {t("retry")}
                </button>
              </div>
            ) : hasSearched && candidates.length === 0 ? (
              <div className={styles.modalEmptyResult}>
                <p className="muted">
                  {t("searchNoResults", { query: searchQuery.trim() })}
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
                  {t("switchToManualBtn", { query: searchQuery.trim() })}
                </button>
              </div>
            ) : (
              <ul
                className={styles.modalCandidateList}
                aria-label={t("candidatesListAria")}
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
                            {t("candidateMetrics", {
                              works: formatCompact(cand.worksCount),
                              cites: formatCompact(cand.citedByCount),
                              hIndex: formatCompact(cand.hIndex),
                            })}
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
                        {isFollowed ? t("followed") : t("follow")}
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
                  {t("fieldName")} <em>*</em>
                </span>
                <input
                  type="text"
                  required
                  aria-label={t("fieldNameAria")}
                  placeholder={t("fieldNamePlaceholder")}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>

              <label className={styles.formField}>
                <span>
                  {t("fieldInstitution")} <em>*</em>
                </span>
                <input
                  type="text"
                  required
                  aria-label={t("fieldInstitutionAria")}
                  placeholder={t("fieldInstitutionPlaceholder")}
                  value={institution}
                  onChange={(e) => setInstitution(e.target.value)}
                />
              </label>
            </div>

            <div className={styles.formField}>
              <span>{t("fieldCategory")}</span>
              <div
                className={styles.categorySegRow}
                role="group"
                aria-label={t("fieldCategory")}
              >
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
              <span>{t("fieldBioOptional")}</span>
              <textarea
                rows={2}
                aria-label={t("fieldBioAria")}
                placeholder={t("fieldBioPlaceholder")}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
              />
            </label>

            <div className={styles.optionalLinksBox}>
              <span className={styles.optionalLinksTitle}>
                {t("optionalLinksTitle")}
              </span>
              <div className={styles.formRow2}>
                <label className={styles.formField}>
                  <span>{t("fieldHomepage")}</span>
                  <input
                    type="url"
                    aria-label={t("fieldHomepageUrl")}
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
                    placeholder={t("fieldOpenAlexPlaceholder")}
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
                {t("cancel")}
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
                {submitting ? t("creatingBtn") : t("confirmCreateBtn")}
              </button>
            </footer>
          </form>
        )}
      </div>
    </Dialog>
  );
}
