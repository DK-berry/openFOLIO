import { expect, it } from "vitest";
import { freezeRecent } from "@/server/research/assistant/selection";
import { groupQuestions } from "@/server/research/assistant/questions";
import { verifyEvidence, type LocalMaterial } from "@/server/research/assistant/evidence";
import { validateGroups } from "@/server/research/assistant/plan";

const sample = [
  [
    "Predicting river discharge with neural networks",
    "We aim to predict river discharge using measurements from upstream gauges.",
  ],
  [
    "Forecasting river discharge from seasonal rainfall",
    "Our goal is to forecast river discharge during the monsoon season.",
  ],
  [
    "Detecting faults with neural networks",
    "This study uses neural networks to detect faults in industrial motors.",
  ],
  [
    "Measuring river discharge with neural networks",
    "We measure river discharge in a laboratory with neural networks.",
  ],
  ["Detecting faults in turbines", "We detect faults by observing vibration changes in turbines."],
  ["River discharge forecasting", ""],
  ["Detecting faults with neural networks", "A generic baseline is also available online."],
];
function fixture(rows = sample, namespace = "p") {
  const saved = rows.map(([title], i) => ({
    id: namespace + i,
    title,
    stamp: "a".repeat(64),
    readStatus: "unread" as const,
    createdAt: "2025-04-04T08:00:00Z",
  }));
  const snapshot = freezeRecent("s", saved, Date.parse("2025-04-04T09:00Z"));
  const docs: LocalMaterial[] = saved.map(({ id, stamp }, i) => ({
    libraryScope: "s",
    paperId: id,
    stamp,
    abstract: rows[i][1],
    pages: [],
  }));
  return { snapshot, docs };
}
it("groups by the research objective, not by shared methods, title or arbitrary identifiers", () => {
  const { snapshot, docs } = fixture();
  const result = groupQuestions(snapshot, docs);
  expect(validateGroups(snapshot, result.groups)).toEqual(result.groups);
  const members = result.groups.filter((g) => g.id !== "review").map((g) => g.paperIds.sort());
  expect(members).toHaveLength(2);
  expect(members).toContainEqual(["p0", "p1"]);
  expect(members).toContainEqual(["p2", "p4"]);
  expect(result.groups.find((g) => g.id === "review")?.paperIds.sort()).toEqual(["p3", "p5", "p6"]);
  for (const row of result.assignments.filter((a) => a.groupId !== "review")) {
    expect(
      verifyEvidence(
        snapshot,
        docs.find((d) => d.paperId === row.paperId),
        row.source,
      ),
    ).toEqual(row.source);
  }
  const reversed = fixture(sample.toReversed(), "opaque");
  const again = groupQuestions(reversed.snapshot, reversed.docs.toReversed());
  function byQuestion(groups: typeof result.groups, set: typeof snapshot) {
    return Object.fromEntries(
      groups.map((g) => [
        g.question,
        g.paperIds.map((id) => set.papers.find((p) => p.id === id)!.title).sort(),
      ]),
    );
  }
  expect(byQuestion(again.groups, reversed.snapshot)).toEqual(byQuestion(result.groups, snapshot));
});
it("uses verified body text, quarantines mismatches and retains unsupported records", () => {
  const { snapshot, docs } = fixture(sample.slice(0, 2));
  const second = {
    ...docs[1],
    abstract: null,
    pdfSha256: "b".repeat(64),
    pages: [{ page: 2, text: sample[1][1] }],
  };
  const result = groupQuestions(snapshot, [docs[0], second]);
  expect(result.assignments[1].source).toMatchObject({ sourceKind: "pdf_quote", page: 2 });
  for (const invalid of [
    { libraryScope: "b" },
    { stamp: "f".repeat(64) },
    { pdfSha256: undefined },
    { pages: [] },
  ]) {
    const review = groupQuestions(snapshot, [docs[0], { ...second, ...invalid }]);
    expect(review.groups).toMatchObject([{ id: "review", paperIds: ["p0", "p1"] }]);
    expect(review.assignments[1].source).toBeNull();
  }
  expect(() => groupQuestions(snapshot, [docs[0], docs[0]])).toThrow("AMBIGUOUS_SOURCE");
  expect(groupQuestions(fixture([]).snapshot, []).groups).toEqual([]);
});
it("handles a Chinese objective without a language model", () => {
  const { snapshot, docs } = fixture([
    ["预测港口拥堵", "本研究旨在预测港口拥堵，主要根据船舶到达时刻和码头吞吐量进行分析。"],
    ["预测港口拥堵的另一途径", "我们根据天气情况和航运计划预测港口拥堵。"],
  ]);
  const result = groupQuestions(snapshot, docs, "zh-CN");
  expect(result.groups).toHaveLength(1);
  expect(result.groups[0].question).toContain("港口");
  expect(result.groups[0].id).not.toBe("review");
});

