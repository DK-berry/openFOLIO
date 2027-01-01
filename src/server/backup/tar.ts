import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const BLOCK_SIZE = 512;
const COPY_CHUNK_BYTES = 64 * 1024;
const MAX_OCTAL_SIZE = 0o77777777777; // 8 GiB - 1
const MAX_PAX_HEADER_BYTES = 1024 * 1024;
const MAX_PATH_BYTES = 4096;
const ZERO_BLOCK = Buffer.alloc(BLOCK_SIZE);

export type TarEntryInfo = {
  path: string;
  type: "file" | "directory";
  size: number;
};

function isZeroBlock(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

function writeOctal(
  target: Buffer,
  offset: number,
  length: number,
  value: number,
) {
  const safe = Math.max(0, Math.floor(value));
  const digits = length - 1;
  const text = safe.toString(8).padStart(digits, "0");
  if (text.length > digits) {
    throw new Error("Octal header field overflow");
  }
  target.write(text, offset, digits, "ascii");
  target[offset + digits] = 0;
}

function parseSizeField(buf: Buffer, offset: number, length: number): number {
  const first = buf[offset]!;
  // GNU / POSIX base-256 binary extension for >= 8 GiB values.
  if ((first & 0x80) !== 0) {
    if ((first & 0x40) !== 0) throw new Error("Negative tar size");
    let value = BigInt(first & 0x7f);
    for (let i = 1; i < length; i++) {
      value = (value << 8n) | BigInt(buf[offset + i]!);
    }
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Tar entry size exceeds safe integer limit");
    }
    return Number(value);
  }
  const raw = buf
    .subarray(offset, offset + length)
    .toString("ascii")
    .replace(/\0.*$/, "")
    .trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error("Invalid octal tar size");
  }
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Invalid tar size");
  }
  return parsed;
}

function parseChecksumField(buf: Buffer): number {
  const raw = buf
    .subarray(148, 156)
    .toString("ascii")
    .replace(/\0.*$/, "")
    .trim();
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error("Invalid tar header checksum");
  }
  return Number.parseInt(raw, 8);
}

function verifyHeaderChecksum(header: Buffer) {
  const expected = parseChecksumField(header);
  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : header[i]!;
    unsignedSum += byte;
    signedSum += byte < 128 ? byte : byte - 256;
  }
  if (expected !== unsignedSum && expected !== signedSum) {
    throw new Error("Tar header checksum mismatch");
  }
}

function readCString(buf: Buffer, start: number, end: number): string {
  const slice = buf.subarray(start, end);
  const nul = slice.indexOf(0);
  return (nul === -1 ? slice : slice.subarray(0, nul)).toString("utf8");
}

