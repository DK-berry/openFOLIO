import { importRequest } from "@/server/import-legacy/api";
export function POST(request: Request) {
  return importRequest("activate", request);
}
