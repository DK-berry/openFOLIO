"use client";

import type { Ref, SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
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
      <ChevronDown
        size={12}
        strokeWidth={1.85}
        className={styles.chevron}
        aria-hidden="true"
      />
    </span>
  );
}
