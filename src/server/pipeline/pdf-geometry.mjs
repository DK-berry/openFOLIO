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
        possibleEpsilons = [],
        possibleTexGlyphs = [];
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
          } else if (graphics && run.text.length === 1 && run.text !== "X") {
            possibleTexGlyphs.push({ item, run });
          }
        }
      }
      const list = graphics ? await page.getOperatorList() : null;
      if (possibleSums.length) resolveOperators(possibleSums, runs, page, list, OPS);
      if (possibleEpsilons.length) resolveEpsilons(possibleEpsilons, page, list, OPS, epsilonAdvances);
      if (possibleTexGlyphs.length) resolveTexMathGlyphs(possibleTexGlyphs, page, list, OPS);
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

// High-frequency Computer Modern TeX math font glyph names and OMS/OMX slots.
// Only repair glyphs whose extracted Unicode is corrupted or missing while the
// embedded CMSY/CMMI/CMEX font confirms the exact slot or PostScript glyph name.
const TEX_GLYPH_NAME = {
  minus: "−",
  periodcentered: "·",
  multiply: "×",
  asteriskmath: "∗",
  divide: "÷",
  plusminus: "±",
  circleplus: "⊕",
  circlemultiply: "⊗",
  circledot: "⊙",
  openbullet: "∘",
  equivalence: "≡",
  lessequal: "≤",
  greaterequal: "≥",
  notequal: "≠",
  similar: "∼",
  approxequal: "≈",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
  arrowboth: "↔",
  arrowdblleft: "⇐",
  arrowdblright: "⇒",
  arrowdblboth: "⇔",
  proportional: "∝",
  prime: "′",
  infinity: "∞",
  element: "∈",
  owner: "∋",
  universal: "∀",
  existential: "∃",
  emptyset: "∅",
  perpendicular: "⊥",
  top: "⊤",
  braceleft: "{",
  braceright: "}",
  bar: "|",
  bardbl: "∥",
  radical: "√",
  nabla: "∇",
  partialdiff: "∂",
  summationtext: "∑",
  summationdisplay: "∑",
  producttext: "∏",
  productdisplay: "∏",
  integraltext: "∫",
  integraldisplay: "∫",
};

const CMSY_SLOTS = {
  0: "−",
  1: "·",
  2: "×",
  3: "∗",
  4: "÷",
  6: "±",
  8: "⊕",
  10: "⊗",
  12: "⊙",
  14: "∘",
  17: "≡",
  20: "≤",
  21: "≥",
  24: "∼",
  25: "≈",
  32: "←",
  33: "→",
  34: "↑",
  35: "↓",
  36: "↔",
  40: "⇐",
  41: "⇒",
  44: "⇔",
  47: "∝",
  48: "′",
  49: "∞",
  50: "∈",
  51: "∋",
  56: "∀",
  57: "∃",
  59: "∅",
  62: "⊥",
  63: "⊤",
  102: "{",
  103: "}",
  106: "|",
  107: "∥",
  112: "√",
  114: "∇",
  // dvips / BlueSky Type1 remapped low slots (0..31 -> 161..195)
  161: "−",
  162: "·",
  163: "×",
  164: "∗",
  165: "÷",
  167: "±",
  169: "⊕",
  171: "⊗",
  173: "⊙",
  175: "∘",
  178: "≡",
  181: "≤",
  182: "≥",
  185: "∼",
  186: "≈",
  195: "←",
};

const CMEX_SLOTS = {
  80: "∑",
  81: "∏",
  82: "∫",
  89: "∏",
  90: "∫",
};

const ALREADY_DECODED_MATH = /^[−·×∗÷±⊕⊗⊙∘≡≤≥≠∼≈←→↑↓↔⇐⇒⇔∝′∞∈∋∀∃∅⊥⊤{}|∥√∇∂∑∏∫]$/u;

