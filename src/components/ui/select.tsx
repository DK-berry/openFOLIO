"use client";

import { useRef, useState, type Ref, type SelectHTMLAttributes } from "react";
import { useT } from "@/i18n/client/use-t";
import { FloatingPanel } from "./floating-panel";
import { ChevronDown, Search } from "lucide-react";
import styles from "./select.module.css";

export type SelectSize = "sm" | "md" | "lg";
export type SelectVariant = "default" | "pill" | "inline";

export type SelectProps = Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  "size"
> & {
  ref?: Ref<HTMLSelectElement>;
  size?: SelectSize;
  variant?: SelectVariant;
  searchable?: boolean;
  active?: boolean;
  fullWidth?: boolean;
  wrapperClassName?: string;
  selectClassName?: string;
};

const SIZE_CLASS: Record<SelectSize, string> = {
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg,
};

export function Select({
  ref,
  size = "md",
  variant = "default",
  active = false,
  searchable = false,
  fullWidth = false,
  disabled,
  className,
  wrapperClassName,
  selectClassName,
  children,
  ...rest
}: SelectProps) {
  const wrapClasses = [
    styles.wrap,
    SIZE_CLASS[size],
    variant === "pill"
      ? styles.variantPill
      : variant === "inline"
        ? styles.variantInline
        : "",
    fullWidth ? styles.fullWidth : "",
    wrapperClassName ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const inputClasses = [styles.select, selectClassName ?? "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={wrapClasses}
      data-hig-select="true"
      data-select-size={size}
      data-select-variant={variant}
      data-active={active ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
    >
      <select
        ref={ref}
        disabled={disabled}
        className={inputClasses}
        data-hig-select-native="true"
        {...rest}
      >
        {children}
      </select>
      {searchable ? <OptionSearch disabled={disabled} /> : <ChevronDown
        size={12}
        strokeWidth={1.85}
        className={styles.chevron}
        aria-hidden="true"
      />}
    </span>
  );
}

// Keep the native picker for forms, assistive technology and type-ahead.
// The search button reads the current options only when opened.
function OptionSearch({ disabled }: { disabled?: boolean }) {
  const t = useT("core");
  const button = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<HTMLSelectElement>();
  const [query, setQuery] = useState("");
  const matches = picker && Array.from(picker.options).filter((option) =>
    !option.disabled && option.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        className={styles.find}
        aria-label={t("searchOptions")}
        aria-expanded={!!picker}
        disabled={disabled}
        onClick={() => {
          setQuery("");
          setPicker(picker ? undefined : button.current?.parentElement?.querySelector("select") ?? undefined);
        }}
      >
        <Search aria-hidden />
      </button>
      {picker && matches && (
        <FloatingPanel
          anchor={button}
          host={picker.closest("dialog") ?? document.body}
          align="end"
          className={styles.options}
          onDismiss={() => setPicker(undefined)}
        >
          <input
            type="search"
            aria-label={t("searchOptions")}
            placeholder={t("searchOptions")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {!matches.length && <small role="status">{t("noOptions")}</small>}
          {matches.map((option) => (
            <button
              type="button"
              key={option.value}
              aria-pressed={option.selected}
              onClick={() => {
                if (!picker.disabled && option.isConnected) {
                  picker.value = option.value;
                  picker.dispatchEvent(new Event("change", { bubbles: true }));
                }
                setPicker(undefined);
                button.current?.focus({ preventScroll: true });
              }}
            >
              {option.label}
            </button>
          ))}
        </FloatingPanel>
      )}
    </>
  );
}
