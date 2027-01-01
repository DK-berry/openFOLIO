"use client";
import { SmartTruncate } from "../ui/tooltip";
import { useLocale } from "@/i18n/client/provider";
import { useT } from "@/i18n/client/use-t";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  CalendarDays,
  ChevronDown,
  Info,
  NotebookPen,
  PanelLeft,
  Sparkles,
  X,
} from "lucide-react";
import { z } from "zod";
import { PAPER_COUNT_URL, paperCount } from "@/shared";
import {
  RADAR_BACKFILL_COUNT,
  RADAR_LATEST_COUNT,
  radarCounts,
} from "@/shared/radar-feed-contract";
import { useWorkItemsSummary } from "../work/use-work-items-summary";
import workStyles from "../work/work.module.css";
import { useFeedT } from "../triage/feed-i18n";
import { useResource } from "../api";
import { Feedback, Loading } from "../ui/feedback";
import { PanelErrorBoundary } from "../ui/panel-error-boundary";
import { dailyPages, pages, researchPages, settingsPages, type NavItem } from "./navigation";
import { DeskButton, ReadingRail } from "../desk/controls";
import { Resizer } from "./resizer";
import { ToolbarPortal, ToolbarSlotContext } from "./toolbar-portal";
import { paperContext, type PaperContext } from "../steward/chat-contract";
import type { StewardPrefillRequest } from "../steward/panel";
import { useStewardClient } from "../steward/session";
import { SyncJobProvider } from "../sync/sync-context";
import { SyncBanner } from "../sync/sync-banner";
import {
  ScholarDrawerProvider,
  useScholarDrawer,
} from "../scholars/scholar-context";
import { ThemeSwitcher } from "../theme/theme-switcher";
import { useDesktop, type DesktopMigrationNotice } from "../settings/desktop";
import { setClientPref, useClientPref } from "@/lib/client-prefs";
import { OpenFolioBrand, OpenFolioMark } from "../brand/openfolio-mark";
import { TasksWatchPopover } from "../tasks/tasks-watch-popover";
import { UpdateProvider, useDesktopUpdate } from "../update/update-context";
import { UpdateBadge } from "../update/update-badge";

export { ToolbarPortal };

const Steward = dynamic(
  () => import("../steward/panel").then((mod) => mod.Steward),
  { ssr: false, loading: () => <Loading /> },
);

const ScholarProfileDrawer = dynamic(
  () =>
    import("../scholars/scholar-drawer").then(
      (mod) => mod.ScholarProfileDrawer,
    ),
  { ssr: false },
);

const OnboardingModal = dynamic(
  () =>
    import("../onboarding/onboarding-modal").then((mod) => mod.OnboardingModal),
  { ssr: false },
);

const UpdateSheetModal = dynamic(
  () => import("../update/update-sheet").then((mod) => mod.UpdateSheetModal),
  { ssr: false },
);

export const SIDEBAR_COLLAPSE_BREAKPOINT = 960;

export function resolveWorkspaceBreakpoint(width: number): "phone" | "desktop" {
  return width < SIDEBAR_COLLAPSE_BREAKPOINT ? "phone" : "desktop";
}

function subscribe(callback: () => void) {
  window.addEventListener("resize", callback);
  return () => window.removeEventListener("resize", callback);
}
function breakpoint() {
  return resolveWorkspaceBreakpoint(window.innerWidth);
}

export function MigrationNoticeBanner({
  notice,
  dismissedId,
  onDismiss,
}: {
  notice: DesktopMigrationNotice | null | undefined;
  dismissedId: string | null;
  onDismiss: (runId: string) => void;
}) {
  const t = useT("shell");
  if (!notice || dismissedId === notice.runId) return null;
  const hasPlans = notice.clearedReadingPlans > 0;
  const hasWatches = notice.pausedWatches > 0;
  if (!hasPlans && !hasWatches) return null;
  const detail =
    hasPlans && hasWatches
      ? t("migrationNoticeBoth", {
          plans: notice.clearedReadingPlans,
          watches: notice.pausedWatches,
        })
      : hasPlans
        ? t("migrationNoticePlansOnly", { plans: notice.clearedReadingPlans })
        : t("migrationNoticeWatchesOnly", { watches: notice.pausedWatches });
  return (
    <div
      role="status"
      className="migration-notice-banner"
      data-migration-notice-banner="true"
    >
      <Info aria-hidden="true" />
      <span className="migration-notice-text">
        <strong>{t("migrationNoticeTitle")}</strong>
        {" · "}
        {detail}
      </span>
      <button
        type="button"
        className="migration-notice-dismiss"
        data-migration-notice-dismiss="true"
        onClick={() => onDismiss(notice.runId)}
      >
        <X aria-hidden="true" />
        <span>{t("migrationNoticeDismiss")}</span>
      </button>
    </div>
  );
}

