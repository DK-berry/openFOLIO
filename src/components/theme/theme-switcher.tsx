"use client";

import { Contrast, Moon, Palette, Sun } from "lucide-react";
import { useTheme, type ThemePreference } from "./theme-provider";
import styles from "./theme-switcher.module.css";

const THEME_OPTIONS: Array<{
  value: ThemePreference;
  shortLabel: string;
  title: string;
  desc: string;
  icon: typeof Sun;
}> = [
  {
    value: "light",
    shortLabel: "浅色",
    title: "暖白纸感",
    desc: "Paper White · 明亮克制的学术阅读纸感",
    icon: Sun,
  },
  {
    value: "dark",
    shortLabel: "深色",
    title: "深邃石墨",
    desc: "Obsidian Studio · 护眼低眩光夜间精读",
    icon: Moon,
  },
  {
    value: "system",
    shortLabel: "自动",
    title: "跟随系统",
    desc: "随 macOS / 浏览器外观自动切换",
    icon: Contrast,
  },
];

export function ThemeSwitcher({
  variant = "compact",
}: {
  variant?: "compact" | "card";
}) {
  const { theme, resolvedTheme, setTheme } = useTheme();

  if (variant === "compact") {
    return (
      <div className={styles.compactWrap}>
        <div
          className={styles.segmented}
          role="group"
          aria-label="外观主题切换"
          data-theme-switcher="compact"
        >
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                className={styles.segBtn}
                aria-pressed={active}
                data-theme-option={opt.value}
                title={`${opt.title}（${opt.shortLabel}）`}
                onClick={() => setTheme(opt.value)}
              >
                <Icon aria-hidden="true" />
                <span>{opt.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <section
      id="appearance"
      className={styles.appearanceSection}
      aria-label="外观主题"
      data-settings-appearance="true"
    >
      <div className={styles.sectionLead}>
        <h2 className={styles.sectionTitle}>
          <Palette aria-hidden="true" />
          外观主题
        </h2>
        <span className={styles.sectionSub}>
          当前显示：{resolvedTheme === "dark" ? "深邃石墨（深色）" : "暖白纸感（浅色）"}
        </span>
      </div>

      <div
        className={styles.cardsGrid}
        role="group"
        aria-label="选择界面主题"
        data-theme-switcher="settings"
      >
        {THEME_OPTIONS.map((opt) => {
          const Icon = opt.icon;
          const active = theme === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              className={styles.optionCard}
              aria-pressed={active}
              data-theme-option={opt.value}
              onClick={() => setTheme(opt.value)}
            >
              {opt.value === "system" ? (
                <div
                  className={`${styles.previewSwatch} ${styles.previewSystem}`}
                  aria-hidden="true"
                >
                  <span
                    className={`${styles.previewSplitHalf} ${styles.previewSplitHalfLight}`}
                  >
                    <Sun size={15} />
                  </span>
                  <span
                    className={`${styles.previewSplitHalf} ${styles.previewSplitHalfDark}`}
                  >
                    <Moon size={15} />
                  </span>
                </div>
              ) : (
                <div
                  className={`${styles.previewSwatch} ${
                    opt.value === "dark"
                      ? styles.previewDark
                      : styles.previewLight
                  }`}
                  aria-hidden="true"
                >
                  <div className={styles.previewSidebar} />
                  <div className={styles.previewCanvas}>
                    <div className={styles.previewCard}>
                      <div className={styles.previewLinePrimary} />
                      <div className={styles.previewLineMuted} />
                    </div>
                  </div>
                </div>
              )}

              <div className={styles.optionMeta}>
                <span className={styles.optionLabel}>
                  <Icon aria-hidden="true" />
                  <span>{opt.title}</span>
                </span>
                {active && <span className={styles.activeBadge}>当前</span>}
              </div>

              <span className={styles.optionDesc}>{opt.desc}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
