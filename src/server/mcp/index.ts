import { repository, type Repository } from "../db";
import {
  DEFAULT_SERVER_INFO,
  JsonRpcLineBuffer,
  createMcpServer,
  serializeJsonRpcMessage,
  type McpServerInfo,
} from "./protocol";
import { createFolioResources, createFolioTools } from "./tools";

export const FOLIO_MCP_SERVER_INFO: McpServerInfo = {
  name: DEFAULT_SERVER_INFO.name,
  version: DEFAULT_SERVER_INFO.version,
};

export const FOLIO_MCP_INSTRUCTIONS =
  "Folio 本地科研工作台 MCP Server。可检索精读文库、读取论文读前简报/笔记/高亮、查看与处理 Triage 雷达条目，并读取学术源、追踪方向与研究画像。所有读写均落在本机 SQLite 数据库。";

export function createFolioMcpServer(repo: Repository = repository()) {
  return createMcpServer({
    serverInfo: FOLIO_MCP_SERVER_INFO,
    instructions: FOLIO_MCP_INSTRUCTIONS,
    tools: createFolioTools(repo),
    resources: createFolioResources(repo),
  });
}

export type FolioMcpServer = ReturnType<typeof createFolioMcpServer>;

export interface StdioServerOptions {
  repo?: Repository;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  onError?: (error: unknown) => void;
}

/**
 * Serve MCP JSON-RPC over newline-delimited stdio until the input stream ends.
 * Only JSON-RPC messages are written to stdout; diagnostics go to stderr.
 */
export function startStdioServer(
  options: StdioServerOptions = {},
): Promise<void> {
  const server = createFolioMcpServer(options.repo);
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const onError =
    options.onError ??
    ((error: unknown) => {
      const detail =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
      process.stderr.write(`[folio-mcp] ${detail}\n`);
    });
  const framer = new JsonRpcLineBuffer();
  let queue: Promise<void> = Promise.resolve();
  let finalized = false;

  return new Promise<void>((resolve) => {
    const enqueue = (line: string) => {
      queue = queue
        .then(async () => {
          const response = await server.handleLine(line);
          if (response) {
            output.write(serializeJsonRpcMessage(response));
          }
        })
        .catch((error: unknown) => {
          onError(error);
        });
    };

    const finalize = () => {
      if (finalized) return;
      finalized = true;
      for (const line of framer.flush()) enqueue(line);
      queue.finally(() => resolve());
    };

    input.on("data", (chunk: Buffer | string) => {
      for (const line of framer.push(chunk)) enqueue(line);
    });
    input.on("end", finalize);
    input.on("close", finalize);
    input.on("error", (error: unknown) => {
      onError(error);
      finalize();
    });
    output.on("error", (error: unknown) => {
      onError(error);
      finalize();
    });
  });
}

export * from "./protocol";
export * from "./tools";
