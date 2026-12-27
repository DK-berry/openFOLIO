import { outputContext } from "@/i18n/server/request";
import { organizeBoard, organizeRequest } from "@/server/desk/board";
import { checkLibraryRequest } from "@/server/library-session";
import { body, endpoint } from "@/server/v7-http";

export function POST(request: Request) {
  const output = outputContext(request);
  return checkLibraryRequest(request) ?? endpoint(async (repo) =>
    organizeBoard(repo, await body(request, organizeRequest, 96_000), request.signal, output),
  );
}