function resolveTexMathGlyphs(candidates, page, { fnArray, argsArray }, ops) {
  const fonts = new Map();
  for (const { item, run } of candidates) {
    if (ALREADY_DECODED_MATH.test(run.text)) continue;
    if (!page.commonObjs?.has(item.fontName)) continue;
    const font = page.commonObjs.get(item.fontName);
    const match = /^(?:[A-Z]{6}\+)?(CMSY|CMMI|CMEX)\d{1,2}$/i.exec(font?.name ?? "");
    if (!match || font.missingFile) continue;
    const family = match[1].toUpperCase();
    // For CMMI, only consider non-alphanumeric corrupted glyphs so ordinary
    // Latin/Greek variables pass through untouched.
    if (family === "CMMI" && /^[\p{L}\p{N}]$/u.test(run.text)) continue;
    // For CMSY, leave uppercase calligraphic letters (A-Z) intact unless the
    // font explicitly maps them to a known math operator glyph name.
    const entry = fonts.get(item.fontName) ?? { font, family, byUnicode: new Map() };
    const list = entry.byUnicode.get(run.text) ?? [];
    list.push({ item, run });
    entry.byUnicode.set(run.text, list);
    fonts.set(item.fontName, entry);
  }
  if (!fonts.size || fnArray.length > 160000 || candidates.length > 512) return;
  let current,
    seen = 0;
  const stack = [];
  const resolved = new Map();
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i];
    if (op === ops.save || op === ops.paintFormXObjectBegin) stack.push(current);
    else if (op === ops.restore || op === ops.paintFormXObjectEnd) current = stack.pop();
    else if (op === ops.setFont) current = argsArray[i][0];
    else if (op === ops.showText && fonts.has(current)) {
      const entry = fonts.get(current);
      for (const glyph of argsArray[i][0]) {
        if (++seen > 96000) return;
        const unicode = glyph?.unicode?.trim?.();
        if (!unicode || !entry.byUnicode.has(unicode)) continue;
        if (!glyph.isInFont) continue;
        const code = glyph.originalCharCode;
        const diffName = entry.font.differences?.get?.(code);
        let mapped = diffName ? TEX_GLYPH_NAME[diffName] : undefined;
        if (!mapped && entry.family === "CMSY") {
          // Do not overwrite uppercase calligraphic CMSY letters (65..90).
          if (code < 65 || code > 90) mapped = CMSY_SLOTS[code];
        } else if (!mapped && entry.family === "CMEX") {
          mapped = CMEX_SLOTS[code];
        } else if (!mapped && entry.family === "CMMI" && code === 64) {
          mapped = "∂";
        }
        const key = `${current}\0${unicode}`;
        if (!mapped) {
          resolved.set(key, false);
          continue;
        }
        const prev = resolved.get(key);
        if (prev === undefined) resolved.set(key, mapped);
        else if (prev !== mapped) resolved.set(key, false);
      }
    }
  }
  for (const [fontName, entry] of fonts) {
    for (const [unicode, runsForGlyph] of entry.byUnicode) {
      const target = resolved.get(`${fontName}\0${unicode}`);
      if (typeof target === "string") {
        for (const { run } of runsForGlyph) run.text = target;
      }
    }
  }
}

function bounds(points) {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x = Math.max(0, Math.min(...xs)),
    y = Math.max(0, Math.min(...ys));
  return { x, y, width: Math.min(1, Math.max(...xs)) - x, height: Math.min(1, Math.max(...ys)) - y };
}

function samplePoints(points) {
  return points.length <= 32
    ? points
    : Array.from({ length: 32 }, (_, n) => points[Math.round((n * (points.length - 1)) / 31)]);
}