function buildHeaderBlock(params: {
  name: string;
  prefix?: string;
  mode: number;
  size: number;
  mtimeSec: number;
  typeflag: "0" | "5" | "x";
}): Buffer {
  const header = Buffer.alloc(BLOCK_SIZE);
  const nameBuf = Buffer.from(params.name, "utf8");
  if (nameBuf.length > 100) {
    throw new Error("Tar ustar name exceeds 100 bytes");
  }
  nameBuf.copy(header, 0);
  writeOctal(header, 100, 8, params.mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(
    header,
    124,
    12,
    params.size <= MAX_OCTAL_SIZE ? params.size : 0,
  );
  writeOctal(header, 136, 12, params.mtimeSec);
  // Checksum field filled with ASCII spaces during calculation.
  header.fill(0x20, 148, 156);
  header[156] = params.typeflag.charCodeAt(0);
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  writeOctal(header, 329, 8, 0);
  writeOctal(header, 337, 8, 0);
  if (params.prefix) {
    const prefixBuf = Buffer.from(params.prefix, "utf8");
    if (prefixBuf.length > 155) {
      throw new Error("Tar ustar prefix exceeds 155 bytes");
    }
    prefixBuf.copy(header, 345);
  }

  let sum = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) sum += header[i]!;
  const checksum = sum.toString(8).padStart(6, "0");
  header.write(checksum, 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function encodePaxRecord(key: string, value: string): Buffer {
  const body = Buffer.from(` ${key}=${value}\n`, "utf8");
  let totalLen = body.length + 1;
  while (
    Buffer.byteLength(String(totalLen), "ascii") + body.length !==
    totalLen
  ) {
    totalLen = Buffer.byteLength(String(totalLen), "ascii") + body.length;
  }
  return Buffer.concat([Buffer.from(String(totalLen), "ascii"), body]);
}

function parsePaxRecords(data: Buffer): Record<string, string> {
  const records: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) throw new Error("Malformed PAX record");
    const lenText = data.subarray(offset, space).toString("ascii");
    if (!/^\d+$/.test(lenText)) throw new Error("Invalid PAX record length");
    const recordLen = Number.parseInt(lenText, 10);
    if (recordLen <= space - offset + 1 || offset + recordLen > data.length) {
      throw new Error("Out-of-bounds PAX record length");
    }
    if (data[offset + recordLen - 1] !== 0x0a) {
      throw new Error("PAX record missing newline terminator");
    }
    const line = data
      .subarray(space + 1, offset + recordLen - 1)
      .toString("utf8");
    const eq = line.indexOf("=");
    if (eq > 0) {
      records[line.slice(0, eq)] = line.slice(eq + 1);
    }
    offset += recordLen;
  }
  return records;
}

function splitUstarAsciiPath(
  entryPath: string,
): { name: string; prefix?: string } | null {
  if (/[^\x20-\x7e]/.test(entryPath)) return null;
  if (entryPath.length <= 100) return { name: entryPath };
  if (entryPath.length > 256) return null;
  for (let i = entryPath.length - 1; i >= 0; i--) {
    if (entryPath[i] !== "/") continue;
    const prefix = entryPath.slice(0, i);
    const name = entryPath.slice(i + 1);
    if (prefix.length <= 155 && name.length > 0 && name.length <= 100) {
      return { prefix, name };
    }
  }
  return null;
}

function fallbackAsciiName(entryPath: string, isDir: boolean): string {
  const hash = createHash("sha256").update(entryPath, "utf8").digest("hex").slice(0, 16);
  return isDir ? `./pax_${hash}/` : `./pax_${hash}`;
}

async function writeFull(handle: FileHandle, buf: Buffer) {
  let offset = 0;
  while (offset < buf.length) {
    const { bytesWritten } = await handle.write(
      buf,
      offset,
      buf.length - offset,
    );
    if (bytesWritten <= 0) throw new Error("Short write to tar archive");
    offset += bytesWritten;
  }
}

async function readExact(
  handle: FileHandle,
  length: number,
  position: number,
): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await handle.read(
      buf,
      read,
      length - read,
      position + read,
    );
    if (bytesRead === 0) throw new Error("Unexpected end of tar archive");
    read += bytesRead;
  }
  return buf;
}

async function writeEntryWithOptionalPax(
  out: FileHandle,
  params: {
    entryPath: string;
    type: "file" | "directory";
    size: number;
    mtimeSec: number;
  },
) {
  const isDir = params.type === "directory";
  const ustarPath = splitUstarAsciiPath(params.entryPath);
  const needsPax =
    ustarPath === null ||
    params.size > MAX_OCTAL_SIZE ||
    params.mtimeSec > MAX_OCTAL_SIZE;

  if (needsPax) {
    const paxParts: Buffer[] = [encodePaxRecord("path", params.entryPath)];
    if (params.size > MAX_OCTAL_SIZE) {
      paxParts.push(encodePaxRecord("size", String(params.size)));
    }
    const paxPayload = Buffer.concat(paxParts);
    const paxHash = createHash("sha256")
      .update(params.entryPath, "utf8")
      .digest("hex")
      .slice(0, 16);
    const paxHeader = buildHeaderBlock({
      name: `PaxHeaders.0/${paxHash}`,
      mode: 0o600,
      size: paxPayload.length,
      mtimeSec: params.mtimeSec,
      typeflag: "x",
    });
    await writeFull(out, paxHeader);
    await writeFull(out, paxPayload);
    const rem = paxPayload.length % BLOCK_SIZE;
    if (rem !== 0) {
      await writeFull(out, ZERO_BLOCK.subarray(0, BLOCK_SIZE - rem));
    }
  }

  const header = buildHeaderBlock({
    name: ustarPath?.name ?? fallbackAsciiName(params.entryPath, isDir),
    prefix: ustarPath?.prefix,
    mode: isDir ? 0o700 : 0o600,
    size: isDir ? 0 : params.size,
    mtimeSec: Math.min(params.mtimeSec, MAX_OCTAL_SIZE),
    typeflag: isDir ? "5" : "0",
  });
  await writeFull(out, header);
}

