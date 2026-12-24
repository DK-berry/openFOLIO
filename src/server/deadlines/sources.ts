import * as https from "node:https";
import { Readable } from "node:stream";
// The locked js-yaml 4 package ships without declarations.
// @ts-expect-error js-yaml has no bundled TypeScript definitions
import { load, JSON_SCHEMA } from "js-yaml";
import { z } from "zod";
import { outboundFetch, outboundUrl, readBounded } from "../outbound";
import type { Edition, Milestone } from "./types";
import { RankSchema } from "./schemas";

const hosts = new Set([
  "raw.githubusercontent.com",
  "huggingface.co",
  "api2.openreview.net",
  "us.aws.cdn.hf.co",
  "eu.aws.cdn.hf.co",
  "cas-bridge.xethub.hf.co",
  "cdn-lfs.hf.co",
  "cdn-lfs-us-1.hf.co",
  "cdn-lfs.huggingface.co",
]);
export async function download(
  input: string,
  headers: Record<string, string> = {},
  timeout = 10000,
) {
  const signal = AbortSignal.timeout(timeout);
  const proxy = process.env.FOLIO_PROXY_URL;
  let url = outboundUrl(input);
  for (let i = 0; i < 6; i++) {
    if (!hosts.has(url.hostname) || url.port) throw Error("未授权的数据源");
    const response: Response = proxy
      ? await new Promise((resolve, reject) => {
          const agent = new https.Agent({
            proxyEnv: { NODE_ENV: process.env.NODE_ENV, HTTPS_PROXY: proxy },
            keepAlive: false,
          });
          https
            .get(url, { agent, signal, headers }, (res) => {
              const status = res.statusCode ?? 502;
              if (status === 304) res.resume();
              resolve(
                new Response(
                  status === 304
                    ? null
                    : (Readable.toWeb(res) as ReadableStream<Uint8Array>),
                  {
                    status,
                    headers: new Headers(
                      Object.entries(res.headers).flatMap(([k, v]) =>
                        v ? [[k, String(v)] as [string, string]] : [],
                      ),
                    ),
                  },
                ),
              );
            })
            .on("error", reject);
        })
      : await outboundFetch(url.href, { headers, signal, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    void response.body?.cancel().catch(() => {});
    const location = response.headers.get("location");
    if (!location) break;
    url = outboundUrl(new URL(location, url).href);
  }
  throw Error("数据源重定向失败");
}

const pending = new Map<string, Promise<string>>();
const cache = new Map<
  string,
  { text: string; etag: string | null; expires: number }
>();
export function cachedText(url: string, ttl = 3600000) {
  let task = pending.get(url);
  if (!task) {
    task = requestText(url, ttl).finally(() => pending.delete(url));
    pending.set(url, task);
  }
  return task;
}
async function requestText(url: string, ttl: number) {
  const prev = cache.get(url);
  if (prev && prev.expires > Date.now()) return prev.text;
  const res = await download(
    url,
    prev?.etag ? { "If-None-Match": prev.etag } : {},
  );
  if (res.status === 304 && prev) {
    prev.expires = Date.now() + ttl;
    return prev.text;
  }
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    if (res.status !== 404) throw Error("HTTP " + res.status);
  }
  const text = res.ok
    ? (await readBounded(res.body, 1000000)).toString("utf8")
    : "";
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  cache.set(url, {
    text,
    etag: res.headers.get("etag"),
    expires: Date.now() + ttl,
  });
  return text;
}

export function dateIso(raw: string, zone: string) {
  const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d)(:\d\d)?)?$/.exec(raw.trim());
  if (!m || !z.iso.date().safeParse(m[1]).success) return;
  const local = Date.parse(
    m[1] + "T" + (m[2] ?? "23:59") + (m[3] ?? (m[2] ? ":00" : ":59")) + "Z",
  );
  if (!Number.isFinite(local)) return;
  const tz = zone.trim().toUpperCase();
  if (tz === "PT") {
    const wall = new Date(local).toLocaleString("sv-SE", {
      timeZone: "America/Los_Angeles",
    });
    return new Date(
      local * 2 - Date.parse(wall.replace(" ", "T") + "Z"),
    ).toISOString();
  }
  const offset = /^(?:UTC|GMT)(?:([+-])(\d{1,2})(?::?(\d{2}))?)?$/.exec(
    tz === "AOE" ? "UTC-12" : tz,
  );
  if (!offset || Number(offset[2]) > 14 || Number(offset[3]) >= 60) return;
  const minutes =
    (Number(offset[2] ?? 0) * 60 + Number(offset[3] ?? 0)) *
    (offset[1] === "-" ? -1 : 1);
  return new Date(local - minutes * 60000).toISOString();
}

