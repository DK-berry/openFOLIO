import { isDeepStrictEqual } from "node:util";
import { checkBrowserLibrary } from "@/server/library-session";
import { respond, body, failure } from "@/server/http";
import { direction, directionInput, directionList } from "@/shared";

export function GET() {
  return respond(directionList, (repo) => repo.listDirections());
}
export async function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  let created = true;
  return respond(
    direction,
    async (repo) => {
      const input = await body(request, directionInput);
      if (request.headers.get("X-OpenFOLIO-Setup") !== "direction")
        return repo.addDirection(input);

      // A confirmation may be retried after the response was lost. Never
      // reinterpret a name or slug collision as permission to edit a rule.
      return repo.client.transaction(() => {
        const matches = repo.listDirections().filter((d) =>
          d.name.trim().toLowerCase() === input.name.trim().toLowerCase() ||
          d.slug.toLowerCase() === input.slug.toLowerCase(),
        );
        if (!matches.length) return repo.addDirection(input);
        const current = direction.parse(matches[0]);
        if (matches.length !== 1 || !isDeepStrictEqual(current, { ...input, id: current.id }))
          return failure(409, "CONFLICT", "已有同名或同标识的研究方向，请检查后重试。", undefined, "DIRECTION_CONFLICT");
        created = false;
        return matches[0];
      }).immediate();
    },
    () => created ? 201 : 200,
  );
}
