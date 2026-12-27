import { outputContext } from "@/i18n/server/request";
import { repository } from "@/server/db";
import { failure } from "@/server/http";
import { listDeadlines, CalendarQuerySchema } from "@/server/deadlines";
import { calendar } from "@/server/deadlines/ics";
export function GET(request: Request) {
  const output = outputContext(request);
  const query = CalendarQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!query.success) return failure(400, "INVALID_INPUT", "日历参数无效");
  const { items } = listDeadlines(repository(), query.data);
  if (query.data.id && !items.length)
    return failure(404, "NOT_FOUND", "未找到会议");
  return new Response(calendar(items, Date.now(), output), {
    headers: {
      "Content-Language": output.locale,
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="folio-deadlines.ics"',
      "Cache-Control": "no-store",
    },
  });
}
