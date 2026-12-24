import { directionInput, radarList } from "@/shared";
import { GET as radarFeed } from "@/app/api/radar/route";
import { runInline } from "@/server/pipeline/job-runner";
import { partitionRows } from "@/components/triage/feed-filter";
import replay from "./fixtures/scorer-replay.json";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { sql } from "drizzle-orm";
import * as db from "@/server/db";
import { venueInput, aiModelsResponse, publishersResponse } from "@/shared";
import { parseAclAnthology, parsePmlrVolume, discoverPmlrVolumes } from "@/server/connectors/proceedings";
import { fetchOpenAlexVenueSweep } from "@/server/connectors/openalex";
import { getModelsPayload } from "@/server/ai/models";
import { listPublisherStates } from "@/server/publishers/session";

let repo: db.Repository;
beforeEach(() => {
  repo = db.openRepository(":memory:");
  vi.spyOn(db, "repository").mockReturnValue(repo);
  vi.stubEnv("FOLIO_DISABLE_LLM", "1");
});
afterEach(() => {
  repo.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("migrates an empty database and a populated 0002 copy, preserving explicit direction clears", () => {
  expect(repo.db.all(sql`select * from __drizzle_migrations`)).toHaveLength(6);
  const folder = mkdtempSync(join(tmpdir(), "folio-v5-"));
  try {
    const source = join(process.cwd(), "src/server/db/migrations");
    mkdirSync(join(folder, "meta"));
    const journal = JSON.parse(
      readFileSync(join(source, "meta/_journal.json"), "utf8"),
    );
    journal.entries = journal.entries.slice(0, 3);
    writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify(journal));
    for (const { tag } of journal.entries)
      copyFileSync(join(source, tag + ".sql"), join(folder, tag + ".sql"));
    const file = join(folder, "original.db");
    const client = new Database(file);
    migrate(drizzle(client), { migrationsFolder: folder });
    client.exec(`
      INSERT INTO radar_items(id,unique_key,title,external_url,fetched_at,matched_direction_ids_json)
      VALUES ('r','title:abc','KT','https://example.org','2026-01-01T00:00:00Z','["kt"]');
      INSERT INTO papers(id,unique_key,title,external_url,radar_item_id,created_at,updated_at)
      VALUES ('p','title:abc','KT','https://example.org','r','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
      INSERT INTO news_items(id,day,category,headline_zh,source_name,source_url,created_at)
      VALUES ('n','2026-01-01','AI','新闻','Source','https://example.org','2026-01-01T00:00:00Z');
    `);
    client.close();
    const copy = join(folder, "copy.db");
    copyFileSync(file, copy);
    const upgraded = db.openRepository(copy);
    try {
      expect(upgraded.getPaper("p")?.directionIds).toEqual(["kt"]);
      expect(
        upgraded.db.get(sql`select first_seen_at,batch_slot from news_items`),
      ).toEqual({ first_seen_at: null, batch_slot: null });
      expect(upgraded.db.all(sql`pragma foreign_key_check`)).toEqual([]);
      upgraded.updatePaper("p", { directionIds: [] });
    } finally {
      upgraded.close();
    }
    const reopened = db.openRepository(copy);
    try {
      expect(reopened.getPaper("p")?.directionIds).toEqual([]);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

const aclPage = `<strong><a class=align-middle href=/2025.acl-long.0/>Proceedings</a></strong>
  <strong><a class=align-middle href=/2025.acl-long.1/><span class=acl-fixed-case>I</span>nformation Retrieval &amp; Education</a></strong><br>
  <a href=/people/fixture-two/>Fixture Author Two</a> | <a href="/people/fixture-one/">Fixture Author One</a>
  <div class="card-body p-3 small acl-markup-paragraphs"><p>We analyze query relevance.</p></div>
  <strong><a href="/2025.workshop-long.3/">Object tracking</a></strong>`;
const pmlrIndex = `<li><a href="v267"><b>Volume 267</b></a> Proceedings of ICML 2025</li>
<li><a href="v292"><b>Volume 292</b></a> TerraBytes at ICML 2025</li>`;
const icmlPage = `<div class="paper">
<p class="title">Agent Memory for Reasoning</p><span class="authors">Li Wei,&nbsp;Ben F.</span>
<a href="https://proceedings.mlr.press/v267/li25a.html">abs</a>
<a href="https://raw.githubusercontent.com/mlresearch/v267/main/assets/li25a/li25a.pdf">Download PDF</a></div>`;
it("reads official event and volume markup without mixing workshops or metadata", () => {
  expect(parseAclAnthology(aclPage, "ACL", 2025)).toMatchObject([
    {
      title: "Information Retrieval & Education",
      authors: ["Fixture Author Two", "Fixture Author One"],
      abstract: "We analyze query relevance.",
      externalUrl: "https://aclanthology.org/2025.acl-long.1/",
      oaPdfUrl: "https://aclanthology.org/2025.acl-long.1.pdf",
    },
  ]);
  expect(discoverPmlrVolumes(pmlrIndex, "ICML").get(2025)).toEqual(
    "https://proceedings.mlr.press/v267/",
  );
  expect(
    parsePmlrVolume(
      icmlPage,
      "ICML",
      2025,
      "https://proceedings.mlr.press/v267/",
    ),
  ).toMatchObject([
    {
      title: "Agent Memory for Reasoning",
      authors: ["Li Wei", "Ben F."],
      oaPdfUrl:
        "https://raw.githubusercontent.com/mlresearch/v267/main/assets/li25a/li25a.pdf",
    },
  ]);
});

const oaWork = (sourceId: string, title: string, number: number) => ({
  title,
  doi: "10.5555/" + number,
  publication_year: 2026,
  publication_date: "2026-12-01",
  primary_location: { source: { id: "https://openalex.org/" + sourceId } },
});
it("walks OpenAlex cursors for exactly one source, rejecting leaked sources", async () => {
  const venue = repo.addVenue(
    venueInput.parse({
      abbr: "EDM",
      fullName: "Educational Data Mining",
      kind: "conference",
      connectorType: "openalex",
      connectorConfig: { sourceId: "S123" },
    }),
  );
  const cursors: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const params = new URL(url).searchParams;
    expect(params.get("filter")).toContain(
      "primary_location.source.id:S123,publication_year:2026",
    );
    expect(params.get("per_page")).toEqual("100");
    cursors.push(params.get("cursor")!);
    return Response.json(
      cursors.length === 1
        ? {
            results: [
              oaWork("S123", "Information retrieval", 1),
              oaWork("S456", "Other", 2),
            ],
            meta: { next_cursor: "page2" },
          }
        : { results: [oaWork("S123", "Learning analytics", 3)] },
    );
  });
  const page = await fetchOpenAlexVenueSweep(venue, {
    yearFrom: 2026,
    yearTo: 2026,
  });
  expect(cursors).toEqual(["*", "page2"]);
  expect(page.scanned).toBe(3);
  expect(page.candidates.map((c) => c.title)).toEqual([
    "Information retrieval",
    "Learning analytics",
  ]);
});

it("validates the public model and publisher payloads without allowing credentials", () => {
  const models = aiModelsResponse.parse(getModelsPayload());
  expect(models.providers).toHaveLength(3);
  expect(publishersResponse.parse(listPublisherStates())).toHaveLength(8);
  expect(
    aiModelsResponse.safeParse({ ...models, apiKey: "not-public" }).success,
  ).toBe(false);
});

it("excludes non-research ACL tracks",()=>{
 const ids=["acl-main","findings-acl","acl-tutorials","acl-industry","acl-srw","acl-demos"];
 expect(parseAclAnthology(ids.map(id=>'<a href="/2026.'+id+'.1/">'+id+'</a>').join(""),"ACL",2026).map(r=>r.title)).toEqual(ids.slice(0,2));
});

it("replays cached no-abstract mis-hits in an isolated DB and hides them from default curated cards, lists and latest feed",async()=>{
 for (const slug of new Set(replay.flatMap(row => row.expectedSlugs))) {
   const name = slug.replaceAll("-", " ");
   repo.addDirection(directionInput.parse({slug, name, keywords:[name], enabled:true}));
 }
 const year=Number(db.shanghaiDay().slice(0,4));
 const today=db.shanghaiDay();
 const misHits=replay.filter(row=>row.label==="mis-hit");
 expect(misHits).toHaveLength(11);
 const positive=replay.find(row=>row.label==="control"&&row.expectedAfter===82&&row.abstract)!;
 const backfillCandidates=[
  ...misHits.map((row,index)=>({
   uniqueKey:`title:cache-backfill-${index}`,
   title:row.title,
   authors:[],
   externalUrl:`https://example.org/cache-backfill-${index}`,
   venueAbbr:row.venueAbbr,
   year,
   rawSource:"crossref" as const,
  })),
  {
   uniqueKey:"title:cache-backfill-positive",
   title:positive.title,
   abstract:positive.abstract,
   authors:[],
   externalUrl:"https://example.org/cache-backfill-positive",
   venueAbbr:positive.venueAbbr,
   year,
   rawSource:"crossref" as const,
  },
 ];
 const backfillResult=await runInline(repo,{
  stream:"backfill",
  useLlm:false,
  candidates:backfillCandidates,
 });
 expect(backfillResult).toMatchObject({inserted:12,keptHigh:1,keptLow:11,scoringMode:"rules"});
 const backfill=radarList.parse(await (await radarFeed(new Request("http://localhost/api/radar?stream=backfill"))).json());
 expect(backfill).toHaveLength(12);
 const weakBackfill=backfill.filter(item=>item.uniqueKey.startsWith("title:cache-backfill-")&&item.uniqueKey!=="title:cache-backfill-positive");
 expect(weakBackfill).toHaveLength(11);
 expect(weakBackfill.every(item=>item.aiScore===49&&item.triageStatus==="new"&&item.recommendReason?.includes("证据不足待核"))).toBe(true);
 const backfillDefault=partitionRows(backfill,"new","curated");
 expect(backfillDefault.visibleRows.map(item=>item.uniqueKey)).toEqual(["title:cache-backfill-positive"]);
 const backfillLow=radarList.parse(await (await radarFeed(new Request("http://localhost/api/radar?stream=backfill&relevance=low"))).json());
 expect(backfillLow).toHaveLength(11);
 expect(backfillLow.every(item=>item.aiScore===49)).toBe(true);

 const latestWeak={...misHits[6]!};
 const latestResult=await runInline(repo,{
  stream:"latest",
  useLlm:false,
  candidates:[
   {
    uniqueKey:"title:cache-latest-weak",
    title:latestWeak.title,
    authors:[],
    externalUrl:"https://example.org/cache-latest-weak",
    publishedAt:today,
    year,
    venueAbbr:latestWeak.venueAbbr,
    rawSource:"crossref" as const,
   },
   {
    uniqueKey:"title:cache-latest-positive",
    title:positive.title,
    abstract:positive.abstract,
    authors:[],
    externalUrl:"https://example.org/cache-latest-positive",
    publishedAt:today,
    year,
    venueAbbr:positive.venueAbbr,
    rawSource:"crossref" as const,
   },
  ],
 });
 expect(latestResult).toMatchObject({inserted:2,keptHigh:1,keptLow:1,scoringMode:"rules"});
 const latest=radarList.parse(await (await radarFeed(new Request("http://localhost/api/radar?stream=latest"))).json());
 const latestWeakItem=latest.find(item=>item.uniqueKey==="title:cache-latest-weak")!;
 expect(latestWeakItem).toMatchObject({aiScore:49,triageStatus:"new"});
 expect(latestWeakItem.recommendReason).toContain("证据不足待核");
 const latestDefault=partitionRows(latest,"new","curated");
 expect(latestDefault.visibleRows.map(item=>item.uniqueKey)).toEqual(["title:cache-latest-positive"]);
 const latestLow=radarList.parse(await (await radarFeed(new Request("http://localhost/api/radar?stream=latest&relevance=low"))).json());
 expect(latestLow.map(item=>item.uniqueKey)).toEqual(["title:cache-latest-weak"]);
});
