import { outputContext } from "@/i18n/server/request";
import { z } from "zod";
import { id } from "@/shared/domain";
import type { WorkEventItemV1 } from "@/shared/work-items-v1";
import { body, getId, type Context } from "../../v7-http";
import { localEndpoint, localJson } from "./http";
import { cancelItem, decideItem } from "./gates";
import {
  createRequest,
  decisionRequest,
  enqueue,
  itemById,
  snapshot,
  type Item,
} from "./store";
import { startWorkRunner } from "./runner";
import { tableById, sourceById, exportArtifact } from "./artifacts";

export function create(r: Request) {
  const output = outputContext(r);
  return localEndpoint(r, async (repo) => {
    const spec = await body(r, createRequest, 32768);
    const columns = spec.defaultEvidenceColumn && output.locale === "en-US"
      ? [{ id: "evidence", label: "Source evidence" }]
      : spec.columns;
    const result = enqueue(repo, { ...spec, columns, output });
    if (!result.deduplicated) startWorkRunner(repo);
    return localJson(result, result.deduplicated ? 200 : 201);
  });
}
export function list(r: Request) {
  return localEndpoint(r, (repo) => {
    const rows = repo.client
      .prepare("SELECT * FROM work_items ORDER BY updated_at DESC,id")
      .all() as Item[];
    const items = rows.map((item) => snapshot(repo, item));
    return {
      items,
      openGateCount: items.reduce((sum, item) => sum + item.openGates.length, 0),
    };
  });
}
export function get(r: Request, c: Context) {
  const output = outputContext(r);
  return localEndpoint(r, async (repo) => {
    const row = itemById(repo, await getId(c));
    if (!row) return;
    return {
      item: snapshot(repo, row),
      artifact: row.artifact_id ? await tableById(repo, row.artifact_id, output) : undefined,
    };
  });
}
export function events(r: Request, c: Context) {
  return localEndpoint(r, async (repo) => {
    const itemId = await getId(c);
    if (!itemById(repo, itemId)) return;
    const after = z
      .string()
      .regex(/^\d{1,16}$/)
      .transform(Number)
      .pipe(z.int())
      .parse(new URL(r.url).searchParams.get("after") ?? "0");
    const db = repo.client;
    const resetRequired =
      after > 0 &&
      !db.prepare("SELECT 1 FROM work_events WHERE item_id=? AND seq=?").get(itemId, after);
    const rows = db
      .prepare(
        "SELECT seq,item_id itemId,kind,summary,created_at createdAt FROM work_events WHERE item_id=? AND seq>? ORDER BY seq LIMIT 200",
      )
      .all(itemId, resetRequired ? 0 : after) as WorkEventItemV1[];
    return {
      events: rows,
      latestSeq: rows.at(-1)?.seq ?? (resetRequired ? 0 : after),
      resetRequired: resetRequired || undefined,
    };
  });
}
export function decision(r: Request, c: Context) {
  return localEndpoint(r, async (repo) => {
    const result = decideItem(repo, await getId(c), await body(r, decisionRequest, 4096));
    if (
      result &&
      !(result instanceof Response) &&
      !result.deduplicated &&
      result.item.state === "queued"
    )
      startWorkRunner(repo);
    return result;
  });
}
export function cancel(r: Request, c: Context) {
  return localEndpoint(r, async (repo) => cancelItem(repo, await getId(c)));
}
export function artifact(r: Request, c: Context) {
  const output = outputContext(r);
  return localEndpoint(r, async (repo) => {
    const artifact = await tableById(repo, await getId(c), output);
    if (artifact) return { artifact };
  });
}
export function source(r: Request, c: { params: Promise<{ id: string; ordinal: string }> }) {
  const output = outputContext(r);
  return localEndpoint(r, async (repo) => {
    const params = z
      .strictObject({
        id,
        ordinal: z
          .string()
          .regex(/^(0|[1-9]\d{0,4})$/)
          .transform(Number),
      })
      .parse(await c.params);
    const source = await sourceById(repo, params.id, params.ordinal, output);
    if (source) return { source, excerpt: source.quote };
  });
}
export function download(r: Request, c: Context) {
  const output = outputContext(r);
  return localEndpoint(r, async (repo) => {
    const format = z
      .enum(["markdown", "csv"])
      .parse(new URL(r.url).searchParams.get("format") ?? "markdown");
    const artifact = await tableById(repo, await getId(c), output);
    if (!artifact) return;
    return new Response(exportArtifact(artifact, format, output), {
      headers: {
        "Content-Language": output.locale,
        "Content-Type":
          (format === "markdown" ? "text/markdown" : "text/csv") + "; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="evidence.' + (format === "markdown" ? "md" : "csv") + '"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