const askPaperUrl = z.httpUrl().max(4096);

function normalizeAskPaperDetail(detail: unknown): PaperContext | null {
  if (!detail || typeof detail !== "object") return null;
  const raw = detail as Record<string, unknown>;
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, 128)
      : title
        ? `paper:${title.slice(0, 64)}`
        : "";
  if (!id || !title) return null;

  const cleanText = (value: unknown, max: number) => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, max) : undefined;
  };

  let year: number | string | undefined;
  if (
    typeof raw.year === "number" &&
    Number.isInteger(raw.year) &&
    raw.year >= 1000 &&
    raw.year <= 9999
  ) {
    year = raw.year;
  } else if (typeof raw.year === "string" && raw.year.trim()) {
    const trimmed = raw.year.trim();
    const numeric = Number.parseInt(trimmed, 10);
    if (
      Number.isInteger(numeric) &&
      numeric >= 1000 &&
      numeric <= 9999 &&
      String(numeric) === trimmed
    ) {
      year = numeric;
    } else {
      year = trimmed.slice(0, 16);
    }
  } else if (
    typeof raw.publishedAt === "string" &&
    /^\d{4}/.test(raw.publishedAt)
  ) {
    const numeric = Number.parseInt(raw.publishedAt.slice(0, 4), 10);
    if (numeric >= 1000 && numeric <= 9999) year = numeric;
  }

  const rawUrl =
    typeof raw.externalUrl === "string" ? raw.externalUrl.trim() : "";
  const parsedUrl = rawUrl ? askPaperUrl.safeParse(rawUrl) : null;

  const candidate: PaperContext = {
    id,
    title: title.slice(0, 4096),
    venue: cleanText(raw.venue ?? raw.venueAbbr, 256),
    year,
    abstract: cleanText(raw.abstract, 12_000),
    aiTldr: cleanText(raw.aiTldr, 2000),
    aiTransferNote: cleanText(raw.aiTransferNote, 2000),
    externalUrl: parsedUrl?.success ? parsedUrl.data : undefined,
  };

  const checked = paperContext.safeParse(candidate);
  return checked.success ? checked.data : null;
}

const SETTINGS_PATHS = new Set(settingsPages.map((p) => p.path));

function LanguageSwitcher() {
  const { preference, saving, savePreference } = useLocale();
  const [failed, setFailed] = useState(false);
  const t = useT("shell");
  return (
    <div className="language-picker">
      <div role="group" aria-label={t("language")} aria-busy={saving}>
        {(["system", "zh-CN", "en-US"] as const).map((value) => (
          <button
            key={value}
            type="button"
            lang={value === "system" ? undefined : value}
            aria-pressed={preference === value}
            data-locale-option={value}
            disabled={saving}
            title={
              value === "system"
                ? t("followSystem")
                : value === "zh-CN"
                  ? "简体中文"
                  : "English"
            }
            onClick={() => {
              if (preference === value) return;
              setFailed(false);
              void savePreference(value).catch(() => setFailed(true));
            }}
          >
            {value === "system" ? t("auto") : value === "zh-CN" ? "中文" : "EN"}
          </button>
        ))}
      </div>
      {failed && <small role="alert">{t("languageFailed")}</small>}
    </div>
  );
}

