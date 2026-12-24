import { StringDecoder } from "node:string_decoder";

/** JSON-RPC 2.0 version literal used by every MCP message. */
export const JSON_RPC_VERSION = "2.0" as const;

/** MCP protocol revisions understood by this server, newest first. */
export const MCP_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
export const LATEST_MCP_PROTOCOL_VERSION = MCP_PROTOCOL_VERSIONS[0];

export const JsonRpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  ResourceNotFound: -32002,
} as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorPayload {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: typeof JSON_RPC_VERSION;
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: typeof JSON_RPC_VERSION;
  id: JsonRpcId;
  error: JsonRpcErrorPayload;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

/** Error that must be reported as a JSON-RPC error response. */
export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

/** Error thrown by a tool implementation; MCP reports it with `isError: true`. */
export class McpToolError extends Error {
  readonly details?: unknown;

  constructor(message: string, details?: unknown) {
    super(message);
    this.name = "McpToolError";
    if (details !== undefined) this.details = details;
  }
}

export interface McpTextContent {
  type: "text";
  text: string;
}

export interface McpToolResult {
  content: McpTextContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute(args: unknown): Promise<unknown> | unknown;
}

export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

export interface McpResourceProvider {
  list(): Promise<McpResource[]> | McpResource[];
  read(uri: string): Promise<McpResourceContent> | McpResourceContent;
}

export interface McpServerInfo {
  name: string;
  version: string;
}

export interface McpServerOptions {
  serverInfo?: McpServerInfo;
  instructions?: string;
  protocolVersions?: readonly string[];
  tools?: readonly McpTool[];
  resources?: McpResourceProvider;
}

export const DEFAULT_SERVER_INFO: McpServerInfo = {
  name: "folio-mcp",
  version: "0.6.0",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  return {
    jsonrpc: JSON_RPC_VERSION,
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function formatToolError(error: McpToolError): string {
  if (error.details === undefined) return error.message;
  try {
    return `${error.message}\n${JSON.stringify(error.details, null, 2)}`;
  } catch {
    return error.message;
  }
}

function optionalParams(params: unknown): Record<string, unknown> {
  if (params === undefined) return {};
  if (!isRecord(params)) {
    throw new JsonRpcError(JsonRpcErrorCode.InvalidParams, "Invalid params");
  }
  return params;
}

export function createMcpServer(options: McpServerOptions = {}) {
  const serverInfo = options.serverInfo ?? DEFAULT_SERVER_INFO;
  const instructions = options.instructions;
  const protocolVersions: readonly string[] =
    options.protocolVersions ?? MCP_PROTOCOL_VERSIONS;
  const latestProtocol =
    protocolVersions[0] ?? LATEST_MCP_PROTOCOL_VERSION;
  const resources = options.resources;
  const toolList = [...(options.tools ?? [])];
  const toolMap = new Map<string, McpTool>();
  for (const tool of toolList) {
    if (toolMap.has(tool.name)) {
      throw new Error(`Duplicate MCP tool definition: ${tool.name}`);
    }
    toolMap.set(tool.name, tool);
  }

  function capabilities() {
    return {
      ...(toolList.length > 0 ? { tools: { listChanged: false } } : {}),
      ...(resources
        ? { resources: { subscribe: false, listChanged: false } }
        : {}),
    };
  }

  function initializeResult(params: unknown) {
    const parsed = optionalParams(params);
    const requested =
      typeof parsed.protocolVersion === "string"
        ? parsed.protocolVersion
        : undefined;
    const protocolVersion =
      requested && protocolVersions.includes(requested)
        ? requested
        : latestProtocol;
    return {
      protocolVersion,
      capabilities: capabilities(),
      serverInfo: { ...serverInfo },
      ...(instructions ? { instructions } : {}),
    };
  }

  function toolsListResult(params: unknown) {
    const parsed = optionalParams(params);
    if (parsed.cursor !== undefined && typeof parsed.cursor !== "string") {
      throw new JsonRpcError(JsonRpcErrorCode.InvalidParams, "Invalid params", {
        field: "cursor",
      });
    }
    return {
      tools: toolList.map((tool) => ({
        name: tool.name,
        ...(tool.title ? { title: tool.title } : {}),
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    };
  }

  async function callTool(
    tool: McpTool,
    args: unknown,
  ): Promise<McpToolResult> {
    try {
      const data = await tool.execute(args);
      const structured = isRecord(data) ? data : undefined;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(data === undefined ? null : data, null, 2),
          },
        ],
        ...(structured ? { structuredContent: structured } : {}),
      };
    } catch (error) {
      if (error instanceof JsonRpcError) throw error;
      if (error instanceof McpToolError) {
        return {
          content: [{ type: "text", text: formatToolError(error) }],
          isError: true,
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Tool execution failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
        isError: true,
      };
    }
  }

  async function toolsCallResult(params: unknown): Promise<McpToolResult> {
    if (!isRecord(params)) {
      throw new JsonRpcError(JsonRpcErrorCode.InvalidParams, "Invalid params");
    }
    const { name } = params;
    const rawArgs = params.arguments;
    if (typeof name !== "string" || name.length === 0) {
      throw new JsonRpcError(JsonRpcErrorCode.InvalidParams, "Invalid params", {
        field: "name",
      });
    }
    if (rawArgs !== undefined && rawArgs !== null && !isRecord(rawArgs)) {
      throw new JsonRpcError(JsonRpcErrorCode.InvalidParams, "Invalid params", {
        field: "arguments",
      });
    }
    const tool = toolMap.get(name);
    if (!tool) {
      throw new JsonRpcError(
        JsonRpcErrorCode.InvalidParams,
        `Unknown tool: ${name}`,
      );
    }
    return callTool(tool, rawArgs ?? {});
  }

  async function resourcesListResult(params: unknown) {
    optionalParams(params);
    if (!resources) {
      throw new JsonRpcError(
        JsonRpcErrorCode.MethodNotFound,
        "Resources are not supported by this server",
      );
    }
    const listed = await resources.list();
    return {
      resources: listed.map((resource) => ({
        uri: resource.uri,
        name: resource.name,
        ...(resource.description
          ? { description: resource.description }
          : {}),
        ...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
      })),
    };
  }

  async function resourcesReadResult(params: unknown) {
    if (!resources) {
      throw new JsonRpcError(
        JsonRpcErrorCode.MethodNotFound,
        "Resources are not supported by this server",
      );
    }
    if (!isRecord(params) || typeof params.uri !== "string" || !params.uri.trim()) {
      throw new JsonRpcError(JsonRpcErrorCode.InvalidParams, "Invalid params", {
        field: "uri",
      });
    }
    const content = await resources.read(params.uri);
    return {
      contents: [
        {
          uri: content.uri || params.uri,
          mimeType: content.mimeType,
          text: content.text,
        },
      ],
    };
  }

  async function executeMethod(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "initialize":
        return initializeResult(params);
      case "notifications/initialized":
        return {};
      case "ping":
        return {};
      case "tools/list":
        return toolsListResult(params);
      case "tools/call":
        return toolsCallResult(params);
      case "resources/list":
        return resourcesListResult(params);
      case "resources/read":
        return resourcesReadResult(params);
      default:
        throw new JsonRpcError(
          JsonRpcErrorCode.MethodNotFound,
          `Method not found: ${method}`,
        );
    }
  }

  async function handleSingle(
    raw: unknown,
  ): Promise<JsonRpcResponse | undefined> {
    if (!isRecord(raw)) {
      return errorResponse(null, JsonRpcErrorCode.InvalidRequest, "Invalid Request");
    }
    const hasId = Object.prototype.hasOwnProperty.call(raw, "id");
    const rawId = raw.id;
    if (
      hasId &&
      rawId !== null &&
      typeof rawId !== "string" &&
      typeof rawId !== "number"
    ) {
      return errorResponse(null, JsonRpcErrorCode.InvalidRequest, "Invalid Request");
    }
    const id: JsonRpcId = hasId ? (rawId as JsonRpcId) : null;
    if (
      raw.jsonrpc !== JSON_RPC_VERSION ||
      typeof raw.method !== "string" ||
      raw.method.length === 0
    ) {
      return errorResponse(id, JsonRpcErrorCode.InvalidRequest, "Invalid Request");
    }
    if (!hasId) {
      // JSON-RPC notifications never receive a response, including unknown ones.
      return undefined;
    }
    try {
      const result = await executeMethod(raw.method, raw.params);
      return {
        jsonrpc: JSON_RPC_VERSION,
        id,
        result: result === undefined ? null : result,
      };
    } catch (error) {
      if (error instanceof JsonRpcError) {
        return errorResponse(id, error.code, error.message, error.data);
      }
      return errorResponse(
        id,
        JsonRpcErrorCode.InternalError,
        "Internal error",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async function handleMessage(
    message: unknown,
  ): Promise<JsonRpcResponse | JsonRpcResponse[] | undefined> {
    if (Array.isArray(message)) {
      if (message.length === 0) {
        return errorResponse(
          null,
          JsonRpcErrorCode.InvalidRequest,
          "Invalid Request",
        );
      }
      const responses: JsonRpcResponse[] = [];
      for (const entry of message) {
        const response = await handleSingle(entry);
        if (response) responses.push(response);
      }
      return responses.length > 0 ? responses : undefined;
    }
    return handleSingle(message);
  }

  async function handleLine(
    line: string,
  ): Promise<JsonRpcResponse | JsonRpcResponse[] | undefined> {
    const trimmed = line.trim();
    if (!trimmed) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return errorResponse(
        null,
        JsonRpcErrorCode.ParseError,
        "Parse error",
      );
    }
    return handleMessage(parsed);
  }

  return {
    serverInfo,
    handleMessage,
    handleLine,
  };
}


/** Serialize one JSON-RPC message using MCP's newline-delimited stdio framing. */
export function serializeJsonRpcMessage(
  message: JsonRpcResponse | JsonRpcResponse[],
): string {
  return `${JSON.stringify(message)}\n`;
}

/** Incremental newline-delimited JSON framer safe for split UTF-8 chunks. */
export class JsonRpcLineBuffer {
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";

  push(chunk: string | Buffer): string[] {
    this.buffer +=
      typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    const lines: string[] = [];
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      let line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      lines.push(line);
      newline = this.buffer.indexOf("\n");
    }
    return lines;
  }

  flush(): string[] {
    this.buffer += this.decoder.end();
    const rest = this.buffer;
    this.buffer = "";
    const trimmed = rest.endsWith("\r") ? rest.slice(0, -1) : rest;
    return trimmed.length > 0 ? [trimmed] : [];
  }
}
