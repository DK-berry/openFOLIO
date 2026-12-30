import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MathText, plainLabel } from "@/components/reader/regions/math-text";
const render = (text: string, formula = true) =>
  renderToStaticMarkup(createElement(MathText, { text, formula }));

describe("bounded reader math typography", () => {
  it("renders fractions, nested limits, accents, Greek and both scripts", () => {
    const html = render(
      "\\vec{h}'_i=\\sigma\\left(\\frac{1}{K}\\sum_{k=1}^{K}\\sum_{j\\in\\mathcal{N}_i}\\alpha_{ij}^{k}\\mathbf{W}^k\\vec{h}_j\\right)",
    );
    for (const piece of [
      "<mover",
      "<mfrac",
      "<munderover",
      "<munder",
      "<msubsup",
      "α",
      "σ",
      "𝒩",
      "∈",
      "∑",
      "′",
    ])
      expect(html).toContain(piece);
    expect(html).not.toContain("\\");
  });
  it.each([
    "h_j^{\\langle t-1 \\rangle}",
    "\\tilde{h}^{\\langle t \\rangle}_j",
    "\\alpha_{ij}^k",
    "α_ij^k",
  ])("groups scripts in %s", (text) => {
    expect(render(text)).toContain("<msubsup");
  });
  it("keeps prose and safe math on both sides of an equation", () => {
    const html = render("按权重 \\alpha_{ij}^k 对 e_ik 和 \\vec{h}_j 求和，得到 \\sigma（示例）。", false);
    expect(html).toContain("按权重");
    expect(html).toContain("（示例）。");
    expect(html.replace(/<[^>]+>/g, "")).not.toMatch(/[\\_^]/);
    expect(html).toContain("σ");
  });
  it("keeps all rows including explicit unreadable cells", () => {
    const html = render(
      "\\boldsymbol{R}_{\\Theta,m}^d=\\begin{pmatrix}\\cos m\\theta_1&-\\sin m\\theta_1\\\\ \\vdots&?\\end{pmatrix}",
    );
    expect(html.match(/<mtr/g)).toHaveLength(2);
    expect(html.match(/<mtd/g)).toHaveLength(4);
    expect(html).toContain("?");
    expect(html).toContain("Θ");
  });
  it.each([
    "x_{a",
    "q^a^b",
    "\\unknown{ab}",
    "\\frac{1}",
    "\\begin{pmatrix}x&z",
    "{".repeat(300) + "z" + "}".repeat(300),
  ])("retains the exact original when unsupported", (text) => {
    expect(render(text).replaceAll("&amp;", "&")).toContain(text);
  });
  it("cannot turn provider output into active elements or anchors", () => {
    const html = render("\\href{https://example.invalid}{<img src=x>}");
    expect(html).not.toMatch(/<img|<a /);
    expect(html).toContain("&lt;img");
  });
});

it("typesets nested labels, transpose and operator names without losing text", () => {
  const html = render("\\text{concat/avg}(\\vec{\\mathbf{a}}^\\top\\text{head}_1)");
  expect(html).toContain("concat/avg");
  expect(html).toContain("⊤");
  expect(html).toContain("head");
  expect(html).not.toContain("\\");
});

it("keeps Greek letters and indices readable in native option elements", () => {
  expect(plainLabel("\\vec{h}'_1")).toBe("h⃗'₁");
  expect(plainLabel("\\alpha_{ij}")).toBe("α_ij");
  expect(plainLabel("\\unknown{z}")).toBe("\\unknown{z}");
});

describe("recorded mixed math from figure explanations", () => {
  it.each([
    String.raw`o → \{Reference Model, Reward Model, Value Model\}`,
    String.raw`\{(A_1, ..., A_G), KL\} → Policy Model`,
    String.raw`x̃ = [Persistent Memory,\, h_t,\, x]`,
    String.raw`\hat{s}_{\text{blue}} \leftrightarrow s_{y,\text{blue}} \; (L_2)`,
    String.raw`target → f_{\bar{\theta}} → s_y`,
    String.raw`输出 \left\{a, b\right\} 与 \(x_i\) \Longleftrightarrow $$u^2$$`,
  ])("typesets both step expressions and inline explanations: %s", (text) => {
    for (const whole of [true, false]) {
      const html = render(text, whole);
      expect(html.replace(/<[^>]+>/g, "")).not.toMatch(/[\\_^]/);
      if (text.includes("blue")) {
        expect(html).toContain("↔");
        expect(html.match(/blue/g)).toHaveLength(2);
        expect(html).toContain("mover");
      }
      if (text.includes("Reference"))
        expect(html.replace(/<[^>]+>/g, "")).toContain("{Reference Model, Reward Model, Value Model}");
    }
  });
  it("keeps unknown or incomplete fragments copyable with no partial typesetting", () => {
    const bad = "请看 \\foo{x_i}{a_j} 和 \\hat{broken_t";
    expect(render(bad, false)).toContain(bad);
    expect(render("x_1 = a\ny_2 = b").match(/display="block"/g)).toHaveLength(2);
    expect(render("x_1 = a\n\\unknown{y_2}")).toContain("x_1 = a\n\\unknown{y_2}");
  });
  it("keeps prose and named model steps inline", () => {
    for (const text of [
      "Pass the token to o_t",
      "Set x_t to zero",
      "Input → f_θ → output",
      "Compare x_i and y_i.",
    ])
      expect(render(text)).not.toContain('display="block"');
  });
});

