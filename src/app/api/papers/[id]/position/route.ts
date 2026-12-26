import { z } from "zod";
import {
  endpoint,
  getId,
  body,
  InvalidInput,
  type Context,
} from "@/server/v7-http";
import { checkLibraryRequest, librarySession } from "@/server/library-session";
import {
  changed,
  checkSource,
  verifyAttachment,
} from "@/server/db/reading-source";
import { pdfDigest, readerPosition, readerSettings } from "@/shared/desk";

const write = readerPosition.strict().extend({
  pdfVersion: pdfDigest,
  settings: readerSettings,
  epoch: z.int().positive(),
  sequence: z.int().positive(),
  preferencesOnly: z.boolean(),
  activity: z.int().positive().optional(),
});
const clock = globalThis as typeof globalThis & { readerEpoch?: number };

function scoped(request: Request) {
  return ["x-library-session", "sec-fetch-site", "origin"].some((name) =>
    request.headers.has(name),
  );
}

export async function GET(request: Request, context: Context) {
  const browser = scoped(request);
  return (
    (browser && checkLibraryRequest(request)) ||
    endpoint(async (repo) => {
      const id = await getId(context);
      const paper = repo.getPaper(id);
      if (!paper) return;
      const version = new URL(request.url).searchParams.get("pdfVersion");
      if (browser && (!version || version !== paper.metadata.pdfSha256))
        changed();
      const position =
        repo.client
          .prepare(
            `
      SELECT page,offset,pdf_version pdfVersion,updated_at updatedAt FROM paper_reading_positions
      WHERE paper_id=? AND (? IS NULL OR pdf_version=?) ORDER BY updated_at DESC LIMIT 1
    `,
          )
          .get(id, version, version) ?? null;
      if (!browser) return { position };
      const settings = repo.client
        .prepare(
          "SELECT settings FROM reader_workspace WHERE paper_id=? AND version=? AND json_valid(settings)",
        )
        .pluck()
        .get(id, version);
      const latest = repo.client
        .prepare(
          "SELECT pdf_version FROM paper_reading_positions WHERE paper_id=? ORDER BY updated_at DESC LIMIT 1",
        )
        .pluck()
        .get(id);
      const replaced = Boolean(latest && latest !== version);
      return {
        position: replaced ? null : position,
        changed: replaced,
        settings:
          typeof settings === "string"
            ? (readerSettings.safeParse(JSON.parse(settings)).data ?? null)
            : null,
        epoch: (clock.readerEpoch = (clock.readerEpoch ?? 0) + 1),
      };
    })
  );
}

export async function PUT(request: Request, context: Context) {
  const browser = scoped(request);
  return (
    (browser && checkLibraryRequest(request)) ||
    endpoint(async (repo) => {
      const id = await getId(context);
      const data = browser ? await body(request, write, 2048) : null;
      const { pdfVersion, page, offset } =
        data ?? (await body(request, readerPosition.strict(), 1024));
      const paper = repo.getPaper(id);
      if (!paper) return;
      // Keep the original JSON contract for local non-browser clients.
      if (browser || paper.pdfPath)
        await verifyAttachment(paper, pdfVersion, page);
      return repo.client
        .transaction(() => {
          const current = repo.getPaper(id);
          if (!current) return;
          if (browser || current.pdfPath)
            checkSource(current, pdfVersion, page);
          if (data) {
            const updated = repo.client
              .prepare(
                `
          INSERT INTO reader_workspace(paper_id,version,settings,session,epoch,sequence) VALUES(?,?,?,?,?,?)
          ON CONFLICT(paper_id) DO UPDATE SET
            version=excluded.version, settings=excluded.settings, session=excluded.session,
            epoch=excluded.epoch, sequence=excluded.sequence
          WHERE session<>excluded.session OR epoch<excluded.epoch OR
              (epoch=excluded.epoch AND sequence<excluded.sequence)
        `,
              )
              .run(
                id,
                pdfVersion,
                JSON.stringify(data.settings),
                librarySession,
                data.epoch,
                data.sequence,
              );
            if (!updated.changes || data.epoch > (clock.readerEpoch ?? 0))
              throw new InvalidInput(
                "另一处阅读记录较新，请刷新",
                undefined,
                409,
              );
            if (data.preferencesOnly) return { saved: true };
          }
          // A delayed request on another paper must not steal Continue Reading.
          const updatedAt = new Date(
            Math.min(data?.activity ?? Date.now(), Date.now()),
          ).toISOString();
          repo.client
            .prepare(
              `
        INSERT INTO paper_reading_positions VALUES(?,?,?,?,?) ON CONFLICT(paper_id,pdf_version)
        DO UPDATE SET page=excluded.page,offset=excluded.offset,updated_at=excluded.updated_at
      `,
            )
            .run(id, pdfVersion, page, offset, updatedAt);
          return { position: { pdfVersion, page, offset, updatedAt } };
        })
        .immediate();
    })
  );
}
export const PATCH = PUT;
