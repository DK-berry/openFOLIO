import { expect, it } from "vitest";
import { researchIntent } from "@/server/research/assistant/intent";
import { researchRequestV2 } from "@/shared/research-assistant-v2";

it.each([
  ["持续关注图检索半年，每周五简报且跳过已读", "图检索", 6, "any", "17:00"],
  ["请关注近半年发表的图检索论文，每周五 09:30 出简报", "图检索", null, "last_6_months", "09:30"],
  ["关注图检索，限近半年发表，持续关注半年，每周五简报", "图检索", 6, "last_6_months", "17:00"],
  [
    "Follow graph retrieval for six months. Every Friday, brief me on unread papers.",
    "graph retrieval",
    6,
    "any",
    "17:00",
  ],
  [
    "Track graph retrieval papers published in the last six months every Friday at 08:15",
    "graph retrieval",
    null,
    "last_6_months",
    "08:15",
  ],
])(
  "keeps the two calendars independent for %s",
  (text, topic, termMonths, publicationWindow, localTime) => {
    const intent = researchIntent(String(text), "America/Toronto");
    expect(intent).toMatchObject({
      template: "field_watch",
      spec: { topic, termMonths, publicationWindow, localTime, zone: "America/Toronto" },
    });
    expect(researchRequestV2.parse({ ...intent, requestId: "request" }).spec).toMatchObject({
      skipRead: true,
    });
  },
);

it("keeps an ambiguous half-year or clock editable and outside the executable contract", () => {
  for (const text of ["关注图检索，限定半年，每周五简报", "关注图检索，每周五 25:00 简报"]) {
    const intent = researchIntent(text);
    expect(intent).toMatchObject({
      template: "field_watch",
      needsReview: true,
      spec: { zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    });
    expect(researchRequestV2.safeParse({ ...intent, requestId: "r" }).success).toBe(false);
  }
  expect(researchIntent("这周五我不想设置提醒")).toBeUndefined();
});

it.each([
  "把最近30篇收藏按问题归组，有证据推荐5篇并生成可编辑阅读计划",
  "Group my last 30 saved papers by research question, recommend five with evidence, and draft an editable reading plan.",
])("recognizes the local plan without authorizing writes: %s", (text) => {
  expect(researchIntent(text)).toEqual({
    v: 2,
    template: "reading_plan",
    spec: {
      limit: 30,
      order: "saved_desc",
      groupBy: "question",
      recommendCount: 5,
    },
  });
  expect(researchIntent(text.replace("30", "300"))).toBeUndefined();
});

it("cannot turn an unresolved card into an executable request by dropping the review flag", () => {
  for (const prompt of [
    "关注图检索，限定半年，每周五简报",
    "关注图检索，每周五下午三点简报",
    "Track retrieval every Friday at 3 pm for several months",
  ]) {
    const preview = researchIntent(prompt, "Asia/Shanghai")!;
    expect(preview).toMatchObject({ needsReview: true });
    const { v, template, spec } = preview;
    expect(researchRequestV2.safeParse({ v, template, spec, requestId: "r" }).success).toBe(false);
  }
  expect(
    researchIntent(
      "Do not group my last 30 saved papers by question, recommend five and make a reading plan.",
    ),
  ).toBeUndefined();
});
