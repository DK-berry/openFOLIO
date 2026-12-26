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
  highlightCategory,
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
) {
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
    `![图表剪藏 p.${h.page}](${origin}${clipImageUrl(h)})`;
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
    lines.push("", "## 结构化笔记", "", markdown);
  }
  if (paper.briefMd) lines.push("", "## AI 精读简报", "", paper.briefMd.trim());
  if (paper.transferMd)
    lines.push("", "## 科研迁移视角", "", paper.transferMd.trim());
  for (const group of [
    ...HIGHLIGHT_COLORS.map(({ label }) => label),
    "图表与公式剪藏",
  ]) {
    const members = entries.filter((h) => highlightCategory(h) === group);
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

  const paper = storedPaper.parse(row);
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
        )
      : buildMarkdownExport({
          paper,
          highlights: paperHighlights,
          note: paperNote,
        });

  return new Response(md, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="${stem}.md"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
