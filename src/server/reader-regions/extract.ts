import type {
  ReadingRegion,
  RegionRequest,
  SourceMark,
  RegionRect,
  RegionEvidence,
  RegionKind,
} from "@/shared/reader-regions";
import { bottom, contains, cx, cy, lines, paragraphs, union, within, type PhysicalLayout } from "./layout";
import { readTable, tableBounds } from "./table";
import { formulas, formulaData } from "./formula";
import { formulaEvidence } from "./formula-evidence";
import { readGraph } from "./graph";

const prefix =
  /^(Fig(?:ure)?\.?|Table|Tab\.?|图|表)\s*([A-Z]?\d{1,3}[a-z]?|[IVX]{1,5})(?=\s*[.:：。|｜]|$)/i;
function anchors(layout: PhysicalLayout) {
  const labels: SourceMark[] = [];
  const rows = lines(layout.runs);
  const left = lines(layout.runs.filter((p) => cx(p.rect) < 0.5));
  const right = lines(layout.runs.filter((p) => cx(p.rect) >= 0.5));
  for (const row of rows) {
    if (row.parts.length > 256) continue;
    for (const [i, part] of row.parts.entries()) {
      if (labels.length >= 16) break;
      if (!/^(?:Fig|Tab|图|表)/i.test(part.text)) continue;
      const text = [part.text];
      const group = [part.rect];
      for (const sibling of row.parts.slice(i + 1, i + 65)) {
        const prev = group.at(-1)!;
        if (sibling.rect.x - prev.x - prev.width > 0.027) break;
        group.push(sibling.rect);
        text.push(sibling.text);
      }
      if (!prefix.test(text.join(" "))) continue;
      const rect = union(group);
      const caption = [text.join(" ")];
      let length = caption[0].length;
      if (length > 2400) continue;
      const continuation: SourceMark[] = [];
      const following = rect.x >= 0.5 ? right : rect.x + rect.width <= 0.5 ? left : rows;
      for (const row of following) {
        const previous = continuation.at(-1)?.rect ?? rect;
        if (row.rect.y < bottom(previous) - 0.002) continue;
        if (
          Math.abs(row.rect.height - rect.height) > rect.height * 0.21 ||
          row.rect.y - bottom(previous) > 0.005 ||
          Math.abs(row.rect.x - rect.x) > 0.01 ||
          row.rect.width > rect.width + 0.025 ||
          (row.text.length < 16 && !/[.。!?！？]$/.test(row.text)) ||
          prefix.test(row.text) ||
          previous.width < rect.width * 0.76
        )
          break;
        // Bound the work without cutting a word or a Unicode character.
        // The model request retains its separate, smaller evidence limit.
        length += 1 + row.text.length;
        if (continuation.length === 20 || length > 2400) {
          caption.push("…");
          break;
        }
        continuation.push(row);
        caption.push(row.text);
      }
      labels.push({
        text: caption.join("\n"),
        rect: union([rect, ...continuation.map((row) => row.rect)]),
      });
    }
    if (labels.length >= 16) break;
  }
  return labels;
}