/**
 * Validates that a tar entry path is strictly inside the target directory,
 * uses POSIX forward slashes starting with "./", and contains no traversal
 * segments, drive letters, backslashes, or NUL bytes.
 * Returns null for the root "." / "./" directory entry, or the normalized
 * relative path (without leading "./" or trailing "/") for non-root entries.
 */
export function normalizeSafeTarEntryPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes("\0")) {
    throw new Error("Invalid tar entry path");
  }
  if (Buffer.byteLength(rawPath, "utf8") > MAX_PATH_BYTES) {
    throw new Error("Tar entry path too long");
  }
  if (rawPath === "." || rawPath === "./") return null;
  if (
    !rawPath.startsWith("./") ||
    rawPath.includes("\\") ||
    rawPath.includes(":")
  ) {
    throw new Error("Unsafe tar entry path");
  }
  const stripped = rawPath.replace(/\/+$/, "");
  if (stripped === ".") return null;
  const rel = stripped.slice(2);
  if (!rel) return null;
  const segments = rel.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new Error("Unsafe tar entry path segment");
    }
  }
  return rel;
}

/**
 * Pure-Node UTF-8 POSIX ustar/PAX archiver. Packs `sourceDir` as "./..."
 * entries with deterministic ordering and PAX UTF-8 extended headers whenever
 * paths are long or contain non-ASCII characters (e.g., Chinese paths on Windows).
 */
export async function createTarArchive(
  sourceDir: string,
  archivePath: string,
): Promise<void> {
  const root = resolve(sourceDir);
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("Tar source must be a regular directory");
  }

  const out = await open(archivePath, "wx", 0o600);
  const chunk = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  try {
    await writeEntryWithOptionalPax(out, {
      entryPath: "./",
      type: "directory",
      size: 0,
      mtimeSec: Math.floor(rootStat.mtimeMs / 1000),
    });

    async function walk(currentDir: string, relPrefix: string) {
      const children = (await readdir(currentDir, { withFileTypes: true })).sort(
        (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      );
      for (const entry of children) {
        if (
          entry.name.includes("/") ||
          entry.name.includes("\\") ||
          entry.name.includes(":") ||
          entry.name.includes("\0")
        ) {
          throw new Error("Unsafe filename for tar archive");
        }
        const fullPath = join(currentDir, entry.name);
        const st = await lstat(fullPath);
        if (st.isSymbolicLink()) {
          throw new Error("Refusing to archive symbolic link");
        }
        const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const mtimeSec = Math.floor(st.mtimeMs / 1000);
        if (st.isDirectory()) {
          await writeEntryWithOptionalPax(out, {
            entryPath: `./${relPosix}/`,
            type: "directory",
            size: 0,
            mtimeSec,
          });
          await walk(fullPath, relPosix);
        } else if (st.isFile()) {
          await writeEntryWithOptionalPax(out, {
            entryPath: `./${relPosix}`,
            type: "file",
            size: st.size,
            mtimeSec,
          });
          const input = await open(
            fullPath,
            constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
          );
          let remaining = st.size;
          try {
            const actual = await input.stat();
            if (!actual.isFile() || actual.size !== st.size) {
              throw new Error("File changed during tar archiving");
            }
            while (remaining > 0) {
              const toRead = Math.min(chunk.length, remaining);
              const { bytesRead } = await input.read(chunk, 0, toRead, null);
              if (bytesRead <= 0) {
                throw new Error("Unexpected EOF while archiving file");
              }
              await writeFull(out, chunk.subarray(0, bytesRead));
              remaining -= bytesRead;
            }
          } finally {
            await input.close();
          }
          const rem = st.size % BLOCK_SIZE;
          if (rem !== 0) {
            await writeFull(out, ZERO_BLOCK.subarray(0, BLOCK_SIZE - rem));
          }
        } else {
          throw new Error("Refusing to archive non-regular filesystem entry");
        }
      }
    }

    await walk(root, "");
    // Standard POSIX end-of-archive marker: two 512-byte zero blocks.
    await writeFull(out, ZERO_BLOCK);
    await writeFull(out, ZERO_BLOCK);
    await out.sync();
  } finally {
    await out.close();
  }
}

