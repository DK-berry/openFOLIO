import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { getDataDir } from "@/server/pipeline/pdf";

export const MAX_CLIP_BYTES = 5 * 1024 * 1024;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CLIP_NAME = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(png|webp)$/;
const RIFF = Buffer.from("RIFF");
const WEBP = Buffer.from("WEBP");

export function isClipPaperId(id: string) {
  return id.length > 0 && id.length <= 128 && !/[^a-zA-Z0-9_-]/.test(id);
}

export function clipExtension(bytes: Buffer) {
  if (bytes.length > MAX_CLIP_BYTES) return null;
  if (bytes.subarray(0, 8).equals(PNG)) return "png";
  if (bytes.subarray(0, 4).equals(RIFF) && bytes.subarray(8, 12).equals(WEBP))
    return "webp";
  return null;
}

// Read only the fixed-size image headers. Never allocate a raster based on
// an unchecked upload, including when the optional codec is unavailable.
export function dimensions(bytes: Buffer, format: "png" | "webp") {
  if (format === "png") {
    if (bytes.length >= 33 && bytes.readUInt32BE(8) === 13 && bytes.toString("latin1", 12, 16) === "IHDR")
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  } else if (bytes.length >= 30) {
    switch (bytes.toString("latin1", 12, 16)) {
      case "VP8X":
        return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
      case "VP8L":
        if (bytes[20] !== 0x2f) return;
        const bits = bytes.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      case "VP8 ":
        return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }
  }
}

export async function prepareClip(bytes: Buffer) {
  const format = clipExtension(bytes);
  if (!format) throw new Error("无效的剪藏图片");
  const size = dimensions(bytes, format);
  if (!size || !size.width || !size.height)
    return { bytes, mimeType: `image/${format}`, width: null, height: null };
  const { width, height } = size;
  if (format === "png" && width <= 8192 && height <= 8192 && width * height <= 12_000_000) {
    try {
      // Reuse PDF.js's optional prebuilt codec. A minimal standalone build
      // may omit it. Quality 100 uses lossless WebP for small text and lines.
      const { createCanvas, loadImage } = await import(/* webpackIgnore: true */ "@napi-rs/canvas");
      const image = await loadImage(bytes);
      if (image.width === width && image.height === height) {
        const canvas = createCanvas(width, height);
        canvas.getContext("2d").drawImage(image, 0, 0);
        const smaller = await canvas.encode("webp", 100);
        if (smaller.length < bytes.length && clipExtension(smaller) === "webp")
          return { bytes: smaller, mimeType: "image/webp", ...size };
      }
    } catch {
      // Keep the original PNG if decoding or encoding isn't available.
    }
  }
  return { bytes, mimeType: `image/${format}`, ...size };
}

function paperDirectory(paperId: string, create = false) {
  if (!isClipPaperId(paperId)) return null;
  const base = getDataDir();
  if (create) mkdirSync(base, { recursive: true });
  const root = join(base, "clips");
  const directory = join(root, paperId);
  for (const path of [root, directory]) {
    if (create) {
      try {
        mkdirSync(path, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return null;
  }
  return directory;
}

export function clipFile(paperId: string, imagePath: string) {
  if (typeof imagePath !== "string") return null;
  const [root, owner, filename, ...rest] = imagePath.split("/");
  if (root !== "clips" || owner !== paperId || rest.length || !filename)
    return null;
  const match = CLIP_NAME.exec(filename);
  if (!match || match[0] !== filename) return null;
  return { filename, extension: match[1] };
}

function clipLocation(paperId: string, imagePath: string) {
  const file = clipFile(paperId, imagePath);
  const directory = file && paperDirectory(paperId);
  return file && directory ? {
    path: join(/*turbopackIgnore: true*/ directory, file.filename),
    extension: file.extension,
  } : null;
}

export function storeClip(paperId: string, bytes: Buffer) {
  const extension = clipExtension(bytes);
  if (!extension || !isClipPaperId(paperId)) throw new Error("无效的剪藏图片");
  const directory = paperDirectory(paperId, true);
  if (!directory) throw new Error("剪藏目录不可用");
  const filename = `${randomUUID()}.${extension}`;
  const target = join(directory, filename);
  const temporary = target + ".tmp";
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, target);
  } catch (error) {
    unlinkIfPresent(temporary);
    throw error;
  }
  return `clips/${paperId}/${filename}`;
}

function unlinkIfPresent(path: string) {
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function removeClip(paperId: string, imagePath: string) {
  const location = clipLocation(paperId, imagePath);
  if (location) unlinkIfPresent(location.path);
}

export function openClip(paperId: string, imagePath: string) {
  try {
    const location = clipLocation(paperId, imagePath);
    if (!location) return null;
    const fd = openSync(
      location.path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || stats.size < 8 || stats.size > MAX_CLIP_BYTES) {
        closeSync(fd);
        return null;
      }
      const header = Buffer.alloc(12);
      readSync(fd, header, 0, header.length, 0);
      if (clipExtension(header) !== location.extension) {
        closeSync(fd);
        return null;
      }
      const stream = createReadStream(location.path, {
        fd,
        end: stats.size - 1,
      });
      return {
        stream: Readable.toWeb(stream) as ReadableStream<
          Uint8Array<ArrayBuffer>
        >,
        size: stats.size,
        type: `image/${location.extension}`,
      };
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  } catch {
    return null;
  }
}