const labels = {
  abstract: "摘要截止",
  submission: "全文截止",
  review_release: "评审公布",
  rebuttal: "作者回复截止",
  notification: "录用通知",
  camera_ready: "终稿截止",
  conference: "会议开始",
};
type Kind = Milestone["type"];
export function milestone(
  type: Kind,
  rawDate: string,
  timezone: string,
  label?: string,
  comment?: string,
): Milestone[] {
  const iso = dateIso(rawDate, timezone);
  return iso
    ? [
        {
          type,
          label: label || labels[type],
          rawDate,
          dateIso: iso,
          timezone,
          comment: comment || null,
        },
      ]
    : [];
}
function conference(raw: string, year: number) {
  const m = /^([A-Za-z]+)\s+(\d{1,2})\b/.exec(raw);
  if (m) {
    const month =
      "january february march april may june july august september october november december"
        .split(" ")
        .findIndex((s) => s.startsWith(m[1].toLowerCase()));
    if (month < 0) return [];
    raw =
      year +
      "-" +
      String(month + 1).padStart(2, "0") +
      "-" +
      m[2].padStart(2, "0");
  }
  return milestone("conference", raw + " 00:00:00", "UTC");
}
const object = z.record(z.string(), z.unknown());
function rows(value: unknown) {
  return Array.isArray(value)
    ? value.filter(
        (v): v is Record<string, unknown> =>
          !!v && typeof v === "object" && !Array.isArray(v),
      )
    : [];
}
function yaml(text: string) {
  return rows(load(text, { schema: JSON_SCHEMA, maxDepth: 25 }));
}
function str(v: unknown) {
  return typeof v === "string" ? v.trim() : "";
}
function metadata(row: Record<string, unknown>): Edition {
  const link = z.httpUrl().safeParse(row.link);
  const year = Number(row.year);
  const dateText = str(row.date);
  const place =
    str(row.place) ||
    [str(row.city), str(row.country)].filter(Boolean).join(", ");
  return {
    year,
    milestones: conference(str(row.start) || dateText, year),
    ...(link.success && { websiteUrl: link.data }),
    ...(dateText && { dateText }),
    ...(place && { place }),
  };
}

export function parseCcf(text: string): Edition[] {
  return yaml(text).flatMap((series) => {
    const rank = object.safeParse(series.rank).data;
    return rows(series.confs).map((row) => {
      const edition = metadata(row);
      const fields = {
        abstract_deadline: "abstract",
        deadline: "submission",
        rebuttal_deadline: "rebuttal",
        decision_deadline: "notification",
        camera_ready_deadline: "camera_ready",
      } as const;
      for (const line of rows(row.timeline)) {
        for (const [key, kind] of Object.entries(fields))
          edition.milestones.push(
            ...milestone(
              kind,
              str(line[key]),
              str(row.timezone) || "AoE",
              undefined,
              str(line.comment),
            ),
          );
      }
      return {
        ...edition,
        fullName: str(series.description),
        ccfRank: RankSchema.safeParse(rank?.ccf).data,
        coreRank: str(rank?.core) || undefined,
      };
    });
  });
}
export function parseAi(text: string): Edition[] {
  const types: Record<string, Kind> = {
    abstract: "abstract",
    submission: "submission",
    paper: "submission",
    review_release: "review_release",
    rebuttal_end: "rebuttal",
    notification: "notification",
    camera_ready: "camera_ready",
  };
  return yaml(text).map((row) => {
    const edition = metadata(row);
    for (const deadline of rows(row.deadlines)) {
      const type = types[str(deadline.type)];
      if (typeof type === "string")
        edition.milestones.push(
          ...milestone(
            type,
            str(deadline.date),
            str(deadline.timezone) || str(row.timezone) || "AoE",
            str(deadline.label),
            str(deadline.comment),
          ),
        );
    }
    return { ...edition, fullName: str(row.full_name) };
  });
}
export function acceptRate(text: string) {
  const latest = yaml(text)
    .flatMap((r) => rows(r.accept_rates))
    .filter(
      (r) =>
        Number(r.submitted) > 0 &&
        Number(r.accepted) > 0 &&
        Number(r.accepted) <= Number(r.submitted),
    )
    .sort((a, b) => Number(b.year) - Number(a.year))[0];
  if (!latest) return;
  const { year, submitted, accepted } = latest;
  return (
    year +
    ": " +
    ((100 * Number(accepted)) / Number(submitted)).toFixed(1) +
    "% (" +
    Number(accepted).toLocaleString("en-US") +
    "/" +
    Number(submitted).toLocaleString("en-US") +
    ")"
  );
}

// Prefer the more granular provider by milestone kind, preserving multiple rounds.
export function mergeEdition(base: Edition, next: Edition): Edition {
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(next).filter(([, v]) => v != null && v !== ""),
    ),
    milestones: [
      ...base.milestones.filter(
        (m) => !next.milestones.some((n) => n.type === m.type),
      ),
      ...next.milestones,
    ].sort((a, b) => a.dateIso.localeCompare(b.dateIso)),
  };
}

export function sourcePaths(key: string, category: string) {
  const slug =
    new Map(
      Object.entries({
        neurips: "nips",
        kdd: "sigkdd",
        acmmm: "mm",
        ecmlpkdd: "pkdd",
      }),
    ).get(key) ?? key;
  const sub =
    key === "www"
      ? "MX"
      : key === "acmmm"
        ? "CG"
        : key === "icwsm" || category === "HCI"
          ? "HI"
          : category === "DM"
            ? "DB"
            : category === "Systems"
              ? "DS"
              : "AI";
  const ai =
    key === "acmmm" ? "acm_mm" : key === "ecmlpkdd" ? "ecml_pkdd" : key;
  const base = "https://raw.githubusercontent.com/";
  const ccf = base + "ccfddl/ccf-deadlines/main/";
  return [
    ccf + "conference/" + sub + "/" + slug + ".yml",
    base + "huggingface/ai-deadlines/main/src/data/conferences/" + ai + ".yml",
    ccf + "accept_rates/" + sub + "/" + slug + ".yml",
  ];
}
