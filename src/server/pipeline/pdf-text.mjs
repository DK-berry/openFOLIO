import { inflateSync } from "node:zlib";

/** @param {string} text */
export function normalizePageText(text) {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** @param {string} input */
function decodePdfLiteralString(input) {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = input[i + 1];
    if (next === undefined) break;
    i++;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next === "(" || next === ")" || next === "\\") out += next;
    else if (next === "\n" || next === "\r") {
      if (next === "\r" && input[i + 1] === "\n") i++;
    } else if (/[0-7]/.test(next)) {
      let oct = next;
      for (let j = 0; j < 2 && /[0-7]/.test(input[i + 1] ?? ""); j++) {
        oct += input[++i];
      }
      out += String.fromCharCode(Number.parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

/** @param {string} hex */
function decodePdfHexString(hex) {
  const cleaned = hex.replace(/\s+/g, "");
  const padded = cleaned.length % 2 === 1 ? cleaned + "0" : cleaned;
  const bytes = Buffer.from(padded, "hex");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.toString("latin1");
}

/** @param {string} streamText */
function extractTextFromContentStream(streamText) {
  const chunks = [];
  const btBlocks = streamText.match(/BT[\s\S]*?ET/g) ?? [streamText];

  for (const block of btBlocks) {
    const lines = [];
    let idx = 0;
    while (idx < block.length) {
      const ch = block[idx];
      if (ch === "(") {
        let depth = 1;
        let end = idx + 1;
        while (end < block.length && depth > 0) {
          if (block[end] === "\\") {
            end += 2;
            continue;
          }
          if (block[end] === "(") depth++;
          else if (block[end] === ")") depth--;
          end++;
        }
        const literal = block.slice(idx + 1, Math.max(idx + 1, end - 1));
        const decoded = decodePdfLiteralString(literal);
        if (decoded.trim()) lines.push(decoded);
        idx = end;
        continue;
      }
      if (ch === "<" && block[idx + 1] !== "<") {
        const end = block.indexOf(">", idx + 1);
        if (end > idx) {
          const decoded = decodePdfHexString(block.slice(idx + 1, end));
          if (decoded.trim()) lines.push(decoded);
          idx = end + 1;
          continue;
        }
      }
      idx++;
    }
    if (lines.length > 0) {
      chunks.push(lines.join(" "));
    }
  }
  return normalizePageText(chunks.join("\n"));
}

/** @param {Buffer} pdfBuffer */
export function extractPagesBuiltin(pdfBuffer) {
  const raw = pdfBuffer.toString("latin1");
  /** @type {Map<number, { header: string, body: string, rawStart: number }>} */
  const objectMap = new Map();
  let remainingDecodedBytes = 32 * 1024 * 1024;
  const objRegex = /(\d+)\s+\d+\s+obj\b([\s\S]*?)endobj/g;
  let match;
  while ((match = objRegex.exec(raw)) !== null) {
    if (objectMap.size >= 50_000) throw new Error("PDF 对象过多");
    const objNum = Number.parseInt(match[1], 10);
    const body = match[2] ?? "";
    const streamIdx = body.indexOf("stream");
    const header = streamIdx >= 0 ? body.slice(0, streamIdx) : body;
    objectMap.set(objNum, {
      header,
      body,
      rawStart: match.index + match[0].indexOf(body),
    });
  }

  /** @param {number} objNum */
  function decodeObjectStream(objNum) {
    const obj = objectMap.get(objNum);
    if (!obj) return "";
    const streamMatch = /stream\r?\n/.exec(obj.body);
    const endStreamIdx = obj.body.lastIndexOf("endstream");
    if (!streamMatch || endStreamIdx < 0) return "";
    const contentStart =
      obj.rawStart + streamMatch.index + streamMatch[0].length;
    const contentEnd = obj.rawStart + endStreamIdx;
    if (contentEnd <= contentStart) return "";
    let slice = pdfBuffer.subarray(contentStart, contentEnd);
    while (
      slice.length > 0 &&
      (slice[slice.length - 1] === 0x0a || slice[slice.length - 1] === 0x0d)
    ) {
      slice = slice.subarray(0, slice.length - 1);
    }
    if (remainingDecodedBytes <= 0) throw new Error("PDF 解压内容超出限制");
    if (/\/FlateDecode\b/.test(obj.header)) {
      try {
        slice = inflateSync(slice, {
          maxOutputLength: Math.min(remainingDecodedBytes, 4 * 1024 * 1024),
        });
      } catch {
        return "";
      }
    }
    remainingDecodedBytes -= slice.length;
    return slice.toString("latin1");
  }

  // Locate Page objects in order of appearance
  const pageObjects = [];
  for (const [objNum, obj] of objectMap) {
    if (/\/Type\s*\/Page\b(?!s)/.test(obj.header)) {
      pageObjects.push({ objNum, header: obj.header });
    }
  }

  const pages = [];
  if (pageObjects.length > 0) {
    for (let i = 0; i < pageObjects.length; i++) {
      const { header } = pageObjects[i];
      const contentRefs = [];
      const arrayMatch = /\/Contents\s*\[([^\]]+)\]/.exec(header);
      if (arrayMatch?.[1]) {
        for (const ref of arrayMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
          contentRefs.push(Number.parseInt(ref[1], 10));
        }
      } else {
        const singleMatch = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(header);
        if (singleMatch?.[1]) {
          contentRefs.push(Number.parseInt(singleMatch[1], 10));
        }
      }
      const combined = contentRefs
        .map((ref) => extractTextFromContentStream(decodeObjectStream(ref)))
        .filter(Boolean)
        .join("\n");
      pages.push({ page: i + 1, text: normalizePageText(combined) });
    }
  }

  if (pages.length === 0) {
    // Fallback: extract text across all streams
    const streams = [];
    for (const [objNum] of objectMap) {
      const decoded = decodeObjectStream(objNum);
      if (decoded.includes("BT")) {
        const text = extractTextFromContentStream(decoded);
        if (text) streams.push(text);
      }
    }
    if (streams.length > 0) {
      return streams.map((text, idx) => ({ page: idx + 1, text }));
    }
    return [{ page: 1, text: "" }];
  }

  return pages;
}
