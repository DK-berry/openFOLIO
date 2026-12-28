import { parentPort, workerData } from "node:worker_threads";
import { extractPagesBuiltin } from "./pdf-text.mjs";

if (workerData.mode === "builtin") {
  parentPort.postMessage("ready");
  parentPort.postMessage(extractPagesBuiltin(Buffer.from(workerData.bytes.buffer)));
} else {
  await inspect();
}

async function inspect() {
  // Inspection never renders to a canvas. Avoid enumerating installed fonts
  // when PDF.js finds its optional native canvas dependency on the host.
  process.env.DISABLE_SYSTEM_FONTS_LOAD = "1";
  const { getDocument, VerbosityLevel } =
    await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Load the handler explicitly so PDF.js finds it in the production bundle.
  await import("pdfjs-dist/legacy/build/pdf.worker.mjs");

  parentPort.postMessage("ready");
  const task = getDocument({
    data: workerData.bytes,
    stopAtErrors: true,
    verbosity: VerbosityLevel.ERRORS,
    maxImageSize: 16_000_000,
    canvasMaxAreaInBytes: 64_000_000,
  });
  try {
    const document = await task.promise;
    const { numPages: pageCount } = document;
    if (pageCount < 1 || pageCount > 1000) throw new Error("PDF page limit");
    if (workerData.mode === "page") {
      const page = await document.getPage(workerData.page);
      const { items } = await page.getTextContent();
      let text = "";
      for (const item of items) {
        if (!("str" in item)) continue;
        text += item.str + (item.hasEOL ? "\n" : "");
        if (text.length > 256000) throw new Error("PDF page text limit");
      }
      parentPort.postMessage(text);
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
      // Preserve text runs as well as the flattened heading. A PDF can
      // position each author separately with just a space between columns.
      const textRows = [];
      let row = [];
      let text = "";
      for (const item of items.slice(0, 20_000)) {
        if (!("str" in item)) continue;
        const part = item.str.slice(0, 2000);
        text += part + (item.hasEOL ? "\n" : "");
        if (text.length <= 8192) {
          if (part.trim()) row.push(part.trim());
          if (item.hasEOL) {
            if (row.length > 1) textRows.push(row);
            row = [];
          }
        }
        if (text.length >= 100_000) break;
      }
      const firstPageText = text.slice(0, 100_000);
      const identifiers = ["prism:doi", "pdfx:doi", "dc:identifier"]
        .map((key) => metadata?.get(key))
        .filter((value) => typeof value === "string" && value.length <= 1024);
      parentPort.postMessage({ pageCount, firstPageText, identifiers, textRows });
    }
  } finally {
    await task.destroy();
  }
}