it("does not merge adjective fragments, shared techniques, negated objectives or interleaved columns", () => {
  const { snapshot, docs } = fixture([
    [
      "Detecting multi-level fractures with image-based networks",
      "We detect multi-level fractures using image-based networks.",
    ],
    [
      "Detecting multi-source signals with image-based networks",
      "We detect multi-source signals using image-based networks.",
    ],
    [
      "Detecting coastal storms",
      "We do not detect coastal storms, as the land sensors are too far away.",
    ],
    [
      "Detecting coastal storms",
      "We detect coastal storms using pressure observations from floating buoys.",
    ],
    ["Detecting coastal storms", ""],
  ]);
  docs[4] = {
    ...docs[4],
    pdfSha256: "f".repeat(64),
    pages: [
      {
        page: 1,
        text: "We detect coastal        storms in mountainous zones.\nWater droplets          Another column begins.",
      },
    ],
  };
  const result = groupQuestions(snapshot, docs);
  expect(result.groups).toMatchObject([{ id: "review", paperIds: ["p0", "p1", "p2", "p3", "p4"] }]);
  expect(result.assignments[2].source).toBeNull();
  expect(result.assignments[4].source).toBeNull();
});

it("does not confuse the participant or a shared device abbreviation with a common outcome", () => {
  const { snapshot, docs } = fixture([
    ["Measuring fuel use in UAVs", "We measure fuel use in UAVs during ascent."],
    ["Measuring vibration in UAVs", "We measure vibration in UAVs during takeoff."],
    ["Improving hospital workflow with agents", "We improve hospital workflow with mobile agents."],
    [
      "Improving bandwidth requirements for agents",
      "We improve bandwidth requirements for independent agents.",
    ],
  ]);
  expect(groupQuestions(snapshot, docs).groups).toMatchObject([
    { id: "review", paperIds: ["p0", "p1", "p2", "p3"] },
  ]);
});
it("retains traceable purpose statements even when no problem verb is recognized", () => {
  const { snapshot, docs } = fixture([
    [
      "Green roofs and temperature",
      "In this paper, we present a study of green roofs and temperature.",
    ],
  ]);
  const { groups, assignments } = groupQuestions(snapshot, docs);
  expect(groups[0].id).toBe("review");
  expect(assignments[0]).toMatchObject({
    reason: "unclear_objective",
    source: { sourceKind: "abstract", paperId: "p0" },
  });
});

it("does not treat titles in headers, work by others or a common test setting as a research aim", () => {
  const { snapshot, docs } = fixture([
    ["Can we detect fog?", ""],
    ["Detecting fog outdoors", "We detect fog using an optical sensor."],
    ["Detecting fog at scale", "Other approaches aim to detect fog in winter conditions."],
    ["Measuring noise on rural farms", "We measured noise on rural farms in April."],
    ["Measuring traffic on rural farms", "We measured traffic on rural farms in August."],
  ]);
  docs[0] = {
    ...docs[0],
    pdfSha256: "f".repeat(64),
    pages: [{ page: 1, text: "Proceedings of the Example Society, 2025 Can we detect fog?" }],
  };
  expect(groupQuestions(snapshot, docs).groups).toMatchObject([
    { id: "review", paperIds: ["p0", "p1", "p2", "p3", "p4"] },
  ]);
});

