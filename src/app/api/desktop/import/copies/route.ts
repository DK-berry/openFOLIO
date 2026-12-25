import { importRequest } from "@/server/import-legacy/api";
export function GET(request: Request) {
  return importRequest("copies", request);
}
