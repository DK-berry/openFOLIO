"use client";
import { useT } from "@/i18n/client/use-t";

import { Contrast, Moon, Palette, Sun } from "lucide-react";
import { useTheme, type ThemePreference } from "./theme-provider";
import styles from "./theme-switcher.module.css";

export function ThemeSwitcher({
  variant = "compact",
}: {
  variant?: "compact" | "card";
}) {
  const t = useT("shell");
  const THEME_OPTIONS: Array<{
    value: ThemePreference;
    shortLabel: string;
    title: string;
    desc: string;
    icon: typeof Sun;
  }> = [
    {
      value: "light",
      shortLabel: t("light"),
      title: t("paper"),
      desc: t("paperHelp"),
      icon: Sun,
    },
    {
      value: "dark",
      shortLabel: t("dark"),
      title: t("obsidian"),
      desc: t("obsidianHelp"),
      icon: Moon,
    },
    {
      value: "system",
      shortLabel: t("auto"),
      title: t("system"),
      desc: t("systemHelp"),
      icon: Contrast,
    },
  ];

  const { theme, resolvedTheme, setTheme } = useTheme();

  if (variant === "compact") {
    return (
      <div className={styles.compactWrap}>
        <div
          className={styles.segmented}
          role="group"
          aria-label={t("switchTheme")}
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
      aria-label={t("theme")}
      data-settings-appearance="true"
    >
      <div className={styles.sectionLead}>
        <h2 className={styles.sectionTitle}>
          <Palette aria-hidden="true" />
          {t("theme")}
        </h2>
        <span className={styles.sectionSub}>
          {t("displayed")}
          {t("displayed").endsWith(":") ? " " : ""}
          {resolvedTheme === "dark" ? t("obsidianDark") : t("paperLight")}
        </span>
      </div>

      <div
        className={styles.cardsGrid}
        role="group"
        aria-label={t("selectTheme")}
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
                {active && (
                  <span className={styles.activeBadge}>{t("current")}</span>
                )}
              </div>

              <span className={styles.optionDesc}>{opt.desc}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
