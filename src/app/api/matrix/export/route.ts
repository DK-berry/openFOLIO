import { outputContext } from "@/i18n/server/request";
import { z } from "zod";
import { id } from "@/shared/domain";
import { failure } from "@/server/http";
import { repository } from "@/server/db";
import { checkedMatrix, matrixToMarkdown, matrixToLatex } from "@/server/synthesis";

const query = z.strictObject({
  format: z.enum(["markdown", "latex"]).default("markdown"),
  directionId: id.optional(),
});

export async function GET(request: Request) {
  const output = outputContext(request);
  const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) {
    return failure(
      400,
      "INVALID_INPUT",
      "请求参数无效",
      parsed.error.issues.map((issue) =>
        [issue.path.join("."), issue.message].filter(Boolean).join(" "),
      ),
    );
  }
  try {
    const format = parsed.data.format;
    const { rows, paperMeta } = await checkedMatrix(repository(), parsed.data.directionId);
    const text = (format === "latex" ? matrixToLatex : matrixToMarkdown)(rows, paperMeta, output);
    return new Response(text, {
      status: 200,
      headers: {
        "Content-Language": output.locale,
        "Cache-Control": "private, no-store",
        "content-type":
          format === "latex"
            ? "application/x-latex; charset=utf-8"
            : "text/markdown; charset=utf-8",
      },
    });
  } catch (error) {
    console.error("Folio matrix export failure", error);
    return failure(500, "INTERNAL_ERROR", "本地数据暂时不可用");
  }
}
