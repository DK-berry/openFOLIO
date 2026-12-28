import { attributionReason } from "./body-excerpts";
import type { OutputContext } from "@/i18n/core/locale";
import type { CellSourceV1, DigestDeltaV1, EvidenceTableArtifactV1 } from "@/shared/work-items-v1";
import type { Repository } from "../../db";
import { artifactRecord, createArtifact, csvCell } from "../../synthesis/artifact-records";
import type { ToolSource } from "../../synthesis/artifacts";
import { InvalidInput } from "../../http";
import { pageText, quotePreview } from "@/shared/reader-source";
import { evidenceGap, gapCount, matches, material, revision, type Extracted } from "./evidence";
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
function grid(table: EvidenceTableArtifactV1, en: boolean) {
  const sources = new Map(table.sources.map((s) => [s.ordinal, s]));
  return [
    [
      en ? "Paper" : "文献",
      ...table.columns.map((c) =>
        table.defaultEvidenceColumn && c.id === "evidence"
          ? en
            ? "Source evidence"
            : "原文证据"
          : c.label,
      ),
    ],
    ...table.rows.map((row) => [
      row.paperTitle,
      ...table.columns.map((c) => {
        const cell = row.cells[c.id];
        const refs = cell.evidenceOrdinals.map((n) => sources.get(n));
        if (refs.some((s) => !s || s.sourceKind === "note" || s.sourceKind === "highlight"))
          return en ? "Private content omitted" : "私人内容已省略";
        const location = refs
          .map((s) =>
            s?.status === "stale" || s?.status === "source_removed"
              ? en
                ? "Source changed"
                : "来源已变化"
              : s?.page
                ? en
                  ? "PDF p. " + s.page
                  : "PDF 第 " + s.page + " 页"
                : s?.sourceKind === "abstract"
                  ? en
                    ? "Abstract"
                    : "摘要"
                  : "",
          )
          .filter(Boolean)
          .join(en ? ", " : "、");
        return [cell.value, location && (en ? `(${location})` : `（${location}）`), cell.gapReason]
          .filter(Boolean)
          .join(" ");
      }),
    ]),
  ];
}
export function exportArtifact(
  table: EvidenceTableArtifactV1,
  format: "markdown" | "csv",
  output?: OutputContext,
) {
  const en = output?.locale === "en-US";
  // Earlier prose can mix personal notes with generated text. It has no
  // cell-level provenance, so export only bibliographic metadata for it.
  const rows = table.legacyMarkdownOnly
    ? [[en ? "Title" : "标题"], [table.title]]
    : !table.columns.length
      ? [en ? ["Title", "Changes"] : ["标题", "变化"], [table.title, table.markdown ?? ""]]
      : grid(table, en);
  if (format === "csv")
    return "\uFEFF" + rows.map((r) => r.map((v) => csvCell(plain(v))).join(",")).join("\r\n");
  const lines = rows.map((r) => "| " + r.map(markdownCell).join(" | ") + " |");
  lines.splice(1, 0, "|" + rows[0].map(() => "---|").join(""));
  return "# " + markdownCell(table.title) + "\n\n" + lines.join("\n") + "\n";
}
function renderDigest(delta: DigestDeltaV1, en: boolean) {
  return (
    [...delta.summaryLines, ...delta.gaps, ...delta.items.map((i) => i.title + " · " + i.reason)]
      .map(markdownCell)
      .join("\n\n")
      .slice(0, 90000) || (en ? "No changes this time" : "本次暂无变化")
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
    defaultEvidenceColumn: spec.defaultEvidenceColumn,
    rows,
    sources: parts.flatMap((p) => p.sources),
    gapCount: gapCount({ rows }),
  };
  const en = spec.output?.locale === "en-US";
  const body = delta ? renderDigest(delta, en) : "";
  const ids = delta ? delta.items.map((i) => i.paperId) : spec.paperIds;
  const artifact = createArtifact(repo, {
    kind: delta ? "weekly_digest" : "comparison_matrix",
    title: table.title.slice(0, 200),
    summary: delta
      ? body.slice(0, 400)
      : en
        ? `Checked ${rows.length} papers, ${table.gapCount} evidence gaps`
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
      JSON.stringify({
        columns: table.columns,
        defaultEvidenceColumn: table.defaultEvidenceColumn,
        rows,
      }),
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
        write.run(
          artifact.id,
          src.ordinal,
          src.paperId,
          part.proofs[src.ordinal],
          JSON.stringify(src),
        );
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
async function legacySources(repo: Repository, refs: ToolSource[], en: boolean) {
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
      paperTitle: publicText(paper?.title ?? (en ? "Paper removed" : "文献已移除")),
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
      reason: en
        ? "Legacy deliverables only retain the paper or page. Check the excerpt against the source."
        : "历史交付物仅记录文献或页码，摘录需对照核实",
    });
  }
  return sources;
}
const evidenceSql = `SELECT e.ordinal,e.paper_id,e.source_json,e.input_digest,
  l.page AS linkedPage,l.paper_id AS linkedPaper
  FROM artifact_evidence e
  JOIN artifact_editions a ON a.artifact_id=e.artifact_id
  LEFT JOIN research_artifact_sources l ON l.artifact_id=e.artifact_id AND l.ordinal=e.ordinal
  WHERE e.artifact_id=?`;
