import { parentPort, workerData } from "node:worker_threads";
import { normalizePageText } from "./pdf-text.mjs";

await inspect();

async function inspect() {
  // Inspection never renders to a canvas. Avoid enumerating installed fonts
  // when PDF.js finds its optional native canvas dependency on the host.
  process.env.DISABLE_SYSTEM_FONTS_LOAD = "1";
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { getDocument, VerbosityLevel } = pdfjs;
  // Load the handler explicitly so PDF.js finds it in the production bundle.
  await import("pdfjs-dist/legacy/build/pdf.worker.mjs");

  parentPort.postMessage("ready");
  const task = getDocument({
    data: workerData.bytes,
    fontExtraProperties: workerData.mode === "regions",
    stopAtErrors: true,
    verbosity: VerbosityLevel.ERRORS,
    maxImageSize: 16_000_000,
    canvasMaxAreaInBytes: 64_000_000,
  });
  try {
    const document = await task.promise;
    const { numPages: pageCount } = document;
    if (pageCount < 1 || pageCount > 1000) throw new Error("PDF page limit");
    async function pageText(number) {
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();
      let text = "";
      let previous;
      for (const item of items) {
        if (!("str" in item)) continue;
        // PDF.js normally emits columns in reading order, but hasEOL does
        // not distinguish a wrap from a paragraph or a jump to the top of
        // the next column. Preserve those boundaries in the offline index
        // only. The physical quote verifier still sees the original runs.
        if (workerData.mode === "builtin" && item.str.trim() && item.height > 0) {
          if (previous && text.endsWith("\n") && !page.rotate) {
            const height = Math.max(item.height, previous.height);
            const dy = previous.transform[5] - item.transform[5];
            if (dy < -height || dy > 1.9 * height) text += "\n";
          }
          previous = item;
        }
        text += item.str + (item.hasEOL ? "\n" : "");
        if (text.length > 256000) throw new Error("PDF page text limit");
      }
      page.cleanup();
      return text;
    }
    if (workerData.mode === "regions") {
      if (workerData.expectedPages !== undefined && pageCount !== workerData.expectedPages)
        throw new Error("PDF page count changed");
      const { physicalLayout } = await import("./pdf-geometry.mjs");
      parentPort.postMessage(await physicalLayout(document, workerData.page, pdfjs));
    } else if (workerData.mode === "page") {
      if (workerData.expectedPages !== undefined && pageCount !== workerData.expectedPages)
        throw new Error("PDF page count changed");
      parentPort.postMessage(await pageText(workerData.page));
    } else if (workerData.mode === "builtin") {
      // Object order and stream order need not match the PDF page tree.
      const pages = [];
      let bytes = 0;
      for (let page = 1; page <= pageCount; page++) {
        const text = normalizePageText(await pageText(page));
        bytes += Buffer.byteLength(text);
        if (bytes > 25 * 1024 * 1024) throw new Error("PDF text limit");
        pages.push({ page, text });
      }
      parentPort.postMessage(pages);
    } else if (workerData.mode === "count") {
      parentPort.postMessage({ pageCount, firstPageText: "", identifiers: [] });
    } else if (workerData.mode === "validate") {
      for (let number = 1; number <= pageCount; number++) {
        const page = await document.getPage(number);
        await page.getOperatorList();
        page.cleanup();
      }
      parentPort.postMessage({ pageCount, firstPageText: "", identifiers: [] });
    } else {
      const [{ metadata }, firstPage] = await Promise.all([
        document.getMetadata(),
        document.getPage(1),
      ]);
      const { items } = await firstPage.getTextContent();
      const identifiers = ["prism:doi", "pdfx:doi", "dc:identifier"]
        .map((key) => metadata?.get(key))
        .filter((value) => typeof value === "string" && value.length <= 1024);
      // Preserve text runs as well as the flattened heading. A PDF can
      // position each author separately with just a space between columns.
      const textRows = [];
      let row = [];
      let fullText = "";
      for (const item of items.slice(0, 20_000)) {
        if (!("str" in item)) continue;
        const part = item.str.slice(0, 2000);
        fullText += part + (item.hasEOL ? "\n" : "");
        if (fullText.length <= 8192) {
          if (part.trim()) row.push(part.trim());
          if (item.hasEOL) {
            if (row.length > 1) textRows.push(row);
            row = [];
          }
        }
        if (fullText.length >= 100_000) break;
      }
      if (workerData.mode === "source-identity") {
        // Some PDFs emit a footer before the title without an intervening
        // EOL. Only formal source verification restricts the heading to the
        // upper part of a regular upright page. Do not alter upload checks,
        // page text, or byte identity.
        const [, bottom, , top] = firstPage.view;
        const firstPageText = items
          .slice(0, 20_000)
          .filter(
            (item) =>
              firstPage.rotate === 0 &&
              "str" in item &&
              item.transform[5] >= bottom + (top - bottom) * 0.6 &&
              item.transform[5] <= top,
          )
          .map((item) => ("str" in item ? item.str.slice(0, 2000) + (item.hasEOL ? "\n" : "") : ""))
          .join("")
          .slice(0, 100_000);
        // The leading title must be at the top, but a conflicting DOI,
        // rotated preprint stamp or byline can be outside that region.
        let previous;
        const printedPage = items
          .slice(0, 20_000)
          .map((item) => {
            if (!("str" in item)) return "";
            const jump =
              previous &&
              !previous.hasEOL &&
              Math.abs(previous.transform[5] - item.transform[5]) >
                Math.max(previous.height, item.height);
            previous = item;
            return (jump ? "\n" : "") + item.str.slice(0, 2000) + (item.hasEOL ? "\n" : "");
          })
          .join("")
          .slice(0, 100_000);
        parentPort.postMessage({ pageCount, firstPageText, identifiers, printedPage, textRows });
      } else {
        const firstPageText = fullText.slice(0, 100_000);
        parentPort.postMessage({ pageCount, firstPageText, identifiers, textRows });
      }
    }
  } finally {
    await task.destroy();
  }
}
