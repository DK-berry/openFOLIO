import type { Repository } from "../db";
import type { NormalizedPaperCandidate } from "./types";
import type { ConnectorType, RadarItem } from "@/shared/domain";
import type { HarvestedScholar } from "@/shared/v4";
import type { SourceConnector } from "./types";
import { openAlexConnector } from "./openalex";
import { openReviewConnector } from "./openreview";
import { arxivConnector } from "./arxiv";
import { hfPapersConnector } from "./hf-papers";
import { dblpConnector } from "./dblp";
import { customUrlConnector } from "./custom-url";

export const CONNECTOR_TYPES: readonly ConnectorType[] = [
  "openalex",
  "dblp",
  "openreview",
  "arxiv",
  "hf_papers",
  "custom_url",
];

const registry: Record<ConnectorType, SourceConnector> = {
  openalex: openAlexConnector,
  dblp: dblpConnector,
  openreview: openReviewConnector,
  arxiv: arxivConnector,
  hf_papers: hfPapersConnector,
  custom_url: customUrlConnector,
};

/** Return the singleton connector implementing the requested source type. */
export function getConnector(type: ConnectorType): SourceConnector {
  if (!Object.prototype.hasOwnProperty.call(registry, type)) {
    throw new Error(`未知连接器类型：${String(type)}`);
  }
  return registry[type];
}

/** Deterministic list of all supported connector types. */
export function listConnectorTypes(): ConnectorType[] {
  return [...CONNECTOR_TYPES];
}

export type ScholarWork = NormalizedPaperCandidate & { scholarIds: string[] };
export type RadarHooks = {
  fetchFollowedScholarWorks?: (
    repo: Repository,
    window: { since: string; until: string },
    signal: AbortSignal,
  ) => Promise<ScholarWork[]>;
  upsertScholarEvidence?: (
    tx: Parameters<Parameters<Repository["db"]["transaction"]>[0]>[0],
    works: ScholarWork[],
  ) => void;
  onPaperSavedHarvestAuthors?: (
    repo: Repository,
    radarItem: RadarItem,
  ) => Promise<{ addedScholars: HarvestedScholar[] }>;
};
const runtime = globalThis as typeof globalThis & {
  folioRadarHooks?: RadarHooks;
};
export function registerRadarHooks(hooks: RadarHooks) {
  runtime.folioRadarHooks = { ...runtime.folioRadarHooks, ...hooks };
}
export function radarHooks(): RadarHooks {
  return runtime.folioRadarHooks ?? {};
}
