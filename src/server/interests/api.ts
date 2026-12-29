import { z } from "zod";
import {
  interestManualCreateInput,
  interestPatchInput,
  interestRestoreInput,
  interestSignalInput,
} from "@/shared/interests";
import {
  body,
  getId,
  InvalidInput,
  libraryEndpoint,
  type Context,
} from "../v7-http";
import {
  clearInterests,
  deleteInterestTarget,
  getInterestProfile,
  patchInterestEntry,
  readTemporarySessionHeader,
  recordInterestSignal,
  restoreInterestTarget,
  updateInterestSettings,
  upsertInterestOverride,
} from "./store";
import { explainRadarItems } from "./ranking";

export const getInterests = (request?: Request) =>
  libraryEndpoint(request, (repo) => getInterestProfile(repo));

export const createManualInterest = (request: Request) =>
  libraryEndpoint(
    request,
    async (repo) => {
      const input = await body(request, interestManualCreateInput, 16_384);
      const created = upsertInterestOverride(repo, input);
      return { ok: true as const, ...created, profile: getInterestProfile(repo) };
    },
    201,
  );

export const clearAllInterests = (request: Request) =>
  libraryEndpoint(request, (repo) => {
    const scopeParam = new URL(request.url).searchParams.get("scope");
    const scope = scopeParam === "all" ? "all" : "weak";
    const cleared = clearInterests(repo, scope);
    return { ok: true as const, scope, ...cleared, profile: getInterestProfile(repo) };
  });

export const postInterestSignal = (request: Request) =>
  libraryEndpoint(request, async (repo) => {
    const input = await body(request, interestSignalInput, 16_384);
    const temporarySessionId =
      input.temporarySessionId ?? readTemporarySessionHeader(request);
    return recordInterestSignal(
      repo,
      temporarySessionId ? { ...input, temporarySessionId } : input,
    );
  });

export const putInterestSettings = (request: Request) =>
  libraryEndpoint(request, async (repo) => {
    const input = await body(
      request,
      z.strictObject({ learningPaused: z.boolean() }),
      1024,
    );
    const settings = updateInterestSettings(repo, input);
    return { ok: true as const, settings };
  });

export const getInterestExplanations = (request: Request) =>
  libraryEndpoint(request, (repo) => {
    const params = new URL(request.url).searchParams;
    const library = params.has("paperIds");
    const rawIds = params.get(library ? "paperIds" : "ids") ?? "";
    const ids = rawIds
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 128)
      .slice(0, 50);
    return explainRadarItems(repo, ids, Date.now(), library ? "library" : "radar");
  });

export const patchInterest = (request: Request, context: Context) =>
  libraryEndpoint(request, async (repo) => {
    const id = decodeURIComponent(await getId(context));
    const patch = await body(request, interestPatchInput, 16_384);
    const updated = patchInterestEntry(repo, id, patch);
    if (!updated) return;
    return { ...updated, profile: getInterestProfile(repo) };
  });

export const deleteInterest = (request: Request, context: Context) =>
  libraryEndpoint(request, async (repo) => {
    const id = decodeURIComponent(await getId(context));
    const deleted = deleteInterestTarget(repo, id);
    if (!deleted) return;
    return { ...deleted, profile: getInterestProfile(repo) };
  });

export const restoreInterest = (request: Request) =>
  libraryEndpoint(request, async (repo) => {
    const input = await body(request, interestRestoreInput, 4096);
    const ok = restoreInterestTarget(repo, input);
    if (!ok) throw new InvalidInput("撤销时间已过", undefined, 409);
    return { ok: true as const, profile: getInterestProfile(repo) };
  });
