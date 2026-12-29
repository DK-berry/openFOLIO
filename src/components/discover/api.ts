import { z } from "zod";
import { libraryFetch } from "../api";
import { box, type DiscoverHit, type DiscoverSource } from "@/shared/discover";
import { pageText } from "@/shared/reader-source";
import { readPageText } from "../reader/pdf-content";

export async function lookup<T>(data: unknown, signal: AbortSignal, sessionId?: string): Promise<T> {
  const res = await libraryFetch("/api/reader/discover", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(sessionId && { "X-Folio-Temporary-Session": sessionId }),
    },
    cache: "no-store",
    signal,
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export function location(hit: DiscoverHit): DiscoverSource {
  const { paperId, attachment, page, clipId, rect, kind, excerpt, quote } = hit;
  return {
    paperId,
    attachment,
    page,
    clipId,
    rect,
    kind: kind === "abstract" ? "text" : kind,
    text: quote || excerpt,
    caption: excerpt,
  };
}

export function check(source: DiscoverSource, signal: AbortSignal) {
  return lookup<{ digest: string; pages: number; title: string }>(
    { action: "check", source },
    signal,
    source.temporarySessionId,
  );
}

const regions = z.object({
  paperId: z.string(),
  page: z.number(),
  attachment: z.string(),
  regions: z.array(
    z.object({
      kind: z.enum(["figure", "formula", "table"]),
      text: z.string(),
      caption: z.string(),
      rect: box,
    }),
  ),
});

// Only a spatial overlap or a unique, substantial substring may select a
// region. In particular, never take the first figure on a multi-figure page.
export async function regionFor(source: DiscoverSource, signal: AbortSignal) {
  const { paperId, page, attachment, rect, kind } = source;
  if (!page || !attachment || kind === "text" || kind === "selection") return;
  const target = kind === "figure" || kind === "formula" || kind === "table" ? kind : undefined;
  const response = await libraryFetch("/api/reader/regions", {
    method: "POST",
    body: JSON.stringify({ paperId, page, attachment, rect, kind: target }),
    headers: {
      "Content-Type": "application/json",
      ...(source.temporarySessionId && { "X-Folio-Temporary-Session": source.temporarySessionId }),
    },
    signal,
    timeoutMs: 5000,
  }).catch(() => null);
  if (!response?.ok) return;
  const parsed = regions.safeParse(await response.json().catch(() => null));
  if (
    !parsed.success ||
    parsed.data.attachment !== attachment ||
    parsed.data.paperId !== paperId ||
    parsed.data.page !== page
  )
    return;
  const quote = pageText(source.text ?? "").trim();
  const candidates = parsed.data.regions.filter((item) => {
    if (target && target !== item.kind) return false;
    if (!rect)
      return [item.caption, item.text].some((value) => {
        const line = pageText(value).trim();
        return Math.min(line.length, quote.length) >= 18 && (quote.includes(line) || line.includes(quote));
      });
    const r = item.rect;
    const width = Math.min(rect.x + rect.width, r.x + r.width) - Math.max(rect.x, r.x);
    const height = Math.min(rect.y + rect.height, r.y + r.height) - Math.max(rect.y, r.y);
    return width > 0 && height > 0 && width * height >= rect.width * rect.height * 0.55;
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

async function selectedText(source: DiscoverSource, signal: AbortSignal) {
  const { rect, page, paperId } = source;
  if (!rect || !page) return "";
  const { digest } = await check(source, signal);
  const { loadPdfJs } = await import("../reader/pdf-viewer");
  const pdf = await loadPdfJs();
  signal.throwIfAborted();
  const job = pdf.getDocument({
    url: "/api/papers/" + encodeURIComponent(paperId) + "/pdf?v=" + digest,
    httpHeaders: { "X-Library-Session": document.documentElement.dataset.librarySession! },
    disableAutoFetch: true,
    disableStream: true,
    verbosity: pdf.VerbosityLevel.ERRORS,
  });
  const stop = () => {
    void job.destroy().catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const doc = await job.promise;
    const layer = await readPageText(await doc.getPage(page));
    const { viewport } = layer;
    const inside = layer.runs.filter(({ item }) => {
      const [a, b, , , x, y] = item.transform;
      const length = Math.hypot(a, b) || 1;
      const [left, top] = viewport.convertToViewportPoint(
        x + (a * item.width - b * item.height) / (2 * length),
        y + (b * item.width + a * item.height) / (2 * length),
      );
      return (
        left >= rect.x * viewport.width &&
        left <= (rect.x + rect.width) * viewport.width &&
        top >= rect.y * viewport.height &&
        top <= (rect.y + rect.height) * viewport.height
      );
    });
    // PDF.js splits fonts and superscripts into runs, sometimes mid-word.
    // Retain the layer's spacing without including text outside the box.
    let last = -1;
    let text = "";
    for (const { offset, item } of inside) {
      if (last >= 0 && offset > last) text += " ";
      text += item.str;
      last = offset + item.str.length;
      if (text.length >= 1000) break;
    }
    return pageText(text).trim().slice(0, 1000);
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

export async function prepare(input: DiscoverSource, signal: AbortSignal) {
  let source = input;
  if (input.clipId && !input.attachment) {
    const anchor = await lookup<DiscoverSource>(
      { action: "clip", paperId: input.paperId, clipId: input.clipId },
      signal,
      input.temporarySessionId,
    ).catch(() => undefined);
    if (anchor) source = { ...source, ...anchor, kind: input.kind };
  }
  if (!source.rect || source.text?.trim() || source.caption?.trim()) return source;
  const nearby = await regionFor(source, signal);
  const text = await selectedText(source, signal);
  return { ...source, text: text || nearby?.text.slice(0, 1000), caption: nearby?.caption.slice(0, 512) };
}
