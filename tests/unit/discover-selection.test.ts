import { describe, expect, it } from "vitest";
import { clues, match } from "@/server/discover/rank";
import { selectionQuery } from "@/components/discover/selection-query";

describe("local diagram query", () => {
  const caption = "Figure 5: Flow of samples. Seasonal Water Treatment uses three stages for each measurement.";
  it("prefers labels inside the crop and within a line height", () => {
    expect(selectionQuery("Valve assembly", ["Reservoir"], caption)).toEqual({ query: "Valve assembly" });
    expect(selectionQuery("", ["i, +3", "Discharge port"], caption))
      .toEqual({ query: "Discharge port", origin: "nearbyQuery" });
    expect(selectionQuery("水质检测", [], caption)).toEqual({ query: "水质检测" });
  });

  it.each(["", "., xj + β = 3", "i j v, (6)", "q"])("falls back from %j to a named phrase", (text) => {
    expect(selectionQuery(text, [], caption))
      .toEqual({ query: "Seasonal Water Treatment", origin: "captionQuery" });
  });

  it("keeps partial caption matches attributable without relaxing explicit structural queries", () => {
    const phrase = "Gated Fusion";
    const passage = "Fusion of signals from sensors.";
    expect(match(clues(phrase, true), passage, "text")?.terms).toEqual(["Fusion"]);
    expect(match(clues(phrase, true), "Random sampling in field surveys.", "text")).toBeUndefined();
    expect(match(clues(phrase), passage, "text")).toBeUndefined();
  });

  it("uses descriptive clauses across languages and avoids invented terms", () => {
    expect(selectionQuery("", [], "Table 3. Overview of river flow. More context.").query).toBe("river flow");
    expect(selectionQuery("", [], "图 7：水质检测流程。图例说明").query).toBe("水质检测流程");
    expect(selectionQuery("", [], "")).toEqual({ query: "" });
  });
});
