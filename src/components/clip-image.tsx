"use client";

import { useEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { libraryFetch, errors } from "./api";

export const CLIP_IMAGE_LRU_LIMIT = 80;

export async function readClipImage(src: string, signal?: AbortSignal) {
  if (
    !/^\/api\/papers\/[\w-]+\/highlights\/[\w-]+\/image(?:\?key=[\w-]+)?$/.test(
      src,
    )
  )
    throw new Error(errors()("clipUrl"));
  const response = await libraryFetch(src, { cache: "no-store", signal });
  if (!response.ok) throw new Error(errors()("clipRead"));
  const blob = await response.blob();
  if (!blob.size || !["image/png", "image/webp"].includes(blob.type))
    throw new Error(errors()("clipFormat"));
  return blob;
}

type CacheEntry = {
  url: string;
  refCount: number;
};

const blobCache = new Map<string, CacheEntry>();
type PendingClip = {
  controller: AbortController;
  blob: Promise<Blob>;
  users: number;
};
const pendingLoads = new Map<string, PendingClip>();

function touchCache(src: string, entry: CacheEntry) {
  blobCache.delete(src);
  blobCache.set(src, entry);
}

function evictLruEntries() {
  if (blobCache.size <= CLIP_IMAGE_LRU_LIMIT) return;
  for (const [key, entry] of blobCache) {
    if (blobCache.size <= CLIP_IMAGE_LRU_LIMIT) break;
    if (entry.refCount <= 0) {
      blobCache.delete(key);
      URL.revokeObjectURL(entry.url);
    }
  }
}

export async function acquireClipBlobUrl(
  src: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const cached = blobCache.get(src);
  if (cached) {
    cached.refCount += 1;
    touchCache(src, cached);
    return cached.url;
  }
  let pending = pendingLoads.get(src);
  if (!pending) {
    const controller = new AbortController();
    pending = {
      controller,
      blob: readClipImage(src, controller.signal),
      users: 0,
    };
    pendingLoads.set(src, pending);
  }
  // A thumbnail and a lightbox can share one request. Closing either
  // cancels only its own subscription while the other remains visible.
  const load = pending;
  load.users++;
  const cancel = () => {
    if (--load.users === 0) {
      pendingLoads.delete(src);
      load.controller.abort();
    }
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const blob = await load.blob;
    signal?.throwIfAborted();
    const entry = blobCache.get(src) ?? {
      url: URL.createObjectURL(blob),
      refCount: 0,
    };
    // Pin before eviction. The limit applies only once an image is idle.
    entry.refCount += 1;
    touchCache(src, entry);
    evictLruEntries();
    return entry.url;
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (!signal?.aborted && --load.users === 0) pendingLoads.delete(src);
  }
}

export function releaseClipBlobUrl(src: string) {
  const entry = blobCache.get(src);
  if (!entry) return;
  entry.refCount = Math.max(0, entry.refCount - 1);
  evictLruEntries();
}

// Module-level singleton IntersectionObserver shared by all lazy clip images.
let sharedObserver: IntersectionObserver | null = null;
const observedCallbacks = new WeakMap<Element, () => void>();
let observerCreateCount = 0;

function getSharedObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedObserver) {
    observerCreateCount += 1;
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cb = observedCallbacks.get(entry.target);
          if (cb) {
            observedCallbacks.delete(entry.target);
            sharedObserver?.unobserve(entry.target);
            cb();
          }
        }
      },
      { rootMargin: "320px" },
    );
  }
  return sharedObserver;
}

export function observeClipVisibility(
  element: Element,
  onVisible: () => void,
): () => void {
  const observer = getSharedObserver();
  if (!observer) {
    onVisible();
    return () => {};
  }
  observedCallbacks.set(element, onVisible);
  observer.observe(element);
  return () => {
    observedCallbacks.delete(element);
    observer.unobserve(element);
  };
}

export function getClipImageRuntimeStats() {
  return {
    observerCreateCount,
    cacheSize: blobCache.size,
    lruLimit: CLIP_IMAGE_LRU_LIMIT,
  };
}

export function resetClipImageRuntimeForTests() {
  for (const entry of blobCache.values()) {
    URL.revokeObjectURL(entry.url);
  }
  blobCache.clear();
  for (const load of pendingLoads.values()) load.controller.abort();
  pendingLoads.clear();
  sharedObserver?.disconnect();
  sharedObserver = null;
  observerCreateCount = 0;
}

type Props = Pick<
  ComponentPropsWithoutRef<"img">,
  "width" | "height" | "loading" | "className" | "draggable"
> & {
  src: string;
  alt: string;
  onUnavailable?: () => void;
};

// An img cannot attach the library header. Only expose a short-lived object
// URL to the browser via a bounded LRU cache and a single shared observer.
export function LibraryClipImage({
  src,
  alt,
  loading,
  onUnavailable,
  ...props
}: Props) {
  const ref = useRef<HTMLImageElement>(null);
  const unavailableRef = useRef(onUnavailable);
  useEffect(() => {
    unavailableRef.current = onUnavailable;
  }, [onUnavailable]);

  useEffect(() => {
    const image = ref.current;
    if (!image) return;
    const controller = new AbortController();
    let acquired = false;
    let stopObserving: (() => void) | undefined;

    async function load() {
      try {
        const url = await acquireClipBlobUrl(src, controller.signal);
        if (controller.signal.aborted) {
          releaseClipBlobUrl(src);
          return;
        }
        acquired = true;
        if (ref.current) ref.current.src = url;
      } catch {
        if (!controller.signal.aborted) unavailableRef.current?.();
      }
    }

    if (loading === "lazy") {
      stopObserving = observeClipVisibility(image, () => {
        void load();
      });
    } else {
      void load();
    }

    return () => {
      controller.abort();
      stopObserving?.();
      if (acquired) {
        releaseClipBlobUrl(src);
      }
    };
  }, [loading, src]);

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={src}
      ref={ref}
      alt={alt}
      onError={() => unavailableRef.current?.()}
      {...props}
    />
  );
}
