import { checkBrowserLibrary } from "@/server/library-session";
import { body, respond } from "@/server/http";
import { storedPaperList } from "@/server/db/publication-links";
import { buildBibtex } from "@/server/ai/reader";
import { paperCitation, paperCitationInput } from "@/shared";
import { getPapersByIds } from "../store";

function markdownText(value: string) {
  return value.replace(/\s+/g, " ").replace(/[\\`*_{}\[\]<>]/g, "\\$&");
}

export function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(paperCitation, async (repo) => {
    const { paperIds, format } = await body(
      request,
      paperCitationInput,
      1_048_576,
    );
    const rows = getPapersByIds(repo, paperIds);
    if (!rows) return;
    const papers = storedPaperList.parse(rows);
    if (format === "markdown") {
      return {
        content:
          papers
            .map((paper) => {
              const parts = [
                `**${markdownText(paper.title)}**`,
                markdownText(paper.authors.join(", ")),
                paper.publishedAt?.slice(0, 4),
                paper.doi && `DOI ${markdownText(paper.doi)}`,
              ];
              return "- " + parts.filter(Boolean).join(" · ");
            })
            .join("\n") + "\n",
      };
    }
    const keys = new Set<string>();
    const entries = papers.map((paper) =>
      buildBibtex(paper).replace(
        /^(@\w+\{)([^,]+),/,
        (_header, prefix: string, key: string) => {
          let unique = key;
          for (let suffix = 2; keys.has(unique); suffix++)
            unique = `${key}-${suffix}`;
          keys.add(unique);
          return prefix + unique + ",";
        },
      ),
    );
    return { content: entries.join("\n") };
  });
}
