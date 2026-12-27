import { briefProjection } from "@/server/ai/paper-brief";
import type { OutputContext } from "@/i18n/core/locale";
import { outputContext } from "@/i18n/server/request";
import { checkLookup } from "@/server/library-session";
import { asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { failure, getId, parse, type Context } from "@/server/http";
import { storedPaper } from "@/server/db/publication-links";
import { repository } from "@/server/db";
import { highlights, notes } from "@/server/db/schema";
import { buildBibtex, buildMarkdownExport } from "@/server/ai/reader";
import {
  CLIP_LINE,
  HIGHLIGHT_COLORS,
  clipImageUrl,
} from "@/components/reader/annotation-format";
import type { Highlight, Note, Paper } from "@/shared";

const exportQuerySchema = z.strictObject({
  format: z.enum(["md", "bib", "markdown", "bibtex", "obsidian"]).default("md"),
});

function yamlValue(value: string | string[] | number | null) {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029\uFEFF]/g,
    (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

function buildObsidianExport(
  paper: Paper,
  entries: Highlight[],
  note: Note | null,
  origin: string,
  output: OutputContext,
) {
  const en = output.locale === "en-US";
  const citekey = /^@\w+\{([^,]+),/.exec(buildBibtex(paper))?.[1] ?? paper.id;
  const frontmatter = {
    title: paper.title,
    authors: paper.authors,
    venue:
      typeof paper.metadata.venueAbbr === "string"
        ? paper.metadata.venueAbbr
        : null,
    year: paper.publishedAt ? Number(paper.publishedAt.slice(0, 4)) : null,
    citekey,
    doi: paper.doi,
  };
  const lines = [
    "---",
    ...Object.entries(frontmatter).map(
      ([key, value]) => `${key}: ${yamlValue(value)}`,
    ),
    "tags: [folio, paper]",
    "---",
    "",
    `# ${paper.title}`,
  ];
  const clips = new Map(
    entries
      .filter((h) => h.kind === "area" && h.imagePath)
      .map((h) => [h.id, h]),
  );
  const image = (h: Highlight) =>
    `![${en ? "Figure clip" : "图表剪藏"} p.${h.page}](${origin}${clipImageUrl(h)})`;
  if (note?.markdown.trim()) {
    const markdown = note.markdown
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const match = CLIP_LINE.exec(line.trim());
        const clip = match && clips.get(match[1]);
        return clip ? `[p.${clip.page}]\n\n${image(clip)}` : line;
      })
      .join("\n");
    lines.push("", en ? "## Structured notes" : "## 结构化笔记", "", markdown);
  }
  if (paper.briefMd) lines.push("", en ? "## AI reading brief" : "## AI 精读简报", "", paper.briefMd.trim());
  if (paper.transferMd)
    lines.push("", en ? "## Applications to my research" : "## 科研迁移视角", "", paper.transferMd.trim());
  const englishLabels = {
    "#FDE047": "Key findings", "#86EFAC": "Methods",
    "#93C5FD": "Experimental data", "#FCA5A5": "Limitations and questions",
  };
  const groups = HIGHLIGHT_COLORS.map(({ hex, label }) => en ? englishLabels[hex] : label);
  groups.push(en ? "Figure and formula clips" : "图表与公式剪藏");
  for (const [index, group] of groups.entries()) {
    const members = entries.filter((h) => {
      if (h.kind === "area") return index === HIGHLIGHT_COLORS.length;
      const color = h.color.toLowerCase();
      return index === Math.max(0, HIGHLIGHT_COLORS.findIndex(({ hex, legacy }) =>
        color === hex.toLowerCase() || color === legacy));
    });
    if (!members.length) continue;
    lines.push("", `## ${group}`, "");
    for (const h of members) {
      lines.push(
        `- [p.${h.page}] ${h.text.replace(/\s+/g, " ").trim()}`.trimEnd(),
      );
      if (clips.has(h.id)) lines.push(`  ${image(h)}`);
      if (h.annotation?.trim())
        lines.push(`  - ${h.annotation.trim().replace(/\r?\n/g, "\n    ")}`);
    }
  }
  return lines.join("\n") + "\n";
}

function safeDownloadStem(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || "folio-paper";
}

export async function GET(request: Request, context: Context) {
  const output = outputContext(request);
  const rejected = checkLookup(request);
  if (rejected) return rejected;
  let paperId: string;
  let format: z.infer<typeof exportQuerySchema>["format"];
  try {
    paperId = await getId(context);
    const params = Object.fromEntries(new URL(request.url).searchParams);
    format = parse(exportQuerySchema, params).format;
  } catch (error) {
    return failure(
      400,
      "INVALID_INPUT",
      error instanceof Error ? error.message : "导出参数无效",
    );
  }

  const repo = repository();
  const row = repo.getPaper(paperId);
  if (!row) {
    return failure(404, "NOT_FOUND", "未找到该论文");
  }

  const paper: Paper = storedPaper.parse(row);
  const stem = safeDownloadStem(paper.title);

  if (format === "bib" || format === "bibtex") {
    const bib = buildBibtex(paper);
    return new Response(bib, {
      status: 200,
      headers: {
        "Content-Type": "application/x-bibtex; charset=utf-8",
        "Content-Disposition": `attachment; filename="${stem}.bib"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (paper.metadata.briefAlternate) {
    const requested = briefProjection(paper, output);
    if (requested) {
      paper.briefMd = requested.briefMd;
      paper.transferMd = requested.transferMd;
    }
  }
  const paperHighlights = repo.db
    .select()
    .from(highlights)
    .where(eq(highlights.paperId, paperId))
    .orderBy(asc(highlights.page), asc(highlights.createdAt))
    .all();

  const paperNote =
    repo.db
      .select()
      .from(notes)
      .where(eq(notes.paperId, paperId))
      .orderBy(desc(notes.updatedAt))
      .get() ?? null;

  const md =
    format === "obsidian"
      ? buildObsidianExport(
          paper,
          paperHighlights,
          paperNote,
          new URL(request.url).origin,
          output,
        )
      : buildMarkdownExport({
          output,
          paper,
          highlights: paperHighlights,
          note: paperNote,
        });

  return new Response(md, {
    status: 200,
    headers: {
      "Content-Language": output.locale,
      "Cache-Control": "private, no-store",
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="${stem}.md"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