// Detect axis-aligned or arbitrary-angle triangular/wedge/chevron arrowheads
// (including curved TikZ stealth/latex and Keynote/PowerPoint filled chevrons),
// while rejecting circles, ellipses, squares and trapezoids.
function hasWedgeProfile(points, rect) {
  const { x: rx, y: ry, width: w, height: h } = rect;
  if (w < 0.001 || h < 0.001 || w > 0.024 || h > 0.024 || points.length < 3) return false;
  const uv = points.map(([px, py]) => [(px - rx) / w, (py - ry) / h]);
  for (const axis of [0, 1]) {
    for (const sign of [1, -1]) {
      const local = uv.map((pair) => [sign === 1 ? pair[axis] : 1 - pair[axis], pair[1 - axis]]);
      const hasBothWings =
        local.some(([x, y]) => x < 0.24 && y < 0.18) && local.some(([x, y]) => x < 0.24 && y > 0.82);
      if (!hasBothWings) continue;
      const tipPoints = local.filter(([x]) => x > 0.82);
      if (!tipPoints.length || !tipPoints.every(([, y]) => Math.abs(y - 0.5) < 0.18)) continue;
      if (!local.some(([x, y]) => x > 0.92 && Math.abs(y - 0.5) < 0.15)) continue;
      if (local.every(([x, y]) => Math.abs(y - 0.5) <= 0.5 * (1 - x) + 0.15)) return true;
    }
  }
  // Check arbitrary diagonal angle: sharpest extreme vertex vs opposite pair.
  const cx = rx + w / 2,
    cy = ry + h / 2;
  let farIdx = 0,
    farD = -1;
  for (let i = 0; i < points.length; i++) {
    const d = Math.hypot(points[i][0] - cx, (points[i][1] - cy) * 1.3);
    if (d > farD) {
      farD = d;
      farIdx = i;
    }
  }
  const apexPt = points[farIdx];
  const dx = apexPt[0] - cx,
    dy = apexPt[1] - cy;
  const len = Math.hypot(dx, dy);
  if (len < 0.0005) return false;
  const ux = dx / len,
    uy = dy / len;
  const vx = -uy,
    vy = ux;
  const proj = points.map(([px, py]) => [
    (px - cx) * ux + (py - cy) * uy,
    (px - cx) * vx + (py - cy) * vy,
  ]);
  const xs = proj.map((p) => p[0]),
    ys = proj.map((p) => p[1]);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  const spanX = maxX - minX,
    spanY = maxY - minY;
  if (spanX < 0.0008 || spanY < 0.0008) return false;
  const local = proj.map(([px, py]) => [(px - minX) / spanX, (py - minY) / spanY]);
  const hasBothWings =
    local.some(([x, y]) => x < 0.24 && y < 0.18) && local.some(([x, y]) => x < 0.24 && y > 0.82);
  if (!hasBothWings) return false;
  const tipPoints = local.filter(([x]) => x > 0.82);
  if (!tipPoints.length || !tipPoints.every(([, y]) => Math.abs(y - 0.5) < 0.18)) return false;
  return local.every(([x, y]) => Math.abs(y - 0.5) <= 0.5 * (1 - x) + 0.15);
}

// Check if a 3-point open stroke is an acute symmetric V arrowhead (not a 90-degree L elbow).
function isOpenVTip(points, rect) {
  if (points.length !== 3) return false;
  const { width: w, height: h } = rect;
  if (w < 0.001 || h < 0.001 || w > 0.024 || h > 0.024) return false;
  const [a, mid, b] = points;
  const legA = Math.hypot(mid[0] - a[0], (mid[1] - a[1]) * 1.3);
  const legB = Math.hypot(mid[0] - b[0], (mid[1] - b[1]) * 1.3);
  if (legA < 0.0008 || legB < 0.0008) return false;
  const ratio = legA / legB;
  if (ratio < 0.62 || ratio > 1.62) return false;
  const base = Math.hypot(a[0] - b[0], (a[1] - b[1]) * 1.3);
  const baseMid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const alt = Math.hypot(mid[0] - baseMid[0], (mid[1] - baseMid[1]) * 1.3);
  return base >= 0.0005 && alt >= base * 0.6;
}

function isTrapezoid(points, rect) {
  const pts =
    points.length === 5 && Math.hypot(points[0][0] - points[4][0], points[0][1] - points[4][1]) < 0.0001
      ? points.slice(0, 4)
      : points;
  if (pts.length !== 4 || rect.width < 0.015 || rect.height < 0.008) return false;
  const top = pts.filter(([, y]) => Math.abs(y - rect.y) < 0.0008);
  const bot = pts.filter(([, y]) => Math.abs(y - (rect.y + rect.height)) < 0.0008);
  if (top.length === 2 && bot.length === 2) {
    const wTop = Math.abs(top[0][0] - top[1][0]);
    const wBot = Math.abs(bot[0][0] - bot[1][0]);
    return Math.min(wTop, wBot) >= Math.max(wTop, wBot) * 0.35;
  }
  const left = pts.filter(([x]) => Math.abs(x - rect.x) < 0.0008);
  const rightEdge = pts.filter(([x]) => Math.abs(x - (rect.x + rect.width)) < 0.0008);
  if (left.length === 2 && rightEdge.length === 2) {
    const hLeft = Math.abs(left[0][1] - left[1][1]);
    const hRight = Math.abs(rightEdge[0][1] - rightEdge[1][1]);
    return Math.min(hLeft, hRight) >= Math.max(hLeft, hRight) * 0.35;
  }
  return false;
}

