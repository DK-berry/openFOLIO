import { readBoard, saveBoard, saveRequest } from "@/server/desk/board";
import { checkLibraryRequest } from "@/server/library-session";
import { body, endpoint } from "@/server/v7-http";

export function GET(request: Request) {
  return checkLibraryRequest(request) ?? endpoint(readBoard);
}

export function PUT(request: Request) {
  return checkLibraryRequest(request) ?? endpoint(async (repo) =>
    saveBoard(repo, await body(request, saveRequest)),
  );
}
