// Executed only inside the time- and heap-limited PDF worker. Never pass
// operator arrays, decoded images or font data across the worker boundary.
export async function physicalLayout(document, number, { OPS, Util }) {
  const epsilonAdvances = new Map();
  const read = async (pageNumber, graphics = false) => {
    const page = await document.getPage(pageNumber);
    try {
      const viewport = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      if (items.length > 12000) throw Error("Too many text runs");
      const runs = [],
        possibleSums = [],
        possibleEpsilons = [];
      let length = 0;
      for (const item of items) {
        if (!item.str?.trim()) continue;
        length += item.str.length;
        if (length > 96000 || item.str.length > 4096) throw Error("Excessive text");
        const [a, b, , , x, y] = item.transform;
        const norm = Math.hypot(a, b) || 1;
        const points = [0, item.width].flatMap((dx) =>
          [-0.18, 0.82].map((h) =>
            viewport.convertToViewportPoint(
              x + (a * dx - b * h * item.height) / norm,
              y + (b * dx + a * h * item.height) / norm,
            ),
          ),
        );
        const rect = bounds(points.map(([x, y]) => [x / viewport.width, y / viewport.height]));
        // A combining accent can have zero advance and still paint ink.
        // Keep a search box at its origin. Only the formula reader may
        // associate it with a unique matching base on the same baseline.
        if (item.width === 0 && rect.width === 0 && /^[\u0302\u0303]$/u.test(item.str))
          rect.width = Math.min(1 - rect.x, rect.height * 0.62);
        if (rect.width > 0 && rect.height > 0 && rect.height < 0.15) {
          const run = { text: item.str.trim(), rect };
          runs.push(run);
          if (graphics && run.text === "X") possibleSums.push({ item, run });
          if (run.text === "ǫ") {
            if (graphics) possibleEpsilons.push({ item, run });
            else if (epsilonAdvances.size && page.commonObjs?.has(item.fontName)) {
              const width = epsilonAdvances.get(page.commonObjs.get(item.fontName));
              if (width && Math.abs((item.width * 1000) / item.height - width) < 0.5) run.text = "ϵ";
            }
          }
        }
      }
      const list = graphics ? await page.getOperatorList() : null;
      if (possibleSums.length) resolveOperators(possibleSums, runs, page, list, OPS);
      if (possibleEpsilons.length) resolveEpsilons(possibleEpsilons, page, list, OPS, epsilonAdvances);
      const shapes = list ? graphicsOnPage(list, viewport, OPS, Util) : [];
      return { page: pageNumber, runs, shapes };
    } finally {
      page.cleanup();
    }
  };
  const result = await read(number, true);
  const context = [];
  for (const n of [number - 2, number - 1, number + 1]) {
    if (n > 0 && n <= document.numPages) {
      try {
        const { page, runs } = await read(n);
        context.push({ page, runs });
      } catch {
        /* An unreadable adjacent page is not evidence. */
      }
    }
  }
  return { ...result, context };
}

// Some math-italic /epsilon1 glyphs carry a conflicting ToUnicode map
// to U+01EB (Latin o with ogonek). Require the original slot and glyph
// name as well as consistent advances in the drawing and text layers.
// Ordinary Latin runs and all correctly encoded Greek letters pass through.
function resolveEpsilons(candidates, page, { fnArray, argsArray }, ops, epsilonAdvances) {
  const fonts = new Map();
  for (const { item, run } of candidates) {
    if (!page.commonObjs?.has(item.fontName)) continue;
    const font = page.commonObjs.get(item.fontName);
    if (!/^(?:[A-Z]{6}\+)?CMMI\d{1,2}$/i.test(font?.name)) continue;
    run.text = "□";
    if (font.missingFile || font.differences?.get?.(15) !== "epsilon1") continue;
    const entry = fonts.get(item.fontName) ?? { font, runs: [], count: 0, width: 0 };
    entry.runs.push({ item, run });
    fonts.set(item.fontName, entry);
  }
  if (!fonts.size || fnArray.length > 160000 || candidates.length > 128) return;
  let current,
    seen = 0;
  const stack = [];
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i];
    if (op === ops.save || op === ops.paintFormXObjectBegin) stack.push(current);
    else if (op === ops.restore || op === ops.paintFormXObjectEnd) current = stack.pop();
    else if (op === ops.setFont) current = argsArray[i][0];
    else if (op === ops.showText && fonts.has(current)) {
      const entry = fonts.get(current);
      for (const glyph of argsArray[i][0]) {
        if (++seen > 96000) return;
        if (glyph?.unicode !== "ǫ") continue;
        if (
          !glyph.isInFont ||
          glyph.originalCharCode !== 15 ||
          !(glyph.width > 0) ||
          (entry.count && entry.width !== glyph.width)
        ) {
          fonts.delete(current);
          break;
        }
        entry.width = glyph.width;
        entry.count++;
      }
    }
  }
  for (const { font, runs, count, width } of fonts.values()) {
    if (count !== runs.length) continue;
    for (const { item, run } of runs) {
      if (Math.abs((item.width * 1000) / item.height - width) < 0.5) run.text = "ϵ";
    }
    // Nearby pages are read as text only. Reuse an identification there
    // only on this exact font object when the measured advance singles out
    // the verified slot in its complete single-byte width table.
    const widths = font.widths;
    if (
      runs.every(({ run }) => run.text === "ϵ") &&
      Array.isArray(widths) &&
      widths.length <= 256 &&
      widths[15] === width &&
      Math.abs(font.defaultWidth - width) >= 1 &&
      !widths.some((w, i) => i !== 15 && Math.abs(w - width) < 1)
    )
      epsilonAdvances.set(font, width);
  }
}

