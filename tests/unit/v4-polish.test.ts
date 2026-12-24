import { describe, expect, it } from "vitest";
import {
  computeScholarGraphLayout,
  MIN_NODE_SPACING,
  truncateScholarLabel,
  type GraphLayoutNode,
} from "@/components/scholars/scholar-graph-layout";

function minPairwiseDistance(positions: Record<string, { x: number; y: number }>) {
  const pts = Object.values(positions);
  let min = Infinity;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y);
      if (d < min) min = d;
    }
  }
  return min;
}

describe("Scholar graph concentric-cluster layout", () => {
  const seededNodes: GraphLayoutNode[] = Array.from({ length: 20 }, (_, idx) => ({
    id: `seed-${idx}`,
    openAlexId: "A" + (1000 + idx),
    displayName: "Example Author " + idx,
    group: idx % 2 ? "primary" : "general",
    followedAt: idx % 2 ? "2026-12-15T00:00:00.000Z" : null,
    citedByCount: idx * 50,
  }));

  it("produces deterministic zero-overlap positions for 20 seeded scholars with 0 edges", () => {
    const first = computeScholarGraphLayout(seededNodes, []);
    const second = computeScholarGraphLayout(seededNodes, []);
    expect(first).toEqual(second);

    expect(minPairwiseDistance(first.positions)).toBeGreaterThanOrEqual(
      MIN_NODE_SPACING - 0.1,
    );

    for (const p of Object.values(first.positions)) {
      expect(p.x).toBeGreaterThanOrEqual(60);
      expect(p.x).toBeLessThanOrEqual(first.width - 60);
      expect(p.y).toBeGreaterThanOrEqual(50);
      expect(p.y).toBeLessThanOrEqual(first.height - 60);
    }
  });

  it("places connected components in the focal center and keeps 35 nodes collision-free", () => {
    const harvested: GraphLayoutNode[] = Array.from({ length: 15 }, (_, i) => ({
      id: `harvest-${i}`,
      openAlexId: `A9900000${i}`,
      displayName: `Harvested Researcher Name Long ${i}`,
      group: i % 2 === 0 ? "primary" : "general",
      followedAt: null,
      citedByCount: 500 + i * 25,
    }));
    const allNodes = [...seededNodes, ...harvested];
    const edges = [
      { source: "seed-0", target: "seed-1", weight: 4 },
      { source: "seed-1", target: "seed-2", weight: 2 },
      { source: "seed-5", target: "seed-6", weight: 7 },
    ];

    const layout = computeScholarGraphLayout(allNodes, edges);
    expect(minPairwiseDistance(layout.positions)).toBeGreaterThanOrEqual(
      MIN_NODE_SPACING - 0.1,
    );

    const cx = layout.width / 2;
    const cy = layout.height / 2;
    const connectedIds = new Set(["seed-0", "seed-1", "seed-2", "seed-5", "seed-6"]);
    const connectedAvgRadius =
      [...connectedIds].reduce((acc, id) => {
        const p = layout.positions[id]!;
        return acc + Math.hypot(p.x - cx, p.y - cy);
      }, 0) / connectedIds.size;

    const outerAvgRadius =
      harvested.reduce((acc, n) => {
        const p = layout.positions[n.id]!;
        return acc + Math.hypot(p.x - cx, p.y - cy);
      }, 0) / harvested.length;

    expect(connectedAvgRadius).toBeLessThan(outerAvgRadius);
  });

  it("truncates long scholar names to fit the graph label", () => {
    expect(truncateScholarLabel("Sample Author")).toBe("Sample Author");
    expect(truncateScholarLabel("Example Author One")).toBe("Example Author O…");
  });
});
