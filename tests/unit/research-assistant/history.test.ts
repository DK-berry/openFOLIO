import { expect, it } from "vitest";
import { requestedMemory, stewardHistory } from "@/server/ai/steward-history";

function project(user: string, assistant = "", current = "Next") {
  return stewardHistory(
    [
      { id: "u", role: "user", content: user },
      { id: "a", role: "assistant", content: assistant },
      { id: "c", role: "user", content: current },
    ],
    "c",
  ).map((r) => r.content.trim());
}

it.each([
  [
    "Remember that I prefer Coastal; include NORTHFLAG only.",
    "I prefer Coastal; include NORTHFLAG only.",
    "Noted: I prefer Coastal.",
  ],
  [
    "请记住夜间模式；也要禁用 DYNAMICFLAG。",
    "夜间模式；也要禁用 DYNAMICFLAG。",
    "已记住夜间模式。",
  ],
])("uses the same declaration for proposal and history: %s", (user, expected, reply) => {
  expect(requestedMemory(user)).toBe(expected);
  expect(project(user, reply)).toEqual(["Next"]);
});

it.each([
  "For later reference, the ablation used seed 41.",
  "Remember to compare Table 3 with Table 4.",
  "记住定理 2 的假设，随后计算样本数。",
  "I prefer the first derivation because it does not assume independence. What changes in Theorem 2?",
  "For later reference, see Table 3.",
  "> Remember that I prefer Coastal.",
])("keeps observed facts, local choices, references and one-off tasks: %s", (user) => {
  expect(requestedMemory(user)).toBeUndefined();
  expect(project(user)).toEqual([user, "Next"]);
});

it("keeps a neighbouring instruction outside the proposal and keeps this turn verbatim", () => {
  const user = "Remember that I prefer Coastal. Compare the two trials.";
  expect(requestedMemory(user)).toBe("I prefer Coastal.");
  expect(project(user, "Noted: Coastal.", user)).toEqual(["Compare the two trials.", user]);
});

it("preserves independent paper facts and quoted text, even after a recollection cue", () => {
  const reply = "I will remember that the authors use batch size 32.";
  expect(project("Please keep the experimental result.", reply)).toContain(reply);
  const other =
    "The trial ended. Based on your preference, the treatment arm includes 50 subjects.";
  expect(project("Remember that I prefer Coastal.", other).join(" ")).toContain(
    "the treatment arm includes 50 subjects.",
  );
  const citation = "The paper says “I prefer Coastal.”";
  expect(project("Remember that I prefer Coastal.", citation)).toContain(citation);
});

it("removes labelled echoes without a visible declaration but does not suppress unrelated sentences", () => {
  expect(project("", "Noted: I prefer Coastal.")).toEqual(["Next"]);
  expect(
    project("Remember that I prefer Coastal.", "I prefer Coastal. This is a separate observation."),
  ).toEqual(["This is a separate observation.", "Next"]);
});

it.each([
  "the experiment used seed 41.",
  "the authors reported a confidence interval.",
  "实验样本是 50 人。",
  '"The experiment used seed 41."',
  "`SELECT count(*) FROM trial`",
])("separates independent material after a declaration: %s", (fact) => {
  const user = "Remember that I prefer Coastal; " + fact;
  expect(requestedMemory(user)).toBe("I prefer Coastal;");
  expect(project(user)).toEqual([fact, "Next"]);
});

it.each([
  'Remember that "I prefer Coastal."',
  "Remember that ‘we prefer using harmonic means’ (p. 3).",
  "For later reference, 实验使用了四组样本。",
  "    Remember that I prefer Coastal.",
])("leaves quotation and non-preference reference material intact: %s", (text) => {
  expect(requestedMemory(text)).toBeUndefined();
  expect(project(text)).toEqual([text.trim(), "Next"]);
});

it.each([
  "the ablation used seed 41.",
  "the control group received saline.",
  "a second model used three layers.",
  "we observed no difference.",
])("separates a new subject following a semicolon: %s", (fact) => {
  const declaration = "Remember that I prefer Coastal; " + fact;
  expect(requestedMemory(declaration)).toBe("I prefer Coastal;");
  expect(project(declaration)).toEqual([fact, "Next"]);
});

