import "./register-source.mjs";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { realpathSync } from "node:fs";
const { inspect, stage, verify, activate, rollback } = await import(
  "../src/server/import-legacy/index.ts"
);
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: "string" },
    root: { type: "string" },
    run: { type: "string" },
  },
});
try {
  const op = positionals[0] ?? "inspect";
  const selected = (path) => {
    if (!path) throw Error();
    return realpathSync(resolve(path));
  };
  let result;
  if (op === "inspect") result = inspect(selected(values.source));
  else if (op === "stage")
    result = await stage(selected(values.source), selected(values.root));
  else if (["verify", "activate", "rollback"].includes(op))
    result = await { verify, activate, rollback }[op](
      selected(values.root),
      values.run,
    );
  else throw Error();
  console.log(JSON.stringify(result));
} catch {
  console.error("Cannot verify the selected library or operation.");
  process.exitCode = 5;
}
