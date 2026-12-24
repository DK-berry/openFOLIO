import { resolve } from "node:path";
import { inspectEngine } from "../engine-files.mjs";

inspectEngine(resolve(process.argv[2]), resolve(".."));
