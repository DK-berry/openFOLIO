import { createElement as h, type ReactNode } from "react";
import { cleanLatex } from "@/shared/abstract-structure";
import styles from "./regions.module.css";

// Only build fixed MathML elements and text nodes. Unsupported expressions
// stay intact. Nothing in the input is executed as TeX, markup or a URL.
const signs = new Map(
  Object.entries({
    sum: "∑",
    prod: "∏",
    int: "∫",
    in: "∈",
    notin: "∉",
    partial: "∂",
    nabla: "∇",
    cdots: "⋯",
    ldots: "…",
    dots: "…",
    vdots: "⋮",
    ddots: "⋱",
    langle: "⟨",
    rangle: "⟩",
    prime: "′",
    top: "⊤",
    Theta: "Θ",
    Phi: "Φ",
    Gamma: "Γ",
    Lambda: "Λ",
    Pi: "Π",
    Omega: "Ω",
    xi: "ξ",
    zeta: "ζ",
    chi: "χ",
    psi: "ψ",
    nu: "ν",
    kappa: "κ",
    varepsilon: "ϵ",
    varphi: "φ",
    odot: "⊙",
    oplus: "⊕",
    otimes: "⊗",
    parallel: "∥",
    mapsto: "↦",
    leftarrow: "←",
    rightarrow: "→",
    leftrightarrow: "↔",
    longleftrightarrow: "⟷",
    Leftarrow: "⇐",
    Rightarrow: "⇒",
    Leftrightarrow: "⇔",
    Longleftrightarrow: "⟺",
    implies: "⇒",
    iff: "⇔",
    to: "→",
    gets: "←",
    mid: "∣",
    vert: "|",
    Vert: "‖",
    "{": "{",
    "}": "}",
    "|": "‖",
    ",": " ",
    ";": " ",
    ":": " ",
    " ": " ",
    quad: " ",
    qquad: "  ",
  }),
);
const accents = new Map(
  Object.entries({ vec: "→", tilde: "~", hat: "ˆ", bar: "¯", dot: "˙", widehat: "ˆ", widetilde: "~" }),
);
const fencePairs = new Map([
  ["(", ")"],
  ["[", "]"],
  ["\\{", "\\}"],
  ["\\langle", "\\rangle"],
]);
const matrixTypes = new Map([
  ["pmatrix", "()"],
  ["bmatrix", "[]"],
  ["matrix", ""],
  ["vmatrix", "||"],
]);
const fail = (): never => {
  throw new Error("literal");
};

