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