// CMEX10's display summation (slot 88) can be mapped to ASCII X by a
// missing ToUnicode table. Require matching metrics in both PDF.js layers,
// an unambiguous font mapping and a smaller limit on the operator's axis.
function resolveOperators(candidates, runs, page, { fnArray, argsArray }, ops) {
  const fonts = new Map();
  for (const { item, run } of candidates) {
    if (!page.commonObjs?.has(item.fontName)) continue;
    const name = page.commonObjs.get(item.fontName)?.name;
    if (!/^(?:[A-Z]{6}\+)?CMEX10$/i.test(name)) continue;
    fonts.set(item.fontName, null);
    run.text = "□";
  }
  if (!fonts.size || fnArray.length > 160000 || candidates.length > 128) return;
  let font,
    count = 0;
  for (let i = 0; i < fnArray.length; i++) {
    if (fnArray[i] === ops.setFont) font = argsArray[i][0];
    if (fnArray[i] !== ops.showText || !fonts.has(font)) continue;
    for (const glyph of argsArray[i][0]) {
      if (++count > 96000) return;
      if (glyph?.unicode !== "X") continue;
      const valid = glyph.isInFont && glyph.originalCharCode === 88 && Math.abs(glyph.width - 1444.5) < 1;
      fonts.set(font, Boolean(valid) && fonts.get(font) !== false);
    }
  }
  for (const { item, run } of candidates) {
    if (!fonts.get(item.fontName) || Math.abs(item.width / item.height - 1.4445) > 0.005) continue;
    const { x, y, width, height } = run.rect;
    if (
      runs.some(
        ({ rect: r }) =>
          r.height < height * 0.85 &&
          r.height > height * 0.4 &&
          r.y > y + height * 1.7 &&
          r.y < y + height * 3 &&
          r.x + r.width / 2 > x &&
          r.x + r.width / 2 < x + width,
      )
    )
      run.text = "∑";
  }
}

function bounds(points) {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x = Math.max(0, Math.min(...xs)),
    y = Math.max(0, Math.min(...ys));
  return { x, y, width: Math.min(1, Math.max(...xs)) - x, height: Math.min(1, Math.max(...ys)) - y };
}

