import { z } from "zod";
import { libraryCriteria, viewId } from "@/shared/library-views";
import { id } from "@/shared";

const common = {
  session: z.uuid(),
  paper: id,
  item: id,
  top: z.number(),
  scroll: z.number(),
};
const deskOrigin = z.enum([
  "/library",
  "/triage",
  "/backfill",
  "/pulse",
  "/pulse/today",
  "/scholars",
]);
const point = z.discriminatedUnion("route", [
  z.object({
    route: z.literal("workspace"),
    path: deskOrigin,
    view: viewId.nullable(),
    session: z.uuid(),
    paper: id,
    reopen: z.boolean(),
  }),
  z.object({
    ...common,
    route: z.literal("library"),
    view: viewId.nullable(),
    updated: z.string().optional(),
    criteria: libraryCriteria,
    mode: z.enum(["compact", "cards"]),
  }),
  z.object({
    ...common,
    route: z.literal(["triage", "backfill"]),
    mode: z.enum(["swipe", "list"]),
    page: z.int().min(0).max(500),
    detail: z.boolean(),
    body: z.number(),
  }),
]);
type Point = z.infer<typeof point>;
const key = "openfolio:reader-return";

// One same-tab return trip. No title, PDF location or query is written to a
// reader URL. Only a validated view UUID can be added to the library route.
export function saveReturnPoint(value: Point) {
  try {
    sessionStorage.setItem(key, JSON.stringify(point.parse(value)));
  } catch {
    /* optional */
  }
}
export function readReturnPoint(session: string) {
  try {
    const value = point.parse(
      JSON.parse(sessionStorage.getItem(key) ?? "null"),
    );
    if (value.session === session) return value;
  } catch {
    /* private browsing, old engine or missing origin */
  }
}
export function forgetReturnPoint() {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* optional */
  }
}
export function leaveWorkspace(
  session: string,
  paper: string,
  reopen: boolean,
) {
  const path = deskOrigin.safeParse(location.pathname);
  if (!path.success) return;
  const view =
    path.data === "/library"
      ? (viewId.safeParse(new URLSearchParams(location.search).get("view"))
          .data ?? null)
      : null;
  saveReturnPoint({
    session,
    paper,
    route: "workspace",
    path: path.data,
    view,
    reopen,
  });
}

export function returnHref(session: string, paper: string) {
  const saved = readReturnPoint(session);
  if (saved?.paper !== paper) return null;
  if (saved.route === "workspace")
    return saved.view ? "/library?view=" + saved.view : saved.path;
  if (saved.route === "library" && saved.view)
    return "/library?view=" + saved.view;
  return "/" + saved.route;
}