type ParsedArchiveEntry = TarEntryInfo & {
  relPath: string | null;
  dataOffset: number;
};

async function scanArchive(handle: FileHandle): Promise<ParsedArchiveEntry[]> {
  const { size: archiveSize } = await handle.stat();
  if (archiveSize < BLOCK_SIZE * 2) {
    throw new Error("Tar archive is truncated");
  }
  const entries: ParsedArchiveEntry[] = [];
  let globalPax: Record<string, string> = {};
  let nextPax: Record<string, string> | null = null;
  let nextGnuLongName: string | null = null;
  let offset = 0;

  while (offset + BLOCK_SIZE <= archiveSize) {
    const header = await readExact(handle, BLOCK_SIZE, offset);
    offset += BLOCK_SIZE;

    if (isZeroBlock(header)) {
      // Allow single or double zero-block EOF markers (and trailing zero padding).
      break;
    }

    verifyHeaderChecksum(header);
    const typeChar = String.fromCharCode(header[156]!);
    const headerSize = parseSizeField(header, 124, 12);
    const paddedSize = Math.ceil(headerSize / BLOCK_SIZE) * BLOCK_SIZE;

    if (typeChar === "x" || typeChar === "g") {
      if (headerSize > MAX_PAX_HEADER_BYTES || offset + paddedSize > archiveSize) {
        throw new Error("Invalid PAX header size");
      }
      const paxBuf = await readExact(handle, headerSize, offset);
      const parsed = parsePaxRecords(paxBuf);
      if (typeChar === "g") {
        globalPax = { ...globalPax, ...parsed };
      } else {
        nextPax = { ...(nextPax ?? {}), ...parsed };
      }
      offset += paddedSize;
      continue;
    }

    if (typeChar === "L") {
      if (headerSize > MAX_PATH_BYTES + 1 || offset + paddedSize > archiveSize) {
        throw new Error("Invalid GNU longname header size");
      }
      const nameBuf = await readExact(handle, headerSize, offset);
      nextGnuLongName = nameBuf.toString("utf8").replace(/\0+$/, "");
      offset += paddedSize;
      continue;
    }

    if (typeChar !== "0" && typeChar !== "\0" && typeChar !== "5") {
      throw new Error(`Unsupported tar entry type: ${typeChar}`);
    }

    const pax = nextPax ? { ...globalPax, ...nextPax } : globalPax;
    let effectiveSize = headerSize;
    if (pax.size !== undefined) {
      if (!/^\d+$/.test(pax.size)) throw new Error("Invalid PAX size record");
      effectiveSize = Number.parseInt(pax.size, 10);
      if (!Number.isSafeInteger(effectiveSize) || effectiveSize < 0) {
        throw new Error("PAX size out of safe integer bounds");
      }
    }
    const effectivePadded = Math.ceil(effectiveSize / BLOCK_SIZE) * BLOCK_SIZE;
    if (offset + effectivePadded > archiveSize) {
      throw new Error("Tar entry extends past end of archive");
    }

    const namePart = readCString(header, 0, 100);
    const prefixPart = readCString(header, 345, 500);
    const ustarPath = prefixPart ? `${prefixPart}/${namePart}` : namePart;
    const rawPath = pax.path ?? nextGnuLongName ?? ustarPath;
    const relPath = normalizeSafeTarEntryPath(rawPath);

    entries.push({
      path: rawPath,
      relPath,
      type: typeChar === "5" ? "directory" : "file",
      size: typeChar === "5" ? 0 : effectiveSize,
      dataOffset: offset,
    });

    nextPax = null;
    nextGnuLongName = null;
    offset += effectivePadded;
  }

  return entries;
}

