import type { Repository } from "./db";
import { recordDiagnostic } from "./diagnostics";

export function createLifecycle() {
  const stops = new Set<() => void>();
  const libraries = new WeakMap<object, Set<() => void>>();
  const running = new Set<Promise<unknown>>();
  let closing = false;
  let drained: Promise<void> | undefined;
  return {
    stopping: () => closing,
    onStop(stop: () => void, client?: object) {
      if (closing) {
        stop();
        return () => {};
      }
      stops.add(stop);
      if (client) {
        const local = libraries.get(client) ?? new Set<() => void>();
        local.add(stop);
        libraries.set(client, local);
      }
      return () => {
        stops.delete(stop);
        if (client) libraries.get(client)?.delete(stop);
      };
    },
    closeLibrary(client: object) {
      const local = libraries.get(client);
      if (!local) return;
      libraries.delete(client);
      for (const stop of local) {
        if (!stops.delete(stop)) continue;
        try { stop(); } catch { recordDiagnostic("background-failure", 0); }
      }
    },
    track<T>(work: Promise<T>) {
      running.add(work);
      const done = () => running.delete(work);
      void work.then(done, done);
      return work;
    },
    drain(checkpoint: () => void) {
      return drained ??= (async () => {
        closing = true;
        const start = performance.now();
        for (const stop of stops) {
          try { stop(); } catch { recordDiagnostic("background-failure", 0); }
        }
        stops.clear();
        // A finishing request may enqueue follow-up work while we wait.
        while (running.size) await Promise.allSettled([...running]);
        checkpoint();
        recordDiagnostic("drain-complete", performance.now() - start);
      })();
    },
  };
}

// Instrumentation, route handlers and the CJS desktop bootstrap share one
// lifecycle even when Next emits separate copies of this module.
const runtime = globalThis as typeof globalThis & {
  folioRepository?: Repository;
  folioLifecycle?: ReturnType<typeof createLifecycle>;
  openfolioDrain?: (requests: Promise<void>) => Promise<void>;
  folioResume?: Set<() => void>;
  folioDispatch?: () => void;
};
const lifecycle = runtime.folioLifecycle ??= createLifecycle();
export const { track, onStop, stopping, closeLibrary } = lifecycle;

// Many short-lived libraries can coexist during import. Share one process
// listener and let each owner remove only its own callback on close.
const wakes = runtime.folioResume ??= new Set<() => void>();
const dispatch = runtime.folioDispatch ??= () => {
  for (const callback of [...wakes]) {
    try { callback(); } catch { recordDiagnostic("background-failure", 0); }
  }
};
export function onResume(wake: () => void) {
  if (wakes.size === 0) process.on("openfolio-resumed", dispatch);
  wakes.add(wake);
  return () => {
    wakes.delete(wake);
    if (wakes.size === 0) process.off("openfolio-resumed", dispatch);
  };
}
runtime.openfolioDrain ??= (requests) => {
  track(requests);
  return lifecycle.drain(() => {
    const repo = runtime.folioRepository;
    if (repo?.isOpen()) repo.client.pragma("wal_checkpoint(PASSIVE)");
  });
};

type Clock = "social-cache" | "backup" | "downloads";

// Wall time survives suspend and restart. Claims are conditional writes so
// two simultaneous wakes, even from separate connections, perform one pass.
export function scheduleDue(
  repo: Repository,
  name: Clock,
  interval: number,
  work: () => void | Promise<unknown>,
  options: { deferFirst?: boolean; onClose?: () => void } = {},
) {
  if (stopping() || !repo.isOpen()) return () => {};
  const next = repo.client.prepare("SELECT due_at FROM platform_due WHERE name=?").pluck();
  const claim = repo.client.prepare(`INSERT INTO platform_due(name,due_at) VALUES (?,?)
    ON CONFLICT(name) DO UPDATE SET due_at=excluded.due_at
    WHERE platform_due.due_at<=? OR platform_due.due_at>excluded.due_at`);
  let timer: NodeJS.Timeout | undefined;
  let busy = false, closed = false;
  const unregister = onStop(close, repo.client);
  const unsubscribe = onResume(tick);
  function close() {
    stop();
    options.onClose?.();
  }
  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    unsubscribe();
    unregister();
  }
  function arm(delay: number) {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(tick, delay).unref();
  }
  function tick(defer = false) {
    if (closed || busy) return;
    if (!repo.isOpen() || stopping()) return close();
    const now = Date.now();
    try {
      const due = next.get(name) as number | undefined;
      if (due && due > now && due <= now + interval) return arm(due - now);
      const claimed = claim.run(name, now + interval, now).changes;
      if (!claimed || defer) return arm(interval);
      busy = true;
      const started = performance.now();
      void track(Promise.resolve().then(() => closed ? undefined : work()))
        .catch(() => recordDiagnostic("background-failure", performance.now() - started))
        .finally(() => {
          busy = false;
          arm(Math.max(0, now + interval - Date.now()));
        });
    } catch {
      recordDiagnostic("background-failure", 0);
      arm(Math.min(30_000, interval));
    }
  }
  tick(options.deferFirst);
  return stop;
}
