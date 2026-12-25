import { z } from "zod";

export const minYear = 2000;
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
});
export const maxYear = (date = new Date(Date.now())) => Number(clock.format(date));
export function bounds(date?: Date) {
  return { minYear, maxYear: maxYear(date) };
}
export function listYears(from = minYear, to = maxYear()) {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}
export const archiveYear = z
  .int()
  .min(minYear)
  .refine((y) => y <= maxYear(), "年份超过当前年份");
export const yearFields = {
  year: archiveYear.optional(),
  fromYear: archiveYear.optional(),
  toYear: archiveYear.optional(),
  yearFrom: archiveYear.optional(),
  yearTo: archiveYear.optional(),
  years: z
    .array(archiveYear)
    .refine((xs) => xs.length <= maxYear() - minYear + 1)
    .optional(),
  missingOnly: z.boolean().optional(),
};
type Scope = z.output<z.ZodObject<typeof yearFields>>;
export function validScope(s: Scope) {
  const pair = s.fromYear !== undefined || s.toYear !== undefined;
  const old = s.yearFrom !== undefined || s.yearTo !== undefined;
  if (s.years?.length === 0 && !("includeClassics" in s && s.includeClassics === true))
    return false;
  return (
    [s.year !== undefined, pair, old, s.years !== undefined].filter(Boolean).length <=
      1 &&
    (!pair ||
      (s.fromYear !== undefined && s.toYear !== undefined && s.fromYear <= s.toYear)) &&
    (!old ||
      (s.yearFrom !== undefined && s.yearTo !== undefined && s.yearFrom <= s.yearTo))
  );
}
export function toLegacyScope<T extends Scope>(s: T) {
  const { year, fromYear, toYear, years, ...rest } = s;
  return {
    ...rest,
    ...(year != null
      ? { yearFrom: year, yearTo: year }
      : fromYear != null
        ? { yearFrom: fromYear, yearTo: toYear }
        : {}),
    ...(years ? { years: [...new Set(years)].sort((a, b) => a - b) } : {}),
  };
}
export const writeScope = z
  .strictObject(yearFields)
  .refine(validScope, "请提供单年、完整正序区间或离散年份")
  .transform(toLegacyScope);
export const archiveYearsQuery = z
  .union([
    z
      .string()
      .regex(/^\d{4}(?:,\d{4})*$/)
      .transform((value) => value.split(",").map(Number)),
    z.array(z.number()),
  ])
  .pipe(yearFields.years.unwrap().min(1))
  .transform((years) => [...new Set(years)].sort((a, b) => a - b));
export function parseReadScope(params: URLSearchParams) {
  const s: Record<string, number> = {};
  for (const k of ["year", "yearFrom", "yearTo", "fromYear", "toYear"]) {
    if (!params.has(k)) continue;
    const v = params.get(k)!;
    if (params.getAll(k).length !== 1) return null;
    if (k === "year" && v === "classic") continue;
    if (!/^\d{4}$/.test(v)) return null;
    s[k] = Number(v);
  }
  if (params.has("years")) {
    if (
      params.getAll("years").length !== 1 ||
      params.has("year") ||
      Object.keys(s).length
    )
      return null;
    const years = archiveYearsQuery.safeParse(params.get("years"));
    return years.success
      ? ({ ...Object.fromEntries(params), years: years.data.join(",") } as Record<
          string,
          string
        >)
      : null;
  }
  if (params.get("year") === "classic" && Object.keys(s).length) return null;
  const r = writeScope.safeParse(s);
  if (!r.success) return null;
  const query = Object.fromEntries(params);
  if (s.fromYear !== undefined) {
    query.yearFrom = query.fromYear;
    query.yearTo = query.toYear;
    delete query.fromYear;
    delete query.toYear;
  }
  return query;
}
