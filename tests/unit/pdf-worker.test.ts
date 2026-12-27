import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { extractPageInWorker, inspectPdf, PdfInspectionError } from "@/server/pipeline/pdf-worker";
import { buildFixturePdf } from "../fixtures/reader-pdf";

const workers = vi.hoisted(() => ({ current: null as (EventEmitter & { terminate: () => Promise<number> }) | null }));
vi.mock("node:worker_threads", () => ({
  Worker: class extends EventEmitter {
    constructor() {
      super();
      workers.current = this;
    }
    terminate = vi.fn(async () => 0);
  },
}));

const pdf = buildFixturePdf(["A synthetic paper for desktop regression testing. ".repeat(20)]);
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