export async function listTarEntries(
  archivePath: string,
): Promise<TarEntryInfo[]> {
  const handle = await open(archivePath, "r");
  try {
    const entries = await scanArchive(handle);
    return entries.map(({ path, type, size }) => ({ path, type, size }));
  } finally {
    await handle.close();
  }
}

function insideRoot(root: string, candidate: string): boolean {
  const offset = relative(root, candidate);
  return (
    offset === "" ||
    (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset))
  );
}

async function ensureSafeDir(root: string, relDir: string) {
  let current = root;
  for (const part of relDir.split("/")) {
    if (!part) continue;
    current = join(current, part);
    if (!insideRoot(root, current)) {
      throw new Error("Tar extraction escaped target directory");
    }
    const existing = await lstat(current).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (existing) {
      if (!existing.isDirectory() || existing.isSymbolicLink()) {
        throw new Error("Tar directory conflicts with existing file or link");
      }
    } else {
      await mkdir(current, { mode: 0o700 });
    }
  }
}

/**
 * Pure-Node UTF-8 POSIX ustar/PAX extractor. Validates every header checksum,
 * entry type, and path safety invariant before creating a single file on disk.
 */
export async function extractTarArchive(
  archivePath: string,
  destDir: string,
): Promise<TarEntryInfo[]> {
  const root = resolve(destDir);
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("Tar destination must be a regular directory");
  }

  const handle = await open(archivePath, "r");
  const chunk = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  try {
    const entries = await scanArchive(handle);
    const seenFiles = new Set<string>();
    const seenDirs = new Set<string>();
    for (const entry of entries) {
      if (entry.relPath === null) continue;
      if (entry.type === "file") {
        if (seenFiles.has(entry.relPath) || seenDirs.has(entry.relPath)) {
          throw new Error("Duplicate or conflicting tar entry path");
        }
        seenFiles.add(entry.relPath);
      } else {
        if (seenFiles.has(entry.relPath)) {
          throw new Error("Conflicting tar directory path");
        }
        seenDirs.add(entry.relPath);
      }
    }

    for (const entry of entries) {
      if (entry.relPath === null) continue;
      if (entry.type === "directory") {
        await ensureSafeDir(root, entry.relPath);
        continue;
      }
      const parentRel = entry.relPath.includes("/")
        ? entry.relPath.slice(0, entry.relPath.lastIndexOf("/"))
        : "";
      if (parentRel) {
        await ensureSafeDir(root, parentRel);
      }
      const targetPath = resolve(root, ...entry.relPath.split("/"));
      if (
        !insideRoot(root, targetPath) ||
        dirname(targetPath) !==
          (parentRel ? resolve(root, ...parentRel.split("/")) : root)
      ) {
        throw new Error("Tar extraction escaped target directory");
      }
      const out = await open(targetPath, "wx", 0o600);
      try {
        let remaining = entry.size;
        let readPos = entry.dataOffset;
        while (remaining > 0) {
          const toRead = Math.min(chunk.length, remaining);
          const { bytesRead } = await handle.read(chunk, 0, toRead, readPos);
          if (bytesRead <= 0) {
            throw new Error("Unexpected EOF during tar extraction");
          }
          await writeFull(out, chunk.subarray(0, bytesRead));
          remaining -= bytesRead;
          readPos += bytesRead;
        }
      } finally {
        await out.close();
      }
    }

    return entries.map(({ path, type, size }) => ({ path, type, size }));
  } finally {
    await handle.close();
  }
}
