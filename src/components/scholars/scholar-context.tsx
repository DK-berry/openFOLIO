"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { z } from "zod";
import { scholar as scholarSchema, type Scholar } from "@/shared";
import { libraryFetch } from "../api";

export type OpenScholarRequest =
  | { openAlexId: string; name?: string; initialScholar?: Scholar }
  | { name: string; doi?: string | null; workKey?: string | null };

type ScholarDrawerContextValue = {
  request: OpenScholarRequest | null;
  isOpen: boolean;
  openScholar: (req: OpenScholarRequest) => void;
  closeScholar: () => void;
  followedIds: ReadonlySet<string>;
  followedNames: ReadonlySet<string>;
  followedAuthorNames: ReadonlySet<string>;
  missingLinksCount: number;
  setMissingLinksCount: (count: number) => void;
  getCachedScholar: (openAlexId: string) => Scholar | null;
  findFollowedScholar: (
    name: string,
    paperScholarIds?: readonly string[],
  ) => Scholar | null;
  isFollowedAuthor: (
    name: string,
    paperScholarIds?: readonly string[],
  ) => boolean;
  syncFollowedList: (scholars: Scholar[]) => void;
  recordFollowState: (scholar: Scholar) => void;
};

const ScholarDrawerContext = createContext<ScholarDrawerContextValue | null>(
  null,
);

const followedListSchema = z.array(scholarSchema);

function foldAuthorName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchesFollowedScholar(
  authorName: string,
  target: Scholar,
  relaxShortSurname = false,
): boolean {
  const foldedAuthor = foldAuthorName(authorName);
  if (!foldedAuthor) return false;

  const foldedDisplay = foldAuthorName(target.displayName);
  if (foldedAuthor === foldedDisplay) return true;

  if (target.displayNameZh) {
    const foldedZh = foldAuthorName(target.displayNameZh);
    if (foldedZh && foldedAuthor === foldedZh) return true;
  }

  const authorTokens = foldedAuthor.split(" ").filter(Boolean);
  const scholarTokens = foldedDisplay.split(" ").filter(Boolean);
  if (authorTokens.length < 2 || scholarTokens.length < 2) return false;

  const authorFirst = authorTokens[0]!;
  const authorLast = authorTokens[authorTokens.length - 1]!;
  const scholarFirst = scholarTokens[0]!;
  const scholarLast = scholarTokens[scholarTokens.length - 1]!;

  if (authorLast !== scholarLast) return false;

  // Match first + last ignoring middle names/initials (e.g. "Andrew Lan" <-> "Example Author 14")
  if (authorFirst === scholarFirst) return true;

  // Match common prefix nicknames (e.g. "Ken Koedinger" <-> "Example Author Two", "Example Author 19" <-> "Rosemary Luckin")
  if (
    authorFirst.length >= 3 &&
    scholarFirst.length >= 3 &&
    (scholarFirst.startsWith(authorFirst) ||
      authorFirst.startsWith(scholarFirst))
  ) {
    return true;
  }

  // Match abbreviated first initial + surname safely (e.g. "R. S. Baker" <-> "Example Author One")
  const initialMatch =
    (authorFirst.length === 1 && scholarFirst.startsWith(authorFirst)) ||
    (scholarFirst.length === 1 && authorFirst.startsWith(scholarFirst));
  if (initialMatch && (relaxShortSurname || authorLast.length >= 4)) {
    const authorMiddle = authorTokens.slice(1, -1);
    const scholarMiddle = scholarTokens.slice(1, -1);
    if (authorMiddle.length > 0 && scholarMiddle.length > 0) {
      if (authorMiddle[0]![0] !== scholarMiddle[0]![0]) return false;
    }
    return true;
  }

  return false;
}

export function hasMissingScholarLinks(s: Scholar): boolean {
  return !s.homepageUrl || !s.googleScholarUrl || !s.orcid;
}