function isRoundedRect(sub, rect) {
  if (sub.curves < 4 || sub.straightSegments < 3) return false;
  const { width: w, height: h } = rect;
  return w > 0.014 && h > 0.01 && (w > 0.025 || h > 0.018);
}

function thinBarCenterline(rect) {
  if (rect.width >= rect.height) {
    const cy = rect.y + rect.height / 2;
    return [
      [rect.x, cy],
      [rect.x + rect.width, cy],
    ];
  }
  const cx = rect.x + rect.width / 2;
  return [
    [cx, rect.y],
    [cx, rect.y + rect.height],
  ];
}

function classifySubpath(sub, drawOp, ops, dashed) {
  const { points, closed, curves } = sub;
  if (points.length < 2) return null;
  const rect = bounds(points),
    { width: w, height: h } = rect;
  if (!(w >= 0 && h >= 0 && (w > 0.0003 || h > 0.0003)) || w * h > 0.55) return null;
  const first = points[0];
  const closes =
    closed || Math.hypot(first[0] - points.at(-1)[0], first[1] - points.at(-1)[1]) < 0.0001;
  const isFill =
    drawOp === ops.fill ||
    drawOp === ops.eoFill ||
    drawOp === ops.fillStroke ||
    drawOp === ops.eoFillStroke;
  const corners = points.length === 4 || points.length === 5;
  const straight =
    !curves &&
    corners &&
    points.every(
      ([x, y]) =>
        (Math.abs(x - rect.x) < 0.0001 || Math.abs(x - rect.x - w) < 0.0001) &&
        (Math.abs(y - rect.y) < 0.0001 || Math.abs(y - rect.y - h) < 0.0001),
    );
  const thinFilledBar =
    isFill && closes && straight && Math.min(w, h) < 0.0028 && Math.max(w, h) >= Math.min(w, h) * 3;
  if (thinFilledBar) {
    return {
      type: "line",
      filledBar: true,
      rect,
      points: thinBarCenterline(rect),
      ...(dashed ? { dashed: true } : {}),
    };
  }
  let type;
  if (closes && straight && w > 0.003 && h > 0.003) type = "box";
  else if (closes && !curves && corners && !straight && isTrapezoid(points, rect)) type = "box";
  else if (
    points.length >= 3 &&
    points.length <= 32 &&
    w > 0.001 &&
    h > 0.001 &&
    w < 0.024 &&
    h < 0.024 &&
    (closes || isFill) &&
    !curves &&
    !straight
  )
    type = "tip";
  else if (
    w > 0.001 &&
    h > 0.001 &&
    w < 0.024 &&
    h < 0.024 &&
    (closes || isFill) &&
    curves > 0 &&
    (sub.straightSegments >= 1 || curves <= 3) &&
    hasWedgeProfile(points, rect)
  )
    type = "tip";
  else if (!closes && !curves && isOpenVTip(points, rect)) type = "tip";
  else if (closes && isRoundedRect(sub, rect)) type = "box";
  else if (closes && curves >= 4 && w > 0.003 && h > 0.003) type = "round";
  else if (!closed || Math.min(w, h) < 0.0025) type = "line";
  if (!type) return null;
  return {
    type,
    rect,
    ...(type === "line" || type === "tip"
      ? {
          points: samplePoints(points),
          ...(dashed ? { dashed: true } : {}),
        }
      : {}),
  };
}

