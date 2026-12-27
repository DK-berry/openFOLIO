import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { extractPageInWorker, inspectPdf, PdfInspectionError, withPdfBudget } from "@/server/pipeline/pdf-worker";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const workers = vi.hoisted(() => ({ current: null as (EventEmitter & { terminate: () => Promise<number> }) | null }));
vi.mock("node:worker_threads", () => ({
  Worker: class extends EventEmitter {
    constructor(_url: URL, options: { workerData: { bytes: Uint8Array }; transferList: ArrayBuffer[] }) {
      super();
      const received = structuredClone(options.workerData, { transfer: options.transferList });
      expect(options.workerData.bytes.byteLength).toBe(0);
      expect(received.bytes.buffer.byteLength).toBe(received.bytes.byteLength);
      workers.current = this;
    }
    terminate = vi.fn(async () => 0);
  },
}));

const pdf = buildFixturePdf(["A synthetic paper for desktop regression testing. ".repeat(20)]);

it("transfers an exact-sized private buffer without detaching the caller or its neighbours", async () => {
  const slab = Buffer.alloc(pdf.length + 128, 0x7f);
  pdf.copy(slab, 64);
  const view = slab.subarray(64, 64 + pdf.length);
  const result = inspectPdf(view, "validate");
  workers.current!.emit("message", "ready");
  workers.current!.emit("message", { pageCount: 1 });
  await expect(result).resolves.toMatchObject({ pageCount: 1 });
  expect(view.equals(pdf)).toBe(true);
  expect([slab[0], slab.at(-1)]).toEqual([127, 127]);
});

it("bounds concurrent bytes, cancels a queued reservation and wakes the next fitting job", async () => {
  const large = { bytes: 48 * 1024 * 1024 };
  const held = Promise.withResolvers<void>();
  const first = withPdfBudget(() => held.promise, large);
  const abort = new AbortController();
  const called = vi.fn(async () => 1);
  const queued = withPdfBudget(called, { ...large, signal: abort.signal });
  const small = withPdfBudget(async () => 2, { bytes: 1024 });
  try {
    abort.abort();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(called).not.toHaveBeenCalled();
    await expect(small).resolves.toBe(2);
  } finally {
    held.resolve();
    await first;
  }
  await expect(withPdfBudget(called, { bytes: Infinity })).rejects.toBeInstanceOf(PdfInspectionError);
  await expect(withPdfBudget(called, large)).resolves.toBe(1);
});
afterEach(() => {
  vi.useRealTimers();
  workers.current = null;
});

it("allows a cold PDF.js load without spending the document validation budget", async () => {
  vi.useFakeTimers();
  const result = inspectPdf(pdf, "validate");
  const worker = workers.current!;
  vi.advanceTimersByTime(21_000);
  worker.emit("message", "ready");
  vi.advanceTimersByTime(19_999);
  worker.emit("message", { pageCount: 1, firstPageText: "", identifiers: [] });
  await expect(result).resolves.toMatchObject({ pageCount: 1 });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("terminates a stalled startup and never treats a late ready message as a result", async () => {
  vi.useFakeTimers();
  const result = inspectPdf(pdf, "validate");
  const worker = workers.current!;
  vi.advanceTimersByTime(45_000);
  await expect(result).rejects.toMatchObject({ message: expect.stringContaining("启动超时") });
  worker.emit("message", "ready");
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("still stops document processing after 20 seconds and accepts any text as a page result", async () => {
  vi.useFakeTimers();
  const result = extractPageInWorker(pdf, 1);
  const worker = workers.current!;
  worker.emit("message", "ready");
  vi.advanceTimersByTime(20_000);
  await expect(result).rejects.toBeInstanceOf(PdfInspectionError);
  expect(worker.terminate).toHaveBeenCalledOnce();

  const next = extractPageInWorker(pdf, 1);
  workers.current!.emit("message", "ready");
  workers.current!.emit("message", "ready");
  await expect(next).resolves.toBe("ready");
  expect(vi.getTimerCount()).toBe(0);
});