type SourceRecord = {
  linkedPage: number | null;
  linkedPaper: string | null;
  ordinal: number;
  paper_id: string;
  source_json: string;
  input_digest: string;
};
async function checkedSource(
  repo: Repository,
  ref: SourceRecord,
  doc: Awaited<ReturnType<typeof material>>,
  en: boolean,
) {
  const source: CellSourceV1 = JSON.parse(ref.source_json);
  const paper = repo.getPaper(ref.paper_id);
  source.pdfAvailable = doc.available;
  if (
    paper &&
    source.paperId === ref.paper_id &&
    source.ordinal === ref.ordinal &&
    ref.linkedPaper === source.paperId &&
    ref.linkedPage === (source.page ?? null) &&
    doc.stamp === revision(paper) &&
    (await matches(source, doc)) &&
    doc.proof(source) === ref.input_digest &&
    doc.stamp === revision(repo.getPaper(ref.paper_id))
  ) {
    if (source.reason)
      source.reason =
        attributionReason(source.quote, en) ??
        evidenceGap(source.status, source.sourceKind, true, en);
    return source;
  }
  source.status = paper ? "stale" : "source_removed";
  source.pdfAvailable = false;
  source.reason = evidenceGap(source.status, source.sourceKind, false, en);
  delete source.page;
  delete source.quote;
  return source;
}
export async function sourceById(
  repo: Repository,
  id: string,
  ordinal: number,
  output?: OutputContext,
) {
  const en = output?.locale === "en-US";
  const ref = repo.client.prepare(evidenceSql + " AND e.ordinal=?").get(id, ordinal) as
    SourceRecord | undefined;
  if (ref) {
    const result = await checkedSource(repo, ref, await material(repo.getPaper(ref.paper_id)), en);
    const latest = repo.client.prepare(evidenceSql + " AND e.ordinal=?").get(id, ordinal);
    if (hash(ref) !== hash(latest ?? null)) throw new InvalidInput("来源已更改", undefined, 409);
    return result;
  }
  // A missing ordinal must not trigger a full pass over all the other PDFs.
  const raw = repo.client
    .prepare(
      "SELECT structured_json FROM research_artifacts WHERE id=? AND NOT EXISTS (SELECT 1 FROM artifact_editions WHERE artifact_id=?)",
    )
    .pluck()
    .get(id, id);
  if (typeof raw !== "string") return;
  const legacy = JSON.parse(raw)?.references?.[ordinal];
  if (legacy) return { ...(await legacySources(repo, [legacy], en))[0], ordinal };
}
export async function tableById(
  repo: Repository,
  id: string,
  output?: OutputContext,
  fence?: (check: () => void) => void,
): Promise<EvidenceTableArtifactV1 | undefined> {
  const en = output?.locale === "en-US";
  const stored = artifactRecord(repo, id);
  const record = stored?.item;
  if (!record) return;
  const edition = () =>
    repo.client
      .prepare(
        `SELECT e.series_id seriesId,e.edition,a.structured_json data,a.revision FROM artifact_editions e JOIN research_artifacts a ON a.id=e.artifact_id WHERE e.artifact_id=?`,
      )
      .get(id) as { seriesId: string; edition: number; data: string | null } | undefined;
  const meta = edition();
  const base = {
    artifactId: id,
    seriesId: meta?.seriesId ?? id,
    edition: meta?.edition ?? 1,
    title: publicText(record.title),
    createdAt: record.createdAt,
  };
  if (!meta?.data) {
    if (stored.table) throw new InvalidInput("证据表缺少来源记录", undefined, 409);
    const raw = repo.client
      .prepare("SELECT structured_json FROM research_artifacts WHERE id=?")
      .pluck()
      .get(id);
    const refs = typeof raw === "string" ? JSON.parse(raw)?.references : undefined;
    const sources = Array.isArray(refs) ? await legacySources(repo, refs, en) : [];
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
  if (table.defaultEvidenceColumn) {
    for (const column of table.columns)
      if (column.id === "evidence") column.label = en ? "Source evidence" : "原文证据";
  }
  const references = () =>
    repo.client.prepare(evidenceSql + " ORDER BY e.ordinal").all(id) as SourceRecord[];
  const refs = references();
  const expected = hash([meta, refs]);
  const map = new Map(refs.map((ref) => [ref.ordinal, ref]));
  const versions = new Map<string, string>();
  for (const row of table.rows) {
    const paper = repo.getPaper(row.paperId),
      doc = await material(paper);
    versions.set(row.paperId, doc.stamp);
    row.pdfStatus = doc.pdfStatus;
    for (const cell of Object.values(row.cells)) {
      if (!cell.evidenceOrdinals.length) {
        if (!cell.userEdited) cell.value = "";
        cell.status = "stale";
        cell.gapReason = en ? "Missing source record" : "来源记录缺失";
      }
      for (const ordinal of cell.evidenceOrdinals) {
        const ref = map.get(ordinal);
        if (ref?.paper_id === row.paperId) {
          const src = await checkedSource(repo, ref, doc, en);
          if (cell.gapReason && src.reason && !cell.userEdited) cell.gapReason = src.reason;
          table.sources.push(src);
          if (src.status !== "stale" && src.status !== "source_removed") {
            if (!cell.userEdited && cell.status !== "stale") cell.value = src.quote ?? "";
            continue;
          }
          cell.gapReason = src.reason;
        } else {
          cell.gapReason = en ? "Missing source record" : "来源记录缺失";
        }
        if (!cell.userEdited) cell.value = "";
        cell.status = "stale";
      }
    }
  }
  // Earlier rows may change while a later attachment is checked. Never
  // serialize a mixed snapshot as a verified table.
  function check() {
    if (
      expected !== hash([edition(), references()]) ||
      [...versions].some(([paperId, stamp]) => revision(repo.getPaper(paperId)) !== stamp)
    )
      throw new InvalidInput(
        en ? "Source changed. Refresh the table." : "来源已更改，请重新读取表格",
        undefined,
        409,
      );
  }
  check();
  fence?.(check);
  table.gapCount = gapCount(table);
  table.markdown = exportArtifact(table, "markdown", output);
  return table;
}
