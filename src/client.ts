/**
 * Playwright Daemon Client
 *
 * Connects to the daemon via Unix socket, sends a single JSON-RPC request,
 * and returns the response. Designed for pipe-friendly workflows.
 */

import { connect, Socket } from 'node:net';
import {
  getSocketPath,
  JsonRpcRequest,
  JsonRpcResponse,
  createRequest,
  createErrorResponse,
  ErrorCodes,
} from './protocol.js';
import { isDaemonRunning } from './daemon.js';

export interface ClientOptions {
  timeout?: number;
  socketPath?: string;
  instanceName?: string;
}

/**
 * Send a request to the daemon and return the response
 */
export async function sendRequest(
  method: string,
  params?: Record<string, unknown>,
  options: ClientOptions = {}
): Promise<JsonRpcResponse> {
  const instanceName = options.instanceName || 'default';
  const socketPath = options.socketPath || getSocketPath(instanceName);
  const timeout = options.timeout || 60000;

  // Check if daemon is running
  if (!isDaemonRunning(instanceName)) {
    const nameHint = instanceName === 'default' ? '' : ` --name ${instanceName}`;
    return createErrorResponse(
      null,
      ErrorCodes.DAEMON_NOT_RUNNING,
      `Daemon "${instanceName}" is not running. Start it with: pw start${nameHint}`
    );
  }

  return new Promise((resolve) => {
    const socket = connect(socketPath);
    let buffer = '';
    let resolved = false;

    const timeoutId = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        socket.destroy();
        resolve(createErrorResponse(null, ErrorCodes.INTERNAL_ERROR, 'Request timeout'));
      }
    }, timeout);

    socket.on('connect', () => {
      const request = createRequest(method, params);
      socket.write(JSON.stringify(request) + '\n');
    });

    socket.on('data', (data) => {
      buffer += data.toString();

      // Try to parse response
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        try {
          const response = JSON.parse(line) as JsonRpcResponse;
          if (!resolved) {
            resolved = true;
            clearTimeout(timeoutId);
            socket.end();
            resolve(response);
          }
        } catch {
          // Continue buffering
        }
      }
    });

    socket.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeoutId);
        resolve(createErrorResponse(
          null,
          ErrorCodes.DAEMON_NOT_RUNNING,
          `Connection error: ${err.message}`
        ));
      }
    });

    socket.on('close', () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeoutId);
        resolve(createErrorResponse(null, ErrorCodes.INTERNAL_ERROR, 'Connection closed'));
      }
    });
  });
}

/**
 * Call an MCP tool via the daemon
 */
export async function callTool(
  toolName: string,
  args: Record<string, unknown> = {},
  options: ClientOptions = {}
): Promise<JsonRpcResponse> {
  return sendRequest('tools/call', {
    name: toolName,
    arguments: args,
  }, options);
}

/**
 * List available tools from the MCP server
 */
export async function listTools(options: ClientOptions = {}): Promise<JsonRpcResponse> {
  return sendRequest('tools/list', {}, options);
}

/**
 * Send daemon control command
 */
export async function daemonCommand(
  command: 'shutdown' | 'status' | 'ping',
  options: ClientOptions = {}
): Promise<JsonRpcResponse> {
  return sendRequest(`daemon/${command}`, {}, options);
}

/**
 * Extract text content from MCP tool response
 */
export function extractTextContent(response: JsonRpcResponse): string | null {
  if (response.error) {
    return null;
  }

  const result = response.result as { content?: Array<{ type: string; text?: string }> } | undefined;
  if (!result?.content) {
    return JSON.stringify(response.result);
  }

  const textParts = result.content
    .filter((item) => item.type === 'text' && item.text)
    .map((item) => item.text);

  return textParts.join('\n');
}
