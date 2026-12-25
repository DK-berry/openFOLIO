import { sql } from "drizzle-orm";
import { directionInput, venueInput } from "@/shared";
import { shanghaiDay, type Repository } from "@/server/db";

export const radarFixtureSize = 12_918;
export const fixtureTransfer = "在课后无辅助试验中复现三组实验的迁移差异。";
export const fixtureDigest =
  "间隔练习组的四周复测比集中练习组高出十二个百分点。";
export const fakeDigest = "图分析新进展：cat";
export const fakeTransfer =
  "比较不同方法在同一数据集上的性能差异。";
export const fixtureAbstract =
  `<jats:p>Study of &amp;quot;spaced practice&amp;quot; in operators&#x2019; field studys. ` +
  `${"Participants completed the retention task after four weeks. ".repeat(22)}</jats:p>` +
  `<jats:p>The preregistered follow-up measured independent recall &amp; transfer. ` +
  `${"The follow-up compared independent recall across experimental groups. ".repeat(15)}</jats:p><jats:p>Final paragraph checkpoint.</jats:p>`;

export function seedRadarPolish(repo: Repository) {
  return repo.db.transaction(() => {
    const venue = repo.addVenue(
      venueInput.parse({
        abbr: "RPT",
        fullName: "Radar Pagination Trials",
        kind: "journal",
        connectorType: "openalex",
      }),
    );
    const direction = repo.addDirection(
      directionInput.parse({
        name: "间隔练习",
        slug: "spaced-practice",
        color: "#60708c",
        keywords: ["spaced practice"],
      }),
    );
    const day = shanghaiDay();
    repo.db.run(sql`
      WITH RECURSIVE fixtures(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM fixtures WHERE n < ${radarFixtureSize})
      INSERT INTO radar_items (
        id, unique_key, title, abstract, external_url, citation_count, fetched_at, published_at,
        ai_score, ai_tldr, ai_transfer_note, venue_id, triage_status, authors_json,
        author_profiles_json, matched_direction_ids_json
      ) SELECT printf('item-%05d', n), printf('title:radar-test-%05d', n), printf('Radar trial %05d', n),
        ${fixtureAbstract}, 'https://example.org/trial/' || n, 0, '2026-12-01T00:00:00.000Z',
        CASE WHEN n % 2 = 0 THEN '2024-12-01' ELSE '2025-12-01' END,
        CASE WHEN n <= 2 THEN 98 - n ELSE 80 - n % 10 END,
        CASE WHEN n = 1 THEN ${fixtureDigest} ELSE ${fakeDigest} END,
        CASE WHEN n = 1 THEN ${fixtureTransfer} ELSE ${fakeTransfer} END,
        CASE WHEN n % 2 = 0 THEN ${venue.id} END,
        CASE WHEN n % 211 = 0 THEN 'saved' WHEN n % 229 = 0 THEN 'dismissed' ELSE 'new' END,
        '["Ada Example", "Bo Example"]',
        '[{"name":"Ada Example","affiliation":"Pagination Institute","position":"first","isCorresponding":false,"openAlexId":null}]',
        CASE WHEN n % 2 = 0 THEN json_array(${direction.id}) ELSE '[]' END FROM fixtures
    `);
    repo.db.run(sql`
      INSERT INTO radar_entries (id, radar_item_id, stream, day, publication_date, score, recommend_reason,
        direction_ids_json, scholar_ids_json, classic, created_at, updated_at)
      SELECT 'entry-' || id, id, 'backfill', ${day}, published_at, ai_score, '测试补档',
        matched_direction_ids_json, '[]', id = 'item-00006', fetched_at, fetched_at FROM radar_items
      WHERE id <> 'item-12918'
    `);
    repo.db.run(sql`
      INSERT INTO radar_entries (id, radar_item_id, stream, day, publication_date, score, recommend_reason,
        direction_ids_json, scholar_ids_json, classic, created_at, updated_at)
      SELECT 'latest-' || id, id, 'latest', ${day}, published_at, ai_score, '测试雷达',
        matched_direction_ids_json, '[]', 0, fetched_at, fetched_at FROM radar_items WHERE id <= 'item-00045'
    `);
    return { direction, venue };
  });
}