it("recognizes nominal aims and final objectives without merging instruments or partial noun phrases", () => {
  const { snapshot, docs } = fixture([
    [
      "Tidal range estimates",
      "The primary objective is accurate estimation of tidal range along the coast.",
    ],
    ["Measuring tidal range", "Our objective is to measure tidal range at depth."],
    [
      "Air pressure and runway closure prediction",
      "We measure air pressure to predict runway closures in winter.",
    ],
    ["Runway closure forecasts", "Our goal is to forecast runway closures at night."],
    [
      "Air pressure and crop yield prediction",
      "We measure air pressure to predict crop yields during drought.",
    ],
    ["Predicting coastal erosion", "We forecast coastal erosion during storms."],
    ["Predicting coastal flooding", "We forecast coastal flooding during storms."],
    ["Tidal range estimation", "Previous studies aimed to estimate tidal range along the coast."],
  ]);
  const result = groupQuestions(snapshot, docs);
  const answers = result.groups.filter((g) => g.id !== "review");
  expect(answers.map((g) => g.paperIds.sort())).toEqual(
    expect.arrayContaining([
      ["p0", "p1"],
      ["p2", "p3"],
    ]),
  );
  expect(answers).toHaveLength(2);
  expect(result.assignments.find((a) => a.paperId === "p7")?.source).toBeNull();
  expect(result.assignments.find((a) => a.paperId === "p4")?.focus?.object).toMatch(/crop yield/);
});

it("retains both sides of a relationship instead of merging different causes or reversed effects", () => {
  const { snapshot, docs } = fixture([
    ["Salinity and coral growth", "How does salinity affect coral growth?"],
    ["Salinity and coral growth", "We investigate the effect of salinity on coral growth."],
    ["Temperature and coral growth", "How does temperature affect coral growth?"],
    ["Salinity and coral growth", "How does coral growth affect salinity?"],
  ]);
  const result = groupQuestions(snapshot, docs);
  const groups = result.groups.filter((g) => g.id !== "review");
  expect(groups).toHaveLength(1);
  expect(groups[0].paperIds.sort()).toEqual(["p0", "p1"]);
  expect(groups[0].question).toMatch(/salinity.*coral growth/i);
  expect(groupQuestions(snapshot, docs, "zh-CN").groups[0].question).toContain("影响");
});

it("does not quote a benefit attributed to other work or join fragments of separate clauses", () => {
  const { snapshot, docs } = fixture([
    ["Estimating reef loss", "Our aim is to estimate reef loss at lower depths."],
    [
      "Estimating reef loss",
      "Earlier studies estimate reef loss, whereas we examine soil moisture.",
    ],
    ["Estimating reef loss", "We describe recent reef loss. Our measurements concern salinity."],
    [
      "Estimating reef loss",
      "We introduce a measurement pipeline for collecting records of reef loss.",
    ],
  ]);
  expect(groupQuestions(snapshot, docs).groups).toMatchObject([{ id: "review" }]);
});

it("links declared passive aims and coordinated targets but leaves generic motivation for review", () => {
  const { snapshot, docs } = fixture([
    ["Bus arrival prediction", "A new procedure for predicting bus arrivals is presented here."],
    [
      "Predicting bus arrivals and measuring queue length",
      "We predict bus arrivals and measure queue length in the terminal.",
    ],
    ["Traffic delay", "Predicting bus arrivals is important for field studies."],
    [
      "Measuring queue length and detecting bottlenecks",
      "We quantify queue length and detect bottlenecks near platforms.",
    ],
    ["Measuring queue length", "We measure queue length during peak hours."],
    ["Detecting bottlenecks", "Our objective is to identify bottlenecks in narrow passages."],
  ]);
  const result = groupQuestions(snapshot, docs);
  const actual = result.groups.filter((g) => g.id !== "review").map((g) => g.paperIds.sort());
  expect(actual).toContainEqual(["p0", "p1"]);
  expect(actual).toContainEqual(["p3", "p4"]);
  expect(result.assignments.find((a) => a.paperId === "p2")?.source).toBeNull();
});

it("keeps the authors' primary aim separate from relative clauses and secondary possibilities", () => {
  const { snapshot, docs } = fixture([
    [
      "Rain gardens and flood reduction",
      "We study rain gardens, which are believed to reduce floods, and compare their costs.",
    ],
    ["Reducing floods", "We aim to reduce floods in urban neighborhoods."],
    [
      "Flood reduction: a review",
      "We aim to identify planning constraints, outlining some possible interventions for reducing floods.",
    ],
    ["Reducing floods", "A new sensor is introduced for detecting floods."],
  ]);
  const result = groupQuestions(snapshot, docs);
  expect(result.groups).toMatchObject([{ id: "review" }]);
  for (const index of [0, 2]) expect(result.assignments[index].focus?.operation).not.toBe("reduce");
});
