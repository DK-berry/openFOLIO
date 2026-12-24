import { z } from "zod";
import { scholarGraphResponse } from "./v4";
import { httpUrl, label, year } from "./domain";
import {
  scholar as originalScholar,
  scholarSearchCandidate as originalCandidate,
} from "./v3";

const category = z.enum(["primary", "general", "other"]);
const clearableUrl = z
  .union([httpUrl, z.literal(""), z.null()])
  .transform((value) => value || null);
const orcid = z
  .string()
  .trim()
  .regex(/^(?:https?:\/\/orcid\.org\/)?\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/i)
  .transform((value) => "https://orcid.org/" + value.slice(-19).toUpperCase());
export const scholarLinksInput = z.strictObject({
  homepageUrl: clearableUrl.optional(),
  googleScholarUrl: clearableUrl.optional(),
  orcid: z
    .union([orcid, z.literal(""), z.null()])
    .transform((value) => value || null)
    .optional(),
  githubUrl: clearableUrl.optional(),
  dblpUrl: clearableUrl.optional(),
});
export const scholarOpenAlexId = z
  .string()
  .trim()
  .transform((s) => s.replace(/^https?:\/\/openalex\.org\//i, "").toUpperCase())
  .pipe(z.string().regex(/^A\d{1,32}$/));
export const scholarKey = z.union([
  scholarOpenAlexId,
  z.templateLiteral(["manual:", z.uuid()]),
]);
const editable = scholarLinksInput.extend({
  name: label,
  institution: z.string().trim().max(512),
  category,
  bio: z.string().trim().max(4096).optional(),
  followed: z.boolean().optional(),
});
export const scholarCreateInput = editable.extend({
  openAlexId: scholarOpenAlexId.optional(),
  followed: z.boolean().default(true),
});
export const scholarUpdateInput = editable
  .partial()
  .refine((value) => Object.keys(value).length > 0);
export type ScholarCreateInput = z.infer<typeof scholarCreateInput>;
export type ScholarUpdateInput = z.infer<typeof scholarUpdateInput>;

const v6Fields = {
  bio: z.string(),
  manualFields: z.array(z.string()),
  source: z.enum(["preset", "openalex", "manual"]),
  githubUrl: httpUrl.nullable(),
  name: label,
  institution: z.string(),
  category: z.string(),
  followed: z.boolean(),
};
export const scholarRecord = originalScholar.extend(v6Fields);
// Existing graph and search clients also accept profiles produced before V6.
const optionalFields = z.object(v6Fields).partial().shape;
export const compatibleScholar = originalScholar.extend(optionalFields);
export const compatibleScholarGraph = scholarGraphResponse.extend({
  nodes: z.array(compatibleScholar),
});
export const compatibleCandidate = originalCandidate.extend(optionalFields);

export const publisherConfigUpdateInput = z
  .strictObject({
    institutionName: z.string().trim().max(200).optional(),
    portalUrl: z.string().trim().max(2048).optional(),
    cookieHeader: z.string().trim().max(16384).optional(),
    curlCommand: z.string().trim().min(1).max(131072).optional(),
    proxyPrefix: z.string().trim().max(2048).optional(),
    proxyPrefixUrl: z.string().trim().max(2048).optional(),
  })
  .refine(
    (input) =>
      Object.keys(input).length > 0 &&
      !(input.cookieHeader && input.curlCommand) &&
      !(input.proxyPrefix !== undefined && input.proxyPrefixUrl !== undefined),
  );
export const publisherBrowserInfo = z.strictObject({
  id: z.enum(["msedge", "chrome", "brave", "arc", "chromium"]),
  label,
  available: z.boolean(),
});
// The configured WebVPN host may be an IP address or an intranet name.
export const publisherPageUrl = z.url({ protocol: /^https?$/ }).max(4096);
export const publisherLoginResponse = z.strictObject({
  ok: z.literal(true),
  mode: z.enum(["managed", "default_browser"]),
  loginUrl: publisherPageUrl,
  message: z.string(),
  status: z.enum(["browser_opened", "saved", "closed"]),
  browser: publisherBrowserInfo.optional(),
});
export type PublisherBrowserInfo = z.infer<typeof publisherBrowserInfo>;
export type PublisherLoginResponse = z.infer<typeof publisherLoginResponse>;
export type PublisherConfigUpdateInput = z.infer<
  typeof publisherConfigUpdateInput
>;

export const serendipityPaper = z.strictObject({
  day: z.iso.date(),
  title: z.string().min(1),
  authors: z.array(z.string()).default([]),
  venue: z.string().default(""),
  year: year.nullable(),
  discipline: label,
  externalUrl: httpUrl,
  doi: z.string().nullable(),
  abstract: z.string().default(""),
  whyReadZh: z.string(),
  crossDomainInsightZh: z.string(),
  sharpTakeZh: z.string(),
  savedPaperId: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export const newsKindSchema = z.enum([
  "community",
  "conference",
  "industry",
  "official",
]);
export const uiActionSchema = z.strictObject({
  type: z.enum([
    "set_theme",
    "switch_model",
    "navigate",
    "refresh_views",
    "open_url",
  ]),
  payload: z.record(z.string(), z.unknown()),
});
export type SerendipityPaper = z.infer<typeof serendipityPaper>;
export type NewsKind = z.infer<typeof newsKindSchema>;
export type UiAction = z.infer<typeof uiActionSchema>;
