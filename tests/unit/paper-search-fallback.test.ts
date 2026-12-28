import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { paperSearchAddInput, paperSearchResponse } from "@/components/library/paper-search-contract";
import { openRepository, type Repository } from "@/server/db";
import { addSearchedPaper, paperSearchQuery, searchPapers } from "@/server/papers/search";
import { venueInput } from "@/shared";

const q = "Marine microplastics ecology";
const id = "2502.20014";
const doi = "10.5555/marine";
const primary = ["OpenAlex", "Semantic Scholar", "Crossref"];
const arxiv = "export.arxiv.org";
const feed = (...entries: string[]) => new Response("<feed>" + entries.join("") + "</feed>");
function entry(number = id, title = "Marine microplastics and coral ecology", pdf = number) {
  return '<entry><title>' + title + '</title><id>http://arxiv.org/abs/' + number +
    'v2</id><author><name>A. Researcher</name></author><published>2025-02-01</published>' +
    '<arxiv:doi>' + doi + '</arxiv:doi><link type="application/pdf" href="https://arxiv.org/pdf/' +
    pdf + 'v2"/></entry>';
}

let repo: Repository;
let now = Date.UTC(2035, 0, 1);
let requests: { url: URL; headers: Headers; signal: AbortSignal }[];
beforeEach(() => {
  repo = openRepository(":memory:");
  requests = [];
  for (const key of ["FOLIO_PROXY_URL", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"])
    vi.stubEnv(key, "");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now += 60_000);
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), ms);
    return controller.signal;
  });
});
afterEach(() => {
  if (repo.isOpen()) repo.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function sources(respond: (host: string, signal: AbortSignal) => Response | Promise<Response> | undefined) {
  vi.stubGlobal("fetch", (input: string, { headers, signal }: { headers: HeadersInit; signal: AbortSignal }) => {
    const url = new URL(input);
    requests.push({ url, headers: new Headers(headers), signal });
    return Promise.resolve(respond(url.hostname, signal) ?? new Response(null, { status: 429 }));
  });
}
function lookup(params: Record<string, string | undefined> = {}, signal?: AbortSignal) {
  return searchPapers(repo, paperSearchQuery.parse({ q, limit: "6", ...params }), signal);
}
function hang(signal: AbortSignal) {
  return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

it.each(["api.crossref.org", "api.openalex.org"])("keeps a 4.2s publication from %s after two 429s", async source => {
  sources(host => {
    if (host !== source) return;
    const data = source === "api.crossref.org"
      ? { message: { items: [{ DOI: doi, title: [q], published: { "date-parts": [[2025]] } }] } }
      : { results: [{ title: q, doi }] };
    return new Promise(resolve => setTimeout(() => resolve(Response.json(data)), 4200));
  });
  const pending = lookup();
  await vi.advanceTimersByTimeAsync(4199);
  expect(requests).toHaveLength(3);
  expect(requests.find(r => r.url.hostname === source)?.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toMatchObject({ results: [{ doi }], unavailableSources:
    primary.filter(s => s !== (source === "api.crossref.org" ? "Crossref" : "OpenAlex")) });
  expect(requests).toHaveLength(3);
});

it("never starts a fourth request if a primary uses its entire five seconds", async () => {
  sources((host, signal) => host === "api.crossref.org" ? hang(signal) : undefined);
  const pending = lookup();
  await vi.advanceTimersByTimeAsync(4999);
  expect(requests[2]?.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toEqual({ results: [], unavailableSources: primary });
  expect(requests[2]?.signal.aborted).toBe(true);
  expect(requests).toHaveLength(3);
});

it("can use the remaining time after Scholar exhausts its own 3.5s", async () => {
  sources((host, signal) => {
    if (host === "api.semanticscholar.org") return hang(signal);
    if (host === arxiv) return new Promise(resolve => setTimeout(() => resolve(feed(entry())), 1400));
  });
  const pending = lookup();
  await vi.advanceTimersByTimeAsync(3499);
  expect(requests).toHaveLength(3);
  expect(requests[1]!.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests[1]!.signal.aborted).toBe(true);
  expect(requests.map(r => r.url.hostname)).toEqual(["api.openalex.org", "api.semanticscholar.org", "api.crossref.org", arxiv]);
  await vi.advanceTimersByTimeAsync(1400);
  expect(await pending).toMatchObject({ unavailableSources: primary, results: [{ arxivId: id }] });
});

it("uses a single anonymous literal query and saves a preprint separately from the reported publication", async () => {
  vi.stubEnv("OPENALEX_MAILTO", "not-for-arxiv@example.invalid");
  vi.stubEnv("OPENALEX_API_KEY", "only-for-openalex");
  sources(host => host === arxiv ? feed(entry(), entry(), entry("2502.20015")) : undefined);
  const response = paperSearchResponse.parse(await lookup({ limit: "1" }));
  expect(requests).toHaveLength(4);
  const { url, headers } = requests.at(-1)!;
  expect(url.origin + url.pathname).toBe("https://export.arxiv.org/api/query");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    search_query: 'all:"Marine" AND all:"microplastics" AND all:"ecology"', max_results: "2",
  });
  expect(Object.fromEntries(headers)).toEqual({ accept: "application/atom+xml", "user-agent": "Folio/2.0" });
  expect(response.unavailableSources).toEqual(primary);
  expect(response.results).toHaveLength(1);
  const row = response.results[0]!;
  expect(row).toMatchObject({
    uniqueKey: "arxiv:" + id, arxivId: id, venueName: "arXiv", year: 2025, inLibrary: false,
    url: "https://arxiv.org/abs/" + id, openAccessPdfUrl: "https://arxiv.org/pdf/" + id + ".pdf",
    openAccessPdfVersion: "submittedVersion",
    evidence: [{ subject: "arxiv:" + id, source: "arXiv", kind: "published", target: doi }],
  });
  expect(row.doi).toBeUndefined();
  const input = paperSearchAddInput.parse({ title: row.title, authors: row.authors, arxivId: row.arxivId,
    evidence: row.evidence, url: row.url, openAccessPdfUrl: row.openAccessPdfUrl,
    openAccessPdfVersion: row.openAccessPdfVersion, downloadOaPdf: false });
  const { paper } = addSearchedPaper(repo, input);
  expect(paper).toMatchObject({ doi: null, arxivId: id, metadata: { publicationEvidence: row.evidence } });
  expect(addSearchedPaper(repo, input).alreadyExists).toBe(true);
  await vi.advanceTimersByTimeAsync(3100);
  expect((await lookup()).results.map(x => [x.arxivId, x.inLibrary])).toEqual([[id, true], ["2502.20015", false]]);
});

it("ignores directory links, wrong identifiers, front matter and unrelated results", async () => {
  sources(host => host === arxiv ? feed(
    entry(id, "Table of contents for marine microplastics ecology"),
    entry(id, "Marine optics"),
    entry(id, "Marine microplastics ecology", "1905.07610"),
    entry().replace(/<link.*?\/>/, ""),
    entry().replace(/https:.*?v2"/, 'https://arxiv.org/list/physics/"'),
    entry().replace("https://arxiv.org/pdf/", "https://elsewhere.invalid/pdf/"),
    entry().replace("v2\"", "v2/\""),
  ) : undefined);
  expect(await lookup()).toEqual({ results: [], unavailableSources: primary });
  expect(requests).toHaveLength(4);
});

it.each([
  ["empty", () => feed(), primary],
  ["self-closing empty feed", () => new Response('<feed xmlns="http://www.w3.org/2005/Atom"/>'), primary],
  ["missing body", () => new Response(""), [...primary, "arXiv"]],
  ["wrong envelope", () => new Response("denied<feed>" + entry() + "</feed>"), [...primary, "arXiv"]],
  ["bad feed", () => new Response("<html>denied</html>"), [...primary, "arXiv"]],
  ["rate-limited", () => new Response(null, { status: 429 }), [...primary, "arXiv"]]] as const)(
  "distinguishes %s backup from a hit", async (_, response, unavailableSources) => {
    sources(host => host === arxiv ? response() : undefined);
    expect(await lookup()).toEqual({ results: [], unavailableSources });
    expect(requests).toHaveLength(4);
  });

it("does not substitute for a reachable source with no hits", async () => {
  sources(host => host === "api.crossref.org" ? Response.json({ message: { items: [] } }) : undefined);
  expect(await lookup()).toEqual({ results: [], unavailableSources: primary.slice(0, 2) });
  expect(requests).toHaveLength(3);
});

it.each([{ venue: "Machine Learning" }, { venue: "0885-6125" }, { author: "Chen" }, { year: "2025" },
  { q: doi }, { q: "PMID: 12345678" }, { q: "12345678" }, { q: "PMC12345678" }, { q: "W1234567890" },
  { q: "ISSN 0885-6125" }, { q: "marine -plastics" }, { q: "marine OR ecology" }, { q: "all:*" }, { q: "the and" }])(
  "never broadens a filtered request or identifier %j", async params => {
    sources(() => undefined);
    const result = await lookup(params);
    expect(result.results).toEqual([]);
    expect(requests).toHaveLength(3);
    expect(requests.some(r => r.url.hostname === arxiv)).toBe(false);
    if (params.venue) expect(result.venueStatus).toBe("unavailable");
  });

it("does not reactivate a disabled arXiv connector", async () => {
  repo.addVenue(venueInput.parse({ kind: "preprint", abbr: "Archive", fullName: "Test archive",
    connectorType: "arxiv", connectorConfig: {}, enabled: false }));
  sources(() => undefined);
  expect(await lookup()).toEqual({ results: [], unavailableSources: primary });
  expect(requests).toHaveLength(3);
});

it.each(["arXiv:" + id, "preprint coral ecology"])("keeps one explicit arXiv request for %s", async query => {
  sources(() => undefined);
  await lookup({ q: query });
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(1);
});

it("keeps the shared deadline for a stalled replacement and does not retry", async () => {
  sources((host, signal) => {
    if (host === "api.crossref.org")
      return new Promise(resolve => setTimeout(() => resolve(new Response(null, { status: 503 })), 1700));
    if (host === arxiv) return hang(signal);
  });
  const pending = lookup();
  await vi.advanceTimersByTimeAsync(1699);
  expect(requests).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(3300);
  expect(requests).toHaveLength(4);
  expect(requests.at(-1)!.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests).toHaveLength(4);
  expect(requests.at(-1)!.signal.aborted).toBe(true);
  expect(await pending).toEqual({ results: [], unavailableSources: [...primary, "arXiv"] });
});

it("cancels the active replacement and does not start another one in the same interval", async () => {
  const controller = new AbortController();
  sources((host, signal) => host === arxiv ? hang(signal) : undefined);
  const pending = lookup({}, controller.signal);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests).toHaveLength(4);
  const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await cancelled;
  expect(requests.at(-1)!.signal.aborted).toBe(true);
  await lookup();
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(1);
});

it("requires the topic in the paper itself, not just in an upstream query, category or author", async () => {
  sources(host => host === arxiv ? feed(
    entry(id, "Marine ecology of phytoplankton").replace("A. Researcher", "Microplastics"),
    entry("2502.20015", "Monitoring microplastics").replace("</entry>", "<summary>Studies of marine ecology</summary></entry>"),
  ) : undefined);
  expect((await lookup()).results.map(row => row.arxivId)).toEqual(["2502.20015"]);
});

it("does not truncate a slower primary after a valid empty response", async () => {
  sources(host => {
    if (host === "api.openalex.org") return Response.json({ results: [] });
    if (host === "api.crossref.org")
      return new Promise(resolve => setTimeout(() => resolve(Response.json({ message: { items: [] } })), 4200));
  });
  const pending = lookup();
  await vi.advanceTimersByTimeAsync(4200);
  expect(await pending).toEqual({ results: [], unavailableSources: ["Semantic Scholar"] });
  expect(requests).toHaveLength(3);
  expect(requests.at(-1)!.signal.aborted).toBe(false);
});

it("rechecks the disabled source before handing over a query", async () => {
  const response = Promise.withResolvers<Response>();
  sources(host => host === "api.crossref.org" ? response.promise : undefined);
  const pending = lookup();
  repo.addVenue(venueInput.parse({ kind: "preprint", abbr: "arXiv", fullName: "Test archive",
    connectorType: "arxiv", connectorConfig: {}, enabled: false }));
  response.resolve(new Response(null, { status: 503 }));
  expect(await pending).toEqual({ results: [], unavailableSources: primary });
  expect(requests).toHaveLength(3);
});

it("honors Retry-After instead of attempting another automatic request", async () => {
  sources(host => host === arxiv ? new Response(null, { status: 429, headers: { "Retry-After": "10" } }) : undefined);
  await lookup();
  await vi.advanceTimersByTimeAsync(5000);
  await lookup();
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5100);
  await lookup();
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(2);
});

it("allows an immediate explicit id search to wait for the arXiv interval within its own budget", async () => {
  sources(host => host === arxiv ? feed(entry()) : undefined);
  await lookup();
  const pending = lookup({ q: id });
  await vi.advanceTimersByTimeAsync(2999);
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect((await pending).results[0]?.arxivId).toBe(id);
  expect(requests.at(-1)?.url.searchParams.get("id_list")).toBe(id);
});

it("bounds a stalled primary even when the transport ignores its signal", async () => {
  sources(host => host === "api.crossref.org" ? new Promise(() => {}) : host === arxiv ? feed(entry()) : undefined);
  const settled = vi.fn();
  void lookup().then(settled);
  await vi.advanceTimersByTimeAsync(5000);
  expect(settled).toHaveBeenCalledWith({ results: [], unavailableSources: primary });
  expect(requests).toHaveLength(3);
});

it("identifies arXiv's HTTP 200 Atom error document as a source failure", async () => {
  sources(host => host === arxiv ? feed('<entry><id xmlns="http://www.w3.org/2005/Atom">' +
    'http://arxiv.org/api/errors#incorrect_id_format</id><title>Error</title></entry>') : undefined);
  expect(await lookup()).toEqual({ results: [], unavailableSources: [...primary, "arXiv"] });
});

it("leaves all primary results alone, even if a slow winner has no PDF", async () => {
  sources(host => host === "api.openalex.org"
    ? new Promise(resolve => setTimeout(() => resolve(Response.json({ results: [{ title: q, doi }] })), 3400))
    : undefined);
  const pending = lookup();
  await vi.advanceTimersByTimeAsync(3400);
  expect(await pending).toMatchObject({ results: [{ doi }], unavailableSources: primary.slice(1) });
  expect(requests).toHaveLength(3);
});

it("preserves the eight-second Crossref deadline for a constrained search", async () => {
  sources((host, signal) => host === "api.crossref.org" ? hang(signal) : undefined);
  const pending = lookup({ venue: "0885-6125", year: "2025", author: "Example" });
  await vi.advanceTimersByTimeAsync(7999);
  expect(requests.at(-1)!.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toEqual({ results: [], unavailableSources: primary, venueStatus: "unavailable" });
  expect(requests).toHaveLength(3);
});

it("does not start a concurrent call even if the first arXiv request takes over three seconds", async () => {
  const response = Promise.withResolvers<Response>();
  sources(host => host === arxiv ? response.promise : undefined);
  const pending = lookup();
  await vi.advanceTimersByTimeAsync(3100);
  const second = lookup();
  await vi.advanceTimersByTimeAsync(1);
  response.resolve(feed(entry()));
  await Promise.all([pending, second]);
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(1);
});

// The public Atom result included general fluid mechanics papers with every
// query word in a background example, and a direct study using an adjective.
it.each(["ecology", "biology"])("requires a title anchor while accepting the %s adjective", async field => {
  const adjective = field.slice(0, -1) + "ical";
  sources(host => host === arxiv ? feed(
    entry("1905.07610", "Cluster formation in stratified fluids").replace("</entry>",
      "<summary>Applications include microplastics and marine " + field + ".</summary></entry>"),
    entry(id, "Monitoring microplastics in corals").replace("</entry>",
      "<summary>The " + adjective + " impact on marine organisms.</summary></entry>"),
    entry("2502.20015", "Monitoring microplastics in corals").replace("</entry>",
      "<summary>Marine ecologyx biologyx.</summary></entry>"),
  ) : undefined);
  expect((await lookup({ q: "Marine microplastics " + field })).results.map(row => row.arxivId)).toEqual([id]);
});

it("gives an explicit ID the first allowed slot even when optional work hangs", async () => {
  sources((host, signal) => {
    if (host === arxiv) return requests.at(-1)?.url.searchParams.has("id_list") ? feed(entry()) : hang(signal);
  });
  const optional = lookup();
  await vi.advanceTimersByTimeAsync(100);
  const explicit = lookup({ q: id });
  await vi.advanceTimersByTimeAsync(2899);
  const archive = () => requests.filter(r => r.url.hostname === arxiv);
  expect(archive()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(archive()).toHaveLength(2);
  expect(archive()[0]?.signal.aborted).toBe(true);
  expect(archive()[1]?.url.searchParams.get("id_list")).toBe(id);
  expect((await explicit).results.map(r => r.arxivId)).toEqual([id]);
  expect(await optional).toEqual({ results: [], unavailableSources: [...primary, "arXiv"] });
});

it("cancels before all primaries settle, with no fourth call", async () => {
  const controller = new AbortController();
  sources((host, signal) => host === "api.crossref.org" ? hang(signal) : undefined);
  const pending = lookup({}, controller.signal);
  await vi.advanceTimersByTimeAsync(200);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(requests).toHaveLength(3);
  expect(requests.at(-1)?.signal.aborted).toBe(true);
});

it.each(["primary", "fallback", "queued ID"])("cancels %s work on a library switch", async phase => {
  sources((host, signal) => {
    if (phase === "primary" && host === "api.crossref.org") return hang(signal);
    if (host === arxiv) return phase === "queued ID" ? feed(entry()) : hang(signal);
  });
  if (phase === "queued ID") await lookup();
  const pending = lookup(phase === "queued ID" ? { q: id } : {});
  await vi.advanceTimersByTimeAsync(10);
  const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  repo.close();
  repo = openRepository(":memory:");
  await vi.advanceTimersByTimeAsync(5000);
  await rejected;
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(phase === "primary" ? 0 : 1);
  sources(host => host === arxiv ? feed(entry()) : undefined);
  expect((await lookup()).results.map(r => r.arxivId)).toEqual([id]);
});

it("rechecks the connector when a waiting ID can finally run", async () => {
  sources(host => host === arxiv ? feed(entry()) : undefined);
  await lookup();
  const pending = lookup({ q: id });
  repo.addVenue(venueInput.parse({ kind: "preprint", abbr: "arXiv", fullName: "Test archive",
    connectorType: "arxiv", connectorConfig: {}, enabled: false }));
  await vi.advanceTimersByTimeAsync(3000);
  expect((await pending).results).toEqual([]);
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(1);
});

it("honors a Retry-After date for explicit IDs too, even across a library switch", async () => {
  const until = new Date(Date.now() + 12_000).toUTCString();
  sources(host => host === arxiv ? new Response(null, { status: 429, headers: { "Retry-After": until } }) : undefined);
  await lookup();
  repo.close();
  repo = openRepository(":memory:");
  await vi.advanceTimersByTimeAsync(4000);
  const pending = lookup({ q: id });
  await vi.advanceTimersByTimeAsync(5000);
  expect((await pending).unavailableSources).toContain("arXiv");
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(3000);
  await lookup({ q: id });
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(2);
});

it("does not revisit a primary until Retry-After expires or retry it with another query", async () => {
  const openAlex = "api.openalex.org";
  sources(host => host === openAlex ? new Response(null, { status: 429, headers: { "Retry-After": "12" } }) : undefined);
  await lookup();
  await vi.advanceTimersByTimeAsync(11999);
  const second = await lookup({ q: doi });
  expect(second.unavailableSources).toEqual(primary);
  expect(requests.filter(r => r.url.hostname === openAlex)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  await lookup({ q: doi });
  expect(requests.filter(r => r.url.hostname === openAlex)).toHaveLength(2);
});

it("never sends a backup if a healthy primary has only nonmatching results", async () => {
  sources(host => host === "api.openalex.org"
    ? Response.json({ results: [{ title: "A study of timber engineering", doi }] }) : undefined);
  expect(await lookup()).toEqual({ results: [], unavailableSources: primary.slice(1) });
  expect(requests).toHaveLength(3);
});

it("never sends a queued ID if cancelled in the cooldown interval", async () => {
  sources(host => host === arxiv ? feed(entry()) : undefined);
  await lookup();
  const controller = new AbortController();
  const pending = lookup({ q: id }, controller.signal);
  await vi.advanceTimersByTimeAsync(2000);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(3100);
  expect(requests.filter(r => r.url.hostname === arxiv)).toHaveLength(1);
});
