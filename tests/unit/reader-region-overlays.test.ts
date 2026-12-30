import { describe, expect, it } from "vitest";
import { alignedDirections } from "@/components/reader/regions/overlays";

const crop = { x: 0.2, y: 0.3, width: 0.5, height: 0.4 };
const nodes = [
  { text: "h_1", rect: { x: 0.31, y: 0.39, width: 0.04, height: 0.05 } },
  { text: "h_1′", rect: { x: 0.57, y: 0.39, width: 0.04, height: 0.05 } },
];
const local = {
  nodes,
  edges: [
    {
      from: 0,
      to: 1,
      points: [
        [0.35, 0.43],
        [0.57, 0.43],
      ] as [number, number][],
      dashed: true,
      parallel: [
        {
          points: [
            [0.35, 0.41],
            [0.57, 0.41],
          ] as [number, number][],
        },
      ],
    },
  ],
};
const ai = {
  nodes: [nodes[0], { ...nodes[1], text: "h'_1" }],
  edges: [
    {
      from: 0,
      to: 1,
      points: [
        [0.34, 0.42],
        [0.58, 0.42],
      ] as [number, number][],
    },
  ],
};
describe("AI overlays on the original crop", () => {
  it("keeps PDF arrowheads, dashes and parallel branches for matching labelled endpoints", () => {
    const graph = alignedDirections(ai, local, crop);
    expect(graph.edges[0]).toMatchObject({ ...local.edges[0], pdfPath: true });
    expect(ai.edges[0].points[0][1]).toBe(0.42);
  });
  it("does not borrow a reversed, ambiguous or neighbouring panel's path", () => {
    for (const g of [
      { ...local, edges: [{ ...local.edges[0], from: 1, to: 0 }] },
      { ...local, nodes: [...nodes, nodes[1]] },
      { ...local, nodes: [nodes[0], { ...nodes[1], rect: { ...nodes[1].rect, y: 0.55 } }] },
    ]) {
      expect(alignedDirections(ai, g, crop).edges[0]).toEqual(ai.edges[0]);
    }
  });
});

it("groups repeated model directions and uses printed paths, without changing raw output", () => {
  const input = {
    nodes: [
      { ...nodes[0], text: "\\vec{h}_1" },
      { ...nodes[1], text: "\\vec{h}'_1" },
    ],
    edges: [
      ai.edges[0],
      {
        ...ai.edges[0],
        points: [
          [0.34, 0.425],
          [0.58, 0.425],
        ] as [number, number][],
      },
    ],
  };
  const graph = alignedDirections(input, local, crop);
  expect(graph.edges).toHaveLength(1);
  expect(graph.edges[0]).toMatchObject({ ...local.edges[0], pdfPath: true });
  const estimated = alignedDirections(input, undefined, crop);
  expect(estimated.edges[0].parallel?.[0].points).toEqual(input.edges[1].points);
  expect(estimated.edges[0].pdfPath).toBeUndefined();
  expect(input.edges).toHaveLength(2);
});