describe("labelled arrows in reader steps and prose", () => {
  it.each([
    [
      "\\{o_1, \\dots, o_G\\} \\to \\text{Reference Model} \\xrightarrow{KL} \\text{Policy Model}",
      "⟶",
      "KL",
    ],
    ["x_{\\text{context}} \\xrightarrow{f_{\\theta}} s_x", "⟶", "θ"],
    ["x \\xrightarrow{f_\\theta} s", "⟶", "θ"],
    ["y \\xrightarrow{f_{\\bar\\theta}} t", "⟶", "θ"],
    ["A \\xleftarrow[\\hat{z}_2]{x \\xrightarrow{g_\\phi} y} B", "⟵", "φ"],
    ["s_x \\xrightarrow{g_\\phi} \\hat{s}_y", "⟶", "φ"],
    ["x_{\\text{target}} \\xrightarrow{f_{\\bar{\\theta}}} s_y", "⟶", "θ"],
    ["a_i \\xleftarrow[k=1]{f_{\\bar{\\theta}}^j} b", "⟵", "θ"],
    ["A \\xrightarrow[\\text{lower}]{\\hat{x}_{t+1}} B", "⟶", "lower"],
  ])("keeps the arrow direction and label in %s", (source, direction, label) => {
    for (const html of [
      render(source),
      render("Use " + source + " here", false),
      renderToStaticMarkup(createElement(MathText, { text: source, symbol: true })),
    ]) {
      expect(html).not.toContain("\\");
      expect(html).toContain(label);
      expect(html).toContain(">" + direction + "</mo>");
      expect(html).toContain(source.includes("[") ? "<munderover" : "<mover");
    }
  });
  it("keeps both labels in under/over order, even with a nested accent", () => {
    const html = render("步骤 \\xleftarrow [i_1] {\\bar{w}^2} 结束", false);
    expect(html).toMatch(/<munderover[^>]*>.*⟵.*<msub.*i.*1.*<msup.*<mover.*w.*2.*<\/munderover>/);
    expect(html).not.toContain('display="block"');
  });
  it.each([
    "\\xrightarrow{\\unknown{z_i}}",
    "\\xleftarrow[i_t]{broken_1",
    "\\xrightarrow[q_t{z^2}",
    "\\xrightarrow[\\href{bad}{a}]{b_j}",
    "\\xrightarrow{a^}",
  ])("returns malformed or unsupported arrows intact %s", (source) => {
    expect(render("原文 " + source, false)).toContain(source);
    expect(render(source)).toContain(source);
  });
});

describe("combining marks in diagram labels", () => {
  it.each(["f_θ̄", "f_θ̄^2", "f_{θ̄}", "f_θ̂", "f_z̃"])("keeps the mark with its subscript in %s", (source) => {
    const cluster = source.match(/\p{L}\p{M}/u)![0];
    for (const html of [render(source), render("target encoder " + source + " → output", false)]) {
      if (cluster.endsWith("\u0304")) {
        expect(html).toContain('aria-label="' + cluster + '"');
        expect(html).toMatch(/<msub(?:sup)?>.*<mover[^>]*><mi>θ<\/mi><mo>¯<\/mo><\/mover>/);
      } else expect(html).toContain("<mi>" + cluster + "</mi>");
      expect(html).not.toMatch(/<mo>\p{M}/u);
    }
    expect(plainLabel(source)).toBe(source);
  });

  it("keeps marked bases, ordinary Greek variants and prose intact", () => {
    const html = render("节点 z̄_i 和 ρ、ϱ、ε、ϵ", false);
    expect(html).toMatch(/<msub><mover[^>]*><mi>z<\/mi><mo>¯<\/mo><\/mover><mi>i<\/mi><\/msub>/);
    expect(html).toContain(" 和 ρ、ϱ、ε、ϵ");
    expect(render("f_{\\bar{\\theta}}")).toContain("<mover");
  });
});

describe("delimiter sizing alongside annotated arrows", () => {
  it("isolates ordinary fences from a tall sibling without losing the labels", () => {
    const html = render(
      "\\{o_1, \\dots, o_G\\} \\xrightarrow[\\beta D_{KL}]{\\hat{A}_{i,t}} r_{i,t}(\\theta)",
    );
    expect(html).toMatch(/<mrow><mo>\{<\/mo>.*<mo>\}<\/mo><\/mrow><munderover/);
    expect(html).toContain("<mrow><mo>(</mo><mi>θ</mi><mo>)</mo></mrow>");
    expect(html).toContain("⟶");
  });

  it("keeps natural stretching for enclosed fractions, matrices and explicit delimiters", () => {
    const html = render("\\left(\\frac{A}{B}\\right) \\xleftarrow{KL} [(\\frac{x}{y})]");
    expect(html).toContain("<mrow><mo>[</mo><mrow><mo>(</mo><mfrac>");
    expect(html.match(/<mfrac>/g)).toHaveLength(2);
    expect(html).not.toContain('stretchy="false"');
    const matrix = render("\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix} \\xrightarrow{g} (q)");
    expect(matrix).toContain("<mrow><mo>(</mo><mtable>");
    expect(matrix).toContain("<mrow><mo>(</mo><mi>q</mi><mo>)</mo></mrow>");
  });

  it("preserves ordinary math without an annotated arrow and retains unsupported expressions verbatim", () => {
    expect(render("x(\\theta)")).toContain("<mi>x</mi><mo>(</mo><mi>θ</mi><mo>)</mo>");
    const unknown = "\\{x_i\\} \\xrightarrow{\\unlisted{f_θ̄}} (z)";
    expect(render(unknown)).toContain(unknown);
  });
});
