import { z } from "zod";
import { slideId } from "@/shared/desk";
import { viewId } from "@/shared/library-views";

// Tab-local references only. A fresh document never receives a note, a
// selection, a search string or a filesystem path through its URL/history.
const ticketKey = "openfolio:audience";
const returnKey = "openfolio:audience-return";
// Same-tab fallback if storage becomes unavailable mid-presentation. Only
// the mode goes in the window name, never the ticket or a library identifier.
const activeMark = "openfolio:presenting:";
const exitMark = "openfolio:exited:";
const origin = z.object({
  session: z.uuid(),
  route: z.enum([
    "reader",
    "library",
    "triage",
    "backfill",
    "directions",
    "insights",
    "pulse",
    "scholars",
    "venues",
    "settings",
  ]),
  paper: z
    .string()
    .regex(/^[\w-]{1,128}$/)
    .nullable(),
  view: viewId.nullable(),
  scroll: z.number().nonnegative(),
});
const ticket = origin.extend({
  order: z.array(slideId).min(1).max(160),
  current: slideId,
  pending: z.boolean(),
  fromBoard: z.boolean().optional(),
}).refine(({ current, order }) => order.includes(current) && new Set(order).size === order.length);
export type AudienceTicket = z.infer<typeof ticket>;

// Private history entries, including BFCache restores, must not paint behind
// an active presentation. Run in <head>, before the body and before hydration.
export const AUDIENCE_BOOT = `(function(){
  function protect() {
    if(window.name.startsWith("${exitMark}")) {
      delete document.documentElement.dataset.audienceCover;
      try {
        sessionStorage.removeItem("${ticketKey}");
        window.name=window.name.slice(${exitMark.length});
      } catch {}
      return;
    }
    var raw=null;
    try { raw=sessionStorage.getItem("${ticketKey}"); } catch {}
    if(raw===null && !window.name.startsWith("${activeMark}")) {
      delete document.documentElement.dataset.audienceCover;
      return;
    }
    // Typed addresses and same-origin redirects are not an explicit exit.
    document.documentElement.dataset.audienceCover="true";
    try {
      var ticket=JSON.parse(raw);
      if(ticket && ticket.pending===true) {
        ticket.pending=false;
        sessionStorage.setItem("${ticketKey}",JSON.stringify(ticket));
      }
    } catch {}
    location.replace("/present");
  }
  if(location.pathname!=="/present") {
    protect();
    addEventListener("pagehide",function(e){
      if(e.persisted) document.documentElement.dataset.audienceCover="true";
    });
    addEventListener("pageshow",function(e){ if(e.persisted) protect(); },true);
    addEventListener("popstate",protect,true);
  }
})();`;

function destination(source: z.infer<typeof origin>) {
  if (source.route === "reader")
    return source.paper ? "/reader/" + source.paper : "/triage";
  return (
    "/" +
    source.route +
    (source.route === "library" && source.view ? "?view=" + source.view : "")
  );
}

export function beginPresentation(
  session: string,
  order: string[],
  scroll: number,
  options?: { fromBoard?: boolean },
) {
  const [, route, paper] = location.pathname.split("/");
  const view = viewId.safeParse(
    new URLSearchParams(location.search).get("view"),
  );
  const value = ticket.parse({
    session,
    order,
    current: order[0],
    pending: true,
    fromBoard: options?.fromBoard ? true : undefined,
    scroll: Math.max(0, scroll),
    route,
    paper:
      route === "reader" && origin.shape.paper.safeParse(paper).success
        ? paper
        : null,
    view: view.success ? view.data : null,
  });
  sessionStorage.removeItem(returnKey);
  sessionStorage.setItem(ticketKey, JSON.stringify(value));
  if (window.name.startsWith(exitMark))
    window.name = window.name.slice(exitMark.length);
  window.name = activeMark + window.name;
  // Cover the outgoing document synchronously, including native dialogs.
  document.documentElement.dataset.audienceCover = "true";
  location.replace("/present");
}

export function readTicket() {
  try {
    return ticket.parse(
      JSON.parse(sessionStorage.getItem(ticketKey) ?? "null"),
    );
  } catch {
    return null;
  }
}

export function saveTicket(value: AudienceTicket) {
  sessionStorage.setItem(ticketKey, JSON.stringify(value));
}

export function leavePresentation(session: string | null) {
  const value = readTicket();
  let href = "/triage";
  if (window.name.startsWith(activeMark))
    window.name = window.name.slice(activeMark.length);
  try {
    sessionStorage.removeItem(ticketKey);
  } catch {
    // Retry removal on the next private page, without bouncing back here.
    window.name = exitMark + window.name;
  }
  try {
    if (value && value.session === session) {
      const source = origin.parse(value);
      sessionStorage.setItem(returnKey, JSON.stringify(source));
      href = destination(source);
    }
  } catch {
    /* No valid context: use a local, known destination. */
  }
  location.replace(href);
}

export function consumePresentationReturn(session: string) {
  try {
    const raw = sessionStorage.getItem(returnKey);
    if (!raw) return;
    sessionStorage.removeItem(returnKey);
    const source = origin.parse(JSON.parse(raw));
    if (
      source.session === session &&
      destination(source) === location.pathname + location.search
    )
      return source;
  } catch {
    /* Missing or stale handoff. */
  }
}
