import type {
  SourceMark as Mark,
  RegionRect as Rect,
  TableCell,
  ReadingTable,
} from "@/shared/reader-regions";
import { parseValue } from "@/shared/region-value";
import { bottom, cx, cy, lines, right, union, within, type PhysicalLayout, type Row } from "./layout";

const missing = /^(?:—|–|-|−|N\/?A|n\/?a|…|·{3})$/;
const caption = /^(?:Table|Tab\.|表)\s*[A-Z]?\d+[.：:\s]/i;
function columns(row: Row): Mark[] {
  const groups: Mark[][] = [];
  for (const part of row.parts) {
    const prev = groups.at(-1)?.at(-1);
    const gap = prev ? part.rect.x - right(prev.rect) : 0;
    if (!prev || gap > Math.min(0.009, row.rect.height * 0.54)) groups.push([]);
    groups.at(-1)!.push(part);
  }
  return groups.map((parts) => {
    const rect = parts.length === 1 ? parts[0].rect : union(parts.map((p) => p.rect));
    const text = parts
      .map(({ text, rect: r }, i) => {
        const prev = parts[i - 1]?.rect;
        const power =
          prev &&
          r.height < prev.height * 0.85 &&
          bottom(r) < bottom(prev) - prev.height * 0.2 &&
          /^\d+$/.test(text);
        return (power ? "^" : prev && r.x - right(prev) > prev.height * 0.18 ? " " : "") + text;
      })
      .join("");
    return { text, rect };
  });
}
function numeric(row: Mark[]) {
  const measured = (cell: Mark) => parseValue(cell.text.replace(/[†‡*]+$/, "")) !== null;
  return (
    row.length >= 2 &&
    row.length <= 25 &&
    row.slice(1).some(measured) &&
    row.slice(1).filter((c) => measured(c) || missing.test(c.text)).length >=
      Math.ceil((row.length - 1) / 2)
  );
}

// Some comparison tables are purely categorical. Keep the printed lines
// together only if a repeated row code unambiguously marks each new entry.
function categories(rows: Mark[][]): ReadingTable | undefined {
  const [titles, ...body] = rows;
  if (
    !titles ||
    titles.length < 2 ||
    titles.length > 10 ||
    body.length < 2 ||
    body.length > 100 ||
    titles.some((h) => h.text.length > 64)
  )
    return;
  const aligned = body.map((row) => {
    const cells = titles.map((): Mark[] => []);
    for (const part of row) {
      const i = titles.findLastIndex((t) => t.rect.x <= part.rect.x + 0.004);
      if (i < 0 || (titles[i + 1] && right(part.rect) > titles[i + 1].rect.x + 0.001)) return;
      cells[i].push(part);
    }
    return cells;
  });
  if (aligned.some((line) => !line)) return;
  const lines = aligned.flatMap((line) => (line ? [line] : []));
  const complete = lines.filter((line) => line.every((group) => group.length));
  if (complete.length < 2) return;
  const begins = (parts: Mark[]) => /^(?:[A-Z]{1,5}|\p{L})\d{1,3}\s*[:.：]/u.test(parts[0]?.text ?? "");
  const code = titles.findIndex((_, i) => lines.filter((line) => begins(line[i])).length >= 2);
  // Repeated subrows (e.g. multiple levels for each group). Require the
  // same ordered sequence under at least two separately printed labels.
  const level =
    code < 0
      ? titles.findIndex((_, i) => {
          if (i !== 1) return false;
          const levels = lines.filter((line) => line[i].length);
          const size = levels.findIndex((line, j) => j > 0 && line[0].length > 0);
          return (
            size >= 2 &&
            size <= 6 &&
            levels.length >= 2 * size &&
            levels.length % size === 0 &&
            new Set(levels.slice(0, size).map((line) => line[i][0].text)).size === size &&
            levels.every(
              (line, j) =>
                Boolean(line[0].length) === (j % size === 0) &&
                line[i].length === 1 &&
                line[i][0].text === levels[j % size][i][0].text,
            )
          );
        })
      : -1;
  const key = code < 0 ? level : code;
  if (key < 0 && complete.length !== lines.length) return;
  const groups: Mark[][][] = [];
  for (const line of lines) {
    if (key < 0 || (level >= 0 ? line[level].length : begins(line[key]))) {
      const next = titles.map((): Mark[] => []);
      if (level >= 0 && !line[0].length && groups.length) next[0] = groups.at(-1)![0];
      groups.push(next);
    }
    if (!groups.length) return;
    line.forEach((parts, c) => groups.at(-1)![c].push(...parts));
  }
  if (groups.some((g) => g.some((cell) => !cell.length))) return;
  return {
    categorical: true,
    headers: titles.map((h) => ({ ...h, value: null })),
    rows: groups.map((group, i) =>
      group.map((cell, j) => ({
        text: cell
          .map((p) => p.text)
          .join("\n")
          .replace(/-\n(?=[a-z])/g, "")
          .replaceAll("\n", " "),
        rect: union(cell.map((p) => p.rect)),
        value: null,
        shared: level >= 0 && j === 0 && cell === groups[i - 1]?.[0],
      })),
    ),
  };
}

