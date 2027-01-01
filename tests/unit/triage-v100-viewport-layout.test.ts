import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COMPACT_TOOLBAR_MAIN_WIDTH,
  shouldCollapseToolbarTopSlot,
} from "@/components/triage/inbox";

const ROOT = resolve(__dirname, "../..");

describe("P1-6 triage multi-viewport toolbar and anti-clipping card layout", () => {
  it("keeps interest controls inline on wide desktops and collapses them into filter popover at 1140x780 and 820x580", () => {
    expect(COMPACT_TOOLBAR_MAIN_WIDTH).toBe(1060);
    // 1440x900 (main=1220), 1420x780 (main=1200), 1360x860 (main=1140)
    expect(shouldCollapseToolbarTopSlot(1220)).toBe(false);
    expect(shouldCollapseToolbarTopSlot(1200)).toBe(false);
    expect(shouldCollapseToolbarTopSlot(1140)).toBe(false);
    // 1140x780 (main=920), 1420x780 with docked assistant (main=820/750), 820x580 (main=624), 375x750
    expect(shouldCollapseToolbarTopSlot(920)).toBe(true);
    expect(shouldCollapseToolbarTopSlot(820)).toBe(true);
    expect(shouldCollapseToolbarTopSlot(750)).toBe(true);
    expect(shouldCollapseToolbarTopSlot(624)).toBe(true);
    expect(shouldCollapseToolbarTopSlot(375)).toBe(true);
    // Non-measured initial 0 width never falsely collapses
    expect(shouldCollapseToolbarTopSlot(0)).toBe(false);
  });

  it("wires compact toolbar popover without keyboard shortcut hints or duplicate topSlot nodes", () => {
    const inboxTsx = readFileSync(
      resolve(ROOT, "src/components/triage/inbox.tsx"),
      "utf8",
    );
    expect(inboxTsx).toContain('data-compact-interest-controls="true"');
    expect(inboxTsx).toContain("t(\"interestSectionTitle\")");
    expect(inboxTsx).not.toContain("<kbd");

    const inboxCss = readFileSync(
      resolve(ROOT, "src/components/triage/inbox.module.css"),
      "utf8",
    );
    expect(inboxCss).toContain("@container (min-width: 761px) and (max-width: 1060px)");
    expect(inboxCss).toContain("@container (min-width: 560px) and (max-width: 760px)");
    expect(inboxCss).toContain(".popoverTopSlot");
    expect(inboxCss).toContain("@media (max-height: 640px)");
  });

  it("clamps collapsed abstract container dynamically with fade mask at 580px viewport height", () => {
    const swipeCss = readFileSync(
      resolve(ROOT, "src/components/triage/swipe-feed.module.css"),
      "utf8",
    );
    expect(swipeCss).toContain("@media (max-height: 640px)");
    expect(swipeCss).toContain('button[aria-expanded="false"]');
    expect(swipeCss).toContain("clamp(46px, calc(100dvh - 510px), 78px)");
    expect(swipeCss).not.toContain("<kbd");
  });

  it("wires triage view mode and onboarding dismissal through cross-port client-prefs without raw localStorage", () => {
    const inboxTsx = readFileSync(
      resolve(ROOT, "src/components/triage/inbox.tsx"),
      "utf8",
    );
    expect(inboxTsx).toContain('@/lib/client-prefs');
    expect(inboxTsx).toContain('useClientPref(\n    "triageViewMode"');
    expect(inboxTsx).toContain('getClientPref("onboardingDismissed", false)');
    expect(inboxTsx).not.toContain("localStorage");

    const workspaceTsx = readFileSync(
      resolve(ROOT, "src/components/layout/workspace.tsx"),
      "utf8",
    );
    expect(workspaceTsx).toContain('setClientPref("onboardingDismissed", true)');
    expect(workspaceTsx).not.toContain("localStorage");
  });
});
