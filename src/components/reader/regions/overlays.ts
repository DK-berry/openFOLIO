import type { FlowGraph, RegionRect } from "@/shared/reader-regions";

// Match exactly one labelled node near the same place in the crop. Never
// transfer a path from another panel, the reverse direction, or a text inference.
function spelling(text: string) {
  return text
    .normalize()
    .replace(/⃗/gu, "")
    .replace(/[₀-₉]+/gu, (s) => "_" + Array.from(s, (d) => "₀₁₂₃₄₅₆₇₈₉".indexOf(d)).join(""))
    .replace(/\\(?:vec|mathbf)\{(\p{L})\}/gu, "$1")
    .replace(/_\{([a-zA-Z0-9]+)\}/g, "_$1")
    .replace(/'/g, "′")
    .replace(/^(\p{L})′_(\d+)$/u, "$1_$2′");
}

export function groupedPaths(ai: FlowGraph) {
  const edges: FlowGraph["edges"] = [];
  for (const edge of ai.edges) {
    const earlier = edges.find((e) => e.from === edge.from && e.to === edge.to);
    if (earlier && edge.points) {
      earlier.parallel = [...(earlier.parallel ?? []), { points: edge.points, dashed: edge.dashed }];
    } else edges.push({ ...edge });
  }
  return edges;
}

export function alignedDirections(ai: FlowGraph, pdf: FlowGraph | undefined, crop: RegionRect): FlowGraph {
  const edges = groupedPaths(ai);
  if (!pdf) return { ...ai, edges };
  const ids = ai.nodes.map(({ text, rect: r }) => {
    const hits = pdf.nodes.flatMap((n, i) => {
      const s = n.rect;
      if (/^[○◇]/.test(n.text) || spelling(n.text) !== spelling(text)) return [];
      const x = (s.x + s.width / 2 - r.x - r.width / 2) / crop.width;
      const y = (s.y + s.height / 2 - r.y - r.height / 2) / crop.height;
      return Math.hypot(x, y) < 0.045 ? [i] : [];
    });
    return hits.length === 1 ? hits[0] : undefined;
  });
  return {
    ...ai,
    edges: edges.map((e) => {
      const from = ids[e.from],
        to = ids[e.to];
      if (
        from === undefined ||
        to === undefined ||
        ids.indexOf(from) !== ids.lastIndexOf(from) ||
        ids.indexOf(to) !== ids.lastIndexOf(to)
      )
        return e;
      const match = pdf.edges.filter(
        (p) => !p.evidence && p.points?.length && p.from === from && p.to === to,
      );
      if (match.length !== 1) return e;
      const { points, dashed, parallel } = match[0];
      return { ...e, points, dashed, parallel, pdfPath: true };
    }),
  };
}
