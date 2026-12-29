// The physical page index stores pdftotext -layout rows. Character offsets
// in those rows are horizontal positions. Look for a repeated right margin
// of the gutter, not the widest space (which often belongs to a heading).
function gutter(rows: string[]) {
  const starts = new Map<number, number>();
  for (const row of rows) {
    if (row.length > 512) continue;
    for (const gap of row.matchAll(/\S {3,}(?=\S)/g)) {
      const x = gap.index + gap[0].length;
      if (x < 10 || !/\p{L}{2}/u.test(row.slice(0, gap.index + 1)) || !/\p{L}{2}/u.test(row.slice(x)))
        continue;
      starts.set(x, 1 + (starts.get(x) ?? 0));
    }
  }
  let margin = 0;
  let best = 0;
  for (const [x, count] of starts) {
    const weight = count * 2 + (starts.get(x - 1) ?? 0) + (starts.get(x + 1) ?? 0);
    if (weight > best) {
      best = weight;
      margin = x;
    }
  }
  return best >= 4 ? margin : 0;
}

function columns(rows: string[], x: number) {
  const blocks: string[] = [];
  const left: string[] = [];
  const right: string[] = [];
  const wide: string[] = [];
  const flush = () => {
    for (const column of [left, right, wide]) {
      const block = column.join("\n").trim();
      if (block) blocks.push(block);
      column.length = 0;
    }
  };
  for (const row of rows) {
    // Keep spanning rows (including full-width captions) in sequence.
    // Accept small fluctuations in alignment and indented paragraphs.
    let cut = 0;
    for (const gap of row.matchAll(/ {2,}/g)) {
      const end = gap.index + gap[0].length;
      if (gap.index <= x + 1 && end >= x - 2 && Math.abs(end - x) < Math.abs(cut - x)) cut = end;
    }
    if (!cut && (row.length > x || (wide.length && row.trim()))) {
      // The last line of a spanning caption can be shorter than one column.
      if (!wide.length) flush();
      wide.push(row);
      continue;
    }
    if (wide.length) flush();
    if (cut) {
      left.push(row.slice(0, cut).trimEnd());
      right.push(row.slice(cut));
    } else {
      left.push(row);
      right.push("");
    }
  }
  flush();
  return blocks;
}

export function readingBlocks(raw: string) {
  const rows = raw.slice(0, 64_000).replace(/\r\n?/g, "\n").split("\n");
  const x = gutter(rows);
  const ordered = x ? columns(rows, x) : [rows.join("\n")];
  // Join wrap hyphens only within paragraphs. Preserve signs, inline
  // hyphens and line breaks between unrelated blocks.
  return ordered.map((block) =>
    block.replace(/(?<=\p{L})[-‐\u00ad][ \t]*\n[ \t]*(?=\p{Ll})/gu, "").replace(/\u00ad/g, ""),
  );
}

export function readingOrder(raw: string) {
  return readingBlocks(raw).join("\n\n");
}
