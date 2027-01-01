import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";
import { useLocale } from "@/i18n/client/provider";
import type { RegionEvidence, RegionRect, ReadingRegion, RegionInsight } from "@/shared/reader-regions";
import styles from "./regions.module.css";

export function useCopy() {
  const { locale } = useLocale();
  return (zh: string, en: string) => (locale === "en-US" ? en : zh);
}

export type WorkspaceProps = {
  region: ReadingRegion;
  surface: HTMLElement | null;
  supplement: HTMLElement | null;
  advanced: boolean;
  insight?: RegionInsight;
  onSource: (mark: RegionEvidence) => void;
  onExplore: (text: string, rect: RegionRect) => void;
  onFocus: (rect?: RegionRect, points?: [number, number][], dashed?: boolean) => void;
  onVisionAnalyze?: () => void;
  visionDisabled?: boolean;
};
export function Evidence({
  mark,
  onSource,
}: {
  mark: RegionEvidence;
  onSource: WorkspaceProps["onSource"];
}) {
  const t = useCopy();
  return (
    <button type="button" className={styles.quote} onClick={() => onSource(mark)}>
      <strong>
        {t("原文", "Source")} · p.{mark.page} <ArrowUpRight size={13} />
      </strong>
      <span>{mark.text}</span>
    </button>
  );
}

export function Stepper({
  length,
  index,
  change,
  children,
}: {
  length: number;
  index: number;
  change: (value: number) => void;
  children?: ReactNode;
}) {
  const t = useCopy();
  const [playing, play] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      if (index >= length - 1 || document.hidden || !root.current?.closest("dialog[open]")) play(false);
      else {
        change(index + 1);
        if (index === length - 2) play(false);
      }
    }, 3400);
    return () => clearTimeout(timer);
  }, [playing, index, change, length]);
  if (length === 0) return null;
  return (
    <div ref={root} className={styles.stepper}>
      <div className={styles.tools}>
        <button
          type="button"
          data-walk-play
          onClick={() => {
            if (!playing && index === length - 1) change(0);
            play(!playing);
          }}
          disabled={length === 1}
        >
          {playing ? (
            <Pause size={14} />
          ) : index === length - 1 ? (
            <RotateCcw size={14} />
          ) : (
            <Play size={14} />
          )}
          {playing ? t("暂停", "Pause") : index === length - 1 ? t("重播", "Replay") : t("播放", "Play")}
        </button>
        <button
          type="button"
          aria-label={t("上一步", "Previous step")}
          disabled={!index}
          onClick={() => {
            play(false);
            change(index - 1);
          }}
        >
          <ChevronLeft size={16} />
        </button>
        <output>
          {index + 1} / {length}
        </output>
        <button
          type="button"
          aria-label={t("下一步", "Next step")}
          disabled={index >= length - 1}
          onClick={() => {
            play(false);
            change(index + 1);
          }}
        >
          <ChevronRight size={16} />
        </button>
        {children}
      </div>
      <div className={styles.track}>
        {Array.from({ length }, (_, i) => (
          <button
            type="button"
            key={i}
            data-phase={i === index ? "current" : i < index ? "past" : "next"}
            aria-label={t("第 " + (i + 1) + " 步", "Step " + (i + 1))}
            onClick={() => {
              play(false);
              change(i);
            }}
          />
        ))}
      </div>
    </div>
  );
}
