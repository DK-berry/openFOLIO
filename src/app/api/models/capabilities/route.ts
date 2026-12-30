import { modelEndpointRef } from "@/shared/model-routing";
import { z } from "zod";
import { matchesReader } from "@/server/ai/reader-tool";
import { checkCapabilities, routeCapabilities } from "@/server/ai/capabilities";
import { routing } from "@/server/ai/routing";
import { localDecision } from "@/server/http";
import { checkLibraryRequest } from "@/server/library-session";
import { body, endpoint, InvalidInput, libraryEndpoint } from "@/server/v7-http";

export function GET(request: Request) {
  return libraryEndpoint(request, () => {
    // An explicitly tested tool may not be assigned yet. Read its existing
    // evidence without probing a provider or changing either assignment.
    const params = new URL(request.url).searchParams;
    const selected = params.size ? modelEndpointRef.safeParse(Object.fromEntries(params)) : null;
    if (selected && !selected.success) throw new InvalidInput("Invalid tool selection");
    const { unified, fast, deep } = routing();
    return {
      fast: routeCapabilities(unified ? deep : fast, "scorer"),
      deep: routeCapabilities(deep, "reader"),
      ...(selected && { selected: routeCapabilities(selected.data, "reader") }),
    };
  });
}

const probe = modelEndpointRef.extend({ reader: z.string().regex(/^[a-f0-9]{64}$/).optional() });
const active = new Map<string, AbortController>();
// A cancellation can reach the loopback engine before the POST. Keep only
// recent random operation IDs, never a recipient or anything from the paper.
const cancelled = new Set<string>();

export function DELETE(request: Request) {
  return checkLibraryRequest(request) ?? endpoint(() => {
    const id = z.uuidv4().parse(request.headers.get("X-Capability-Check"));
    cancelled.add(id);
    if (cancelled.size > 128) cancelled.delete(cancelled.values().next().value!);
    active.get(id)?.abort();
    return { ok: true };
  });
}

export function POST(request: Request) {
  return libraryEndpoint(request, async () => {
    localDecision(request);
    const id = z.uuidv4().nullable().parse(request.headers.get("X-Capability-Check"));
    const { reader, ...ref } = await body(request, probe, 1024);
    const check = (signal: AbortSignal) =>
      checkCapabilities(ref, signal, reader ? (config) => matchesReader(reader, ref, config) : undefined);
    if (!id) return check(request.signal);
    if (active.has(id) || cancelled.has(id)) throw new InvalidInput("测试已取消或正在进行", undefined, 409);
    const controller = new AbortController();
    active.set(id, controller);
    const signal = AbortSignal.any([controller.signal, request.signal]);
    try {
      return await check(signal);
    } catch (error) {
      if (signal.aborted) throw new InvalidInput("测试已取消", undefined, 409);
      throw error;
    } finally {
      active.delete(id);
    }
  });
}