function mergeCollinearBars(bars) {
  if (bars.length < 2) return bars;
  const horizontal = bars.every((b) => b.rect.width >= b.rect.height);
  const vertical = bars.every((b) => b.rect.height > b.rect.width);
  if (horizontal) {
    const y0 = bars[0].rect.y + bars[0].rect.height / 2;
    if (bars.every((b) => Math.abs(b.rect.y + b.rect.height / 2 - y0) < 0.002)) {
      const rect = bounds(bars.flatMap((b) => b.points));
      return [
        {
          type: "line",
          rect,
          points: [
            [rect.x, y0],
            [rect.x + rect.width, y0],
          ],
          dashed: true,
        },
      ];
    }
  } else if (vertical) {
    const x0 = bars[0].rect.x + bars[0].rect.width / 2;
    if (bars.every((b) => Math.abs(b.rect.x + b.rect.width / 2 - x0) < 0.002)) {
      const rect = bounds(bars.flatMap((b) => b.points));
      return [
        {
          type: "line",
          rect,
          points: [
            [x0, rect.y],
            [x0, rect.y + rect.height],
          ],
          dashed: true,
        },
      ];
    }
  }
  return bars;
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
      // PDF.js 6 stores a DrawOPS stream and optional bounds. Split compound
      // paths into subpaths so shaft+arrowhead fills and strokes are preserved.
      const path = args[1]?.[0];
      if (!path?.length || path.length > 1600) continue;
      const subpaths = [];
      let current = null,
        totalPoints = 0;
      for (let j = 0; j < path.length && totalPoints < 400; ) {
        const code = path[j++];
        if (code === 4) {
          if (current) current.closed = true;
          continue;
        }
        // cairo / Illustrator often append a move back to the start after
        // closing a subpath. It draws nothing and is not a second shape.
        if (code === 0 && current?.closed && j + 2 === path.length) break;
        if (code < 0 || code > 3) break;
        if (code === 0) {
          if (subpaths.length >= 32) break;
          current = { points: [], closed: false, curves: 0, straightSegments: 0 };
          subpaths.push(current);
          current.points.push(point(path[j++], path[j++]));
          totalPoints++;
          continue;
        }
        if (!current) continue;
        if (code === 1) {
          current.straightSegments++;
          current.points.push(point(path[j++], path[j++]));
          totalPoints++;
        } else if (code === 2) {
          current.curves++;
          const start = current.points.at(-1),
            a = point(path[j++], path[j++]),
            b = point(path[j++], path[j++]),
            end = point(path[j++], path[j++]);
          // Sample the curve itself. The two control points may lie outside
          // the diagram and must never become intermediate junctions.
          const steps = path.length > 160 ? 2 : 6;
          for (let n = 1; n <= steps && totalPoints < 400; n++) {
            const t = n / steps,
              u = 1 - t;
            current.points.push(
              [0, 1].map(
                (axis) =>
                  u ** 3 * start[axis] +
                  3 * u * u * t * a[axis] +
                  3 * u * t * t * b[axis] +
                  t ** 3 * end[axis],
              ),
            );
            totalPoints++;
          }
        } else if (code === 3) {
          current.points.push(point(path[j++], path[j++]), point(path[j++], path[j++]));
          totalPoints += 2;
        }
      }
      if (!subpaths.length) continue;
      if (subpaths.length === 1) {
        const shape = classifySubpath(subpaths[0], args[0], ops, dashed);
        if (shape) {
          delete shape.filledBar;
          result.push(shape);
        }
        continue;
      }
      // Decompose compound paths (e.g. PowerPoint/Keynote/TikZ shaft + tip,
      // dashed filled arrows, or grouped open connector strokes).
      const classified = subpaths
        .map((sub) => classifySubpath(sub, args[0], ops, dashed))
        .filter(Boolean);
      const hasTip = classified.some((s) => s.type === "tip");
      if (hasTip) {
        const bars = classified.filter((s) => s.filledBar);
        const mergedBars = mergeCollinearBars(bars);
        for (const s of mergedBars) {
          delete s.filledBar;
          result.push(s);
        }
        for (const s of classified) {
          if (s.filledBar) continue;
          result.push(s);
        }
      } else if (subpaths.length <= 8 && subpaths.every((s) => !s.closed)) {
        for (const s of classified) {
          delete s.filledBar;
          result.push(s);
        }
      } else {
        const allPoints = subpaths.flatMap((s) => s.points);
        if (allPoints.length < 2) continue;
        const rect = bounds(allPoints),
          { width: w, height: h } = rect;
        if (!(w >= 0 && h >= 0 && (w > 0.0003 || h > 0.0003)) || w * h > 0.55) continue;
        if (subpaths.length > 2 || Math.min(w, h) < 0.0025) {
          result.push({
            type: "line",
            rect,
            points: samplePoints(allPoints),
            ...(dashed ? { dashed: true } : {}),
          });
        }
      }
    }
  }
  return result;
}
