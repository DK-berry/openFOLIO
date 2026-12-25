import { updateRequest } from "@/server/desktop/update";
export function GET(request: Request) {
  return updateRequest("status", request);
}
