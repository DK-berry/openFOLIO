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

// Physical location and grammatical attribution are separate checks. Only a
// clear first-person comparison is eligible when another study is named.
export function attributionOf(text: string): "current" | "cited" | "uncertain" {
  const line = text.normalize("NFKC").trim();
  const date = /\((?:1[5-9]|20)\d{2}[a-z]?\)/iu;
  const authorYear = /\([^()\n]{1,70}[,， ]\s*(?:1[5-9]|20)\d{2}[a-z]?\)/iu;
  if (!date.test(line) && !authorYear.test(line)) return "current";
  if (
    /^(?:compared (?:with|to)|unlike|in contrast to)\b[^,;]{1,120},\s*(?:we|our (?:results|study|analysis))\b/iu.test(
      line,
    ) ||
    /^(?:与|相比于|相较于)[^,;]{1,80},\s*(?:我们|本研究|本文)/u.test(line)
  )
    return "current";
  if (/^(?:according to\b|as (?:reported|observed|shown) by\b|根据|据)/iu.test(line))
    return "cited";
  const match = date.exec(line);
  if (match) {
    const byline = line.slice(0, match.index).trim();
    if (
      /^(?:\p{Lu}[\p{L}\p{M}’'-]+(?:\s+(?:and\s+|&\s+)?\p{Lu}[\p{L}\p{M}’'-]+){0,5}|[\p{Script=Han}、]{2,16})$/u.test(
        byline,
      )
    )
      return "cited";
  }
  return "uncertain";
}

export function attributionReason(text: string | undefined, en: boolean) {
  const relation = text && attributionOf(text);
  if (relation === "cited")
    return en ? "Cited work. Not a finding of this paper." : "转述他文，不能作为本文结论";
  if (relation === "uncertain")
    return en ? "Authorship unclear. Check the original passage." : "原句归属待核，请对照原页";
}
