import { z } from "zod";
import { elsevierDoi } from "@/shared/elsevier-doi";

export const scienceDirectOrigin = "https://www.sciencedirect.com";
const piiPattern = /^(?:S\d{15}|B\d{18})[\dX]$/i;

function piiFromUrl(value?: string | null) {
  const url = URL.parse(value ?? "");
  if (!url || url.username || url.password) return undefined;
  const match =
    url.origin === scienceDirectOrigin
      ? /^\/science\/article\/(?:abs\/)?pii\/([^/]+)(?:\/pdf(?:ft)?)?\/?$/i.exec(
          url.pathname,
        )
      : url.origin === "https://api.elsevier.com"
        ? /^\/content\/article\/pii[/:]([^/]+)\/?$/i.exec(url.pathname)
        : url.origin === "https://linkinghub.elsevier.com"
          ? /^\/retrieve\/pii\/([^/]+)\/?$/i.exec(url.pathname)
          : undefined;
  return match?.[1] && piiPattern.test(match[1])
    ? match[1].toUpperCase()
    : undefined;
}

const crossrefWork = z.object({
  message: z.object({
    DOI: z.string(),
    URL: z.string().optional(),
    resource: z
      .object({ primary: z.object({ URL: z.string() }).optional() })
      .optional(),
    "alternative-id": z.array(z.string()).optional(),
    link: z.array(z.object({ URL: z.string() })).optional(),
  }),
});

export async function resolveElsevierPdf(
  doi: string,
  externalUrl: string | null,
  fetcher: typeof fetch,
) {
  const pdfUrl = (pii: string) =>
    `${scienceDirectOrigin}/science/article/pii/${pii}/pdfft`;
  const storedPii = piiFromUrl(externalUrl);
  if (storedPii) return { metadata: "stored", url: pdfUrl(storedPii) } as const;
  const endpoint = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  try {
    const response = await fetcher(endpoint, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Folio/1.0",
      },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return { metadata: "unavailable", status: response.status } as const;
    }
    const parsed = crossrefWork.safeParse(await response.json());
    if (!parsed.success)
      return { metadata: "missing_pii", status: response.status } as const;
    const work = parsed.data.message;
    if (elsevierDoi(work.DOI) !== doi)
      return { metadata: "doi_mismatch", status: response.status } as const;
    const ids = new Set([
      ...(work["alternative-id"] ?? [])
        .filter((id) => piiPattern.test(id))
        .map((id) => id.toUpperCase()),
      ...[
        work.URL,
        work.resource?.primary?.URL,
        ...(work.link ?? []).map((link) => link.URL),
      ]
        .map(piiFromUrl)
        .filter(Boolean),
    ]);
    const [pii] = ids;
    if (ids.size !== 1 || !pii)
      return { metadata: "missing_pii", status: response.status } as const;
    return {
      metadata: "crossref",
      status: response.status,
      url: pdfUrl(pii),
    } as const;
  } catch {
    return { metadata: "unavailable" } as const;
  }
}
