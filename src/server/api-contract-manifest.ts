// Review policy per *explicit* Next.js export. The inventory test compares keys
// both ways, including aliases. This file must never auto-enrol a directory or
// infer policy from a method name. Implicit Next HEAD/OPTIONS have no handler.
//
// "app" includes direct local clients. "desktop" denotes the shell protocol,
// "connector" includes CORS preflight. Binding is separate from shell cookies:
//   required = checkLibraryRequest even without browser headers
//   browser  = checkBrowserLibrary, retaining headerless local clients
//   lookup   = query/session headers (+ saved views for view-lookup)
//   supplied = validate a supplied session on a native resource request
//   probe, note-* and clip use their own handshake/capability protocols
//   none     = no library binding, e.g. a loopback-only or shell-only decision
// bodyBytes bounds consumed input, 0 means no body is read. Split limits are
// per encoding or client. Outbound describes allowed destinations, including
// work dispatched to a background job. "none" excludes deliberate egress.
// errors names the response wrapper, not a guarantee about unhandled exceptions.

type Method = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";
type Caller = "app" | "desktop" | "connector" | "app-connector" | "resource" | "probe" | "fallback";
type Binding =
  | "none" | "required" | "browser" | "lookup" | "view-lookup" | "supplied"
  | "probe" | "note-read" | "note-write" | "clip";
type Limit = number | { json: number; multipart: number } | { browser: number; native: number };
type Outbound =
  | "none" | "metadata" | "metadata-model" | "model" | "pdf" | "metadata-pdf"
  | "publisher" | "release" | "model-release" | "loopback" | "job";
type Errors =
  | "respond" | "endpoint" | "local-endpoint" | "failure" | "stream"
  | "connector" | "publisher" | "status" | "desktop" | "backup" | "framework";

type Contract = Readonly<{
  caller: Caller;
  library: Binding;
  bodyBytes: Limit;
  outbound: Outbound;
  errors: Errors;
}>;

function forCaller(caller: Caller) {
  return (library: Binding, bodyBytes: Limit, outbound: Outbound, errors: Errors): Contract =>
    ({ caller, library, bodyBytes, outbound, errors });
}
const app = forCaller("app");
const desktop = forCaller("desktop");
const connector = forCaller("connector");
const appConnector = forCaller("app-connector");
const resource = forCaller("resource");
const probe = forCaller("probe");
const fallback = forCaller("fallback");
const json = 2_000_000;
const pdfUpload = 50 * 1024 * 1024 + 256 * 1024;
const clipUpload = 5 * 1024 * 1024 + 128 * 1024;
const position = { browser: 2048, native: 1024 };

