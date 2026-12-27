import type {
  CellSourceV1,
  DigestDeltaV1,
  EvidenceTableArtifactV1,
} from "@/shared/work-items-v1";
import type { Repository } from "../../db";
import {
  artifactById,
  createArtifact,
  csvCell,
  type ToolSource,
} from "../../synthesis/artifacts";
import { pageText, quotePreview } from "@/shared/reader-source";
import { gapCount, matches, material, revision, type Extracted } from "./evidence";
import { publicText } from "./public-text";
import { hash, type Item, type Spec } from "./store";

function plain(text: string) {
  return publicText(text)
    .replace(/[\r\n\t]+/g, " ")
    .trim();
}
function markdownCell(text: string) {
  const s = plain(text).replace(/[\\|<>\[\]!\x60*_]/g, "\\$&");
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function grid(table: EvidenceTableArtifactV1) {
  const sources = new Map(table.sources.map((s) => [s.ordinal, s]));
  return [
    ["文献", ...table.columns.map((c) => c.label)],
    ...table.rows.map((row) => [
      row.paperTitle,
      ...table.columns.map((c) => {
        const cell = row.cells[c.id];
        const refs = cell.evidenceOrdinals.map((n) => sources.get(n));
        if (refs.some((s) => !s || s.sourceKind === "note" || s.sourceKind === "highlight"))
          return "私人内容已省略";
        const location = refs
          .map((s) =>
            s?.status === "stale" || s?.status === "source_removed"
              ? "来源已变化"
              : s?.page
                ? "PDF 第 " + s.page + " 页"
                : s?.sourceKind === "abstract"
                  ? "摘要"
                  : "",
          )
          .filter(Boolean)
          .join("、");
        return [cell.value, location && "（" + location + "）", cell.gapReason]
          .filter(Boolean)
          .join(" ");
      }),
    ]),
  ];
}
export function exportArtifact(table: EvidenceTableArtifactV1, format: "markdown" | "csv") {
  // Earlier prose can mix personal notes with generated text. It has no
  // cell-level provenance, so export only bibliographic metadata for it.
  const rows = table.legacyMarkdownOnly
    ? [["标题"], [table.title]]
    : !table.columns.length
      ? [
          ["标题", "变化"],
          [table.title, table.markdown ?? ""],
        ]
      : grid(table);
  if (format === "csv")
    return "\uFEFF" + rows.map((r) => r.map((v) => csvCell(plain(v))).join(",")).join("\r\n");
  const lines = rows.map((r) => "| " + r.map(markdownCell).join(" | ") + " |");
  lines.splice(1, 0, "|" + rows[0].map(() => "---|").join(""));
  return "# " + markdownCell(table.title) + "\n\n" + lines.join("\n") + "\n";
}
function renderDigest(delta: DigestDeltaV1) {
  return (
    [
      ...delta.summaryLines,
      ...delta.gaps,
      ...delta.items.map((i) => i.title + " · " + i.reason),
    ]
      .map(markdownCell)
      .join("\n\n")
      .slice(0, 90000) || "本次暂无变化"
  );
}
export function publish(
  repo: Repository,
  item: Item,
  spec: Spec,
  parts: Extracted[],
  delta?: DigestDeltaV1,
) {
  const rows = parts.map((p) => p.row);
  const table: EvidenceTableArtifactV1 = {
    artifactId: "",
    seriesId: item.id,
    edition: item.plan_rev,
    title: publicText(spec.title),
    createdAt: "",
    columns: spec.columns,
    rows,
    sources: parts.flatMap((p) => p.sources),
    gapCount: gapCount({ rows }),
  };
  const body = delta ? renderDigest(delta) : exportArtifact(table, "markdown");
  const ids = delta ? delta.items.map((i) => i.paperId) : spec.paperIds;
  const artifact = createArtifact(repo, {
    kind: delta ? "weekly_digest" : "comparison_matrix",
    title: table.title.slice(0, 200),
    summary: delta
      ? body.slice(0, 400)
      : "已核对 " + rows.length + " 篇文献，" + table.gapCount + " 个证据缺口",
    paperIds: ids.filter((id) => repo.getPaper(id)),
    markdown: body,
  });
  const db = repo.client;
  const fingerprint = hash(delta ?? parts.map((p) => p.stamp));
  db.prepare(
    "INSERT INTO artifact_editions(series_id,edition,artifact_id,input_digest) VALUES(?,?,?,?)",
  ).run(item.id, item.plan_rev, artifact.id, fingerprint);
  if (!delta) {
    db.prepare("UPDATE research_artifacts SET structured_json=? WHERE id=?").run(
      JSON.stringify({ columns: table.columns, rows }),
      artifact.id,
    );
    const write = db.prepare(
      "INSERT INTO artifact_evidence(artifact_id,ordinal,paper_id,input_digest,source_json) VALUES(?,?,?,?,?)",
    );
    db.prepare("DELETE FROM research_artifact_sources WHERE artifact_id=?").run(artifact.id);
    const link = db.prepare(
      "INSERT INTO research_artifact_sources(artifact_id,ordinal,paper_id,page) VALUES(?,?,?,?)",
    );
    for (const part of parts)
      for (const src of part.sources) {
        write.run(artifact.id, src.ordinal, src.paperId, part.digest, JSON.stringify(src));
        link.run(
          artifact.id,
          src.ordinal,
          src.status === "source_removed" ? null : src.paperId,
          src.page ?? null,
        );
      }
  }
  return { id: artifact.id, fingerprint };
}
async function legacySources(repo: Repository, refs: ToolSource[]) {
  const sources: CellSourceV1[] = [];
  for (const [ordinal, ref] of refs.entries()) {
    const paper = repo.getPaper(ref.paperId);
    const doc = ref.page ? await material(paper) : undefined;
    const page =
      ref.version && ref.version === paper?.metadata.pdfSha256
        ? doc?.pages.find((p) => p.page === ref.page)
        : undefined;
    const excerpt = page?.text ?? (!ref.page ? paper?.abstract : undefined);
    const quote = excerpt ? publicText(quotePreview(pageText(excerpt), 240)) : undefined;
    sources.push({
      ordinal,
      paperId: ref.paperId,
      paperTitle: publicText(paper?.title ?? "文献已移除"),
      sourceKind: page ? "pdf_quote" : quote ? "abstract" : "missing",
      pdfAvailable: doc?.available ?? false,
      page: page?.page,
      status: !paper
        ? "source_removed"
        : ref.page && !page
          ? "stale"
          : quote
            ? "needs_review"
            : "missing",
      quote,
      reason: "历史交付物仅记录文献或页码，摘录需对照核实",
    });
  }
  return sources;
}
type SourceRecord = {
  ordinal: number;
  paper_id: string;
  source_json: string;
  input_digest: string;
};
function checkedSource(
  repo: Repository,
  ref: SourceRecord,
  doc: Awaited<ReturnType<typeof material>>,
) {
  const source: CellSourceV1 = JSON.parse(ref.source_json);
  const paper = repo.getPaper(ref.paper_id);
  source.pdfAvailable = doc.available;
  if (
    paper &&
    source.paperId === ref.paper_id &&
    source.ordinal === ref.ordinal &&
    doc.digest === ref.input_digest &&
    doc.stamp === revision(paper) &&
    matches(source, doc)
  )
    return source;
  source.status = paper ? "stale" : "source_removed";
  source.reason = paper ? "原文或附件已变化，请重新核对" : "来源文献已移除";
  delete source.page;
  delete source.quote;
  return source;
}
export async function sourceById(repo: Repository, id: string, ordinal: number) {
  const ref = repo.client
    .prepare(
      "SELECT ordinal,paper_id,source_json,input_digest FROM artifact_evidence WHERE artifact_id=? AND ordinal=?",
    )
    .get(id, ordinal) as SourceRecord | undefined;
  if (ref) return checkedSource(repo, ref, await material(repo.getPaper(ref.paper_id)));
  // A missing ordinal must not trigger a full pass over all the other PDFs.
  const raw = repo.client
    .prepare(
      "SELECT structured_json FROM research_artifacts WHERE id=? AND NOT EXISTS (SELECT 1 FROM artifact_editions WHERE artifact_id=?)",
    )
    .pluck()
    .get(id, id);
  if (typeof raw !== "string") return;
  const legacy = JSON.parse(raw)?.references?.[ordinal];
  if (legacy) return { ...(await legacySources(repo, [legacy]))[0], ordinal };
}
export async function tableById(
  repo: Repository,
  id: string,
): Promise<EvidenceTableArtifactV1 | undefined> {
  const record = artifactById(repo, id);
  if (!record) return;
  const meta = repo.client
    .prepare(
      `SELECT e.series_id seriesId,e.edition,a.structured_json data FROM artifact_editions e JOIN research_artifacts a ON a.id=e.artifact_id WHERE e.artifact_id=?`,
    )
    .get(id) as { seriesId: string; edition: number; data: string | null } | undefined;
  const base = {
    artifactId: id,
    seriesId: meta?.seriesId ?? id,
    edition: meta?.edition ?? 1,
    title: publicText(record.title),
    createdAt: record.createdAt,
  };
  if (!meta?.data) {
    const raw = repo.client
      .prepare("SELECT structured_json FROM research_artifacts WHERE id=?")
      .pluck()
      .get(id);
    const refs = typeof raw === "string" ? JSON.parse(raw)?.references : undefined;
    const sources = Array.isArray(refs) ? await legacySources(repo, refs) : [];
    return {
      ...base,
      rows: [],
      columns: [],
      sources,
      gapCount: 0,
      legacyMarkdownOnly: !meta,
      markdown: publicText(record.markdown),
    };
  }
  const table: EvidenceTableArtifactV1 = { ...base, ...JSON.parse(meta.data), sources: [] };
  const refs = repo.client
    .prepare(
      "SELECT ordinal,paper_id,source_json,input_digest FROM artifact_evidence WHERE artifact_id=? ORDER BY ordinal",
    )
    .all(id) as SourceRecord[];
  const map = new Map(refs.map((ref) => [ref.ordinal, ref]));
  for (const row of table.rows) {
    const paper = repo.getPaper(row.paperId),
      doc = await material(paper);
    row.pdfStatus = doc.pdfStatus;
    for (const cell of Object.values(row.cells)) {
      for (const ordinal of cell.evidenceOrdinals) {
        const ref = map.get(ordinal);
        if (ref?.paper_id === row.paperId) {
          const src = checkedSource(repo, ref, doc);
          table.sources.push(src);
          if (src.status !== "stale" && src.status !== "source_removed") continue;
          cell.gapReason = src.reason;
        } else {
          cell.gapReason = "来源记录缺失";
        }
        cell.status = "stale";
      }
    }
  }
  table.gapCount = gapCount(table);
  table.markdown = exportArtifact(table, "markdown");
  return table;
}
