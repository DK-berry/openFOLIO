import { pageText } from "@/shared/reader-source";

// Selection policy for *automatic* evidence cells only. Identity and page
// verification remain the responsibility of the physical document reader.
const heading =
  /^(?:#{1,6}\s*)?(?:\d+(?:\.\d+)*[.)]?\s+)?(?:abstract|introduction|background|methods?|materials and methods|results?|discussion|conclusions?|摘要|引言|方法|结果|讨论|结论)(?:[:：—–]\s*|[.。]?$)/iu;
const bibliography =
  /^(?:#{1,6}\s*)?(?:\d+\.?\s+)?(?:references|bibliography|works cited|参考文献|引用文献)\s*[:：.]?\s*$/iu;
const citation = /^(?:\[\d+\]|\d+\.\s+[A-Z]\.|[\p{L}-]+,\s+[A-Z]\.)/u;
const attribution =
  /\bet al\.|\b(?:prior|previous|earlier|other) (?:work|research|studies|authors)\b|\[\d+(?:[-, ]+\d+)*\]|前人|既往研究|已有研究/iu;
const furniture =
  /^(?:(?:article\s+)?doi\s*:|https?:\/\/doi\.|arxiv\s*:|keywords?\s*:|关键词|(?:received|accepted|published)\b|copyright\b|©)/iu;
const end = /[.!?。！？]$/u;

export function bodyExcerpts(pages: readonly { page: number; text: string }[], title: string) {
  const result = new Map<number, Set<string>>();
  const name = pageText(title).trim().toLowerCase();
  for (const page of pages.slice(0, 300)) {
    const excerpts = new Set<string>();

    const block: string[] = [];
    const flush = () => {
      // English stops need following whitespace. Never cut at decimal,
      // version or DOI punctuation, or shorten an overlong statement.
      const paragraph = pageText(block.join("\n"));
      block.length = 0;
      for (const piece of paragraph.split(/(?<!\bet al\.)(?<=[.!?])\s+|(?<=[。！？])/iu, 200)) {
        const quote = piece.trim();
        if (
          !end.test(quote) ||
          quote.length > 300 ||
          !/\p{L}/u.test(quote) ||
          attribution.test(quote) ||
          furniture.test(quote) ||
          citation.test(quote) ||
          (name && quote.toLowerCase().replace(end, "") === name.replace(end, ""))
        )
          continue;
        excerpts.add(quote);
      }
    };
    // Without a recognizable body boundary on the first page, defer.
    // Never turn a title, affiliation or citation into the first answer.
    let inBody = page.page !== 1;
    let references = false;
    const limit =
      page.text.length <= 48000
        ? page.text.length
        : Math.max(0, page.text.lastIndexOf("\n", 48000));
    for (const raw of page.text.slice(0, limit).split(/\r?\n/u)) {
      let line = raw.trim();
      if (bibliography.test(line)) {
        references = true;
        break;
      }
      if (!line || /\S[ \t]{3,}\S/u.test(line)) {
        flush();
        continue;
      }
      const section = heading.exec(line);
      if (section) {
        flush();
        inBody = true;
        line = line.slice(section[0].length);
      }
      if (!inBody || !line) continue;
      if (citation.test(line)) {
        flush();
        inBody = false;
        continue;
      }
      if (furniture.test(line) || line.toLowerCase() === name) {
        flush();
        continue;
      }
      block.push(line);
    }
    flush();
    result.set(page.page, excerpts);
    if (references) break;
  }
  return result;
}
