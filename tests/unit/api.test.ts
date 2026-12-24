import { GET as getVenue } from "@/app/api/venues/[id]/route";
import { POST as postRadar, GET as getRadar } from "@/app/api/radar/route";
import { GET as unknown } from "@/app/api/[...path]/route";
import { beforeAll, expect, it } from "vitest";
import { GET, POST } from "@/app/api/venues/route";
import { PATCH, DELETE } from "@/app/api/venues/[id]/route";
import { apiError, radarList, venue } from "@/shared";
import { repository } from "@/server/db";
import { radarEntries, radarItems } from "@/server/db/schema";

beforeAll(() => {
  process.env.FOLIO_DB_PATH = ":memory:";
});
function request(body: unknown, method = "POST") {
  return new Request("http://localhost/api/venues", {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}
const sample = {
  abbr: "AIED",
  fullName: "Artificial Intelligence in Education",
  kind: "conference",
  connectorType: "dblp",
};

it("rejects unknown fields and reports duplicate and missing sources", async () => {
  const invalid = await POST(
    request({ ...sample, enabled: "true", id: "overridden" }),
  );
  expect(invalid.status).toBe(400);
  expect(apiError.parse(await invalid.json()).error.code).toBe("INVALID_INPUT");
  const created = await POST(request(sample));
  expect(created.status).toBe(201);
  const saved = venue.parse(await created.json());
  expect((await POST(request(sample))).status).toBe(409);
  const context = { params: Promise.resolve({ id: saved.id }) };
  expect(
    await (await getVenue(new Request("http://localhost"), context)).json(),
  ).toEqual(saved);
  const updated = await PATCH(request({ enabled: false }, "PATCH"), context);
  expect(await updated.json()).toMatchObject({ abbr: "AIED", enabled: false });
  expect(
    (
      await DELETE(
        new Request("http://localhost", { method: "DELETE" }),
        context,
      )
    ).status,
  ).toBe(200);
  const missing = await DELETE(
    new Request("http://localhost", { method: "DELETE" }),
    context,
  );
  expect(missing.status).toBe(404);
  expect(apiError.parse(await missing.json()).error.code).toBe("NOT_FOUND");
  expect(await (await GET()).json()).toEqual([]);
});

it("distinguishes malformed, non-JSON, missing and invalid requests", async () => {
  const invalid = await POST(
    new Request("http://localhost", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    }),
  );
  expect(invalid.status).toBe(400);
  const unsupported = await POST(
    new Request("http://localhost", { method: "POST", body: "plain" }),
  );
  expect(unsupported.status).toBe(415);
  expect(apiError.parse(await unsupported.json()).error.code).toBe(
    "UNSUPPORTED_MEDIA_TYPE",
  );
  const missing = unknown();
  expect(missing.status).toBe(404);
  expect(apiError.parse(await missing.json()).error.code).toBe("NOT_FOUND");
  expect(
    (await getRadar(new Request("http://localhost?unknown=x"))).status,
  ).toBe(400);
});
it("rejects untrusted links, invalid AI scores and server-owned status fields", async () => {
  const record = {
    uniqueKey: "doi:10.1234/test",
    title: "Foundations",
    authors: [],
    externalUrl: "https://example.org",
  };
  for (const override of [
    { externalUrl: "javascript:alert(1)" },
    { externalUrl: "/content/CVPR2026/html/Author_Title_CVPR_2026_paper.html" },
    { externalUrl: null },
    { oaPdfUrl: "file:///tmp/paper.pdf" },
    { aiScore: 101 },
    { triageStatus: "saved" },
  ]) {
    expect((await postRadar(request({ ...record, ...override }))).status).toBe(
      400,
    );
  }
  expect(
    (await postRadar(request({ ...record, venueId: "not-present" }))).status,
  ).toBe(409);
  expect((await postRadar(request(record))).status).toBe(201);
});

it("keeps historical backfill records with missing or recoverable publication links", async () => {
  const cvfPath = "/content/CVPR2026/html/Author_Title_CVPR_2026_paper.html";
  const { db } = repository();
  const [cvf, legacy] = db
    .insert(radarItems)
    .values([
      { uniqueKey: "title:cvf", title: "CVF paper", externalUrl: cvfPath },
      {
        uniqueKey: "title:legacy",
        title: "Legacy paper",
        externalUrl: "//unknown.example/article",
        oaPdfUrl: "javascript:alert(1)",
      },
    ])
    .returning()
    .all();
  db.insert(radarEntries)
    .values([cvf, legacy].map(({ id }) => ({
      radarItemId: id,
      stream: "backfill" as const,
      day: "2026-01-01",
      score: 80,
      recommendReason: "Fixture",
    })))
    .run();

  const response = await getRadar(new Request("http://localhost?stream=backfill"));
  expect(response.status).toBe(200);
  const items = radarList.parse(await response.json());
  expect(items).toHaveLength(2);
  expect(items).toEqual(expect.arrayContaining([
    expect.objectContaining({
      id: cvf.id,
      externalUrl: "https://openaccess.thecvf.com" + cvfPath,
    }),
    expect.objectContaining({
      id: legacy.id,
      externalUrl: null,
      oaPdfUrl: null,
    }),
  ]));
  expect(radarList.safeParse([{ ...items[0], externalUrl: cvfPath }]).success).toBe(false);
  expect(repository().getRadar(legacy.id)?.externalUrl).toBe(legacy.externalUrl);
});
