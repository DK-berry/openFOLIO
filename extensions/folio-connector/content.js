/* global document, location */
(() => {
  const pageUrl = new URL(location.href);
  const meta = (...names) => {
    for (const name of names) {
      const value = document
        .querySelector(`meta[name="${name}" i], meta[property="${name}" i]`)
        ?.content?.trim();
      if (value) return value;
    }
    return "";
  };
  const webUrl = (value) => {
    if (!value) return "";
    try {
      const url = new URL(value, document.baseURI);
      return ["https:", "http:"].includes(url.protocol) &&
        !url.username &&
        !url.password
        ? url.href
        : "";
    } catch {
      return "";
    }
  };

  const host = pageUrl.hostname;
  const path = pageUrl.pathname;
  const directPdf =
    /\.pdf$/i.test(path) ||
    document.contentType === "application/pdf" ||
    (/^(?:arxiv\.org|openreview\.net)$/.test(host) &&
      /^\/pdf(?:\/|$)/.test(path)) ||
    (/(?:^|\.)sciencedirect\.com$/.test(host) && /\/pdfft\/?$/.test(path));
  const doi =
    meta("citation_doi", "prism.doi", "dc.identifier.doi") ||
    (meta("dc.identifier").match(
      /(?:doi:\s*|doi\.org\/)?(10\.\d{4,9}\/\S+)/i,
    )?.[1] ??
      "") ||
    (path.match(/\/(10\.\d{4,9}\/[^/]+(?:\/[^/]+)*)$/i)?.[1] ?? "");
  const pdfUrls = new Set();
  function add(value) {
    const url = webUrl(value);
    if (url) pdfUrls.add(url);
  }
  if (directPdf) add(pageUrl.href);
  for (const embed of document.querySelectorAll("embed[src], iframe[src]")) {
    if (
      embed.type === "application/pdf" ||
      /(?:\.pdf(?:$|[?#])|\/pdfft(?:$|[?#])|pdf\.sciencedirectassets\.com\/)/i.test(
        embed.src,
      )
    )
      add(embed.src);
  }
  const pdfLinks = Array.from(document.querySelectorAll("a[href]")).filter(
    (link) => {
      const label = [
        link.textContent,
        link.getAttribute("aria-label"),
        link.title,
      ]
        .join(" ")
        .trim();
      if (
        /\b(?:supplementary|supplemental|supporting information|appendix)\b/i.test(
          label,
        )
      )
        return false;
      return (
        link.type === "application/pdf" ||
        /\bpdf\b/i.test(label) ||
        /(?:\/pdfft(?:$|[?#])|pdf\.sciencedirectassets\.com\/)/i.test(link.href)
      );
    },
  );
  const linkUrls = pdfLinks.map((link) => webUrl(link.href)).filter(Boolean);
  for (const url of linkUrls.filter(
    (url) => new URL(url).origin === pageUrl.origin,
  ))
    add(url);
  for (const url of linkUrls) add(url);

  const article = path.match(
    /^(.*?)\/science\/article\/(?:abs\/)?pii\/(S[0-9A-Z]+)(?:\/|$)/i,
  );
  const pii = article?.[2] ?? meta("citation_pii").match(/^S[0-9A-Z]+$/i)?.[0];
  if (pii) {
    const base =
      pageUrl.origin + (article?.[1] ?? "") + "/science/article/pii/" + pii;
    add(base + "/pdfft?isDTMRedir=true&download=true");
    add(base + "/pdf");
  }
  add(meta("citation_pdf_url", "eprints.document_url"));
  add(
    document.querySelector('link[rel="alternate"][type="application/pdf"]')
      ?.href,
  );
  if (host === "arxiv.org" && path.startsWith("/abs/")) {
    add(new URL(path.replace(/^\/abs\//, "/pdf/"), pageUrl).href);
  }
  if (
    host === "openreview.net" &&
    path === "/forum" &&
    pageUrl.searchParams.has("id")
  ) {
    add(new URL("/pdf" + pageUrl.search, pageUrl).href);
  }

  const publisher =
    /(?:^|\.)(?:sciencedirect\.com|springer\.com|acm\.org|ieee\.org|wiley\.com|nature\.com|arxiv\.org|openreview\.net|aclanthology\.org|proceedings\.mlr\.press)$/.test(
      host,
    );
  const citationTitle = meta("citation_title", "dc.title");
  const articlePath =
    /^\/(?:science\/article\/|article\/|articles\/|chapter\/|doi\/|document\/\d+|abs\/|forum$|v\d+\/[^/]+\.html$|\d{4}\.[\w-]+\.[\w.-]+\/?$)/i.test(
      path,
    );
  const title =
    citationTitle ||
    meta("og:title") ||
    document.querySelector("h1")?.textContent?.trim() ||
    document.title;
  return {
    title,
    doi,
    pdfUrl: [...pdfUrls][0] ?? "",
    pdfUrls: [...pdfUrls],
    pageUrl: pageUrl.href,
    recognized: Boolean(
      doi || pdfUrls.size || (publisher && (citationTitle || articlePath)),
    ),
  };
})();
