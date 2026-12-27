import type { Locale } from "./locale";
import type { Catalog, Shape, Translator } from "./types";

export function createT<S extends Shape>(
  locale: Locale,
  messages: Catalog<S>,
): Translator<S> {
  let rules: Intl.PluralRules | undefined;
  let number: Intl.NumberFormat | undefined;
  return (...[key, params]: Parameters<Translator<S>>) => {
    const value = messages[key] as
      string | Readonly<{ one: string; other: string }>;
    if (typeof value !== "string" && !value)
      throw Error("Missing message " + String(key));
    const text =
      typeof value === "string"
        ? value
        : value[
            (rules ??= new Intl.PluralRules(locale)).select(
              Number(params?.count),
            ) === "one"
              ? "one"
              : "other"
          ];
    if (!params) return text;
    return text.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_, name: string) => {
      if (!Object.hasOwn(params, name))
        throw Error("Missing parameter " + name);
      const field = params[name];
      return typeof field === "number"
        ? (number ??= new Intl.NumberFormat(locale)).format(field)
        : String(field);
    });
  };
}
