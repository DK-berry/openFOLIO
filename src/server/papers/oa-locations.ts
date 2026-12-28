import { isIP } from "node:net";
import { normalizeDoi } from "@/shared/identifiers";
import { extractArxivIdFromUrl } from "@/shared/pdf-access";
import { outboundUrl } from "../outbound";

export const copyVersions = ["publishedVersion", "acceptedVersion", "submittedVersion"] as const;

export function copyVersion(input: unknown) {
  return copyVersions.find(version => version === input);
}

// Candidate aliases can represent the same work, but an HTTP redirect
// from /pdf/id.pdf to /pdf/id still needs to reach that distinct URL.
export function pdfLocationKey(raw: string) {
  const arxiv = extractArxivIdFromUrl(raw);
  return arxiv ? "arxiv:" + arxiv : pdfRequestKey(raw);
}

export function pdfRequestKey(raw: string) {
  const url = URL.parse(raw);
  if (!url) return raw;
  url.hash = "";
  url.searchParams.sort();
  return url.href;
}

// Treat both posted search results and persisted metadata as untrusted. Only
// anonymous repository identifiers are retained, never signed query strings.
export function oaLocations(workDoi: string | null | undefined, primary: string | undefined, entries: unknown) {
  const doi = normalizeDoi(workDoi);
  if (!doi || !Array.isArray(entries)) return [];
  const seen = new Set(primary ? [pdfLocationKey(primary)] : []);
  const locations: { doi: string; url: string; version?: typeof copyVersions[number] }[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || normalizeDoi(entry.doi) !== doi ||
        typeof entry.url !== "string" || entry.url.length > 2048) continue;
    let url: URL;
    try {
      url = outboundUrl(entry.url);
    } catch {
      continue;
    }
    if (url.port || isIP(url.hostname) || url.hostname.startsWith("[") ||
        [...url.searchParams].some(([key, value]) =>
          !/^(id|dn|download|format)$/i.test(key) || !/^[\w.-]{0,128}$/.test(value))) continue;
    url.hash = "";
    const key = pdfLocationKey(url.href);
    if (seen.has(key)) continue;
    seen.add(key);
    const version = copyVersion(entry.version);
    locations.push({ doi, url: url.href, ...(version && { version }) });
    if (locations.length === 2) break;
  }
  return locations;
}
