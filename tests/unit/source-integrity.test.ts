import { paperSearchAddInput } from "@/components/library/paper-search-contract";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRepository, repository } from "@/server/db";
import { mainNote, writePaperNote } from "@/server/db/note-write";
import { highlights } from "@/server/db/schema";
import { GET as stream } from "@/app/api/papers/[id]/pdf/route";
import { POST as importPaper } from "@/app/api/papers/import/route";
import { POST as review } from "@/app/api/papers/[id]/review/route";
import { librarySession } from "@/server/library-session";
import {
  getReview,
  pendingCount,
  type ReviewAction,
} from "@/shared/paper-review";
import { buildFixturePdf } from "../fixtures/reader-pdf";
import { paperInput, directionInput, type Paper } from "@/shared";
import {
  combineEvidence,
  crossrefEvidence,
  openAlexEvidence,
  publicationStatus,
  type Evidence,
} from "@/shared/publication-status";
import {
  addSearchedPaper,
  paperSearchQuery,
  searchPapers,
} from "@/server/papers/search";
import { runRadarSync } from "@/server/pipeline/radar-sync";
import { createSteward } from "@/server/ai/steward";
import { normalizeDoi } from "@/shared/identifiers";
import { parseCrossrefWork } from "@/server/connectors/crossref";
import { offerChanges } from "@/server/papers/review";

describe("publication boundaries", () => {
  it.each([
    ["10.5555/b", "2401.12345"],
    ["10.5555/a", "2401.22222"],
  ])("keeps a conflicting identifier separate %s %s", (doi, arxivId) => {
    const repo = openRepository(":memory:");
    try {
      const add = (doi: string, arxivId: string) =>
        addSearchedPaper(
          repo,
          paperSearchAddInput.parse({ title: "Common title", doi, arxivId }),
        );
      const first = add("10.5555/a", "2401.12345");
      const second = add(doi, arxivId);
      expect(second.alreadyExists).toBe(false);
      expect(second.paper.id).not.toBe(first.paper.id);
      expect(add(doi, arxivId).paper.id).toBe(second.paper.id);
    } finally {
      repo.close();
    }
  });
});

const seen = "2026-05-01T00:00:00.000Z";
const now = Date.parse(seen);
const doi = "10.5555/record";
const notice = "10.5555/notice";
const update = (type: string, DOI = notice, day = 1) => ({
  DOI,
  type,
  source: "publisher",
  updated: { "date-parts": [[2025, 1, day]] },
});
const status = (publicationEvidence: Evidence[], subject = doi) =>
  publicationStatus(
    {
      metadata: { publicationEvidence },
      uniqueKey: "title:legacy",
      doi: subject,
      arxivId: null,
    },
    now,
  );
const parse = (...items: unknown[]) =>
  crossrefEvidence({ DOI: doi, "updated-by": items }, doi, seen);