export const apiContractManifest = {
  "GET /api/ui-locale": app("none", 0, "none", "failure"),
  "PUT /api/ui-locale": app("required", 128, "none", "failure"),
  "GET /api/ui-preferences": app("required", 0, "none", "failure"),
  "PATCH /api/ui-preferences": app("required", 2048, "none", "failure"),
  "GET /api/[...path]": fallback("none", 0, "none", "failure"),
  "POST /api/[...path]": fallback("none", 0, "none", "failure"),
  "PATCH /api/[...path]": fallback("none", 0, "none", "failure"),
  "PUT /api/[...path]": fallback("none", 0, "none", "failure"),
  "DELETE /api/[...path]": fallback("none", 0, "none", "failure"),

  "GET /api/automations": app("none", 0, "none", "endpoint"),
  "POST /api/automations": app("none", json, "none", "endpoint"),
  "PUT /api/automations/[id]": app("none", json, "none", "endpoint"),
  "DELETE /api/automations/[id]": app("none", 0, "none", "endpoint"),
  "POST /api/automations/[id]/run": app("none", 0, "job", "endpoint"),
  "POST /api/backfill/start": app("browser", 262_144, "job", "respond"),
  "GET /api/backfill/status": app("browser", 0, "none", "respond"),
  "GET /api/backfill/timeline": app("browser", 0, "none", "respond"),
  "GET /api/backup": app("none", 0, "none", "backup"),
  "PATCH /api/backup": app("none", 16_384, "none", "backup"),
  "POST /api/backup": app("none", 0, "none", "backup"),
  "PUT /api/backup": desktop("none", 1024, "none", "backup"),

  "GET /api/collections": app("lookup", 0, "none", "respond"),
  "HEAD /api/collections": probe("probe", 0, "none", "status"),
  "POST /api/collections": app("browser", 4096, "none", "respond"),
  "PATCH /api/collections/[id]": app("browser", 4096, "none", "respond"),
  "DELETE /api/collections/[id]": app("browser", 0, "none", "respond"),
  "GET /api/connector/health": connector("none", 0, "none", "connector"),
  "OPTIONS /api/connector/health": connector("none", 0, "none", "connector"),
  "POST /api/connector/import": connector("none", pdfUpload, "none", "connector"),
  "OPTIONS /api/connector/import": connector("none", 0, "none", "connector"),
  "GET /api/deadlines": app("none", 0, "none", "respond"),
  "GET /api/deadlines/ics": resource("none", 0, "none", "failure"),
  "POST /api/deadlines/sync": app("none", 0, "metadata", "respond"),

  "GET /api/desk": app("required", 0, "none", "endpoint"),
  "POST /api/desk": app("required", 256, "none", "endpoint"),
  "PATCH /api/desk": app("required", 24_576, "none", "endpoint"),
  "GET /api/desk/board": app("required", 0, "none", "endpoint"),
  "PUT /api/desk/board": app("required", json, "none", "endpoint"),
  "POST /api/desk/board/organize": app("required", 96_000, "model", "endpoint"),
  "GET /api/desktop": app("none", 0, "none", "framework"),
  "POST /api/desktop": desktop("none", 16_384, "model-release", "desktop"),
  "GET /api/desktop/diagnostics": desktop("required", 0, "none", "failure"),
  "GET /api/desktop/diagnostics/report": desktop("required", 0, "none", "failure"),
  "GET /api/desktop/storage-ledger": desktop("required", 0, "none", "failure"),
  "POST /api/desktop/import/activate": desktop("none", json, "none", "endpoint"),
  "POST /api/desktop/import/cancel": desktop("none", json, "none", "endpoint"),
  "POST /api/desktop/import/cleanup": desktop("none", json, "none", "endpoint"),
  "GET /api/desktop/import/copies": desktop("none", 0, "none", "endpoint"),
  "POST /api/desktop/import/inspect": desktop("none", 0, "none", "endpoint"),
  "POST /api/desktop/import/resume": desktop("none", json, "none", "endpoint"),
  "POST /api/desktop/import/rollback": desktop("none", json, "none", "endpoint"),
  "POST /api/desktop/import/start": desktop("none", json, "none", "endpoint"),
  "GET /api/desktop/import/status": desktop("none", 0, "none", "endpoint"),
  "POST /api/desktop/recommend": desktop("none", 16_384, "metadata-model", "stream"),
  "POST /api/desktop/update/cancel": desktop("none", 0, "none", "endpoint"),
  "POST /api/desktop/update/check": desktop("none", 0, "release", "endpoint"),
  "POST /api/desktop/update/download": desktop("none", json, "release", "stream"),
  "POST /api/desktop/update/install": desktop("none", json, "none", "endpoint"),
  "GET /api/desktop/update/status": desktop("none", 0, "none", "endpoint"),

  "GET /api/directions": app("none", 0, "none", "respond"),
  "POST /api/directions": app("browser", json, "none", "respond"),
  "GET /api/directions/[id]": app("none", 0, "none", "respond"),
  "PATCH /api/directions/[id]": app("browser", json, "none", "respond"),
  "DELETE /api/directions/[id]": app("browser", 0, "none", "respond"),
  "GET /api/gallery/clips": app("required", 0, "none", "local-endpoint"),
  "PATCH /api/gallery/clips/[id]": app("required", 8192, "none", "local-endpoint"),
  "POST /api/gallery/clips/[id]/caption": app("required", 1024, "model", "local-endpoint"),
  "POST /api/gallery/clips/caption-batch": app("required", 1024, "model", "local-endpoint"),
  "GET /api/health": probe("none", 0, "none", "respond"),
  "GET /api/insights": app("none", 0, "none", "respond"),
  "GET /api/jobs": app("browser", 0, "none", "respond"),
  "GET /api/jobs/[id]": app("browser", 0, "none", "respond"),
  "POST /api/jobs/[id]/cancel": app("browser", 0, "none", "respond"),
  "POST /api/jobs/[id]/retry": app("browser", 0, "job", "respond"),
  "GET /api/library-views": app("required", 0, "none", "respond"),
  "HEAD /api/library-views": app("required", 0, "none", "respond"),
  "POST /api/library-views": app("required", 8192, "none", "respond"),
  "PATCH /api/library-views/[id]": app("required", 8192, "none", "respond"),
  "DELETE /api/library-views/[id]": app("required", 0, "none", "respond"),
  "POST /api/library-views/[id]/preview": app("required", 8192, "none", "respond"),

  "GET /api/matrix": app("none", 0, "none", "respond"),
  "PATCH /api/matrix/[paperId]": app("none", 16_384, "none", "respond"),
  "GET /api/matrix/export": resource("none", 0, "none", "failure"),
  "POST /api/matrix/extract": app("none", 16_384, "model", "respond"),
  "GET /api/memory": app("browser", 0, "none", "endpoint"),
  "POST /api/memory": app("browser", json, "none", "endpoint"),
  "PATCH /api/memory/[id]": app("browser", json, "none", "endpoint"),
  "DELETE /api/memory/[id]": app("browser", 0, "none", "endpoint"),
  "GET /api/memory/export": resource("browser", 0, "none", "endpoint"),
  "POST /api/memory/restore": app("browser", json, "none", "endpoint"),
  "PUT /api/memory/settings": app("browser", json, "none", "endpoint"),
  "POST /api/memory/suggestions/[id]": app("browser", json, "none", "endpoint"),
  "GET /api/models": app("none", 0, "none", "failure"),
  "PUT /api/models": app("none", 16_384, "none", "failure"),
  "GET /api/models/capabilities": app("browser", 0, "none", "endpoint"),
  "POST /api/models/capabilities": app("browser", 1_024, "model", "endpoint"),
  "DELETE /api/models/capabilities": app("required", 0, "none", "endpoint"),
  "POST /api/models/discover": app("none", 16_384, "model", "failure"),
  "GET /api/models/ollama/tags": app("none", 0, "loopback", "status"),
  "GET /api/models/routing": app("none", 0, "none", "endpoint"),
  "PUT /api/models/routing": app("none", json, "none", "endpoint"),
  "POST /api/models/test": app("none", 16_384, "model", "failure"),

  "GET /api/news": app("browser", 0, "metadata-model", "respond"),
  "POST /api/news/[id]/interact": app("browser", 4096, "none", "respond"),
  "GET /api/news/dates": app("browser", 0, "none", "respond"),
  "GET /api/news/preferences": app("browser", 0, "none", "respond"),
  "DELETE /api/news/preferences": app("browser", 0, "none", "respond"),
  "POST /api/news/refresh": app("browser", 4096, "metadata-model", "respond"),
  "GET /api/news/schedule": app("browser", 0, "none", "respond"),
  "PUT /api/news/schedule": app("browser", 4096, "none", "respond"),
  "GET /api/news/serendipity": app("browser", 0, "metadata-model", "respond"),
  "POST /api/news/serendipity": app("browser", 4096, "metadata-model", "respond"),
  "POST /api/news/serendipity/save": app("browser", 4096, "none", "respond"),

  "GET /api/papers": app("view-lookup", 0, "none", "respond"),
  "POST /api/papers": app("browser", json, "none", "respond"),
  "GET /api/papers/[id]": app("lookup", 0, "none", "respond"),
  "PATCH /api/papers/[id]": app("browser", json, "none", "respond"),
  "DELETE /api/papers/[id]": app("browser", 0, "none", "respond"),
  "GET /api/papers/[id]/brief": app("lookup", 0, "none", "respond"),
  "POST /api/papers/[id]/brief": app("browser", 16_384, "model", "respond"),
  "POST /api/papers/[id]/download": app("browser", { json: 16_384, multipart: pdfUpload }, "pdf", "failure"),
  "GET /api/papers/[id]/export": resource("lookup", 0, "none", "failure"),
  "GET /api/papers/[id]/highlights": app("lookup", 0, "none", "respond"),
  "POST /api/papers/[id]/highlights": app("browser", json, "none", "respond"),
  "PATCH /api/papers/[id]/highlights/[highlightId]": app("browser", json, "none", "respond"),
  "DELETE /api/papers/[id]/highlights/[highlightId]": app("browser", 0, "none", "respond"),
  "GET /api/papers/[id]/highlights/[highlightId]/image": resource("clip", 0, "none", "failure"),
  "POST /api/papers/[id]/highlights/area": app("browser", clipUpload, "none", "respond"),
  "GET /api/papers/[id]/notes": app("note-read", 0, "none", "respond"),
  "HEAD /api/papers/[id]/notes": app("note-read", 0, "none", "respond"),
  "PUT /api/papers/[id]/notes": app("note-write", 1_250_000, "none", "respond"),
  "PATCH /api/papers/[id]/notes": app("note-write", 1_250_000, "none", "respond"),
  "GET /api/papers/[id]/notes/draft": app("note-read", 0, "none", "respond"),
  "HEAD /api/papers/[id]/notes/draft": app("note-read", 0, "none", "respond"),
  "PUT /api/papers/[id]/notes/draft": app("note-write", 1_250_000, "none", "respond"),
  "DELETE /api/papers/[id]/notes/draft": app("note-write", 0, "none", "respond"),
  "GET /api/papers/[id]/pdf": resource("supplied", 0, "none", "failure"),
  "HEAD /api/papers/[id]/pdf": resource("supplied", 0, "none", "failure"),
  "GET /api/papers/[id]/position": app("browser", 0, "none", "endpoint"),
  "PUT /api/papers/[id]/position": app("browser", position, "none", "endpoint"),
  "PATCH /api/papers/[id]/position": app("browser", position, "none", "endpoint"),
  "GET /api/papers/[id]/qa": app("browser", 0, "none", "endpoint"),
  "POST /api/papers/[id]/qa": app("browser", json, "model", "stream"),
  "DELETE /api/papers/[id]/qa": app("browser", 0, "none", "endpoint"),
  "GET /api/papers/[id]/related": app("lookup", 0, "metadata", "respond"),
  "POST /api/papers/[id]/review": app("required", 200_000, "metadata", "respond"),
  "POST /api/papers/[id]/translate": app("required", 1_024, "model", "respond"),
  "PATCH /api/papers/batch": app("browser", 1_048_576, "none", "respond"),
  "POST /api/papers/batch/export": resource("browser", 1_048_576, "none", "respond"),
  "GET /api/papers/count": app("lookup", 0, "none", "respond"),
  "POST /api/papers/import": app("browser", { json, multipart: pdfUpload }, "metadata", "failure"),
  "DELETE /api/papers/import": app("browser", 0, "none", "respond"),
  "GET /api/papers/search": app("lookup", 0, "metadata", "respond"),
  "POST /api/papers/search": app("browser", 1_048_576, "pdf", "respond"),

  "GET /api/patrol/status": app("none", 0, "none", "respond"),
  "PUT /api/patrol/status": app("none", 16_384, "none", "respond"),
  "POST /api/patrol/trigger": app("none", 0, "job", "respond"),
  "GET /api/profile": app("browser", 0, "none", "respond"),
  "PUT /api/profile": app("browser", json, "none", "respond"),
  "PATCH /api/profile": app("browser", json, "none", "endpoint"),
  "GET /api/profile/interests": app("browser", 0, "none", "endpoint"),
  "POST /api/profile/interests": app("browser", 16_384, "none", "endpoint"),
  "DELETE /api/profile/interests": app("browser", 0, "none", "endpoint"),
  "PATCH /api/profile/interests/[id]": app("browser", 16_384, "none", "endpoint"),
  "DELETE /api/profile/interests/[id]": app("browser", 0, "none", "endpoint"),
  "GET /api/profile/interests/explain": app("browser", 0, "none", "endpoint"),
  "POST /api/profile/interests/restore": app("browser", 4096, "none", "endpoint"),
  "PUT /api/profile/interests/settings": app("browser", 1024, "none", "endpoint"),
  "POST /api/profile/interests/signals": app("browser", 16_384, "none", "endpoint"),
  "GET /api/publishers": app("none", 0, "none", "publisher"),
  "POST /api/publishers/[id]/login": app("none", 16_384, "publisher", "publisher"),
  "GET /api/publishers/[id]/session": app("none", 0, "none", "publisher"),
  "PUT /api/publishers/[id]/session": app("none", 262_144, "none", "publisher"),
  "DELETE /api/publishers/[id]/session": app("none", 0, "none", "publisher"),
  "POST /api/publishers/[id]/test": app("none", 0, "publisher", "publisher"),
  "GET /api/publishers/downloads": app("none", 0, "none", "failure"),
  "POST /api/publishers/downloads": appConnector("none", 16_384, "none", "connector"),
  "OPTIONS /api/publishers/downloads": connector("none", 0, "none", "connector"),
  "GET /api/pulse": app("none", 0, "metadata-model", "respond"),
  "POST /api/pulse/refresh": app("none", 4096, "metadata-model", "respond"),

  "GET /api/radar": app("lookup", 0, "none", "respond"),
  "POST /api/radar": app("none", json, "none", "respond"),
  "GET /api/radar/[id]": app("lookup", 0, "none", "respond"),
  "PATCH /api/radar/[id]": app("browser", json, "none", "respond"),
  "POST /api/radar/[id]/enrich": app("browser", 0, "model", "respond"),
  "POST /api/radar/[id]/translate": app("browser", 0, "model", "respond"),
  "POST /api/radar/[id]/triage": app("browser", json, "metadata-pdf", "respond"),
  "GET /api/radar/counts": app("lookup", 0, "none", "respond"),
  "GET /api/radar/today": app("required", 0, "none", "endpoint"),
  "POST /api/radar/recalibrate": app("none", 0, "none", "respond"),
  "POST /api/radar/sync": app("browser", 262_144, "metadata-model", "respond"),
  "POST /api/reader/compare-brief": app("required", 4096, "model", "local-endpoint"),
  "POST /api/reader/discover": app("required", 65_536, "metadata", "local-endpoint"),
  "GET /api/reader/echo": app("required", 0, "none", "local-endpoint"),
  "POST /api/reader/glance": app("required", 16_384, "none", "local-endpoint"),
  "POST /api/reader/quick-explain": app("required", 65_536, "model", "local-endpoint"),
  "POST /api/reader/regions": app("required", 4096, "none", "local-endpoint"),
  "GET /api/reader/regions/interpret": app("required", 0, "none", "local-endpoint"),
  "POST /api/reader/regions/interpret": app("required", 2_810_000, "model", "local-endpoint"),
  "GET /api/reading-plans": app("required", 0, "none", "failure"),
  "POST /api/reading-plans": app("required", 4096, "none", "failure"),
  "GET /api/reading-plans/[id]": app("required", 0, "none", "failure"),
  "POST /api/reading-plans/[id]": app("required", 65_536, "none", "failure"),
  "GET /api/releases/check": app("none", 0, "none", "respond"),
  "POST /api/releases/check": app("none", 16_384, "metadata", "respond"),
  "PATCH /api/reminders/[id]": app("browser", json, "none", "endpoint"),

  "GET /api/scholars": app("browser", 0, "none", "respond"),
  "POST /api/scholars": app("browser", 65_536, "none", "respond"),
  "GET /api/scholars/[openAlexId]": app("browser", 0, "metadata", "respond"),
  "PATCH /api/scholars/[openAlexId]": app("browser", 65_536, "none", "respond"),
  "DELETE /api/scholars/[openAlexId]": app("browser", 0, "none", "respond"),
  "POST /api/scholars/[openAlexId]/enrich": app("browser", 0, "metadata", "respond"),
  "PUT /api/scholars/[openAlexId]/follow": app("browser", 16_384, "metadata", "respond"),
  "DELETE /api/scholars/[openAlexId]/follow": app("browser", 0, "none", "respond"),
  "PATCH /api/scholars/[openAlexId]/links": app("browser", 16_384, "none", "respond"),
  "POST /api/scholars/enrich-all": app("browser", 0, "metadata", "respond"),
  "GET /api/scholars/graph": app("browser", 0, "none", "failure"),
  "POST /api/scholars/graph": app("browser", 0, "metadata", "respond"),
  "GET /api/scholars/search": app("browser", 0, "metadata", "respond"),
  "POST /api/scholars/sync": app("browser", 0, "metadata", "respond"),
  "POST /api/seed": app("none", 0, "none", "respond"),

  "GET /api/steward/artifacts": app("browser", 0, "none", "endpoint"),
  "GET /api/steward/artifacts/[id]": app("browser", 0, "none", "endpoint"),
  "PATCH /api/steward/artifacts/[id]": app("browser", json, "none", "endpoint"),
  "DELETE /api/steward/artifacts/[id]": app("browser", 0, "none", "endpoint"),
  "GET /api/steward/artifacts/[id]/export": resource("browser", 0, "none", "endpoint"),
  "POST /api/steward/artifacts/[id]/save-note": app("browser", json, "none", "endpoint"),
  "GET /api/steward/chat": app("browser", 0, "none", "respond"),
  "POST /api/steward/chat": app("browser", 128_000, "metadata-model", "stream"),
  "DELETE /api/steward/chat": app("browser", 0, "none", "respond"),
  "GET /api/steward/runs/[id]": app("browser", 0, "none", "endpoint"),
  "POST /api/steward/runs/[id]/cancel": app("browser", 0, "none", "endpoint"),
  "POST /api/steward/runs/[id]/confirm": app("browser", 16_384, "job", "endpoint"),
  "GET /api/steward/runs/[id]/events": app("browser", 0, "none", "stream"),
  "POST /api/steward/runs/[id]/undo": app("browser", 2048, "none", "endpoint"),
  "GET /api/sync/health": app("none", 0, "none", "status"),
  "POST /api/synthesis": app("none", 32_768, "model", "respond"),

  "GET /api/tasks": app("browser", 0, "none", "endpoint"),
  "POST /api/tasks": app("browser", json, "none", "endpoint"),
  "DELETE /api/tasks": app("browser", 0, "none", "endpoint"),
  "PATCH /api/tasks/[id]": app("browser", json, "none", "endpoint"),
  "DELETE /api/tasks/[id]": app("browser", 0, "none", "endpoint"),
  "PATCH /api/tasks/reminders/[id]": app("browser", json, "none", "endpoint"),
  "GET /api/venues": app("none", 0, "none", "respond"),
  "POST /api/venues": app("browser", json, "none", "respond"),
  "PUT /api/venues": app("browser", json, "none", "endpoint"),
  "GET /api/venues/[id]": app("none", 0, "none", "respond"),
  "PATCH /api/venues/[id]": app("browser", json, "none", "respond"),
  "DELETE /api/venues/[id]": app("browser", 0, "none", "respond"),
  "POST /api/venues/[id]/backfill": app("none", 65_536, "job", "respond"),
  "POST /api/venues/[id]/validate": app("none", 0, "metadata", "respond"),
  "GET /api/venues/coverage": app("none", 0, "none", "respond"),

  "GET /api/watches": app("required", 0, "none", "local-endpoint"),
  "POST /api/watches": app("required", 4096, "none", "local-endpoint"),
  "PATCH /api/watches/[id]": app("required", 4096, "none", "local-endpoint"),
  "GET /api/watches/[id]/delta": app("required", 0, "none", "local-endpoint"),
  "POST /api/watches/preview": app("required", 4096, "none", "local-endpoint"),
  "GET /api/work-artifacts/[id]": app("required", 0, "none", "local-endpoint"),
  "GET /api/work-artifacts/[id]/export": resource("required", 0, "none", "local-endpoint"),
  "GET /api/work-artifacts/[id]/sources/[ordinal]": app("required", 0, "none", "local-endpoint"),
  "GET /api/work-items": app("required", 0, "none", "local-endpoint"),
  "POST /api/work-items": app("required", 32_768, "job", "local-endpoint"),
  "GET /api/work-items/[id]": app("required", 0, "none", "local-endpoint"),
  "POST /api/work-items/[id]/cancel": app("required", 0, "none", "local-endpoint"),
  "POST /api/work-items/[id]/decision": app("required", 4096, "job", "local-endpoint"),
  "GET /api/work-items/[id]/events": app("required", 0, "none", "local-endpoint"),
} as const satisfies Record<`${Method} /api${string}`, Contract>;
