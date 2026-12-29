import type { ParsedPage } from "./pdf";
import { Worker } from "node:worker_threads";

// Next can load this module in multiple route bundles in the same process.
// Reserve before reading staged files. Unknown lengths reserve the full input limit.
const capacity = 64 * 1024 * 1024;
type Waiter = { bytes: number; grant: () => void };
type Budget = { active: number; bytes: number; queue: Waiter[] };
const shared = globalThis as typeof globalThis & { folioPdfBudget?: Budget };
const budget: Budget = (shared.folioPdfBudget ??= { active: 0, bytes: 0, queue: [] });

function admit() {
  while (budget.active < 2 && budget.queue.length) {
    const next = budget.queue[0];
    if (budget.bytes + next.bytes > capacity) return;
    budget.queue.shift();
    budget.active++;
    budget.bytes += next.bytes;
    next.grant();
  }
}

export class PdfInspectionError extends Error {
  constructor(readonly timeout?: "startup" | "processing" | "capacity") {
    super(timeout === "startup" ? "PDF 解析器启动超时，请稍后重试"
      : timeout === "processing" ? "PDF 内容解析超时，请检查文件后重试"
      : "无法读取 PDF 内容，文件可能已损坏、超出解析限制或受密码保护");
  }
}

export async function withPdfBudget<T>(
  operation: () => Promise<T>,
  { bytes = 50 * 1024 * 1024, signal }: { bytes?: number; signal?: AbortSignal } = {},
) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > capacity || budget.queue.length >= 6)
    throw new PdfInspectionError("capacity");
  await new Promise<void>((resolve, reject) => {
    const waiter = {
      bytes,
      grant() {
        signal?.removeEventListener("abort", cancel);
        resolve();
      },
    };
    function cancel() {
      const index = budget.queue.indexOf(waiter);
      if (index < 0) return;
      budget.queue.splice(index, 1);
      reject(signal!.reason);
      admit();
    }
    signal?.addEventListener("abort", cancel, { once: true });
    budget.queue.push(waiter);
    admit();
  });
  try {
    signal?.throwIfAborted();
    return await operation();
  } finally {
    budget.active--;
    budget.bytes -= bytes;
    admit();
  }
}

type Inspection = {
  pageCount: number;
  firstPageText: string;
  printedPage?: string;
  identifiers: string[];
  textRows?: string[][];
};

function runWorker<T>(
  bytes: Buffer,
  mode: "validate" | "identity" | "source-identity" | "builtin" | "page" | "count" | "regions",
  page?: number,
  expectedPages?: number,
  signal?: AbortSignal,
) {
  let cleanup: (() => Promise<void>) | undefined;
  return new Promise<T>((resolve, reject) => {
    // The caller hashes and parses the same input after validation. Only
    // transfer a private, exact-size allocation, never a Buffer pool slab.
    const owned = new Uint8Array(bytes);
    const worker = new Worker(new URL("./pdf-inspect.mjs", import.meta.url), {
      workerData: { bytes: owned, mode, page, expectedPages },
      transferList: [owned.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    const fail = () => reject(new PdfInspectionError());
    // 'online' precedes the PDF.js imports. Give cold module loading its own
    // bound without extending the time allowed to process untrusted bytes.
    let timer = setTimeout(() => reject(new PdfInspectionError("startup")), 45_000);
    const cancel = () => reject(signal?.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    function ready(message: unknown) {
      if (message !== "ready") return fail();
      clearTimeout(timer);
      timer = setTimeout(() => reject(new PdfInspectionError("processing")), 20_000);
      worker.once("message", resolve);
    }
    worker.once("message", ready);
    worker.once("error", fail);
    worker.once("exit", fail);
    cleanup = async () => {
      signal?.removeEventListener("abort", cancel);
      worker.off("message", ready);
      clearTimeout(timer);
      await worker.terminate();
    };
  }).finally(() => cleanup?.());
}

export function regionLayoutInWorker(bytes: Buffer, page: number, expectedPages?: number, signal?: AbortSignal) {
  return runWorker<import("../reader-regions/layout").PhysicalLayout>(bytes, "regions", page, expectedPages, signal);
}

export function inspectPdf(bytes: Buffer, mode: "validate" | "identity" | "source-identity" | "count") {
  return runWorker<Inspection>(bytes, mode);
}

export function extractBuiltinInWorker(bytes: Buffer) {
  return runWorker<ParsedPage[]>(bytes, "builtin");
}

export function extractPageInWorker(bytes: Buffer, page: number, expectedPages?: number) {
  return runWorker<string>(bytes, "page", page, expectedPages);
}
