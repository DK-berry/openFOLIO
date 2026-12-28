import { z } from "zod";
import { id } from "@/shared/domain";
import { newPlan, planAction, planList } from "@/shared/plan-http-v2";
import { researchFailure, type ResearchFailure } from "@/shared/research-work-v2";
import { repository } from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import { checkLibraryRequest } from "@/server/library-session";
import { body, InvalidInput, isBusy, type Context } from "@/server/http";
import { plans } from "./plan-service";

const messages = {
  INVALID_INPUT: "work.invalidInput",
  FORBIDDEN: "work.forbidden",
  CONFLICT: "work.conflict",
  NOT_FOUND: "work.notFound",
  SOURCE_CHANGED: "work.sourceChanged",
  SCOPE_CHANGED: "work.scopeChanged",
  BUSY: "work.busy",
  SELECTION_CHANGED: "work.selectionChanged",
  INTERNAL_ERROR: "work.internalError",
} as const;
function problem(status: number, code: keyof typeof messages, reason: string = code) {
  const failure: ResearchFailure = researchFailure.parse({
    error: { code, messageKey: messages[code], retryable: code === "BUSY" },
  });
  return Response.json(failure, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-OpenFOLIO-Reason": reason,
      ...(code === "BUSY" && { "Retry-After": "1" }),
    },
  });
}
const conflicts = new Set([
  "PREVIEW_REQUIRED",
  "REVIEW_REQUIRED",
  "CONFLICT",
  "IMPACT_CHANGED",
  "INVALID_CHOICE",
  "DUPLICATE_WORK",
  "NO_ELIGIBLE_SOURCES",
]);
const query = z.strictObject({ requestId: id.optional() });
async function route(request: Request, context?: Context) {
  if (checkLibraryRequest(request)) return problem(403, "FORBIDDEN");
  try {
    const repo = repository();
    const scope = noteScope(repo);
    const write = request.method === "POST";
    const ifScope = request.headers.get("X-Plan-Scope");
    if ((write || context || ifScope !== null) && scope !== ifScope)
      return problem(412, "SCOPE_CHANGED");
    const service = plans(repo, scope, repository);
    const key = context ? z.uuid().parse((await context.params).id) : undefined;
    let result;
    if (write) {
      const item = key
        ? await service.execute(key, await body(request, planAction, 65536))
        : await service.create(await body(request, newPlan, 4096));
      result = await service.read(item);
    } else if (key) result = await service.read(key);
    else {
      const { requestId } = query.parse(Object.fromEntries(new URL(request.url).searchParams));
      if (requestId) {
        if (!ifScope) return problem(412, "SCOPE_CHANGED");
        const item = service.byRequest(requestId);
        if (!item) return problem(404, "NOT_FOUND");
        result = await service.read(item);
      } else result = planList.parse({ v: 2, items: service.list() });
    }
    return Response.json(result, {
      headers: { "Cache-Control": "no-store", "X-Plan-Scope": scope },
    });
  } catch (error) {
    if (isBusy(error)) return problem(503, "BUSY");
    if (error instanceof InvalidInput || error instanceof z.ZodError)
      return problem(error instanceof InvalidInput ? error.status : 400, "INVALID_INPUT");
    if (error instanceof Error) {
      const reason = error.message;
      if (reason === "LIBRARY_CHANGED" || reason === "SCOPE_CHANGED")
        return problem(412, "SCOPE_CHANGED");
      if (reason === "NOT_FOUND") return problem(404, "NOT_FOUND");
      if (reason === "SOURCE_CHANGED" || reason === "SELECTION_CHANGED")
        return problem(409, reason);
      if (conflicts.has(reason)) return problem(409, "CONFLICT", reason);
      if ("code" in error && String(error.code).startsWith("SQLITE_CONSTRAINT"))
        return problem(409, "CONFLICT");
    }
    // No exception text, SQL, identifiers or local paths in the response.
    return problem(500, "INTERNAL_ERROR");
  }
}
export const collection = (request: Request) => route(request);
export const item = (request: Request, context: Context) => route(request, context);
