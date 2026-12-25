import { updateRequest } from "@/server/desktop/update";
export function POST(request: Request) {
  return updateRequest("install", request);
}