function graphicsOnPage({ fnArray, argsArray }, viewport, ops, util) {
  if (fnArray.length > 160000) return [];
  const result = [],
    stack = [];
  let ctm = viewport.transform,
    dashed = false;
  const point = (x, y) => [
    (x * ctm[0] + y * ctm[2] + ctm[4]) / viewport.width,
    (x * ctm[1] + y * ctm[3] + ctm[5]) / viewport.height,
  ];
  function frame(type, [x, y, x2, y2]) {
    const rect = bounds([point(x, y), point(x, y2), point(x2, y), point(x2, y2)]);
    if (rect.width > 0.03 && rect.height > 0.02 && rect.width * rect.height < 0.93)
      result.push({ type, rect });
  }
  for (let i = 0; i < fnArray.length && result.length < 4500; i++) {
    const op = fnArray[i],
      args = argsArray[i];
    if (op === ops.save || op === ops.paintFormXObjectBegin) {
      stack.push({ ctm, dashed });
      if (op === ops.paintFormXObjectBegin) {
        if (args[0]) ctm = util.transform(ctm, args[0]);
        if (args[1]) frame("form", args[1]);
      }
    } else if (op === ops.restore || op === ops.paintFormXObjectEnd)
      ({ ctm, dashed } = stack.pop() ?? { ctm: viewport.transform, dashed: false });
    else if (op === ops.setDash) dashed = Boolean(args[0]?.length);
    else if (op === ops.transform) ctm = util.transform(ctm, args);
    else if (op === ops.paintSolidColorImageMask && !ctm[1] && !ctm[2]) {
      // Some PDFs encode a filled rule as a transformed one-pixel mask.
      // Retain only thin horizontal bounds, never directed path points.
      const rect = bounds([point(0, 0), point(1, 1)]);
      if (rect.height > 0 && rect.height < 0.00085 && rect.width > 0.008 && rect.width < 0.45)
        result.push({ type: "line", rect });
    } else if (op === ops.paintImageXObject || op === ops.paintInlineImageXObject)
      frame("image", [0, 0, 1, 1]);
    else if (op === ops.constructPath && args[0] !== ops.endPath) {
      // PDF.js 6 stores a DrawOPS stream and optional bounds. Ignore
      // unfamiliar / compound paths instead of interpreting them as arrows.
      const path = args[1]?.[0];
      if (!path?.length || path.length > 800) continue;
      const points = [];
      let closed = false,
        curves = 0,
        moves = 0;
      for (let j = 0; j < path.length && points.length < 200; ) {
        const code = path[j++];
        if (code === 4) {
          closed = true;
          continue;
        }
        // cairo / Illustrator often append a move back to the start after
        // closing a subpath. It draws nothing and is not a second shape.
        if (code === 0 && closed && j + 2 === path.length) break;
        if (code === 0) moves++;
        if (code === 2) curves++;
        if (code < 0 || code > 3) break;
        const pairs = code === 2 ? 3 : code === 3 ? 2 : 1;
        if (code === 2 && points.length) {
          const start = points.at(-1),
            a = point(path[j++], path[j++]),
            b = point(path[j++], path[j++]),
            end = point(path[j++], path[j++]);
          // Sample the curve itself. The two control points may lie outside
          // the diagram and must never become intermediate junctions.
          const steps = path.length > 160 ? 2 : 8;
          for (let n = 1; n <= steps; n++) {
            const t = n / steps,
              u = 1 - t;
            points.push(
              [0, 1].map(
                (axis) =>
                  u ** 3 * start[axis] +
                  3 * u * u * t * a[axis] +
                  3 * u * t * t * b[axis] +
                  t ** 3 * end[axis],
              ),
            );
          }
        } else for (let k = 0; k < pairs; k++) points.push(point(path[j++], path[j++]));
      }
      if (points.length < 2) continue;
      const rect = bounds(points),
        { width: w, height: h } = rect;
      if (!(w >= 0 && h >= 0 && (w > 0.0003 || h > 0.0003)) || w * h > 0.55) continue;
      const first = points[0];
      const closes =
        closed || Math.hypot(first[0] - points.at(-1)[0], first[1] - points.at(-1)[1]) < 0.0001;
      const corners = points.length === 4 || points.length === 5;
      const straight =
        corners &&
        points.every(
          ([x, y]) =>
            (Math.abs(x - rect.x) < 0.0001 || Math.abs(x - rect.x - w) < 0.0001) &&
            (Math.abs(y - rect.y) < 0.0001 || Math.abs(y - rect.y - h) < 0.0001),
        );
      let type;
      if (moves === 1 && closes && straight && w > 0.003 && h > 0.003) type = "box";
      else if (moves === 1 && closes && curves >= 4 && w > 0.003 && h > 0.003) type = "round";
      else if (
        moves === 1 &&
        points.length >= 3 &&
        points.length <= 32 &&
        w > 0.001 &&
        h > 0.001 &&
        w < 0.024 &&
        h < 0.024 &&
        (closes || args[0] === ops.fill || args[0] === ops.eoFill) &&
        !curves &&
        !straight
      )
        type = "tip";
      else if ((!closed && moves === 1) || moves > 2 || Math.min(w, h) < 0.0025) type = "line";
      if (type)
        result.push({
          type,
          rect,
          ...(type === "line" || type === "tip"
            ? {
                points:
                  points.length <= 32
                    ? points
                    : Array.from(
                        { length: 32 },
                        (_, n) => points[Math.round((n * (points.length - 1)) / 31)],
                      ),
                ...(dashed ? { dashed: true } : {}),
              }
            : {}),
        });
    }
  }
  return result;
}
