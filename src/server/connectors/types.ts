import { evidenceList } from "@/shared/publication-status";
import { z } from "zod";
import {
  authorProfile,
  count,
  date,
  httpUrl,
  label,
  radarItem,
  year,
  type ConnectorType,
} from "@/shared/domain";

export const normalizedPaperCandidate = radarItem
  .pick({ uniqueKey: true, title: true, authors: true, externalUrl: true })
  .extend({
    externalUrl: httpUrl,
    abstract: z.string().optional(),
    publishedAt: z.union([date, z.string().regex(/^\d{4}$/)]).optional(),
    year: year.optional(),
    venueAbbr: label.optional(),
    venueFullName: label.nullable().optional(),
    venueTier: label.nullable().optional(),
    venueSourceId: label.optional(),
    authorProfiles: z.array(authorProfile).optional(),
    doi: label.optional(),
    arxivId: label.optional(),
    oaPdfUrl: httpUrl.optional(),
    citationCount: count.optional(),
    rawSource: label,
    evidence: evidenceList.optional(),
  });
export const connectorValidation = z.strictObject({
  ok: z.boolean(),
  message: z.string(),
  sampleCount: count.optional(),
});
export const fetchInput = z.strictObject({
  config: z.record(z.string(), z.unknown()),
  year: year.optional(),
  since: date.optional(),
  limit: z.int().positive().optional(),
});
export type NormalizedPaperCandidate = z.infer<typeof normalizedPaperCandidate>;
export type CandidatePaper = NormalizedPaperCandidate;
export type ConnectorValidation = z.infer<typeof connectorValidation>;
export type FetchInput = z.infer<typeof fetchInput> & { signal?: AbortSignal };

export interface SourceConnector {
  readonly type: ConnectorType;
  validate(config: Record<string, unknown>): Promise<ConnectorValidation>;
  fetchCandidates(input: FetchInput): Promise<NormalizedPaperCandidate[]>;
}

// Bound legacy connectors and custom providers even if they ignore AbortSignal.
export async function abortable<T>(
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([run(), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