describe("structured publication evidence", () => {
  it("keeps both assertions of Retraction Watch 19937 in either order, including a self DOI", () => {
    const subject = "10.1148/85.3.474";
    const historical = ["retraction", "expression_of_concern"].map((type) => ({
      type,
      DOI: subject,
      source: "retraction-watch",
      "record-id": "19937",
      updated: { "date-time": "2019-02-01T00:00:00Z" },
    }));
    for (const events of [historical, [...historical].reverse()]) {
      const result = status(
        crossrefEvidence(
          { DOI: subject, "updated-by": events, "update-to": events },
          subject,
          seen,
        ),
        subject,
      );
      expect(result.conflict).toBe(true);
      expect(
        result.evidence.filter((e) => e.role === "original").map((e) => e.kind),
      ).toEqual(["concern", "retraction"]);
      expect(
        result.evidence.every(
          (e) => e.record === "19937" && e.date === "2019-02-01",
        ),
      ).toBe(true);
    }
  });

  it("separates notices, unknowns, versions, positive flags and dated restorations", () => {
    const outgoing = crossrefEvidence(
      { DOI: notice, "update-to": [update("retraction", doi)] },
      notice,
      seen,
    );
    expect(status(outgoing, notice).text).toBe("更新通知");
    expect(status(outgoing).text).toBe("");
    const raw = {
      DOI: doi,
      relation: {
        "is-preprint-of": [{ "id-type": "doi", id: notice }],
        "has-preprint": [{ "id-type": "doi", id: "10.5555/pre" }],
      },
    };
    const versions = crossrefEvidence(raw, doi, seen);
    expect(versions.map((e) => e.kind)).toEqual(["preprint", "published"]);
    expect(status(versions).text).toBe("");
    const positive = openAlexEvidence({ doi, is_retracted: true }, doi, seen);
    const negative = openAlexEvidence({ doi, is_retracted: false }, doi, seen);
    expect(status(negative).text).toBe("");
    const linkedNotice = openAlexEvidence(
      {
        doi,
        is_retracted: true,
        pull_notice_works: [
          { id: "https://example.org/W1", link_type: "retraction" },
          { id: "https://openalex.org/W2", link_type: "correction" },
          { id: "https://openalex.org/W3", link_type: "retraction" },
        ],
      },
      doi,
      seen,
    );
    expect(status(linkedNotice).evidence[0]?.noticeId).toBe("W3");
    expect(status([{ ...positive[0]!, role: "notice" }]).text).toBe("");
    expect(status(positive).text).toBe("撤稿标记");
    expect(status(parse(update("correction"))).text).toBe("更正");
    expect(status(parse(update("expression-of-concern"))).text).toBe("关注");
    const original = parse(update("retraction"));
    const restored = parse(update("reinstatement", "10.5555/restored", 3));
    expect(status(combineEvidence(original, negative)).conflict).toBe(true);
    expect(status(combineEvidence(restored, original)).text).toBe("恢复");
    expect(status(combineEvidence(restored, positive)).conflict).toBe(true);
    expect(
      status(
        combineEvidence(
          original,
          parse(update("reinstatement", "10.5555/restore")),
        ),
      ).conflict,
    ).toBe(true);
    expect(
      status(
        parse(update("retraction"), update("correction", "10.5555/corr", 2)),
      ).text,
    ).toBe("撤稿");
    expect(status(parse(update("unknown"))).text).toBe("其他更新");
  });

  it("rejects malformed assertions, unrelated DOIs and title guesses, and labels stale local evidence", () => {
    expect(
      parse(
        null,
        false,
        { type: "retraction", DOI: "javascript:alert(1)" },
        { DOI: notice, type: [] },
      ),
    ).toEqual([]);
    expect(openAlexEvidence({ doi, is_retracted: "true" }, doi, seen)).toEqual(
      [],
    );
    expect(
      openAlexEvidence({ doi: notice, is_retracted: true }, doi, seen),
    ).toEqual([]);
    const paper = {
      doi,
      arxivId: null,
      uniqueKey: "title:legacy",
      title: "RETRACTED",
      metadata: {},
    };
    expect(publicationStatus(paper).text).toBe("");
    expect(
      publicationStatus({
        ...paper,
        metadata: {
          crossref: { DOI: doi, "updated-by": [update("retraction")] },
        },
      }).text,
    ).toContain("需复核");
    expect(
      publicationStatus(
        {
          ...paper,
          metadata: { publicationEvidence: parse(update("retraction")) },
        },
        now + 31 * 86400000,
      ).stale,
    ).toBe(true);
    expect(parse(update("retraction", notice, 32))[0]?.date).toBe(null);
    expect(normalizeDoi("10.5555/bad\ud800")).toBeUndefined();
    expect(
      normalizeDoi("DOI: https://dx.doi.org/10.5555%2FRECORD?tracking=sample#ref"),
    ).toBe(doi);
    expect(
      normalizeDoi("https://doi.org/10.5555%2FRECORD?utm_source=sample#x"),
    ).toBe(doi);
  });
});

const root = mkdtempSync(join(tmpdir(), "folio-review-"));
const local = "http://127.0.0.1";
function json(payload: unknown, session = librarySession) {
  return new Request(local, {
    method: "POST",
    body: JSON.stringify(payload),
    headers: {
      "Content-Type": "application/json",
      "X-Library-Session": session,
      Origin: local,
    },
  });
}
function context(id: string) {
  return { params: Promise.resolve({ id }) };
}
const submit = (paper: Paper, change: ReviewAction, session = librarySession) =>
  review(
    json({ revision: getReview(paper).revision ?? null, change }, session),
    context(paper.id),
  );