export function normalizeOpenAlexId(raw: string): string {
  return raw.replace(/^https?:\/\/openalex\.org\//i, "").trim();
}

export function dispatchOpenScholar(detail: OpenScholarRequest) {
  window.dispatchEvent(
    new CustomEvent<OpenScholarRequest>("folio:open-scholar", { detail }),
  );
}

export function ScholarDrawerProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<OpenScholarRequest | null>(null);
  const [followedMap, setFollowedMap] = useState<Map<string, Scholar>>(
    () => new Map(),
  );
  const [allScholarsMap, setAllScholarsMap] = useState<Map<string, Scholar>>(
    () => new Map(),
  );
  const [missingLinksCount, setMissingLinksCount] = useState(0);

  const openScholar = useCallback((req: OpenScholarRequest) => {
    setRequest(req);
  }, []);

  const closeScholar = useCallback(() => {
    setRequest(null);
  }, []);

  const syncFollowedList = useCallback((scholars: Scholar[]) => {
    setAllScholarsMap(() => {
      const next = new Map<string, Scholar>();
      for (const s of scholars) {
        next.set(normalizeOpenAlexId(s.openAlexId), s);
      }
      return next;
    });
    setFollowedMap(() => {
      const next = new Map<string, Scholar>();
      for (const s of scholars) {
        if (s.followedAt) {
          next.set(normalizeOpenAlexId(s.openAlexId), s);
        }
      }
      return next;
    });
    setMissingLinksCount(
      scholars.filter((s) => hasMissingScholarLinks(s)).length,
    );
  }, []);

  const recordFollowState = useCallback((s: Scholar) => {
    const key = normalizeOpenAlexId(s.openAlexId);
    setAllScholarsMap((prev) => {
      const next = new Map(prev);
      next.set(key, s);
      return next;
    });
    setFollowedMap((prev) => {
      const next = new Map(prev);
      if (s.followedAt) next.set(key, s);
      else next.delete(key);
      return next;
    });
  }, []);

  const getCachedScholar = useCallback(
    (openAlexId: string): Scholar | null => {
      const key = normalizeOpenAlexId(openAlexId);
      return allScholarsMap.get(key) ?? followedMap.get(key) ?? null;
    },
    [allScholarsMap, followedMap],
  );

  // Hydrate scholars once on mount and whenever presets/scholars update
  useEffect(() => {
    let cancelled = false;
    async function loadScholars() {
      try {
        const res = await libraryFetch("/api/scholars");
        if (cancelled || !res.ok) return;
        const parsed = followedListSchema.safeParse(await res.json());
        if (!cancelled && parsed.success) {
          syncFollowedList(parsed.data);
        }
      } catch {
        // Ignore network errors on initial hydration; user views can retry
      }
    }
    void loadScholars();
    function handleRefresh() {
      void loadScholars();
    }
    function handleStateMutated(event: Event) {
      const scopes =
        event instanceof CustomEvent &&
        Array.isArray((event.detail as { scopes?: unknown } | null)?.scopes)
          ? (event.detail as { scopes: unknown[] }).scopes.filter(
              (s): s is string => typeof s === "string",
            )
          : [];
      if (scopes.length === 0 || scopes.includes("scholars")) {
        void loadScholars();
      }
    }
    window.addEventListener("folio:scholars-updated", handleRefresh);
    window.addEventListener("folio:state-mutated", handleStateMutated);
    return () => {
      cancelled = true;
      window.removeEventListener("folio:scholars-updated", handleRefresh);
      window.removeEventListener("folio:state-mutated", handleStateMutated);
    };
  }, [syncFollowedList]);

  useEffect(() => {
    function handleOpenScholar(event: Event) {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as OpenScholarRequest | null | undefined)
          : null;
      if (!detail || typeof detail !== "object") return;
      if (
        "openAlexId" in detail &&
        typeof detail.openAlexId === "string" &&
        detail.openAlexId.trim()
      ) {
        setRequest({
          openAlexId: normalizeOpenAlexId(detail.openAlexId),
          name: detail.name,
        });
      } else if (
        !("openAlexId" in detail) &&
        "name" in detail &&
        typeof detail.name === "string" &&
        detail.name.trim()
      ) {
        setRequest({
          name: detail.name.trim(),
          doi: detail.doi ?? null,
          workKey: detail.workKey ?? null,
        });
      }
    }
    window.addEventListener("folio:open-scholar", handleOpenScholar);
    return () =>
      window.removeEventListener("folio:open-scholar", handleOpenScholar);
  }, []);

  const followedIds = useMemo(
    () => new Set(followedMap.keys()),
    [followedMap],
  );

  const followedNames = useMemo(() => {
    const names = new Set<string>();
    for (const s of followedMap.values()) {
      names.add(foldAuthorName(s.displayName));
      if (s.displayNameZh) names.add(foldAuthorName(s.displayNameZh));
    }
    return names;
  }, [followedMap]);

  const findFollowedScholar = useCallback(
    (name: string, paperScholarIds?: readonly string[]): Scholar | null => {
      if (!name.trim() || followedMap.size === 0) return null;
      const followedList = Array.from(followedMap.values());
      if (paperScholarIds?.length) {
        const paperSet = new Set(paperScholarIds.map(normalizeOpenAlexId));
        for (const s of followedList) {
          if (
            (paperSet.has(normalizeOpenAlexId(s.openAlexId)) ||
              paperSet.has(s.id)) &&
            matchesFollowedScholar(name, s, true)
          ) {
            return s;
          }
        }
      }
      for (const s of followedList) {
        if (matchesFollowedScholar(name, s, false)) {
          return s;
        }
      }
      return null;
    },
    [followedMap],
  );

  const isFollowedAuthor = useCallback(
    (name: string, paperScholarIds?: readonly string[]) =>
      findFollowedScholar(name, paperScholarIds) !== null,
    [findFollowedScholar],
  );

  const value = useMemo<ScholarDrawerContextValue>(
    () => ({
      request,
      isOpen: request !== null,
      openScholar,
      closeScholar,
      followedIds,
      followedNames,
      followedAuthorNames: followedNames,
      missingLinksCount,
      setMissingLinksCount,
      getCachedScholar,
      findFollowedScholar,
      isFollowedAuthor,
      syncFollowedList,
      recordFollowState,
    }),
    [
      request,
      openScholar,
      closeScholar,
      followedIds,
      followedNames,
      missingLinksCount,
      getCachedScholar,
      findFollowedScholar,
      isFollowedAuthor,
      syncFollowedList,
      recordFollowState,
    ],
  );

  return (
    <ScholarDrawerContext.Provider value={value}>
      {children}
    </ScholarDrawerContext.Provider>
  );
}

export function useScholarDrawer(): ScholarDrawerContextValue {
  const ctx = useContext(ScholarDrawerContext);
  if (!ctx) {
    throw new Error(
      "useScholarDrawer must be used inside ScholarDrawerProvider",
    );
  }
  return ctx;
}
