/**
 * JSON-RPC protocol types for daemon <-> client communication
 */

// Instance-namespaced path helpers
export function getSocketPath(name: string = 'default'): string {
  return `/tmp/pw-daemon-${name}.sock`;
}

export function getPidFile(name: string = 'default'): string {
  return `/tmp/pw-daemon-${name}.pid`;
}

export function getDefaultUserDataDir(name: string = 'default'): string {
  const suffix = name === 'default' ? '' : `-${name}`;
  return `${process.env.HOME}/.playwright-session${suffix}`;
}

// Legacy constants (deprecated - use functions above)
export const SOCKET_PATH = getSocketPath();
export const PID_FILE = getPidFile();
export const DEFAULT_USER_DATA_DIR = getDefaultUserDataDir();

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

// MCP-specific types
export interface McpToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface McpToolResult {
  content: Array<{
    type: 'text' | 'image' | 'resource';
    text?: string;
    data?: string;
    mimeType?: string;
  }>;
  isError?: boolean;
}

// Daemon control messages
export type DaemonCommand = 'shutdown' | 'status' | 'ping';

export interface DaemonStatusResponse {
  running: boolean;
  pid: number;
  uptime: number;
  browserConnected: boolean;
}

// Helper to create JSON-RPC request
export function createRequest(method: string, params?: Record<string, unknown>): JsonRpcRequest {
  return {
    jsonrpc: '2.0',
    id: Date.now(),
    method,
    params,
  };
}

// Helper to create JSON-RPC response
export function createResponse(id: number | string | null, result: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

// Helper to create JSON-RPC error response
export function createErrorResponse(id: number | string | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, data },
  };
}

// Standard JSON-RPC error codes
export const ErrorCodes = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  // Custom codes
  DAEMON_NOT_RUNNING: -32000,
  MCP_ERROR: -32001,
} as const;