beforeAll(() => {
  vi.stubEnv("FOLIO_DB_PATH", join(root, "local.sqlite"));
  vi.stubEnv("FOLIO_DATA_DIR", root);
  vi.stubEnv("MINERU_API_URL", "");
  vi.stubEnv("DOCLING_API_URL", "");
  for (const name of [
    "FOLIO_PROXY_URL",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
    "https_proxy",
    "http_proxy",
    "all_proxy",
  ])
    vi.stubEnv(name, "");
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  repository().close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("round-trips same-title A, B without DOI, C through search and add without bridging", async () => {
  const title = "Independent record comparison";
  const rows = [doi, undefined, notice].map((key, i) => ({
    doi: key,
    title,
    publication_year: 2025,
    id: "https://openalex.org/W" + i,
    authorships: [{ author: { display_name: "Author" } }],
    is_retracted: i === 2,
  }));
  const repo = repository();
  for (const order of [
    rows,
    [...rows].reverse(),
    [rows[1], rows[0], rows[2]],
  ]) {
    vi.stubGlobal("fetch", async (url: string) =>
      String(url).includes("api.openalex.org")
        ? Response.json({ results: order })
        : new Response(null, { status: 503 }),
    );
    const result = await searchPapers(
      repo,
      paperSearchQuery.parse({ q: title }),
    );
    expect(result.results).toHaveLength(3);
    for (const row of result.results) {
      const input = paperSearchAddInput.parse({
        title,
        doi: row.doi,
        url: row.url,
        evidence: row.evidence,
      });
      const added = addSearchedPaper(repo, input);
      expect(added.alreadyExists).toBe(row.inLibrary);
      expect(publicationStatus(added.paper).text).toBe(
        row.doi === notice ? "撤稿标记" : "",
      );
    }
    expect(repo.listPapers().filter((p) => p.title === title)).toHaveLength(3);
  }
});

it("reimports a legacy key by DOI, preserves edits, reviews by field and refuses stale or foreign decisions", async () => {
  const repo = repository();
  const key = "10.5555/legacy";
  const saved = repo.addPaper(
    paperInput.parse({
      title: "Initial",
      doi: "DOI:" + key.toUpperCase(),
      authors: ["Local"],
      externalUrl: "https://example.org/article",
      uniqueKey: "title:old",
    }),
  );
  const patched = repo.updatePaper(saved.id, {
    title: "Edited",
    tags: ["local"],
    importance: 3,
  });
  const send = () =>
    importPaper(
      json({
        doi: "https://doi.org/" + key,
        title: "Incoming",
        authors: ["New"],
        lookupRemote: false,
      }),
    );
  const first = await (await send()).json();
  expect(first).toMatchObject({
    created: false,
    paper: { id: saved.id, title: "Edited", importance: 3 },
  });
  expect((await (await send()).json()).paper).toEqual(first.paper);
  expect(pendingCount(first.paper)).toBe(2);
  expect(
    (await submit(patched, { action: "undo", field: "title" })).status,
  ).toBe(409);
  expect(
    (await submit(first.paper, { action: "accept", field: "authors" }, "other"))
      .status,
  ).toBe(403);
  const kept = await (
    await submit(first.paper, { action: "keep", field: "title" })
  ).json();
  expect(pendingCount(kept)).toBe(1);
  expect((await (await send()).json()).paper).toEqual(kept);
  const adopted = await (
    await submit(kept, { action: "accept", field: "authors" })
  ).json();
  expect(adopted).toMatchObject({
    authors: ["New"],
    title: "Edited",
    metadata: { tags: ["local"] },
  });
  const undo = await (
    await submit(adopted, { action: "undo", field: "authors" })
  ).json();
  expect(undo.authors).toEqual(["Local"]);
  const fixed = await (
    await submit(undo, {
      action: "edit",
      field: "title",
      value: "Local revision",
    })
  ).json();
  const empty = offerChanges(
    repo.db,
    fixed,
    { title: " ", authors: [], abstract: null },
    "Crossref",
  );
  expect(empty).toEqual(fixed);
  expect(
    (await (await submit(fixed, { action: "undo", field: "title" })).json())
      .title,
  ).toBe("Edited");
});

it("queries only the reviewed DOI and keeps prior evidence after offline, empty and mismatched responses", async () => {
  const repo = repository();
  const key = "10.5555/explicit";
  const saved = repo.addPaper(
    paperInput.parse({
      title: "Private local edit",
      doi: key,
      authors: ["Local"],
      externalUrl: "https://example.org/private",
      uniqueKey: "doi:" + key,
    }),
  );
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        message: {
          DOI: key,
          title: ["Remote"],
          "updated-by": [update("correction")],
        },
      }),
    )
    .mockResolvedValueOnce(Response.json({ message: { DOI: key } }))
    .mockResolvedValueOnce(
      Response.json({
        message: { DOI: notice, "updated-by": [update("retraction")] },
      }),
    )
    .mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("fetch", fetcher);
  const action = { action: "check", doi: key } as const;
  expect((await submit(saved, action, "other")).status).toBe(403);
  expect((await submit(saved, { ...action, doi: notice })).status).toBe(409);
  expect(fetcher).not.toHaveBeenCalled();
  let paper = saved;
  for (const result of ["received", "empty", "failed", "failed"]) {
    paper = await (await submit(paper, action)).json();
    expect(getReview(paper).check?.result).toBe(result);
    expect(getReview(paper).fields.title?.offer).toMatchObject({
      source: "Crossref",
      value: "Remote",
    });
    expect(publicationStatus(paper).text).toBe("更正");
    expect(paper.title).toBe("Private local edit");
  }
  expect(fetcher).toHaveBeenCalledTimes(4);
  for (const [url, init] of fetcher.mock.calls) {
    expect(url).toBe("https://api.crossref.org/works/10.5555%2Fexplicit");
    expect(init).toMatchObject({
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
    expect(JSON.stringify(init)).not.toMatch(
      /private|local|authorization|cookie|mailto/i,
    );
  }
  const reply = await createSteward(repo).turn(
    "导出《Private local edit》的 BibTeX 引用",
  );
  expect(reply.assistantMessage.content).toContain("引用前核对 · 更正");
  expect(reply.assistantMessage.content).toContain("@article{");
});

it("does not move notes, highlights or an existing file to different bytes or another version", async () => {
  const repo = repository();
  const bytes = buildFixturePdf(["Original file text"]);
  const other = buildFixturePdf(["Different pagination", "Appendix"]);
  const upload = (key: string, pdf: Buffer) => {
    const form = new FormData();
    form.set("title", "Shared heading");
    form.set("doi", key);
    form.set("file", new File([new Uint8Array(pdf)], "work.pdf"));
    return importPaper(new Request(local, { method: "POST", body: form }));
  };
  const key = "10.5555/file";
  const first = (await (await upload(key, bytes)).json()).paper;
  repo.updatePaper(first.id, { importance: 3 });
  writePaperNote(repo, first.id, { markdown: "First only" }, "main");
  repo.db
    .insert(highlights)
    .values({
      paperId: first.id,
      text: "Original",
      color: "yellow",
      page: 1,
      rects: [],
    })
    .run();
  expect((await upload("DOI:" + key.toUpperCase(), bytes)).status).toBe(200);
  expect((await upload(key, other)).status).toBe(409);
  const second = (await (await upload("10.5555/file-b", other)).json()).paper;
  expect(second.id).not.toBe(first.id);
  expect(second.importance).toBe(2);
  expect(mainNote(repo.db, first.id)?.markdown).toBe("First only");
  expect(mainNote(repo.db, second.id)).toBeNull();
  expect(
    repo.db
      .select()
      .from(highlights)
      .all()
      .map((row) => row.paperId),
  ).toEqual([first.id]);
  const file = await stream(new Request(local), context(first.id));
  expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
});

it("keeps patrol evidence through triage, title corrections and empty refreshes", async () => {
  const repo = repository();
  repo.addDirection(
    directionInput.parse({
      slug: "records",
      name: "Records",
      keywords: ["record comparison"],
    }),
  );
  const key = "10.5555/patrol";
  const row = parseCrossrefWork({
    DOI: key,
    title: ["Record comparison for archives"],
    author: [{ name: "Author" }],
    abstract: "Record comparison",
    "updated-by": [update("retraction")],
  })!;
  const sync = async (candidate: typeof row) =>
    runRadarSync({
      candidates: [
        { ...candidate, publishedAt: new Date().toISOString().slice(0, 10) },
      ],
      useLlm: false,
    });
  await sync(row);
  const item = repo.listRadar().find((r) => r.doi === key)!;
  repo.triage(item.id, "saved");
  const saved = repo.listPapers().find((p) => p.doi === key)!;
  expect(publicationStatus(saved).text).toBe("撤稿");
  repo.updatePaper(saved.id, { title: "Corrected" });
  await sync({ ...row, authors: [], abstract: "", evidence: [] });
  expect(repo.getPaper(saved.id)?.title).toBe("Corrected");
  expect(repo.getRadar(item.id)?.authors).toEqual(["Author"]);
  expect(repo.getRadar(item.id)?.abstract).toBe("Record comparison");
  expect(getReview(repo.getPaper(saved.id)!).fields.title?.offer?.source).toBe(
    "巡检",
  );
  expect(publicationStatus(repo.getPaper(saved.id)!).text).toBe("撤稿");
});

it("keeps preprint and publisher apart when an arXiv response names the journal DOI", async () => {
  const journal = "10.5555/published";
  const id = "2510.01234";
  const title = "A study in two versions";
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        "<feed><entry><id>https://arxiv.org/abs/" +
          id +
          "v3</id><title>" +
          title +
          "</title><arxiv:doi>" +
          journal +
          "</arxiv:doi></entry></feed>",
      ),
  );
  const preprint = (
    await (await importPaper(json({ identifier: "arXiv:" + id }))).json()
  ).paper;
  expect(preprint.doi).toBeNull();
  expect(publicationStatus(preprint).evidence).toMatchObject([
    { source: "arXiv", kind: "published", target: journal },
  ]);
  const article = (
    await (
      await importPaper(json({ title, doi: journal, lookupRemote: false }))
    ).json()
  ).paper;
  expect(article.id).not.toBe(preprint.id);
  expect(
    (
      await (
        await importPaper(json({ arxivId: id, lookupRemote: false }))
      ).json()
    ).paper.id,
  ).toBe(preprint.id);
});