type Proposal = { kind: RegionKind; rect: RegionRect; label?: SourceMark; caption?: string };
function propose(layout: PhysicalLayout) {
  const { runs, shapes } = layout,
    labels = anchors(layout);
  const out: Proposal[] = [];
  for (const label of labels.filter((l) => /^(?:Tab|表)/i.test(l.text))) {
    const rect = tableBounds(layout, label);
    if (rect) out.push({ kind: "table", rect, label });
  }
  const frames = shapes
    .filter(
      (s) => (s.type === "form" || s.type === "image") && s.rect.width > 0.075 && s.rect.height > 0.035,
    )
    .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);
  // A PDF form may wrap the entire text layer (including equations).
  // Preserve full-sheet scanned images, which have no such text evidence.
  const textPage = runs.filter((p) => p.text.length > 24 && p.rect.width > 0.2).length >= 4;
  for (const { rect, type } of frames.slice(0, 50)) {
    if (type === "form" && textPage && rect.width > 0.85 && rect.height > 0.85) continue;
    if (out.some((o) => within(o.rect, rect))) continue;
    const label = labels
      .filter(
        (l) =>
          !/^Tab|^表/i.test(l.text) &&
          l.rect.y >= bottom(rect) - 0.007 &&
          l.rect.y - bottom(rect) < 0.1 &&
          Math.abs(cx(l.rect) - cx(rect)) < 0.35,
      )
      .sort((a, b) => a.rect.y - b.rect.y)[0];
    if (!label && rect.width * rect.height < 0.026) continue;
    const sub = runs.find(
      (r) =>
        /^\([a-z]\)/i.test(r.text) &&
        r.rect.y > bottom(rect) &&
        r.rect.y - bottom(rect) < 0.025 &&
        Math.abs(cx(r.rect) - cx(rect)) < 0.04,
    );
    out.push({ kind: "figure", rect: union([rect], 0.004), label, caption: sub?.text });
  }
  for (const l of labels.filter((l) => !/^(?:Tab|表)/i.test(l.text) && !out.some((o) => o.label === l))) {
    const band = shapes.filter(
      (s) => s.type !== "form" && bottom(s.rect) <= l.rect.y + 0.005 && l.rect.y - bottom(s.rect) < 0.28,
    );
    const above = band.filter((s) => Math.abs(cx(l.rect) - cx(s.rect)) < Math.max(0.16, l.rect.width / 2));
    if (above.length < 4) continue;
    // A short caption can end halfway through the last connector. Include
    // its arrowhead and destination without widening into another column.
    const bounds = union(
      above.map((s) => s.rect),
      0.016,
    );
    const ends = band
      .filter((s) => s.type === "tip" && within(bounds, s.rect))
      .slice(0, 220)
      .flatMap((s) => s.points?.slice(0, 1) ?? []);
    const targets = band.filter(
      (s) =>
        (s.type === "box" || s.type === "round") && ends.some(([x, y]) => contains(s.rect, x, y, 0.012)),
    );
    const artwork = union([...above, ...targets].map((s) => s.rect));
    const margin = union([artwork], 0.038);
    // Free endpoint labels and subscripts may sit outside the vector paths.
    // Include short runs but stop before the caption, prose and column gutter.
    const fringe = runs.filter(
      (m) =>
        within(margin, m.rect) &&
        (!/^\d+$/.test(m.text) || m.rect.y >= artwork.y - 0.016) &&
        bottom(m.rect) < l.rect.y &&
        m.text.length <= 14 &&
        !/\p{L}{3,}\s+\p{L}{3,}/u.test(m.text) &&
        m.rect.width < 0.1 &&
        !(artwork.x > 0.5 && m.rect.x < 0.5) &&
        !(artwork.x + artwork.width < 0.5 && cx(m.rect) > 0.5),
    );
    out.push({
      kind: "figure",
      rect: union([artwork, ...fringe.map((m) => m.rect)], 0.006),
      label: l,
    });
  }
  for (const mark of formulas(runs, shapes)) {
    if (!out.some((o) => within(o.rect, mark.rect)))
      out.push({ kind: "formula", rect: mark.rect, caption: mark.text });
  }
  const ordered = out.sort((a, b) =>
    a.label && a.label === b.label ? a.rect.x - b.rect.x : a.rect.y - b.rect.y || a.rect.x - b.rect.x,
  );
  // In two-column and side-by-side layouts use the printed order of equation
  // numbers, while leaving the positions of intervening figures and tables unchanged.
  const eqOrder = (caption?: string) => {
    const m = /^\((\d+)([a-z]?)\)$/.exec(caption ?? "");
    return m ? [parseInt(m[1], 10), m[2]] as const : null;
  };
  const numbered = ordered.filter((o) => o.kind === "formula" && eqOrder(o.caption) !== null);
  const sorted = [...numbered].sort((a, b) => {
    const [na, sa] = eqOrder(a.caption)!;
    const [nb, sb] = eqOrder(b.caption)!;
    return na - nb || sa.localeCompare(sb);
  });
  return ordered.map((o) => (numbered.includes(o) ? sorted.shift()! : o)).slice(0, 24);
}

