import { InvalidInput, optionalJson } from "@/server/http";
import { z } from "zod";
import { failure } from "@/server/http";
import { repository } from "@/server/db";
import {
  getDownloadsBridgeStatus,
  isDownloadPdfFilename,
  registerDownloadHint,
  resolveDownloadsDir,
  saveDownloadsSettings,
  scanAndImportDownloadedPdfs,
  startDownloadsWatcher,
  stopDownloadsWatcher,
} from "@/server/publishers/downloads-bridge";
import {
  connectorHeaders,
  connectorOptions,
  rejectedOrigin,
} from "../../connector/cors";
import { normalizeDoi } from "@/server/connectors/dedupe";

const completedScan = z.strictObject({
  action: z.literal("scan"),
  filename: z.string().max(255).refine(isDownloadPdfFilename),
  hintId: z.uuid(),
});
const downloadsActionSchema = z.union([
  completedScan,
  z.strictObject({
    action: z.enum(["scan", "start_watch", "stop_watch"]).default("scan"),
  }),
  z.strictObject({
    action: z.literal("save_library"),
    libraryUrl: z
      .string()
      .trim()
      .max(8192)
      .refine((value) => {
        if (!value) return true;
        const url = URL.parse(value);
        return url?.protocol === "https:" && !url.username && !url.password;
      }),
  }),
  z.strictObject({
    action: z.literal("register-hint"),
    doi: z
      .string()
      .max(1024)
      .prefault("")
      .transform(normalizeDoi)
      .refine((value) => !value || /^10\.\d{4,9}\/\S+$/.test(value)),
    title: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .regex(/[\p{L}\p{N}]/u),
    sourceUrl: z
      .string()
      .trim()
      .max(8192)
      .refine((value) => {
        const url = URL.parse(value);
        return (
          url &&
          ["http:", "https:"].includes(url.protocol) &&
          !url.username &&
          !url.password
        );
      }),
  }),
]);

export function OPTIONS(request: Request) {
  return connectorOptions(request, "POST");
}

export function GET() {
  try {
    const repo = repository();
    return Response.json(getDownloadsBridgeStatus(repo), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return failure(500, "INTERNAL_ERROR", "无法读取下载目录匹配状态");
  }
}

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    const host = request.headers.get("host");
    const connector = connectorHeaders(request, "POST");
    const sameOrigin =
      !origin ||
      origin === new URL(request.url).origin ||
      Boolean(host && origin === `http://${host}`);
    if (!sameOrigin && !connector.allowed) {
      return rejectedOrigin(connector.headers);
    }
    const contentType = request.headers.get("content-type") ?? "";
    let input: z.infer<typeof downloadsActionSchema> = { action: "scan" };
    if (contentType.includes("application/json")) {
      input = await optionalJson(request, downloadsActionSchema) ?? input;
    }
    if (input.action === "register-hint") {
      if (!connector.allowed) return rejectedOrigin(connector.headers);
      const { doi, title, sourceUrl } = input;
      const hint = registerDownloadHint({ doi, title, sourceUrl });
      return Response.json(
        { ok: true, ...hint, downloadDir: resolveDownloadsDir() },
        { headers: connector.headers },
      );
    }
    const completed = completedScan.safeParse(input);
    if (completed.success) {
      if (!connector.allowed) return rejectedOrigin(connector.headers);
      const { filename, hintId } = completed.data;
      const result = await scanAndImportDownloadedPdfs(repository(), {
        completedDownload: { filename, hintId },
      });
      return Response.json(
        {
          ok: true,
          imported: result.imported.map(({ paperId, title, pageCount }) => ({
            paperId,
            title,
            pagesCount: pageCount,
            readerUrl: `/reader/${encodeURIComponent(paperId)}`,
          })),
        },
        { headers: connector.headers },
      );
    }
    if (!sameOrigin) return rejectedOrigin(connector.headers);
    const repo = repository();
    if (input.action === "stop_watch" || input.action === "save_library") {
      if (input.action === "save_library") {
        saveDownloadsSettings({ libraryUrl: input.libraryUrl });
      } else {
        saveDownloadsSettings({ enabled: false });
        stopDownloadsWatcher();
      }
      return Response.json({
        ok: true,
        scannedFiles: 0,
        imported: [],
        skippedCount: 0,
        status: getDownloadsBridgeStatus(repo),
      });
    }
    if (input.action === "start_watch") {
      saveDownloadsSettings({ enabled: true });
      if (!getDownloadsBridgeStatus(repo).available) {
        return Response.json({
          ok: true,
          scannedFiles: 0,
          imported: [],
          skippedCount: 0,
          status: getDownloadsBridgeStatus(repo),
        });
      }
      return Response.json(await startDownloadsWatcher(repo));
    }
    return Response.json(
      await scanAndImportDownloadedPdfs(repo, { forceRescan: true }),
    );
  } catch (error) {
    if (error instanceof InvalidInput) return failure(error.status, "INVALID_INPUT", error.message, error.issues);
    return failure(400, "INVALID_INPUT", "扫描下载目录失败，请重试");
  }
}
