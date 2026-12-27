"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { ToolbarPortal } from "../layout/toolbar-portal";
import { Tracking } from "../tracking";
import { DeadlinesView } from "./deadlines-view";

export type VenuesTab = "deadlines" | "coverage";

export function resolveVenuesTab(raw: string | null): VenuesTab {
  if (raw === "deadlines") return "deadlines";
  return "coverage";
}

export function VenuesView() {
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
          aria-label="会议与期刊视图切换"
          data-venues-view-tabs="true"
        >
          <button
            type="button"
            aria-pressed={activeTab === "deadlines"}
            data-venues-tab="deadlines"
            onClick={() => switchTab("deadlines")}
          >
            截稿与放榜
          </button>
          <button
            type="button"
            aria-pressed={activeTab === "coverage"}
            data-venues-tab="coverage"
            onClick={() => switchTab("coverage")}
          >
            刊会覆盖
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
