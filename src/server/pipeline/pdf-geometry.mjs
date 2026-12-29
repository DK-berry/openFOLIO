// Executed only inside the time- and heap-limited PDF worker. Never pass
// operator arrays, decoded images or font data across the worker boundary.
export async function physicalLayout(document, number, { OPS, Util }) {
  const read = async (pageNumber, graphics = false) => {
    const page = await document.getPage(pageNumber);
    try {
      const viewport = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      if (items.length > 12000) throw Error("Too many text runs");
      const runs = [];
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
        if (rect.width > 0 && rect.height > 0 && rect.height < 0.15)
          runs.push({ text: item.str.trim(), rect });
      }
      const shapes = graphics ? graphicsOnPage(await page.getOperatorList(), viewport, OPS, Util) : [];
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
  let ctm = viewport.transform;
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
      stack.push(ctm);
      if (op === ops.paintFormXObjectBegin) {
        if (args[0]) ctm = util.transform(ctm, args[0]);
        if (args[1]) frame("form", args[1]);
      }
    } else if (op === ops.restore || op === ops.paintFormXObjectEnd)
      ctm = stack.pop() ?? viewport.transform;
    else if (op === ops.transform) ctm = util.transform(ctm, args);
    else if (op === ops.paintImageXObject || op === ops.paintInlineImageXObject)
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
      for (let j = 0; j < path.length && points.length < 200;) {
        const code = path[j++];
        if (code === 4) {
          closed = true;
          continue;
        }
        if (code === 0) moves++;
        if (code === 2) curves++;
        if (code < 0 || code > 3) break;
        const pairs = code === 2 ? 3 : code === 3 ? 2 : 1;
        for (let k = 0; k < pairs; k++) points.push(point(path[j++], path[j++]));
      }
      if (points.length < 2) continue;
      const rect = bounds(points),
        { width: w, height: h } = rect;
      if (!(w >= 0 && h >= 0 && (w > 0.0003 || h > 0.0003)) || w * h > 0.55) continue;
      const [first, second] = points;
      const corners = points.length === 4 || points.length === 5;
      const straight =
        corners &&
        points.every(
          ([x, y]) =>
            (Math.abs(x - rect.x) < 0.0001 || Math.abs(x - rect.x - w) < 0.0001) &&
            (Math.abs(y - rect.y) < 0.0001 || Math.abs(y - rect.y - h) < 0.0001),
        );
      let type;
      if (moves === 1 && straight && w > 0.003 && h > 0.003) type = "box";
      else if (moves === 1 && curves >= 4 && w > 0.005 && h > 0.005) type = "round";
      else if (
        moves === 1 &&
        points.length >= 3 &&
        points.length <= 7 &&
        w > 0.001 &&
        h > 0.001 &&
        w < 0.024 &&
        h < 0.024 &&
        (closed || args[0] === ops.fill || args[0] === ops.eoFill) &&
        Math.abs(first[0] - second[0]) > 0.0001 &&
        Math.abs(first[1] - second[1]) > 0.0001
      )
        type = "tip";
      else if ((!closed && moves === 1) || moves > 2 || Math.min(w, h) < 0.0025) type = "line";
      if (type)
        result.push({
          type,
          rect,
          ...(type === "line" || type === "tip"
            ? { points: points.length <= 12 ? points : [first, points.at(-1)] }
            : {}),
        });
    }
  }
  return result;
}
