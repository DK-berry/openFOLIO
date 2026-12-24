import { newsArchiveDate } from "@/shared/v5";
import { respond } from "@/server/http";
import { readNewsDates } from "@/server/news";

export function GET() {
  return respond(newsArchiveDate.array(), readNewsDates);
}