// A page may compare several systems with reused symbols. Restrict model
// evidence to the corresponding named section, including the continuation
// on a later page. If names cannot be resolved, use only printed arrows.
function panelText(
  layout: PhysicalLayout,
  all: Proposal[],
  caption: string | undefined,
  label: SourceMark | undefined,
  context: RegionEvidence[],
) {
  if (!label || !caption) return context;
  const siblings = all.filter((o) => o.kind === "figure" && o.label === label && o.caption);
  if (siblings.length < 2) return context;
  const order = (page: number, r: RegionRect) => page * 2 + (cx(r) > 0.5 ? 1 : 0) + r.y;
  const sections = siblings
    .flatMap((o) => {
      const title = o.caption!.replace(/^\([a-z]\)\s*/i, "").replace(/[.。]$/, "");
      const headings = layout.context.flatMap(({ page, runs }) =>
        runs
          .filter((m) => m.text.length > 10 && title.endsWith(m.text) && m.text.length > title.length * 0.5)
          .map((m) => order(page, m.rect)),
      );
      return headings.length === 1 ? [{ start: headings[0], caption: o.caption }] : [];
    })
    .sort((a, b) => a.start - b.start);
  const current = sections.findIndex((s) => s.caption === caption);
  if (current === -1) return [];
  const lower = sections[current].start,
    upper = sections[current + 1]?.start ?? Infinity;
  return context.filter((e) => order(e.page, e.rect) >= lower && order(e.page, e.rect) < upper);
}

export function extractRegions(
  layout: PhysicalLayout,
  request: Pick<RegionRequest, "rect" | "kind">,
): ReadingRegion[] {
  const { page, runs, shapes } = layout;
  const all = propose(layout);
  let entries = all;
  if (request.rect) {
    const rect = request.rect;
    const overlap = (r: RegionRect) => {
      const width = Math.min(r.x + r.width, rect.x + rect.width) - Math.max(r.x, rect.x);
      const height = Math.min(bottom(r), bottom(rect)) - Math.max(r.y, rect.y);
      const area = Math.max(0, width) * Math.max(0, height);
      return area / (r.width * r.height + rect.width * rect.height - area);
    };
    const found = entries
      .filter((o) => within(o.rect, rect) || overlap(o.rect) > 0.4)
      .sort((a, b) => overlap(b.rect) - overlap(a.rect))[0];
    const sample = runs.filter((r) => within(rect, r.rect));
    const kind =
      request.kind ??
      found?.kind ??
      (readTable(sample) ? "table" : sample.some((p) => /[=≈∑∫]/.test(p.text)) ? "formula" : "figure");
    entries = [{ ...(found?.kind === kind ? found : {}), rect, kind }];
  } else if (request.kind) entries = entries.filter((o) => o.kind === request.kind);
  const formulaSources = entries.some((e) => e.kind === "formula") ? formulaEvidence(layout) : [];
  const otherSources = entries.some((e) => e.kind !== "formula") ? paragraphs(layout) : [];
  return entries.map(({ rect, kind, label, caption }, i) => {
    const context = kind === "formula" ? formulaSources : otherSources;
    const sample = runs.filter((r) => within(rect, r.rect));
    const nearby: RegionEvidence[] = context
      .filter((e) => e.page === page && !within(rect, e.rect) && !within(e.rect, rect))
      .sort(
        (a, b) =>
          Math.hypot(cx(a.rect) - cx(rect), cy(a.rect) - cy(rect)) -
          Math.hypot(cx(b.rect) - cx(rect), cy(b.rect) - cy(rect)),
      )
      .slice(0, 4);
    const evidence = label ? [{ ...label, page }, ...nearby] : nearby;
    const base = {
      id: [page, kind, i, rect.x.toFixed(4), rect.y.toFixed(4)].join("-"),
      rect,
      kind,
      caption: [caption, label?.text].filter(Boolean).join(" · "),
      evidence,
      text: lines(sample)
        .map((row) => row.text)
        .join("\n")
        .slice(0, 2400),
    };
    if (kind === "table") return { ...base, table: readTable(sample, true) };
    if (kind === "formula") return { ...base, ...formulaData(sample, rect, context, page, shapes) };
    const local = panelText(layout, all, caption, label, context).filter(
      (e) => e.page !== page || !within(rect, e.rect),
    );
    const localShapes = shapes.filter((s) => within(rect, s.rect));
    const graph = readGraph(sample, localShapes, local);
    const rasterFigure =
      !graph &&
      localShapes.some((s) => s.type === "image") &&
      !localShapes.some((s) => s.type === "tip");
    return {
      ...base,
      graph,
      ...(rasterFigure ? { rasterFigure: true } : {}),
    };
  });
}
