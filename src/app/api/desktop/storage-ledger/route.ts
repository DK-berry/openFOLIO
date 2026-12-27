import { checkLibraryRequest } from "@/server/library-session";
import { storageLedger } from "@/server/import-legacy/storage-ledger";

export async function GET(request: Request) {
  const denied = checkLibraryRequest(request);
  if (denied) return denied;
  const headers = { "Cache-Control": "no-store" };
  try {
    return Response.json(await storageLedger(request.signal), { headers });
  } catch {
    return Response.json(
      { error: { code: "CONFLICT", message: "无法确认文库占用，请检查文库状态后重试" } },
      { status: 409, headers },
    );
  }
}
