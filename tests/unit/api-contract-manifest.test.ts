import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { apiContractManifest } from "@/server/api-contract-manifest";

it("declares each API module and every explicit HTTP export, including renamed exports and aliases", () => {
  const root = join(process.cwd(), "src/app/api");
  const paths = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => /(^|[/\\])route\.[jt]sx?$/.test(path))
    .map((path) => join(root, path));
  // Ask TypeScript for the exported names. No route execution or import graph
  // is needed, so native addons and scheduler side effects stay out of this gate.
  const program = ts.createProgram(paths, {
    noResolve: true, noLib: true, noEmit: true, allowJs: true, jsx: ts.JsxEmit.Preserve,
  });
  const checker = program.getTypeChecker();
  const discovered: string[] = [];
  for (const path of paths) {
    const source = program.getSourceFile(path)!;
    const api = "/" + relative(join(root, ".."), dirname(path)).split(sep).join("/");
    // A wildcard could invisibly publish another verb when its dependency changes.
    const wildcard = source.statements.some((s) => ts.isExportDeclaration(s) && !s.exportClause);
    expect(wildcard, api + " must explicitly name its exports").toBe(false);
    const moduleSymbol = checker.getSymbolAtLocation(source);
    const exports = moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : [];
    const verbs = exports.map((symbol) => symbol.name)
      .filter((name) => /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(name));
    expect(verbs.length, api + " has no explicit HTTP methods").toBeGreaterThan(0);
    for (const method of verbs) discovered.push(method + " " + api);
  }
  expect(discovered.sort()).toEqual(Object.keys(apiContractManifest).sort());
});

it("records an explicit caller, binding, bounded body, outbound policy and error envelope", () => {
  for (const [key, policy] of Object.entries(apiContractManifest)) {
    const { caller, library, bodyBytes, outbound, errors } = policy;
    for (const field of [caller, library, outbound, errors])
      expect(field, key).toMatch(/^[a-z][a-z-]*$/);
    if (/^(GET|HEAD|OPTIONS) /.test(key)) expect(bodyBytes, key).toBe(0);
    const limits = typeof bodyBytes === "number" ? [bodyBytes] : Object.values(bodyBytes);
    expect(limits.length, key).toBeGreaterThan(0);
    for (const limit of limits) {
      expect(Number.isSafeInteger(limit), key).toBe(true);
      expect(limit, key).toBeGreaterThanOrEqual(0);
    }
    if (/ \/api\/(tasks|radar\/sync|jobs|profile|memory|news|backfill|scholars)(\/|$)/.test(key))
      expect(library, key).toBe("browser");
  }
});
