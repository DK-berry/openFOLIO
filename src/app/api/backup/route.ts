import {
  BackupError,
  backupSettingsPatch,
  getBackupStatus,
  runBackup,
  restoreDesktopBackup,
  updateBackupSettings,
} from "@/server/backup";
import { z } from "zod";
import { body, failure } from "@/server/http";

export const runtime = "nodejs";

async function respond(request: Request, work: () => Promise<unknown>) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const origin = request.headers.get("origin");
  if (
    !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
    (origin && origin !== `${url.protocol}//${host}`) ||
    request.headers.get("sec-fetch-site") === "cross-site"
  ) {
    return failure(403, "INVALID_INPUT", "请从本机 openFOLIO 页面管理备份");
  }
  try {
    return Response.json(await work(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof BackupError) {
      const code =
        error.status === 409
          ? "CONFLICT"
          : error.status >= 500
            ? "INTERNAL_ERROR"
            : "INVALID_INPUT";
      return failure(error.status, code, error.message);
    }
    return failure(500, "INTERNAL_ERROR", "暂时无法访问备份数据");
  }
}

export function GET(request: Request) {
  return respond(request, getBackupStatus);
}

export function PATCH(request: Request) {
  return respond(request, async () => {
    const patch = await body(request, backupSettingsPatch, 16_384).catch(
      () => null,
    );
    if (!patch) throw new BackupError("备份设置参数无效");
    return updateBackupSettings(patch);
  });
}

export function POST(request: Request) {
  return respond(request, runBackup);
}

export function PUT(request: Request) {
  return respond(request, async () => {
    if (!globalThis.openfolio) throw new BackupError("仅桌面版可恢复", 403);
    const input = await body(request, z.strictObject({
      snapshot: z.string().max(64), confirm: z.literal(true),
    }), 1024).catch(() => null);
    if (!input) throw new BackupError("请确认恢复快照");
    return restoreDesktopBackup(input.snapshot);
  });
}
