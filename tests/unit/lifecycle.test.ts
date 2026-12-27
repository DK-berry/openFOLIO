import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { openRepository } from "@/server/db";
import { createLifecycle, onResume, scheduleDue } from "@/server/lifecycle";

it("shares a single native wake listener across libraries and removes it on last close", () => {
  const before = process.listenerCount("openfolio-resumed");
  const wake = vi.fn();
  const off = Array.from({ length: 20 }, () => onResume(() => wake()));
  expect(process.listenerCount("openfolio-resumed")).toBe(before + 1);
  off.shift()!();
  (process as EventEmitter).emit("openfolio-resumed");
  expect(wake).toHaveBeenCalledTimes(19);
  off.forEach((stop) => stop());
  expect(process.listenerCount("openfolio-resumed")).toBe(before);
});

it("coalesces wake bursts and preserves the next deadline across scheduler restarts", async () => {
  vi.useFakeTimers();
  const repo = openRepository(":memory:", { bare: true });
  const events = process as EventEmitter;
  const work = vi.fn(async () => {});
  let stop = scheduleDue(repo, "social-cache", 60_000, work);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(work).toHaveBeenCalledTimes(1);
    stop();
    stop = scheduleDue(repo, "social-cache", 60_000, work);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(work).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 3_600_000);
    for (let i = 0; i < 100; i++) events.emit("openfolio-resumed");
    await vi.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    events.emit("openfolio-resumed");
    expect(work).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    repo.close();
    vi.useRealTimers();
  }
});

it("releases long timers, wake subscriptions and watchers immediately on library close", () => {
  vi.useFakeTimers();
  const before = process.listenerCount("openfolio-resumed");
  const repo = openRepository(":memory:", { bare: true });
  const closed = vi.fn();
  try {
    scheduleDue(repo, "downloads", 900_000, vi.fn(), { deferFirst: true, onClose: closed });
    expect(process.listenerCount("openfolio-resumed")).toBe(before + 1);
    repo.close();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(process.listenerCount("openfolio-resumed")).toBe(before);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    if (repo.isOpen()) repo.close();
    vi.useRealTimers();
  }
});

it("stops admission once, waits for in-flight work, then checkpoints once", async () => {
  const lifecycle = createLifecycle();
  const work = Promise.withResolvers<void>();
  const order: string[] = [];
  lifecycle.onStop(() => { order.push("stop"); });
  lifecycle.track(work.promise.then(() => { order.push("settled"); }));
  const checkpoint = () => { order.push("checkpoint"); };
  const drain = lifecycle.drain(checkpoint);
  expect(lifecycle.stopping()).toBe(true);
  expect(order).toEqual(["stop"]);
  work.resolve();
  await Promise.all([drain, lifecycle.drain(checkpoint)]);
  expect(order).toEqual(["stop", "settled", "checkpoint"]);
});
