import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const file = (path) => fileURLToPath(new URL("../" + path, import.meta.url));
const { items, discovery, optional } = JSON.parse(
  readFileSync(file("src/server/seed/catalog-v2.json"), "utf8"),
);
function output(path, data) {
  const content = JSON.stringify(data, null, 2) + "\n";
  if (process.argv.includes("--check")) {
    if (readFileSync(file(path), "utf8") !== content)
      throw Error("Outdated catalog " + path);
  } else writeFileSync(file(path), content);
}
const fields = new Set(items.map((row) => row.field));
if (fields.size !== 6 || new Set(items.map((row) => row.id)).size !== 24)
  throw Error("Catalog size");
for (const field of fields) {
  const group = items.filter((row) => row.field === field);
  if (group.length !== 4 || group.filter((row) => row.starter).length !== 2)
    throw Error(field);
}
const venues = items.map(({ title, abbr, id, field }) => ({
  abbr,
  fullName: title,
  kind: "journal",
  rankSystem: "other",
  rankValue: "未评级",
  connectorType: "openalex",
  connectorConfig: { issn: id, field },
  homeUrl: "https://portal.issn.org/resource/ISSN/" + id,
}));
const topics = JSON.parse(readFileSync(file("src/server/seed/topic-map.json"), "utf8"));
const catalog = [
  ...items.map(({ title, id, tags }) => ({ id, title, tags })),
  ...discovery,
];
for (const { keywords, queries, venues } of topics) {
  for (const id of venues) {
    const row = catalog.find((v) => v.id === id);
    if (!row) throw Error("Unknown journal " + id);
    row.tags = [...new Set([...row.tags, ...keywords, ...queries])];
  }
}
output("desktop/catalog.json", catalog);
output("src/server/seed/venue-catalog.json", [...venues, ...optional]);
output("data/presets/venues.seed.json", {
  venues: venues.flatMap((v, i) =>
    items[i].starter ? [{ ...v, enabledByDefault: true }] : [],
  ),
});