function typeset(raw: string, display: boolean, key: number) {
  if (!raw || raw.length > 800) return raw;
  try {
    const input = raw.replace(
      /^(?:\$\$([^$]+)\$\$|\$([^$]+)\$|\\\((.+)\\\)|\\\[(.+)\\\])$/s,
      (_, a, b, c, d) => a ?? b ?? c ?? d,
    );
    const tokens =
      input.match(
        /\\(?:text|operatorname|mathrm)\{[^\\{}]*\}|\\[A-Za-z]+|\\.|[A-Za-z]+\p{M}*|\p{L}\p{M}+|\d+(?:\.\d+)?|[^\s]/gu,
      ) ?? [];
    if (!tokens.length || tokens.length > 512) return raw;
    const annotated = tokens.some((token) => token === "\\xrightarrow" || token === "\\xleftarrow");
    let i = 0;
    function take(want?: string) {
      const t = tokens[i++];
      if (!t || (want && t !== want)) fail();
      return t;
    }
    function groupWord() {
      take("{");
      const word = take();
      take("}");
      return word;
    }
    function atom(depth: number): ReactNode {
      if (depth > 16) fail();
      const token = take();
      if (token === "{") {
        const value = row(depth + 1);
        take("}");
        return value;
      }
      if (["}", "^", "_", "&", "$", "\\\\"].includes(token)) fail();
      let value = token;
      if (token.startsWith("\\")) {
        const cmd = token.slice(1);
        if (cmd === "!") return h("mspace", { width: "-0.167em" });
        if (cmd === "xrightarrow" || cmd === "xleftarrow") {
          const arrow = h("mo", { stretchy: "true", minsize: "1.8em" }, cmd === "xrightarrow" ? "⟶" : "⟵");
          let under: ReactNode;
          if (tokens[i] === "[") {
            take("[");
            under = row(depth + 1, true);
            take("]");
          }
          if (tokens[i] !== "{") fail();
          const over = atom(depth + 1);
          return under
            ? h(
                "munderover",
                { className: styles.annotatedArrow, accent: "false", accentunder: "false" },
                arrow,
                under,
                over,
              )
            : h("mover", { className: styles.annotatedArrow, accent: "false" }, arrow, over);
        }
        if (cmd === "begin") {
          const name = groupWord(),
            brackets = matrixTypes.get(name) ?? fail();
          const rows: ReactNode[] = [];
          do {
            if (rows.length) take("\\\\");
            const cells: ReactNode[] = [];
            do {
              if (cells.length) take("&");
              cells.push(h("mtd", null, row(depth + 1)));
            } while (tokens[i] === "&" && cells.length < 20);
            rows.push(h("mtr", null, ...cells));
          } while (tokens[i] === "\\\\" && rows.length < 20);
          take("\\end");
          if (groupWord() !== name) fail();
          const table = h("mtable", null, ...rows);
          return brackets
            ? h("mrow", null, h("mo", null, brackets[0]), table, h("mo", null, brackets[1]))
            : table;
        }
        if (/^(?:d|t)?frac$/.test(cmd)) return h("mfrac", null, atom(depth + 1), atom(depth + 1));
        if (cmd === "sqrt") {
          if (tokens[i] === "[") fail();
          return h("msqrt", null, atom(depth + 1));
        }
        if (accents.has(cmd)) return h("mover", null, atom(depth + 1), h("mo", null, accents.get(cmd)));
        if (/^(?:left|right)$/.test(cmd)) {
          if (!/^(?:[()[\]|]|\\[{}|]|\\[lr]angle)$/.test(tokens[i] ?? "")) fail();
          return atom(depth + 1);
        }
        if (/^(?:cos|sin|tan|exp|log|ln|max|min|lim|det|arg|tanh|softmax)$/.test(cmd))
          return h("mi", { mathvariant: "normal" }, cmd);
        if (/^(?:mathrm|operatorname|text)\{/.test(cmd))
          return h("mtext", null, cmd.slice(cmd.indexOf("{") + 1, -1));
        if (/^(?:mathbf|boldsymbol|mathit|bm)$/.test(cmd))
          return h("mrow", { className: cmd === "mathit" ? styles.italic : styles.bold }, atom(depth + 1));
        if (cmd === "mathcal" || cmd === "mathbb") {
          const word = groupWord();
          if (!/^[A-Z]$/.test(word)) fail();
          const alphabet = cmd === "mathcal" ? "𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵" : "𝔸𝔹ℂ𝔻𝔼𝔽𝔾ℍ𝕀𝕁𝕂𝕃𝕄ℕ𝕆ℙℚℝ𝕊𝕋𝕌𝕍𝕎𝕏𝕐ℤ";
          return h("mi", null, Array.from(alphabet)[word.charCodeAt(0) - 65]);
        }
        value = signs.get(cmd) ?? cleanLatex(token);
        if (!value || value.includes("\\")) fail();
      }
      // Some math fonts paint a combining macron directly on the letter
      // at script sizes. Separate its ink, retaining the original cluster.
      if (/^\p{L}\u0304$/u.test(value))
        return h(
          "mover",
          { accent: "true", "aria-label": value, title: value },
          h("mi", null, value.slice(0, -1)),
          h("mo", null, "¯"),
        );
      return h(
        /^\p{L}/u.test(value) ? "mi" : /^\d/.test(value) ? "mn" : "mo",
        null,
        value === "-" ? "−" : value,
      );
    }
    function row(depth: number, optional = false): ReactNode {
      const items: ReactNode[] = [];
      const fences: { end: string; at: number }[] = [];
      while (i < tokens.length && !["}", "&", "\\\\", "\\end"].includes(tokens[i])) {
        if (optional && tokens[i] === "]") break;
        const token = tokens[i];
        const sum = ["\\sum", "\\prod", "∑", "∏"].includes(tokens[i]);
        let base = atom(depth);
        let lower: ReactNode, upper: ReactNode;
        while (["^", "_", "'", "′"].includes(tokens[i])) {
          const mark = take();
          if (mark === "_") {
            if (lower) fail();
            lower = atom(depth + 1);
          } else {
            if (upper) fail();
            upper = mark === "^" ? atom(depth + 1) : h("mo", null, "′");
          }
        }
        if (lower && upper) base = h(sum ? "munderover" : "msubsup", null, base, lower, upper);
        else if (lower) base = h(sum ? "munder" : "msub", null, base, lower);
        else if (upper) base = h(sum ? "mover" : "msup", null, base, upper);
        items.push(base);
        // Native MathML stretches fences to their entire row. Give each
        // matched pair its own row so it sizes to the enclosed math, not
        // a neighbouring tall arrow. Leave explicit sizing and tables alone.
        if (annotated) {
          const end = fencePairs.get(token);
          if (end) {
            if (fences.length >= 16) fail();
            fences.push({ end, at: items.length - 1 });
          } else if (fences.at(-1)?.end === token) {
            const pair = items.splice(fences.pop()!.at);
            items.push(h("mrow", null, ...pair));
          }
        }
      }
      if (!items.length) fail();
      return h("mrow", null, ...items);
    }
    const parsed = row(0);
    if (i !== tokens.length) fail();
    return h(
      "span",
      { key, className: display ? styles.mathBlock : styles.inlineMath },
      h("math", { display: display ? "block" : "inline" }, parsed),
    );
  } catch {
    return raw;
  }
}

// Providers may mix delimited TeX, bare commands and ordinary prose. Keep
// the prose byte-for-byte, including unsupported or unmatched delimiters.
const fragment =
  /\$\$[^$]+\$\$|\$[^$\n]+\$|\\\(.+?\\\)|\\\[.+?\\\]|\\(?:left|right)(?:\\[{}|]|[()[\]|])|\\[{}|,:;! ]|\\[A-Za-z]+|[\p{Script=Latin}\p{Script=Greek}𝒩]+\p{M}*(?=['′]?[_^])/gu;

// Consume balanced arguments and scripts together. If parsing fails the
// entire span remains copyable, including any nested, recognizable math.
function argumentEnd(text: string, start: number) {
  if (text[start] !== "{") return start;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i + 1;
  }
  return text.length;
}

function inlineEnd(text: string, start: number, arrow: boolean) {
  let end = start;
  if (arrow) {
    while (/\s/.test(text[end] ?? "")) end++;
    if (text[end] === "[") {
      end++;
      while (end < text.length && text[end] !== "]") {
        if (text[end] === "{") end = argumentEnd(text, end);
        else end += text[end] === "\\" ? 2 : 1;
      }
      if (end >= text.length) return text.length;
      end++;
      while (/\s/.test(text[end] ?? "")) end++;
    }
  }
  while (end < text.length) {
    const char = text[end];
    if (char === "{") end = argumentEnd(text, end);
    else if (char === "'" || char === "′") end++;
    else if (char === "_" || char === "^") {
      end++;
      if (text[end] === "{") continue;
      // Keep a plain Unicode accent inside the same script and MathML
      // identifier as its base, even in mixed prose such as f_θ̄.
      const arg = /^(?:\\[A-Za-z]+|[\p{Script=Latin}\p{Script=Greek}\d]+\p{M}*)/u.exec(text.slice(end));
      if (!arg) break;
      end += arg[0].length;
    } else break;
  }
  return end;
}

function isExpression(text: string) {
  // An English phrase can contain a single variable between two words.
  // A command like \theta or \text{blue} isn't evidence of prose.
  const plain = text.replace(/\\(?:text|operatorname|mathrm|begin|end)\{[^{}]*\}|\\[a-z]+/gi, " ");
  return !/\p{Script=Han}/u.test(plain) && (plain.match(/\b[A-Za-z]{3,}\b/g)?.length ?? 0) < 2;
}

export function MathText({
  text,
  formula = false,
  symbol = false,
}: {
  text: string;
  formula?: boolean;
  symbol?: boolean;
}) {
  if ((symbol || formula) && isExpression(text)) {
    if (formula && !text.includes("\\begin{") && text.includes("\n")) {
      const rows = text.split("\n");
      const rendered = rows.map((row, i) => typeset(row, true, i));
      if (rendered.every((row) => typeof row !== "string")) return <>{rendered}</>;
      return text;
    }
    return typeset(text, formula, 0);
  }
  const parts: ReactNode[] = [];
  let i = 0;
  const scan = new RegExp(fragment);
  for (let match; (match = scan.exec(text)); ) {
    const start = match.index;
    const end = /^\\[a-z]+$|^[^\\$]/iu.test(match[0])
      ? inlineEnd(text, scan.lastIndex, /^\\x(?:right|left)arrow$/.test(match[0]))
      : scan.lastIndex;
    parts.push(text.slice(i, start), typeset(text.slice(start, end), false, start));
    scan.lastIndex = i = end;
  }
  parts.push(text.slice(i));
  return <>{parts}</>;
}

// Native option and title elements accept plain text only. Keep unknown
// macros verbatim instead of attempting to flatten a whole expression.
export function plainLabel(raw: string) {
  return raw
    .replace(/\\([{},:;| ])/g, (_, c: string) => signs.get(c) ?? c)
    .replace(/\\(?:wide)?hat\{(\p{L})\}/gu, "$1̂")
    .replace(/\\vec\{(\p{L})\}/gu, "$1⃗")
    .replace(/\\tilde\{(\p{L})\}/gu, "$1̃")
    .replace(/\\(?:mathbf|mathrm|boldsymbol)\{(\p{L}+)\}/gu, "$1")
    .replace(/\\[a-zA-Z]+/g, (s) => signs.get(s.slice(1)) ?? cleanLatex(s))
    .replace(/([_^])\{([\p{L}\d]+)\}/gu, "$1$2")
    .replace(/_(\d+)/g, (_, d: string) => Array.from(d, (digit) => "₀₁₂₃₄₅₆₇₈₉"[+digit]).join(""));
}
