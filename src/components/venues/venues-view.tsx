"use client";
import { StableLabel } from "@/components/ui/timing";

import { useRouter, useSearchParams } from "next/navigation";
import { useT } from "@/i18n/client/use-t";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { Tracking } from "../tracking";
import { DeadlinesView } from "./deadlines-view";

export type VenuesTab = "deadlines" | "coverage";

export function resolveVenuesTab(raw: string | null): VenuesTab {
  if (raw === "deadlines") return "deadlines";
  return "coverage";
}

export function VenuesView() {
  const t = useT("venues");
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeTab = resolveVenuesTab(searchParams.get("tab"));

  function switchTab(next: VenuesTab) {
    if (next === activeTab) return;
    router.replace(
      next === "deadlines" ? "/venues?tab=deadlines" : "/venues?tab=coverage",
      { scroll: false },
    );
  }

  return (
    <>
      <ToolbarPortal>
        <div
          className="tabs"
          role="group"
          aria-label={t("viewSwitchAria")}
          data-venues-view-tabs="true"
        >
          <button
            type="button"
            aria-pressed={activeTab === "deadlines"}
            data-venues-tab="deadlines"
            onClick={() => switchTab("deadlines")}
          >
            <StableLabel>{t("tabDeadlines")}</StableLabel>
          </button>
          <button
            type="button"
            aria-pressed={activeTab === "coverage"}
            data-venues-tab="coverage"
            onClick={() => switchTab("coverage")}
          >
            <StableLabel>{t("tabCoverage")}</StableLabel>
          </button>
        </div>
      </ToolbarPortal>

      {activeTab === "deadlines" ? (
        <DeadlinesView onSwitchToCoverage={() => switchTab("coverage")} />
      ) : (
        <Tracking sources />
      )}
    </>
  );
}
