"use client";
import { useT } from "@/i18n/client/use-t";

import { FloatingPanel } from "./floating-panel";
import { useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Check } from "lucide-react";
import { PAPER_IMPORTANCE_OPTIONS, type PaperImportance } from "@/shared";
import styles from "./importance-picker.module.css";

export function ImportancePicker({
  value,
  onChoose,
  scrollDismissal,
  children,
  ...buttonProps
}: Omit<ComponentProps<"button">, "onClick" | "value"> & {
  value?: PaperImportance;
  onChoose: (value: PaperImportance) => void;
  scrollDismissal?: ComponentProps<typeof FloatingPanel>["scrollDismissal"];
  children: ReactNode;
}) {
  const t = useT("core");
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        {...buttonProps}
        ref={anchor}
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {children}
      </button>
      {open && <FloatingPanel
        anchor={anchor}
        align="end"
        scrollDismissal={scrollDismissal}
        onDismiss={() => setOpen(false)}
        id={id}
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
              setOpen(false);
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
      </FloatingPanel>}
    </>
  );
}

export function ImportanceStars({ children }: { children: ReactNode }) {
  return <span className={styles.stars}>{children}</span>;
}
