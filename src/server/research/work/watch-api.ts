import { outputContext } from "@/i18n/server/request";
import { z } from "zod";
import { id } from "@/shared/domain";
import { body, getId, type Context } from "@/server/v7-http";
import { localEndpoint } from "./http";
import { createWatch, listWatches, patchWatch, previewWatch, readDelta } from "./watches";

const name = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\p{Cs}]+$/u);
const schedule = z.enum(["daily", "weekly", "on_change"]);
const source = z.strictObject({
  name: name.optional(),
  sourceType: z.enum(["library_view", "direction", "work_artifact"]),
  sourceId: id,
});
const create = source.extend({ name, schedule });
const patch = z.strictObject({ enabled: z.boolean().optional(), schedule: schedule.optional() })
  .refine(value => value.enabled !== undefined || value.schedule !== undefined);

export function list(request: Request) {
  return localEndpoint(request, repo => ({ watches: listWatches(repo) }));
}

export function preview(request: Request) {
  return localEndpoint(request, async repo => previewWatch(repo, await body(request, source, 4096)));
}

export function subscribe(request: Request) {
  return localEndpoint(request, async repo => ({ watch: createWatch(repo, await body(request, create, 4096)) }));
}

export function update(request: Request, context: Context) {
  return localEndpoint(request, async repo => {
    const watch = patchWatch(repo, await getId(context), await body(request, patch, 4096));
    return watch && { watch };
  });
}

export function delta(request: Request, context: Context) {
  const output = outputContext(request);
  return localEndpoint(request, async repo => {
    const key = await getId(context);
    const delta = repo.client.transaction(() => readDelta(repo, key, output)).deferred();
    return delta && { delta };
  });
}
