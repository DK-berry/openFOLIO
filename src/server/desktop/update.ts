import { z } from "zod";
import {
  createReadStream,
  lstatSync,
  realpathSync,
  mkdirSync,
  unlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import type { Repository } from "../db";
import { control, acquire } from "./control";
import {
  assetName,
  digest,
  verified,
  progress,
  updateEvent,
} from "@/shared/desktop-update";
import { body, endpoint, InvalidInput } from "../v7-http";
import { getDataDir } from "../pipeline/pdf";

type State = {
  phase: string;
  runId?: string;
  event?: unknown;
  token?: z.infer<typeof verified>;
  busy?: boolean;
};
const global = globalThis as typeof globalThis & { desktopUpdate?: State };
const state = (global.desktopUpdate ??= { phase: "idle" });
export function checksum(manifest: string, name: string) {
  assetName.parse(name);
  const entries = new Map<string, string>();
  let found = false;
  for (const line of manifest.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n")) {
    const match = /^([a-f0-9]{64}) [ *]([\w-][\w.-]*)$/i.exec(line);
    if (!match || entries.has(match[2].toLowerCase())) throw Error("Bad manifest");
    if (match[2] === name) found = true;
    entries.set(match[2].toLowerCase(), match[1].toLowerCase());
  }
  const value = entries.get(name.toLowerCase());
  if (!value || !found) throw Error("Missing checksum");
  return value;
}
export async function verifyDownload(
  root: string,
  data: unknown,
  signal?: AbortSignal,
) {
  const { fileName, manifest, size, sha256 } = z
    .object({
      fileName: assetName,
      manifest: z.string().max(65536),
      size: z.int().positive(),
      sha256: digest,
    })
    .parse(data);
  const updates = join(/*turbopackIgnore: true*/ root, "updates");
  if (
    !lstatSync(updates).isDirectory() ||
    dirname(realpathSync(updates)) !== realpathSync(root)
  )
    throw Error("Invalid directory");
  const file = join(updates, fileName + ".part");
  const st = lstatSync(file);
  if (!st.isFile() || st.nlink !== 1) throw Error("Unsafe package");
  try {
    if (st.size !== size || checksum(manifest, fileName) !== sha256)
      throw Error("Bad metadata");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
    if (hash.digest("hex") !== sha256) throw Error("Package mismatch");
    return { fileName, sha256 };
  } catch (e) {
    if (lstatSync(file, { throwIfNoEntry: false })?.ino === st.ino) unlinkSync(file);
    throw e;
  }
}
async function protect(repo: Repository) {
  const result = repo.client.pragma("wal_checkpoint(FULL)") as { busy: number }[];
  if (result[0]?.busy !== 0) throw Error("Busy");
  const dir = join(/*turbopackIgnore: true*/ getDataDir(), "rollback");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw Error("Unsafe rollback");
  const path = join(dir, crypto.randomUUID() + ".db");
  await repo.client.backup(path);
  const { default: Database } = await import("better-sqlite3");
  const backup = new Database(path, { readonly: true, fileMustExist: true });
  try {
    if (backup.pragma("quick_check", { simple: true }) !== "ok")
      throw Error("Snapshot failure");
  } finally {
    backup.close();
  }
}
export function updateRequest(op: string, request: Request) {
  return endpoint(async (repo) => {
    const call = control();
    if (op === "status")
      return { phase: state.phase, runId: state.runId, event: state.event };
    if (op === "cancel") {
      if (state.phase === "installing")
        throw new InvalidInput("安装已开始", undefined, 409);
      state.phase = "cancelled";
      state.token = undefined;
      state.event = undefined;
      await call("cancel_update");
      return { ok: true };
    }
    if (state.busy) throw new InvalidInput("正在更新", undefined, 409);
    if (op === "check") {
      const release = acquire("check");
      try {
        const info = z
          .object({
            available: z.boolean(),
            current: z.string(),
            latest: z.string(),
            runId: digest.optional(),
            notesZh: z.string().optional(),
            notesEn: z.string().optional(),
            asset: z.object({ name: assetName, size: z.int().positive() }).optional(),
            channel: z.enum(["signed", "community"]).optional(),
          })
          .parse(await call("check_update"));
        Object.assign(state, {
          phase: info.available ? "available" : "idle",
          runId: info.runId,
          token: undefined,
          event: undefined,
        });
        return info;
      } finally {
        release();
      }
    }
    if (op === "install") {
      const input = await body(request, z.strictObject({ installToken: digest }));
      if (
        !state.token ||
        input.installToken !== state.token.installToken ||
        state.phase !== "verified"
      )
        throw new InvalidInput("更新凭证已失效", undefined, 409);
      const release = acquire("install");
      const args = { ...state.token, runId: state.runId };
      state.token = undefined;
      state.event = undefined;
      state.phase = "installing";
      try {
        await protect(repo);
        return await call("install_update", args);
      } catch (e) {
        state.phase = "failed";
        throw e;
      } finally {
        release();
      }
    }
    const requested = request.body
      ? await body(request, z.strictObject({ runId: digest.optional() }))
      : {};
    const runId = state.runId;
    if (!runId || (requested.runId && requested.runId !== runId))
      throw new InvalidInput("请重新检查更新", undefined, 409);
    const release = acquire("download");
    state.busy = true;
    state.phase = "downloading";
    state.token = undefined;
    let disconnected = false;
    const abort = () => {
      disconnected = true;
      state.token = undefined;
      state.phase = "cancelled";
      void call("cancel_update").catch(() => {});
    };
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          const send = (type: string, data: unknown) => {
            if (disconnected || request.signal.aborted) return;
            const event = updateEvent.parse({ ...(data as object), type });
            state.event = event;
            controller.enqueue(
              encoder.encode(
                "event: " + type + "\ndata: " + JSON.stringify(event) + "\n\n",
              ),
            );
          };
          request.signal.addEventListener("abort", abort, { once: true });
          void (async () => {
            try {
              const result = await call("download_update", { runId }, (raw) => {
                const p = progress.safeParse(raw);
                if (p.success) send("progress", p.data);
              });
              if (state.phase === "cancelled") throw Error();
              state.phase = "verifying";
              send("stage", { stage: "verifying" });
              const payload = await verifyDownload(
                getDataDir(),
                result,
                request.signal,
              );
              const token = verified.parse(
                await call("verify_update", { runId, ...payload }),
              );
              if (
                String(state.phase) === "cancelled" ||
                token.fileName !== payload.fileName ||
                token.sha256 !== payload.sha256
              )
                throw Error();
              state.token = token;
              state.phase = "verified";
              send("verified", token);
            } catch {
              if (String(state.phase) !== "cancelled") state.phase = "failed";
              await call("cancel_update").catch(() => {});
              if (!request.signal.aborted)
                send("error", { reason: "下载或校验未完成，已拒绝安装" });
            } finally {
              release();
              state.busy = false;
              request.signal.removeEventListener("abort", abort);
              if (!disconnected && !request.signal.aborted) controller.close();
            }
          })();
        },
        cancel: abort,
      }),
      {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
        },
      },
    );
  });
}