it("refuses a stale check after a local edit, and preserves new proposals across undo", async () => {
  const repo = repository();
  const key = "10.5555/delayed";
  const saved = repo.addPaper(
    paperInput.parse({
      title: "Original",
      authors: [],
      doi: key,
      externalUrl: "https://example.org/article",
      uniqueKey: "doi:" + key,
    }),
  );
  const fetcher = vi.fn(async () => {
    repo.updatePaper(saved.id, { title: "New edit" });
    return Response.json({ message: { DOI: key, title: ["Stale"] } });
  });
  vi.stubGlobal("fetch", fetcher);
  const action = { action: "check", doi: key } as const;
  const foreign = review(
    json({ readerScope: crypto.randomUUID(), revision: null, change: action }),
    context(saved.id),
  );
  expect((await foreign).status).toBe(409);
  expect(fetcher).not.toHaveBeenCalled();
  expect((await submit(saved, action)).status).toBe(409);
  const edited = repo.getPaper(saved.id)!;
  expect(edited.title).toBe("New edit");
  expect(getReview(edited).check).toBeUndefined();
  const proposed = offerChanges(
    repo.db,
    edited,
    { title: "Latest" },
    "Crossref",
  );
  const restored = await (
    await submit(proposed, { action: "undo", field: "title" })
  ).json();
  expect(restored.title).toBe("Original");
  expect(getReview(restored).fields.title?.offer?.value).toBe("Latest");
});

