import { fieldWatchSpec, readingPlanSpec } from "@/shared/research-assistant-v2";

const recent =
  /(?:最?近|过去)(?:半年|[六6]个月)(?:内)?(?:发表|发布)?(?:的)?|(?:published\s+)?(?:in|over|from)\s+the\s+(?:last|past)\s+(?:six|6)\s+months\b/gi;
const duration =
  /(?:持续(?:关注)?|为期|接下来|未来)(?:半年|[六6]个月)|\bfor (?:the next )?(?:six|6) months\b/gi;

// Parse only the two local starters. No model calls, approvals or executable
// identifiers originate in free text. Other prompts stay with normal chat.
export function researchIntent(
  message: string,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  const text = message.trim().normalize("NFKC");
  if (
    !text ||
    text.length > 1500 ||
    /不要|取消|停止|暂停|\b(?:don['’]t|do not|stop|cancel|pause)\b/i.test(text)
  )
    return;
  if (
    /(?:最近|最新|最近的)\s*(?:30|三十)\s*篇收藏|(?:last|latest|recent) 30 saved papers/i.test(
      text,
    ) &&
    /问题|question/i.test(text) &&
    /归组|分组|group/i.test(text) &&
    /推荐\s*[5五]\s*篇|recommend (?:5|five)\b/i.test(text) &&
    /阅读计划|reading plan/i.test(text)
  ) {
    return {
      v: 2,
      template: "reading_plan",
      spec: readingPlanSpec.parse({
        limit: 30,
        order: "saved_desc",
        groupBy: "question",
        recommendCount: 5,
      }),
    } as const;
  }
  const command =
    /^(?:请)?(?:帮我)?(?:持续)?(?:关注|追踪|跟踪)|^(?:please )?(?:follow|track|monitor)\s+/i;
  if (!command.test(text) || !/每(?:周|星期)[五5]|every friday/i.test(text)) return;
  const rest = text.replace(command, "");
  const withoutWindow = rest.replace(recent, "");
  const publicationWindow = rest === withoutWindow ? "any" : "last_6_months";
  const withoutDuration = withoutWindow.replace(duration, "");
  const head = withoutDuration
    .split(/[,。、;!?]|每(?:周|星期)[五5]|\bevery friday\b/i, 1)[0]
    .trim()
    .replace(/\.$/, "")
    .trim();
  const trailingTerm = /(?:半年|[六6]个月)$/.test(head) && !/限定|限于/.test(head);
  const topic = head
    .replace(/(?:半年|[六6]个月)$/, "")
    .replace(/(?:的?论文|领域| papers?)$/i, "")
    .trim();
  const time = text.match(/(?:^|\D)(\d{1,2}):(\d{2})(?!\d)/);
  const localTime = time ? time[1].padStart(2, "0") + ":" + time[2] : "17:00";
  const unresolved = withoutDuration.replace(trailingTerm ? head : "", "");
  // Keep unresolved fields distinct from a deliberate open-ended choice.
  // Dropping the view-only flag must not turn this into a valid command.
  const pendingMonths = /半年|个月|\bmonths?\b|限定/i.test(unresolved);
  const pendingClock = /[上下]午|[一二三四五六七八九十零两\d]点|(?:\b|\d)[ap]m\b/i.test(unresolved);
  const hasTerm = trailingTerm || withoutWindow !== withoutDuration;
  const spec = {
    topic,
    zone,
    localTime: pendingClock ? null : localTime,
    publicationWindow: pendingMonths && publicationWindow === "any" ? undefined : publicationWindow,
    includeExisting: publicationWindow !== "any",
    termMonths: hasTerm ? 6 : pendingMonths ? undefined : null,
    ...(pendingMonths && hasTerm && publicationWindow !== "any" ? { conflictingWindow: true } : {}),
  };
  const resolved = fieldWatchSpec.safeParse(spec);
  if (!resolved.success) {
    return { v: 2, template: "field_watch", needsReview: true, spec } as const;
  }
  return { v: 2, template: "field_watch", spec: resolved.data } as const;
}
