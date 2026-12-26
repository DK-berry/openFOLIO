import type { ParsedPage } from "./pdf";
import { Worker } from "node:worker_threads";

const concurrency = 2;
let active = 0;
const waiting: Array<() => void> = [];

export class PdfInspectionError extends Error {
  constructor() {
    super("无法读取 PDF 内容，文件可能已损坏、超出解析限制或受密码保护");
  }
}

export async function withPdfBudget<T>(operation: () => Promise<T>) {
  if (active >= concurrency) {
    if (waiting.length >= 6) throw new PdfInspectionError();
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    active++;
  }
  try {
    return await operation();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

type Inspection = {
  pageCount: number;
  firstPageText: string;
  identifiers: string[];
};

function runWorker<T>(
  bytes: Buffer,
  mode: "validate" | "identity" | "builtin" | "page",
  page?: number,
) {
  let cleanup: (() => Promise<void>) | undefined;
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL("./pdf-inspect.mjs", import.meta.url), {
      workerData: { bytes: new Uint8Array(bytes), mode, page },
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    const fail = () => reject(new PdfInspectionError());
    const timer = setTimeout(fail, 20_000);
    worker.once("message", resolve);
    worker.once("error", fail);
    worker.once("exit", fail);
    cleanup = async () => {
      clearTimeout(timer);
      await worker.terminate();
    };
  }).finally(() => cleanup?.());
}

export function inspectPdf(bytes: Buffer, mode: "validate" | "identity") {
  return runWorker<Inspection>(bytes, mode);
}

export function extractBuiltinInWorker(bytes: Buffer) {
  return runWorker<ParsedPage[]>(bytes, "builtin");
}

export function extractPageInWorker(bytes: Buffer, page: number) {
  return runWorker<string>(bytes, "page", page);
}
