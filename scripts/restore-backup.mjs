// Usage: node --env-file=... scripts/restore-backup.mjs <snapshot> <new directory>
import { createDecipheriv } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";

const [, , source, output] = process.argv;
const secret = process.env.FOLIO_BACKUP_KEY?.trim();
if (!source || !output || !secret || !/^[a-f0-9]{64}$/i.test(secret))
  throw new Error("请设置 FOLIO_BACKUP_KEY，并指定加密快照与新的恢复目录");
const staging = await mkdtemp(join(tmpdir(), "folio-restore-"));
const archive = join(staging, "snapshot.tar");
try {
  const file = await open(source, "r");
  try {
    const { size } = await file.stat();
    const header = Buffer.alloc(18);
    const tag = Buffer.alloc(16);
    if (size <= 34 || (await file.read(header, 0, 18, 0)).bytesRead !== 18 ||
        header.toString("ascii", 0, 6) !== "FOLIO1" ||
        (await file.read(tag, 0, 16, size - 16)).bytesRead !== 16)
      throw new Error("快照格式无效");
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(secret, "hex"), header.subarray(6));
    decipher.setAuthTag(tag);
    await pipeline(
      createReadStream(source, {fd: file.fd, autoClose: false, start: 18, end: size - 17}),
      decipher,
      createWriteStream(archive, {flags: "wx", mode: 0o600}),
    );
  } finally {
    await file.close();
  }
  // Extract only after authentication succeeds. Never overwrite an existing workspace.
  await mkdir(output, {mode: 0o700});
  execFileSync("tar", ["-xf", archive, "-C", resolve(output)]);
} finally {
  await rm(staging, {recursive: true, force: true});
}
