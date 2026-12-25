import { z } from "zod";
import { endpoint, getId, body, type Context } from "@/server/v7-http";
const position = z.strictObject({
  pdfVersion: z.string().trim().min(1).max(128),
  page: z.int().min(1).max(100000),
  offset: z.number().min(0).max(1),
});
export function GET(request: Request, context: Context) {
  return endpoint(async (repo) => {
    const id = await getId(context);
    if (!repo.getPaper(id)) return;
    const version = new URL(request.url).searchParams.get("pdfVersion");
    return {
      position:
        repo.client
          .prepare(
            "SELECT page,offset,pdf_version pdfVersion,updated_at updatedAt FROM paper_reading_positions WHERE paper_id=? AND (? IS NULL OR pdf_version=?) ORDER BY updated_at DESC LIMIT 1",
          )
          .get(id, version, version) ?? null,
    };
  });
}
export function PUT(request: Request, context: Context) {
  return endpoint(async (repo) => {
    const id = await getId(context);
    if (!repo.getPaper(id)) return;
    const { pdfVersion, page, offset } = await body(request, position);
    const updatedAt = new Date().toISOString();
    repo.client
      .prepare(
        "INSERT INTO paper_reading_positions VALUES(?,?,?,?,?) ON CONFLICT(paper_id,pdf_version) DO UPDATE SET page=excluded.page,offset=excluded.offset,updated_at=excluded.updated_at",
      )
      .run(id, pdfVersion, page, offset, updatedAt);
    return { position: { pdfVersion, page, offset, updatedAt } };
  });
}
export const PATCH = PUT;
