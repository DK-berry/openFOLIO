"use client";
import { useT } from "@/i18n/client/use-t";

import { useId, useRef, type ComponentProps, type ReactNode } from "react";
import { Check } from "lucide-react";
import { PAPER_IMPORTANCE_OPTIONS, type PaperImportance } from "@/shared";
import styles from "./importance-picker.module.css";

export function ImportancePicker({
  value,
  onChoose,
  children,
  ...buttonProps
}: Omit<ComponentProps<"button">, "onClick" | "value"> & {
  value?: PaperImportance;
  onChoose: (value: PaperImportance) => void;
  children: ReactNode;
}) {
  const t = useT("core");
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        type="button"
        {...buttonProps}
        popoverTarget={id}
        onClick={(event) => {
          if (!panel.current) return;
          const anchor = event.currentTarget.getBoundingClientRect();
          const width = Math.min(208, window.innerWidth - 16);
          const left = Math.max(
            8,
            Math.min(anchor.right - width, window.innerWidth - width - 8),
          );
          const above =
            window.innerHeight - anchor.bottom < 155 && anchor.top > 155;
          Object.assign(panel.current.style, {
            width: `${width}px`,
            left: `${left}px`,
            top: above ? "auto" : `${anchor.bottom + 6}px`,
            bottom: above ? `${window.innerHeight - anchor.top + 6}px` : "auto",
          });
        }}
      >
        {children}
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        className={styles.panel}
        role="group"
        aria-label={t("importance")}
      >
        {PAPER_IMPORTANCE_OPTIONS.map(({ value: option, stars }) => (
          <button
            key={option}
            type="button"
            aria-pressed={value === option}
            onClick={() => {
              panel.current?.hidePopover();
              if (value !== option) onChoose(option);
            }}
          >
            <ImportanceStars>{stars}</ImportanceStars>
            <span>
              {t((["reference", "important", "mustRead"] as const)[option - 1])}
            </span>
            {value === option && <Check size={14} aria-hidden="true" />}
          </button>
        ))}
      </div>
    </>
  );
}

export function ImportanceStars({ children }: { children: ReactNode }) {
  return <span className={styles.stars}>{children}</span>;
}
