#!/usr/bin/env node
/**
 * Folio local stdio MCP server entrypoint.
 *
 * Runs the TypeScript MCP implementation in `src/server/mcp/` directly with
 * Node.js >= 24 by registering a tiny in-process loader that uses Node's
 * built-in TypeScript type stripping and resolves the `@/` path alias.
 * No extra runtime dependency is required.
 *
 * Usage:
 *   node scripts/mcp-server.mjs
 *   FOLIO_DB_PATH=/abs/path/to/app.db node scripts/mcp-server.mjs
 *
 * stdout carries newline-delimited JSON-RPC 2.0 messages only; logs go to stderr.
 */

import "./register-source.mjs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
const originalCwd = process.cwd();
const requestedDb = process.env.FOLIO_DB_PATH?.trim();
const requestedData = process.env.FOLIO_DATA_DIR?.trim();
if (requestedData) process.env.FOLIO_DATA_DIR = path.resolve(originalCwd, requestedData);
process.env.FOLIO_DB_PATH = requestedDb === ":memory:"
  ? requestedDb
  : requestedDb
    ? path.resolve(originalCwd, requestedDb)
    : path.join(process.env.FOLIO_DATA_DIR || path.join(ROOT, "data"), "app.db");
// Migrations are resolved from process.cwd() by src/server/db/index.ts.
process.chdir(ROOT);

try {
  const entry = pathToFileURL(
    path.join(SRC, "server", "mcp", "index.ts"),
  ).href;
  const { startStdioServer } = await import(entry);
  await startStdioServer();
} catch (error) {
  const detail =
    error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`[folio-mcp] failed to start: ${detail}\n`);
  process.exitCode = 1;
}
