// Lightweight client-safe HTML entity decoder.
// - In browsers: uses a small fast-path table + native detached <textarea>
//   decoding for strict `&name;` tokens (0 KB JSON shipped to client bundles).
// - On Node server: lazily loads the full WHATWG table from disk via
//   `process.getBuiltinModule` without creating a static bundler edge.

const CORE_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  hellip: "\u2026",
  times: "\u00d7",
  minus: "\u2212",
  plusmn: "\u00b1",
  le: "\u2264",
  ge: "\u2265",
  ne: "\u2260",
  approx: "\u2248",
  equiv: "\u2261",
  infin: "\u221e",
  deg: "\u00b0",
  micro: "\u00b5",
  middot: "\u00b7",
  bull: "\u2022",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  euro: "\u20ac",
  alpha: "\u03b1",
  beta: "\u03b2",
  gamma: "\u03b3",
  delta: "\u03b4",
  epsilon: "\u03b5",
  theta: "\u03b8",
  lambda: "\u03bb",
  mu: "\u03bc",
  pi: "\u03c0",
  sigma: "\u03c3",
  tau: "\u03c4",
  phi: "\u03c6",
  omega: "\u03c9",
  Alpha: "\u0391",
  Beta: "\u0392",
  Gamma: "\u0393",
  Delta: "\u0394",
  Theta: "\u0398",
  Lambda: "\u039b",
  Pi: "\u03a0",
  Sigma: "\u03a3",
  Phi: "\u03a6",
  Omega: "\u03a9",
  rarr: "\u2192",
  larr: "\u2190",
  harr: "\u2194",
  rArr: "\u21d2",
  lArr: "\u21d0",
  hArr: "\u21d4",
  prime: "\u2032",
  Prime: "\u2033",
  NotEqualTilde: "\u2242\u0338",
};

let serverNamedTable: Readonly<Record<string, string>> | null | undefined;
let browserTextarea: HTMLTextAreaElement | null = null;

function getServerNamedTable(): Readonly<Record<string, string>> | null {
  if (serverNamedTable !== undefined) return serverNamedTable;
  if (typeof window !== "undefined") {
    serverNamedTable = null;
    return null;
  }
  try {
    const getBuiltin = (
      process as unknown as {
        getBuiltinModule?: (id: string) => Record<string, unknown> | undefined;
      }
    ).getBuiltinModule;
    if (typeof getBuiltin !== "function") {
      serverNamedTable = null;
      return null;
    }
    const fs = getBuiltin("node:fs") as
      | { readFileSync: (p: string, enc: string) => string }
      | undefined;
    const path = getBuiltin("node:path") as
      | { resolve: (...parts: string[]) => string }
      | undefined;
    if (!fs || !path) {
      serverNamedTable = null;
      return null;
    }
    const jsonPath = path.resolve(
      process.cwd(),
      "src",
      "shared",
      "html-named-entities.json",
    );
    serverNamedTable = JSON.parse(
      fs.readFileSync(jsonPath, "utf8"),
    ) as Record<string, string>;
    return serverNamedTable;
  } catch {
    serverNamedTable = null;
    return null;
  }
}

function decodeNamedReference(match: string, name: string): string {
  if (Object.hasOwn(CORE_NAMED_ENTITIES, name)) {
    return CORE_NAMED_ENTITIES[name]!;
  }
  if (typeof document !== "undefined") {
    try {
      browserTextarea ??= document.createElement("textarea");
      // `match` is guaranteed by regex to be strictly `&[a-z][\da-z]*;` (no tags).
      browserTextarea.innerHTML = match;
      const decoded = browserTextarea.value;
      return decoded !== match ? decoded : match;
    } catch {
      return match;
    }
  }
  const full = getServerNamedTable();
  if (full && Object.hasOwn(full, name)) {
    return full[name]!;
  }
  return match;
}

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
        if (name) return decodeNamedReference(match, name);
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
      return inline.test(tag) || tag.toLowerCase().startsWith("jats:")
        ? ""
        : match;
    })
    .replace(/\u00a0/g, " ");
}