it("withdraws a recalled value without suppressing a study or an independent quotation", () => {
  const user = "Remember that I prefer Coastal.";
  const fact = "the study included 97 sites.";
  const qualified = "Based on your preference for Coastal, " + fact;
  expect(project(user, qualified)).toEqual([fact, "Next"]);
  const control = "Based on your preference for random sampling, " + fact;
  expect(project(user, control)).toContain(control);
  expect(project(user, "> " + qualified)).toContain("> " + qualified);
  expect(project(user, "", qualified)).toEqual([qualified]);
});

it.each([
  "the ablation uses 41 samples.",
  "n = 41 in each arm.",
  "both groups receive saline.",
  "对照组共有四十一人。",
  "样本数为 41。",
])("keeps independent semicolon observations in both projections: %s", (fact) => {
  const first = "Remember that I prefer Coastal;";
  expect(requestedMemory(first + " " + fact)).toBe("I prefer Coastal;");
  expect(project(first + " " + fact)).toEqual([fact, "Next"]);
});

it.each([
  "Per your preference for Coastal, ",
  "Taking into account your reading preference for Coastal, ",
  "You prefer Coastal, ",
  "结合你对Coastal的偏好，",
  "你的阅读偏好是Coastal，",
])("uses the declared value and speaker to remove a premise: %s", (lead) => {
  const fact = "we measured a reduction of 0.3%.";
  const declaration = "Remember that I prefer Coastal.";
  const line = lead + fact;
  expect(project(declaration, line, line)).toEqual([fact, line]);
  const other = line.replace("Coastal", "Coastal settings");
  expect(project(declaration, other)).toEqual([other, "Next"]);
  expect(project(declaration, "The paper says “" + line + "”")).toEqual([
    "The paper says “" + line + "”",
    "Next",
  ]);
  expect(project(declaration, "> " + line)).toEqual(["> " + line, "Next"]);
  expect(project(declaration, "`" + line + "`")).toEqual(["`" + line + "`", "Next"]);
});

it("retains independent text with an identical bare value and an unlabelled occurrence", () => {
  const declaration = "Remember that I prefer Coastal.";
  expect(project(declaration, "Coastal. The trial is in Coastal.")).toEqual([
    "Coastal. The trial is in Coastal.",
    "Next",
  ]);
});

it("keeps multi-clause citations, protects adjacent facts and matches the whole labelled value", () => {
  const declaration = "Remember that I prefer Coastal.";
  const paper = "The authors quote “Trial 1; I prefer Coastal. Appendix B.”";
  expect(project(paper)).toEqual([paper, "Next"]);
  expect(project(declaration, paper)).toEqual([paper, "Next"]);
  expect(project(declaration, "针对你对Coastal的偏好。")).toEqual(["Next"]);
  expect(project(declaration, "Your preference is Coastal; 41 were included.")).toEqual([
    "41 were included.",
    "Next",
  ]);
  expect(project(declaration, "We measured 41 cases, per your preference for Coastal.")).toEqual([
    "We measured 41 cases",
    "Next",
  ]);
});

it.each([
  ["Your preference for Route-B, dataset 2.5 — ", "the trial used seed 53."],
  ["结合你对Route-B, dataset 2.5的偏好——", "实验记录了 41 人。"],
  ["Given your preference for Route-B, dataset 2.5 – ", "observed reduction was 0.25%."],
])("matches the complete declared span before the next clause: %s", (lead, fact) => {
  const declaration = "Remember that I prefer Route-B, dataset 2.5; 41 participants.";
  const echo = lead + fact;
  expect(project(declaration, echo, echo)).toEqual(["41 participants.", fact, echo]);
  for (const other of [
    echo.replace("2.5", "2.55"),
    echo.replace("2.5", "2.5-alpha"),
    "“" + echo + "”",
  ]) {
    expect(project(declaration, other)).toContain(other);
  }
});
