"use client";

import { useEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { libraryFetch } from "./api";

export async function readClipImage(src: string, signal?: AbortSignal) {
  if (!/^\/api\/papers\/[\w-]+\/highlights\/[\w-]+\/image(?:\?key=[\w-]+)?$/.test(src))
    throw new Error("剪藏图片地址无效");
  const response = await libraryFetch(src, { cache: "no-store", signal });
  if (!response.ok) throw new Error("无法读取剪藏图片，请稍后重试");
  const blob = await response.blob();
  if (!blob.size || !["image/png", "image/webp"].includes(blob.type))
    throw new Error("剪藏图片格式无效");
  return blob;
}

type Props = Pick<ComponentPropsWithoutRef<"img">, "width" | "height" | "loading" | "className" | "draggable"> & {
  src: string;
  alt: string;
  onUnavailable?: () => void;
};

// An img cannot attach the library header. Only expose a short-lived object
// URL to the browser, and defer offscreen crops in large galleries.
export function LibraryClipImage({ src, alt, loading, onUnavailable, ...props }: Props) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = ref.current!;
    const controller = new AbortController();
    let url: string | undefined;
    let observer: IntersectionObserver | undefined;
    async function load() {
      try {
        const blob = await readClipImage(src, controller.signal);
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        image.src = url;
      } catch {
        if (!controller.signal.aborted) onUnavailable?.();
      }
    }
    if (loading === "lazy" && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) return;
        observer?.disconnect();
        void load();
      }, { rootMargin: "320px" });
      observer.observe(image);
    } else void load();
    return () => {
      controller.abort();
      observer?.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [loading, onUnavailable, src]);
  // eslint-disable-next-line @next/next/no-img-element
  return <img key={src} ref={ref} alt={alt} onError={onUnavailable} {...props} />;
}
