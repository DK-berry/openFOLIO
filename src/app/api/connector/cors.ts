const localOrigins = new Set([
  "http://127.0.0.1:13210",
  "http://localhost:13210",
]);

function isLoopback(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  return /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host);
}

export function connectorHeaders(request: Request, method: "GET" | "POST") {
  const origin = request.headers.get("origin");
  const allowed =
    isLoopback(request) &&
    (origin
      ? localOrigins.has(origin) ||
        (Boolean(globalThis.openfolio) && origin === "http://"+request.headers.get("host")) ||
        /^(?:chrome-extension|extension):\/\/[a-z0-9_-]+$/i.test(origin)
      : method === "GET" && request.method === "GET");
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin" });
  if (allowed && origin) headers.set("Access-Control-Allow-Origin", origin);
  return { allowed, headers };
}

export function rejectedOrigin(headers: Headers) {
  return Response.json(
    { ok: false, message: "openFOLIO Connector 仅接受本机和浏览器扩展请求" },
    { status: 403, headers },
  );
}

export function connectorOptions(request: Request, method: "GET" | "POST") {
  const { allowed, headers } = connectorHeaders(request, method);
  if (!allowed) return rejectedOrigin(headers);

  headers.set("Access-Control-Allow-Methods", `${method}, OPTIONS`);
  headers.set("Access-Control-Allow-Headers", globalThis.openfolio ? "Content-Type, X-Folio-Connector" : "Content-Type");
  return new Response(null, { status: 204, headers });
}
