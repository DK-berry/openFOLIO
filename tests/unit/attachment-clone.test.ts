import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inventory } from "@/server/import-legacy/storage";

const probe = vi.hoisted(() => ({ attempts: 0, race: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    copyFileSync(_src: string, dst: string, flags: number) {
      expect(flags & fs.constants.COPYFILE_EXCL).toBeTruthy();
      expect(flags & fs.constants.COPYFILE_FICLONE).toBeTruthy();
      probe.attempts++;
      if (probe.race) fs.writeFileSync(dst, "other writer", { flag: "wx" });
      throw Object.assign(Error("no cloning"), { code: "ENOTSUP" });
    },
  };
});

let root: string, source: string, target: string;
const bytes = Buffer.alloc(300_000, 89);
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "folio-copy-")));
  source = join(root, "source");
  target = join(root, "target");
  mkdirSync(join(source, "clips"), { recursive: true });
  mkdirSync(target);
  writeFileSync(join(source, "clips/image"), bytes);
  probe.attempts = 0;
  probe.race = false;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("falls back to an independent byte stream and preserves both digests", async () => {
  const files = await inventory(source, target);
  expect(probe.attempts).toBe(1);
  expect(files).toEqual([
    {
      key: "clips/image",
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  ]);
  expect(await inventory(target)).toEqual(files);
  const to = join(target, "clips/image");
  expect(statSync(to).nlink).toBe(1);
  writeFileSync(to, "new image");
  expect(await inventory(source)).toEqual(files);
});

it("never overwrites a destination that arrived during clone fallback", async () => {
  probe.race = true;
  await expect(inventory(source, target)).rejects.toThrow();
  expect(readFileSync(join(target, "clips/image"), "utf8")).toBe("other writer");
});
