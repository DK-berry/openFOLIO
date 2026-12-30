import { sourceSpelling } from "@/shared/reader-regions";
import type { FlowEdge, FlowGraph } from "@/shared/reader-regions";

// A skip connection must not hide intermediate operations. Walk only known
// edges and bound the search even when a diagram contains feedback loops.
export function tracePath(count: number, edges: FlowEdge[], start?: number, end?: number) {
  const incoming = new Set(edges.map((e) => e.to));
  const roots = Array.from({ length: count }, (_, i) => i).filter((i) => !incoming.has(i));
  let longest: number[] = [];
  let budget = 4000;
  const visit = (path: number[]) => {
    if (--budget < 0 || path.length > 80) return;
    const last = path.at(-1)!;
    if ((end === undefined || end === last) && path.length > longest.length) longest = path;
    if (end === last) return;
    for (const { from, to } of edges) {
      if (budget <= 0) break;
      if (from !== last || path.includes(to) || to < 0 || to >= count) continue;
      visit([...path, to]);
    }
  };
  if (count) for (const root of start !== undefined ? [start] : roots.length ? roots : [0]) visit([root]);
  return longest;
}

// A second input carrying the original input plus feedback is a distinct
// phase, not another arrow. Require both a text transition and a named
// prediction sink before offering a combined walkthrough.
export function walk(graph: FlowGraph, start?: number) {
  const { nodes, edges, transition } = graph;
  let primary = tracePath(nodes.length, edges, start);
  if (start === undefined && /^[○◇]/.test(nodes[primary[0]]?.text)) {
    // Prefer a labelled input when a figure has several independent panels.
    const incoming = new Set(edges.map((e) => e.to));
    const named = nodes
      .map((n, i) => ({ i, text: n.text }))
      .filter((n) => !incoming.has(n.i) && !/^[○◇]/.test(n.text));
    for (const { i } of named.slice(0, 8)) {
      const candidate = tracePath(nodes.length, edges, i);
      if (candidate.length >= primary.length) {
        primary = candidate;
        break;
      }
    }
  }
  if (start !== undefined || !transition) return { path: primary };
  const compound = nodes.findIndex((n) => /^\(.+[,，].+\)$/.test(n.text));
  if (compound === -1) return { path: primary };
  const lead = nodes[compound].text.slice(1).split(/[,，]/)[0].trim();
  const input = nodes.findIndex((n) => n.text === lead);
  const sink = nodes.findIndex(
    (n, i) =>
      !edges.some((e) => e.from === i) && /probability|predict|预测|概率/i.test(n.evidence?.text ?? ""),
  );
  if (input < 0 || sink < 0 || !transition.text.includes(sourceSpelling(lead))) return { path: primary };
  const read = tracePath(nodes.length, edges, input, sink);
  const write = tracePath(nodes.length, edges, compound);
  if (read.length < 2 || write.length < 2 || read.some((i) => write.includes(i))) return { path: primary };
  return { path: [...read, ...write], switchAt: read.length };
}

// Walk backwards through operator marks only. The result states which
// labels enter a merge, never an algebraic expansion of an unseen equation.
export function inputBranches(graph: FlowGraph, target: number) {
  const operator = (id: number) => /^[×+∑⊕⊙]$/.test(graph.nodes[id]?.text);
  const incoming = (id: number) => graph.edges.filter((e) => e.to === id && !e.evidence).map((e) => e.from);
  const sources = incoming(target);
  if (!sources.some(operator)) return [];
  const roots = sources.length === 1 ? incoming(sources[0]) : sources;
  return roots
    .slice(0, 8)
    .map((root) => {
      const labels = new Set<string>();
      const visited = new Set([target, ...(sources.length === 1 ? sources : [])]);
      function collect(id: number) {
        if (visited.has(id) || visited.size > 48 || labels.size >= 8) return;
        visited.add(id);
        if (!operator(id)) labels.add(graph.nodes[id].text);
        else for (const from of incoming(id)) collect(from);
      }
      collect(root);
      return [...labels].join(", ");
    })
    .filter(Boolean);
}
