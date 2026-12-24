import names from "./html-named-entities.json";

// HTML named character references, including names which expand to two code points.
const named: Readonly<Record<string, string>> = names;
const reference = /&(?:#(x[\da-f]+|\d+)|([a-z][\da-z]*));/gi;
const windows1252 = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030,
  0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d,
  0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e,
  0x178,
];

export function decodeHtmlEntities(raw: string): string {
  let text = raw;
  for (let pass = 0; pass < 2; pass++) {
    const decoded = text.replace(
      reference,
      (match, number?: string, name?: string) => {
        if (name) return Object.hasOwn(named, name) ? named[name]! : match;
        if (!number) return match;
        const hex = number[0]?.toLowerCase() === "x";
        let code = Number.parseInt(
          hex ? number.slice(1) : number,
          hex ? 16 : 10,
        );
        if (code >= 0x80 && code <= 0x9f) code = windows1252[code - 0x80]!;
        if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
          return "\ufffd";
        return String.fromCodePoint(code);
      },
    );
    if (decoded === text) break;
    text = decoded;
  }
  return text;
}

const blocks =
  /^(?:abstract|article|blockquote|br|div|h[1-6]|li|p|sec|section|title)$/i;
const inline = /^(?:b|em|i|span|strong|sub|sup)$/i;
const markup =
  /<!--[^]*?-->|<\/?([a-z][\w:-]*)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/gi;

export function cleanAbstractMarkup(raw: string): string {
  const untagged = raw.replace(markup, (_match, tag: string | undefined) =>
    tag && blocks.test(tag.split(":").at(-1)!) ? "\n\n" : "",
  );
  return decodeHtmlEntities(untagged)
    .replace(markup, (match, tag: string | undefined) => {
      if (!tag) return "";
      if (blocks.test(tag.split(":").at(-1)!)) return "\n\n";
      return inline.test(tag) || tag.toLowerCase().startsWith("jats:") ? "" : match;
    })
    .replace(/\u00a0/g, " ");
}
