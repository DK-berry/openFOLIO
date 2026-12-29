import { libraryFetch } from "../../api";
import { isTemporaryExplorationActive } from "../../interests/signal-adapter";
import type {
  RegionKind,
  RegionPage,
  RegionRequest,
  RegionRect,
  ReadingRegion,
} from "@/shared/reader-regions";

export type InspectAction = {
  page: number;
  attachment?: string;
  rect?: RegionRect;
  kind?: RegionKind;
  point?: [number, number];
};
type Local = {
  paperId: string;
  page: number;
  attachment: string;
  rect: RegionRect;
  kind: RegionKind | "selection" | "area" | "module";
  temporarySessionId?: string;
};
export type ReaderActions = {
  inspect: (q: InspectAction) => void;
  selection: (q: InspectAction, text?: string, explore?: boolean) => void;
};
export function exploreRegion(detail: Local, text?: string) {
  return window.dispatchEvent(
    new CustomEvent("folio:explore", {
      detail: { ...detail, text: text?.replace(/-\n(?=[a-z])/g, "").slice(0, 240) },
      cancelable: true,
    }),
  );
}

// Count explicit opens and individual symbol selections separately. Keep
// symbol identity local to the reader, never in the signal or its anchor.
export function countFormulaVisit(seen: Map<string, number>, source: Local, symbol?: number) {
  if (source.kind !== "formula" || source.temporarySessionId || isTemporaryExplorationActive()) return 0;
  const { x, y, width, height } = source.rect;
  const key = JSON.stringify([
    source.paperId, source.attachment, source.page, x, y, width, height, symbol,
  ]);
  const count = Math.min(100, (seen.get(key) ?? 0) + 1);
  seen.set(key, count);
  return count;
}

export function signalRegion(
  source: Local,
  signalKind: "passage_select" | "formula_revisit" | "figure_zoom",
  occurredAt: number,
  revisitCount?: number,
) {
  if (source.temporarySessionId) return;
  const { x, y, width, height } = source.rect;
  const anchorId = [
    source.kind,
    source.page,
    ...[x, y, width, height].map((v) => Math.round(v * 10000)),
  ].join("-");
  window.dispatchEvent(
    new CustomEvent("folio:interest-signal", {
      detail: {
        ...source,
        signalKind,
        occurredAt,
        anchorId,
        revisitCount,
        sourceSurface: "reader",
        view:
          source.kind === "table"
            ? "experiment"
            : source.kind === "figure"
              ? "model"
              : source.kind === "formula"
                ? "formula"
                : undefined,
      },
    }),
  );
}

export function relative(box: RegionRect, r: RegionRect) {
  const left = Math.max(0, (box.x - r.x) / r.width);
  const top = Math.max(0, (box.y - r.y) / r.height);
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.min(1, (box.x + box.width - r.x) / r.width) - left),
    height: Math.max(0, Math.min(1, (box.y + box.height - r.y) / r.height) - top),
  };
}
export function hit(region: ReadingRegion, [x, y]: [number, number]) {
  return [
    region.rect,
    ...region.evidence.filter((e) => region.caption.includes(e.text)).map((e) => e.rect),
  ].some((r) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height);
}

export async function localRegions(q: RegionRequest, signal: AbortSignal) {
  const response = await libraryFetch("/api/reader/regions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
    timeoutMs: 35000,
    body: JSON.stringify(q),
  });
  if (!response.ok) throw Error(String(response.status));
  const result: RegionPage = await response.json();
  if (result.page !== q.page || result.paperId !== q.paperId || result.attachment !== q.attachment)
    throw Error("409");
  return result;
}
export async function checkRegion(q: RegionRequest, signal?: AbortSignal) {
  const response = await libraryFetch("/api/reader/regions?verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
    timeoutMs: 12000,
    body: JSON.stringify(q),
  });
  return response.ok && (await response.json()).verified === true;
}