it("separates identical sample bytes labelled as distinct works without identifiers", async () => {
  const upload = async (title: string, text: string) => {
    const form = new FormData();
    form.set("title", title);
    form.set(
      "file",
      new File([new Uint8Array(buildFixturePdf([text]))], "record.pdf"),
    );
    const result = await importPaper(
      new Request(local, { method: "POST", body: form }),
    );
    expect(result.ok).toBe(true);
    return (await result.json()).paper.id;
  };
  const first = await upload("First", "Sample document");
  expect(await upload("First", "Sample document")).toBe(first);
  expect(await upload("Second", "Sample document")).not.toBe(first);
  expect(await upload("First", "Changed bytes")).not.toBe(first);
});

it("recognizes DOI resolver URLs entered in the manual link field without a remote lookup", async () => {
  const repo = repository();
  const key = "10.5555/manual";
  const raw = "https://doi.org/10.5555%2FMANUAL?via=link#fragment";
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const added = addSearchedPaper(
    repo,
    paperSearchAddInput.parse({ title: "Original title", url: raw }),
  );
  expect(added.paper.doi).toBe(key);
  const duplicate = addSearchedPaper(
    repo,
    paperSearchAddInput.parse({ title: "Changed title", doi: raw }),
  );
  expect(duplicate.paper.id).toBe(added.paper.id);
  expect(duplicate.paper.title).toBe("Original title");
  expect(
    (await (await importPaper(json({ externalUrl: raw }))).json()).paper.id,
  ).toBe(added.paper.id);
  expect(fetcher).not.toHaveBeenCalled();
});
