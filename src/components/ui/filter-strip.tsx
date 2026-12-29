"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useT } from "@/i18n/client/use-t";

export function FilterStrip({ children, label, className, directions = false }: {
  children: ReactNode;
  label: string;
  className: string;
  directions?: boolean;
}) {
  const t = useT("core");
  const nav = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useLayoutEffect(() => {
    const el = nav.current!;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
      setEdges((old) => left === old.left && right === old.right ? old : { left, right });
    };
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    Array.from(el.children).forEach((item) => resize.observe(item));
    el.addEventListener("scroll", measure);
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [children]);

  function scroll(direction: number) {
    const el = nav.current!;
    el.scrollBy({
      left: direction * Math.max(100, el.clientWidth * 0.75),
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  return (
    <div
      className="folio-strip"
      data-direction-bar-wrap={directions || undefined}
      data-fade-left={edges.left}
      data-fade-right={edges.right}
    >
      <nav ref={nav} aria-label={label} className={className}>{children}</nav>
      {edges.left && (
        <button type="button" aria-label={t("scrollLeft")} onClick={() => scroll(-1)}>
          <ChevronLeft />
        </button>
      )}
      {edges.right && (
        <button type="button" aria-label={t("scrollRight")} onClick={() => scroll(1)}>
          <ChevronRight />
        </button>
      )}
    </div>
  );
}
