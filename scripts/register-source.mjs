import { readFileSync, statSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
const EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js"];

function isFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function resolveCandidate(base) {
  if (isFile(base)) return base;
  for (const extension of EXTENSIONS) {
    if (isFile(base + extension)) return base + extension;
  }
  for (const extension of EXTENSIONS) {
    const index = path.join(base, `index${extension}`);
    if (isFile(index)) return index;
  }
  return undefined;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const resolved = resolveCandidate(path.join(SRC, specifier.slice(2)));
      if (resolved) {
        return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      const resolved = resolveCandidate(
        path.resolve(path.dirname(parentPath), specifier),
      );
      if (resolved) {
        return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith("file:")) return nextLoad(url, context);
    const filename = fileURLToPath(url);
    if (/\.(?:ts|tsx|mts)$/.test(filename)) {
      const source = stripTypeScriptTypes(readFileSync(filename, "utf8"), {
        mode: "transform",
        sourceMap: false,
      });
      return { format: "module", source, shortCircuit: true };
    }
    if (filename.endsWith(".json")) {
      const source = readFileSync(filename, "utf8");
      return {
        format: "module",
        source: `export default ${source};`,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});
