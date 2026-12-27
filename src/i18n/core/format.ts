import type { Locale } from "./locale";

export const shanghai = "Asia/Shanghai";
export function createFormat(locale: Locale) {
  const numbers = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const list = new Intl.ListFormat(locale, { type: "conjunction" });
  const short = new Intl.DateTimeFormat(locale, {
    timeZone: shanghai,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return {
    number: numbers.format,
    percent: percent.format,
    date(input: string | number | Date, options?: Intl.DateTimeFormatOptions) {
      const d = new Date(input);
      if (!Number.isFinite(+d)) return "—";
      return (
        options
          ? new Intl.DateTimeFormat(locale, { timeZone: shanghai, ...options })
          : short
      ).format(d);
    },
    relative: (value: number, unit: Intl.RelativeTimeFormatUnit) =>
      relative.format(value, unit),
    list: (items: readonly string[]) => list.format(items),
  };
}
const formats = new Map<Locale, ReturnType<typeof createFormat>>();
export function formatFor(locale: Locale) {
  if (!formats.has(locale)) formats.set(locale, createFormat(locale));
  return formats.get(locale)!;
}