export function readTable(runs: Mark[], allowCategories = false): ReadingTable | undefined {
  const rows = lines(runs)
    .filter((r) => !caption.test(r.text))
    .map(columns);
  const first = rows.findIndex(numeric);
  if (first < 0) return allowCategories ? categories(rows) : undefined;
  const data: Mark[][] = [];
  for (const row of rows.slice(first, first + 100)) {
    if (!numeric(row) && !(row.length >= 2 && row.slice(1).every((c) => missing.test(c.text)))) break;
    data.push(row);
  }
  if (data.length < 2) return;
  const widest = data.slice().sort((a, b) => b.length - a.length)[0];
  // Use true x positions. Never shift values left to fill a blank.
  const centers = widest.map((c) => cx(c.rect));
  const headerRows = rows
    .slice(Math.max(0, first - 3), first)
    .filter((h) => h.length > 1 || h[0]?.text.length < 45);
  const headers = centers.map((center, i) => {
    const labels = headerRows.flatMap((row) => {
      const label =
        row.find((c) => center >= c.rect.x && center <= right(c.rect)) ??
        row.find(
          (c) =>
            closest(cx(c.rect), centers) === i ||
            (i > 0 &&
              row.length < centers.length &&
              Math.abs(cx(c.rect) - center) < 0.53 * Math.abs(centers[i] - centers[i - 1]) &&
              cx(c.rect) > centers[0]),
        );
      return label ? [label] : [];
    });
    return {
      text: labels.map((l) => l.text).join(" · "),
      value: null,
      ...(labels.length ? { rect: union(labels.map((l) => l.rect)) } : {}),
    };
  });
  const out: TableCell[][] = [];
  for (const row of data) {
    const cells = centers.map((): TableCell => ({ text: "", value: null }));
    for (const [i, mark] of row.entries()) {
      const x = cx(mark.rect);
      const col = i === 0 ? 0 : closest(x, centers);
      if (col === 0 && i > 0) {
        cells[0] = {
          text: cells[0].text + " " + mark.text,
          rect: union([cells[0].rect!, mark.rect]),
          value: null,
        };
        continue;
      }
      // A single centered entry across two subcolumns has no unique
      // per-column value. Keep its printed value but exclude it from charts.
      const mid = centers.findIndex(
        (c, j) =>
          j > 0 &&
          j < centers.length - 1 &&
          Math.abs(x - (c + centers[j + 1]) / 2) < (centers[j + 1] - c) * 0.16 &&
          mark.rect.width > (centers[j + 1] - c) * 0.54,
      );
      if (i && mid > 0 && row.length < centers.length) {
        cells[mid] = { ...mark, shared: true, value: null };
        cells[mid + 1] = { text: "", rect: mark.rect, shared: true, value: null };
      } else if (cells[col].text) {
        const prior = cells[col];
        cells[col] = {
          text: prior.text + " " + mark.text,
          rect: union([prior.rect!, mark.rect]),
          value: null,
        };
      } else cells[col] = { ...mark, value: col ? parseValue(mark.text) : null };
    }
    out.push(cells);
  }
  return { headers, rows: out };
}
function closest(x: number, centers: number[]) {
  return centers.reduce((best, v, i) => (Math.abs(v - x) < Math.abs(centers[best] - x) ? i : best), 0);
}

export function tableBounds({ shapes, runs }: PhysicalLayout, label: Mark) {
  const r = label.rect;
  const rules = shapes
    .filter(
      (s) =>
        s.type === "line" &&
        s.rect.height < 0.002 &&
        s.rect.width > 0.12 &&
        (Math.abs(cx(s.rect) - cx(r)) < 0.16 || (r.x >= s.rect.x && right(r) <= right(s.rect))),
    )
    .map((s) => s.rect);
  const distance = (line: Rect) => Math.min(Math.abs(bottom(r) - line.y), Math.abs(r.y - line.y));
  const near = rules.sort((a, b) => distance(a) - distance(b))[0];
  if (near && distance(near) < 0.065) {
    const same = rules
      .filter(
        (a) =>
          Math.abs(a.x - near.x) < 0.005 &&
          Math.abs(right(a) - right(near)) < 0.005 &&
          (near.y > cy(r) ? a.y >= near.y : a.y <= near.y),
      )
      .sort((a, b) => distance(a) - distance(b));
    const captions = runs.filter((run) => caption.test(run.text));
    let end = near;
    for (const rule of same.slice(0, 96)) {
      const band = union([rule, end]);
      if (Math.abs(rule.y - end.y) > 0.32 || captions.some((run) => within(band, run.rect))) break;
      end = rule;
    }
    if (Math.abs(near.y - end.y) > 0.025) return union([near, end], 0.005);
  }
  // Borderless tables: collect consecutive aligned numeric rows nearest
  // the caption. Reject isolated numbers, e.g. page or equation labels.
  const band = {
    x: right(r) < 0.49 ? 0 : r.x > 0.5 ? 0.5 : 0,
    y: 0,
    width: right(r) < 0.49 || r.x > 0.5 ? 0.5 : 1,
    height: 1,
  };
  const all = lines(runs.filter((run) => within(band, run.rect))).slice(0, 500);
  const groups: Row[][] = [];
  let group: Row[] = [];
  for (const [i, row] of all.entries()) {
    if (numeric(columns(row))) {
      if (group.length === 0) {
        const prev = all[i - 1];
        if (prev && !caption.test(prev.text) && row.rect.y - bottom(prev.rect) < 0.02) group.push(prev);
      }
      group.push(row);
    } else if (group.length) {
      groups.push(group);
      group = [];
    }
  }
  if (group.length) groups.push(group);
  const candidates = groups
    .filter((g) => g.length >= 2)
    .map((g) =>
      union(
        g.map((row) => row.rect),
        0.005,
      ),
    );
  const gap = (a: Rect) => Math.min(Math.abs(bottom(a) - r.y), Math.abs(a.y - bottom(r)));
  return candidates.filter((c) => gap(c) < 0.075).sort((a, b) => gap(a) - gap(b))[0];
}