function WorkspaceShell({ children }: { children: ReactNode }) {
  const t = useT("shell");
  const { t: tFeed } = useFeedT();
  const path = usePathname();
  const tab = useSearchParams().get("tab");
  const onProfile = path === "/settings" && (tab === "profile" || tab === "research");
  const onDeadlines = path === "/venues" && tab === "deadlines";
  const router = useRouter();
  const screen = useSyncExternalStore(subscribe, breakpoint, () => "desktop");
  const {
    isOpen: scholarDrawerOpen,
    closeScholar,
    missingLinksCount,
  } = useScholarDrawer();

  const [nav, setNav] = useState<boolean>();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [stewardInitial, setStewardInitial] = useState("");
  const [stewardPrefill, setStewardPrefill] =
    useState<StewardPrefillRequest | null>(null);
  const prefillNonceRef = useRef(0);
  const [focusedPaper, setFocusedPaper] = useState<PaperContext | null>(null);
  const steward = useStewardClient(() => {
    setStewardInitial("");
    setStewardPrefill(null);
    setFocusedPaper(null);
  });
  const clearStewardPrefill = useCallback(() => setStewardPrefill(null), []);
  const { sheetOpen: updateSheetOpen } = useDesktopUpdate();
  const [left, setLeft] = useState(220);
  const [right, setRight] = useState(380);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [settingsToggled, setSettingsToggled] = useState<boolean | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  const desktopRes = useDesktop();
  const [dismissedMigrationId, setDismissedMigrationId] = useClientPref(
    "dismissedMigrationNoticeId",
    null,
  );
  const savedRes = useResource(PAPER_COUNT_URL, paperCount);
  const savedCount = savedRes.data?.total ?? 0;
  const latestRadarRes = useResource(RADAR_LATEST_COUNT, radarCounts);
  const backfillRadarRes = useResource(RADAR_BACKFILL_COUNT, radarCounts);
  const workGateRes = useWorkItemsSummary(20_000);
  const openWorkGateCount = workGateRes.data?.openGateCount ?? 0;

  const unreadLatestCount = latestRadarRes.data?.total ?? 0;
  const pendingBackfillCount = backfillRadarRes.data?.total ?? 0;
  const backfillTotalAll = backfillRadarRes.data?.totalAll ?? 0;
  const backfillLoaded = backfillRadarRes.data !== undefined;
  const { mutate: refreshLatestCount } = latestRadarRes;
  const { mutate: refreshBackfillCount } = backfillRadarRes;

  useEffect(() => {
    function refreshRadarCounts() {
      void refreshLatestCount();
      void refreshBackfillCount();
    }
    window.addEventListener("folio:sync-completed", refreshRadarCounts);
    return () =>
      window.removeEventListener("folio:sync-completed", refreshRadarCounts);
  }, [refreshLatestCount, refreshBackfillCount]);

  const isOnSettingsRoute = SETTINGS_PATHS.has(path);
  const settingsExpanded =
    settingsToggled !== null ? settingsToggled : isOnSettingsRoute;

  const sidebar = nav ?? screen !== "phone";
  const phoneNav = sidebar && screen === "phone";
  const overlay = phoneNav || assistantOpen;
  const navToggle = useRef<HTMLButtonElement>(null);
  const restoreToggleFocus = useRef(false);

  function toggleNav(open: boolean) {
    restoreToggleFocus.current = true;
    setNav(open);
  }

  useEffect(() => {
    if (!restoreToggleFocus.current) return;
    restoreToggleFocus.current = false;
    navToggle.current?.focus();
  }, [sidebar]);

  function dismiss() {
    if (screen === "phone" && sidebar) toggleNav(false);
    setAssistantOpen(false);
    closeScholar();
  }

  function go(url: string) {
    dismiss();
    router.push(url);
  }

  useEffect(() => {
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        if (scholarDrawerOpen) closeScholar();
        else if (assistantOpen) setAssistantOpen(false);
        else if (screen === "phone" && sidebar) toggleNav(false);
      }
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [screen, assistantOpen, scholarDrawerOpen, closeScholar, sidebar]);

  useEffect(() => {
    function handleOpenOnboarding() {
      setOnboardingOpen(true);
    }
    window.addEventListener("openfolio:open-onboarding", handleOpenOnboarding);
    return () =>
      window.removeEventListener(
        "openfolio:open-onboarding",
        handleOpenOnboarding,
      );
  }, []);

  useEffect(() => {
    if (!desktopRes.data?.desktop || desktopRes.data.onboardingCompleted === true) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("onboarding") === "1") {
      const frame = requestAnimationFrame(() => setOnboardingOpen(true));
      return () => cancelAnimationFrame(frame);
    }
  }, [desktopRes.data]);

  useEffect(() => {
    function handleAskPaper(event: Event) {
      const detail =
        event instanceof CustomEvent ? (event.detail as unknown) : undefined;
      const normalized = normalizeAskPaperDetail(detail);
      if (!normalized) return;
      closeScholar();
      setFocusedPaper(normalized);
      setAssistantOpen(true);
    }
    window.addEventListener("folio:ask-paper", handleAskPaper);
    return () => window.removeEventListener("folio:ask-paper", handleAskPaper);
  }, [closeScholar]);

  const currentPage = pages.find((p) => p.path === path);

  function renderNavItem({ name, path: url, icon: Icon, subtitle }: NavItem) {
    return (
      <Link
        key={url}
        href={url}
        prefetch={false}
        onClick={() => {
          if (screen === "phone") setNav(false);
        }}
        aria-current={path === url ? "page" : undefined}
        aria-description={
          url === "/library" && savedRes.data
            ? t("saved", { total: savedCount })
            : undefined
        }
        className={subtitle ? "nav-link nav-link-stacked" : "nav-link"}
      >
        <Icon />
        {subtitle ? (
          <span className="nav-label-stack">
            <SmartTruncate text={t(name)} />
            <span className="nav-subtitle">{subtitle}</span>
          </span>
        ) : (
          <SmartTruncate text={t(name)} />
        )}
        {url === "/triage" && unreadLatestCount > 0 && (
          <span
            className="nav-badge"
            aria-label={t("pending", {
              total: unreadLatestCount,
            })}
          >
            {unreadLatestCount > 99 ? "99+" : unreadLatestCount}
          </span>
        )}
        {url === "/library" && savedCount > 0 && (
          <span className="nav-badge" aria-hidden="true">
            {savedCount > 99 ? "99+" : savedCount}
          </span>
        )}
        {url === "/scholars" && missingLinksCount > 0 && (
          <span
            className="nav-badge nav-badge-amber"
            title={t("needsLinks", { total: missingLinksCount })}
            aria-label={t("missingLinks", {
              total: missingLinksCount,
            })}
          >
            {missingLinksCount > 99 ? "99+" : missingLinksCount}
          </span>
        )}
        {url === "/backfill" &&
          backfillLoaded &&
          (pendingBackfillCount > 0 ? (
            <span
              className="nav-badge"
              aria-label={t("needsBackfill", {
                total: pendingBackfillCount,
              })}
            >
              {pendingBackfillCount > 99 ? "99+" : pendingBackfillCount}
            </span>
          ) : backfillTotalAll > 0 ? (
            <span
              className="nav-badge nav-badge-done"
              aria-label={t("backfillDone")}
            >
              {t("cleared")}
            </span>
          ) : null)}
      </Link>
    );
  }

  return (
    <ToolbarSlotContext.Provider value={toolbarSlot}>
      <div className="workspace">
        {overlay && (
          <button
            type="button"
            className="scrim"
            tabIndex={phoneNav ? -1 : undefined}
            aria-label={t("collapse")}
            onClick={dismiss}
          />
        )}
        {sidebar && (
          <aside className="sidebar" style={{ width: left }} aria-label={t("workspace")}>
            <header>
              <OpenFolioBrand markSize={24} />
              <button
                type="button"
                className="icon ml-auto"
                ref={navToggle}
                aria-label={t("collapseNav")}
                onClick={() => toggleNav(false)}
              >
                <PanelLeft />
              </button>
            </header>

            <nav aria-label={t("workspace")} data-nav-hierarchy="v2">
              <div className="nav-section" data-nav-group="daily">
                <span className="nav-section-label">{tFeed("navGroupDaily")}</span>
                <div className="nav-primary">
                  {dailyPages.map(renderNavItem)}
                </div>
              </div>

              <div className="nav-section" data-nav-group="research">
                <span className="nav-section-label">{tFeed("navGroupResearch")}</span>
                <div className="nav-primary">
                  {researchPages.map(renderNavItem)}
                  <Link
                    className="nav-link deadline-link"
                    prefetch={false}
                    onClick={() => {
                      if (screen === "phone") setNav(false);
                    }}
                    aria-current={onDeadlines ? "page" : undefined}
                    href="/venues?tab=deadlines"
                  >
                    <CalendarDays />
                    {t("deadlines")}
                  </Link>
                </div>
              </div>

              <ReadingRail />
              <div className="nav-settings-group">
                <div className="nav-divider" />
                <button
                  type="button"
                  className="nav-group-toggle"
                  aria-expanded={settingsExpanded}
                  onClick={() => setSettingsToggled(!settingsExpanded)}
                >
                  <span>{t("manage")}</span>
                  <ChevronDown
                    className="nav-group-chevron"
                    aria-hidden="true"
                  />
                </button>
                {settingsExpanded && (
                  <div className="nav-settings-items">
                    {settingsPages.map(({ name, path: url, icon: Icon }) => (
                      <Link
                        key={url}
                        href={url}
                        onClick={() => {
                          if (screen === "phone") setNav(false);
                        }}
                        aria-current={
                          path === url && !onProfile && !onDeadlines ? "page" : undefined
                        }
                        className="nav-link nav-link-sub"
                      >
                        <Icon />
                        <SmartTruncate text={t(name)} />
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </nav>

            <UpdateBadge />
            <div className="sidebar-utility-footer">
              <Link
                className="nav-link"
                aria-current={onProfile ? "page" : undefined}
                prefetch={false}
                onClick={() => {
                  if (screen === "phone") setNav(false);
                }}
                href="/settings?tab=profile"
              >
                <NotebookPen aria-hidden="true" />
                <SmartTruncate text={t("profile")} />
              </Link>
              <ThemeSwitcher variant="compact" />
              <LanguageSwitcher />
            </div>
            <Resizer side="left" width={left} setWidth={setLeft} />
          </aside>
        )}

        <main inert={phoneNav}>
          <header className="toolbar">
            {!sidebar && (
              <>
                <button
                  type="button"
                  className="icon"
                  ref={navToggle}
                  aria-label={t("expandNav")}
                  onClick={() => toggleNav(true)}
                >
                  <PanelLeft />
                </button>
                <OpenFolioMark size={22} className="toolbar-brand-mark" />
              </>
            )}
            <h1>
              {path === "/scholars" || path === "/insights"
                ? t("scholars")
                : currentPage && t(currentPage.name)}
            </h1>
            <div ref={setToolbarSlot} className="toolbar-slot" />
            <div className="toolbar-global-actions">
              {!sidebar && <DeskButton />}
              <TasksWatchPopover
                onNavigate={(target) => router.push(target)}
                onAskSteward={(prompt) => {
                  closeScholar();
                  setStewardInitial(prompt);
                  setStewardPrefill({
                    nonce: ++prefillNonceRef.current,
                    prompt,
                  });
                  setAssistantOpen(true);
                }}
                onOpenArtifact={(artifactId) => {
                  closeScholar();
                  setStewardPrefill({
                    nonce: ++prefillNonceRef.current,
                    artifactId,
                  });
                  setAssistantOpen(true);
                }}
              />
              <button
                type="button"
                aria-expanded={assistantOpen}
                aria-label={
                  openWorkGateCount > 0
                    ? t("decisions", { total: openWorkGateCount })
                    : t("assistant")
                }
                onClick={() => {
                  if (!assistantOpen) closeScholar();
                  setAssistantOpen((open) => !open);
                }}
                className={"agent-toggle " + (assistantOpen ? "active" : "")}
              >
                <Sparkles />
                {t("assistant")}
                {openWorkGateCount > 0 && (
                  <span
                    className={workStyles.gateDotBadge}
                    data-toolbar-gate-badge={openWorkGateCount}
                  >
                    {openWorkGateCount}
                  </span>
                )}
              </button>
            </div>
          </header>
          <SyncBanner />
          <MigrationNoticeBanner
            notice={desktopRes.data?.migrationNotice}
            dismissedId={dismissedMigrationId}
            onDismiss={setDismissedMigrationId}
          />
          {children}
        </main>

        {scholarDrawerOpen && (
          <PanelErrorBoundary
            panelId="scholar-drawer"
            panelName={t("scholarDrawer")}
            onClose={closeScholar}
            compact
          >
            <ScholarProfileDrawer />
          </PanelErrorBoundary>
        )}

        {onboardingOpen && (
          <OnboardingModal
            open={onboardingOpen}
            onClose={() => {
              setOnboardingOpen(false);
              setClientPref("onboardingDismissed", true);
            }}
            onCompleted={() => {
              window.dispatchEvent(new Event("folio:sync-completed"));
            }}
          />
        )}

        {updateSheetOpen && <UpdateSheetModal />}

        {assistantOpen && (
          <aside className="inspector" style={{ width: right }}>
            <Resizer side="right" width={right} setWidth={setRight} />
            <PanelErrorBoundary
              panelId="steward"
              panelName={t("assistantPanel")}
              onClose={() => setAssistantOpen(false)}
              compact
            >
              <Steward
                client={steward}
                initial={stewardInitial}
                prefill={stewardPrefill}
                onPrefillConsumed={clearStewardPrefill}
                close={() => setAssistantOpen(false)}
                go={go}
                focusedPaper={focusedPaper}
                onClearFocusedPaper={() => setFocusedPaper(null)}
                dockWidth={right}
              />
            </PanelErrorBoundary>
          </aside>
        )}
      </div>
    </ToolbarSlotContext.Provider>
  );
}

export function Workspace({ children }: { children: ReactNode }) {
  return (
    <Feedback>
      <UpdateProvider>
        <SyncJobProvider>
          <ScholarDrawerProvider>
            <WorkspaceShell>{children}</WorkspaceShell>
          </ScholarDrawerProvider>
        </SyncJobProvider>
      </UpdateProvider>
    </Feedback>
  );
}
