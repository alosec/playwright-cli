/**
 * Playwright MCP Daemon
 *
 * Spawns @playwright/mcp as a child process and exposes it via Unix socket.
 * Keeps the browser session alive across multiple CLI invocations.
 */

import { spawn, ChildProcess } from 'node:child_process';
import { createServer, Server, Socket } from 'node:net';
import { writeFileSync, unlinkSync, existsSync, readFileSync } from 'node:fs';
import {
  SOCKET_PATH,
  PID_FILE,
  DEFAULT_USER_DATA_DIR,
  JsonRpcRequest,
  JsonRpcResponse,
  createResponse,
  createErrorResponse,
  ErrorCodes,
} from './protocol.js';

interface DaemonOptions {
  userDataDir?: string;
  headless?: boolean;
  browser?: string;
}

class PlaywrightDaemon {
  private mcpProcess: ChildProcess | null = null;
  private server: Server | null = null;
  private startTime: number = Date.now();
  private pendingRequests: Map<number | string, {
    resolve: (response: JsonRpcResponse) => void;
    socket: Socket;
  }> = new Map();
  private mcpBuffer: string = '';
  private options: DaemonOptions;

  constructor(options: DaemonOptions = {}) {
    this.options = {
      userDataDir: options.userDataDir || DEFAULT_USER_DATA_DIR,
      headless: options.headless ?? false,
      browser: options.browser || 'chromium',
    };
  }

  async start(): Promise<void> {
    // Check if already running
    if (existsSync(SOCKET_PATH)) {
      console.error(`Daemon socket already exists at ${SOCKET_PATH}`);
      console.error('Run "pw stop" first or remove the socket file manually');
      process.exit(1);
    }

    // Start MCP server
    await this.startMcpServer();

    // Create Unix socket server
    this.startSocketServer();

    // Write PID file
    writeFileSync(PID_FILE, process.pid.toString());

    // Handle shutdown signals
    process.on('SIGTERM', () => this.shutdown());
    process.on('SIGINT', () => this.shutdown());

    console.log(`Daemon started (PID: ${process.pid})`);
    console.log(`Socket: ${SOCKET_PATH}`);
    console.log(`User data dir: ${this.options.userDataDir}`);
  }

  private async startMcpServer(): Promise<void> {
    const args = [
      '@playwright/mcp@latest',
      `--user-data-dir=${this.options.userDataDir}`,
    ];

    if (this.options.headless) {
      args.push('--headless');
    }

    if (this.options.browser) {
      args.push(`--browser=${this.options.browser}`);
    }

    // Docker/Alpine: Use system chromium and disable sandbox
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium-browser';
    args.push(`--executable-path=${executablePath}`);
    args.push('--no-sandbox');

    console.log(`Starting MCP server: npx ${args.join(' ')}`);

    this.mcpProcess = spawn('npx', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    this.mcpProcess.stdout?.on('data', (data: Buffer) => {
      this.handleMcpOutput(data.toString());
    });

    this.mcpProcess.stderr?.on('data', (data: Buffer) => {
      console.error(`[MCP stderr] ${data.toString().trim()}`);
    });

    this.mcpProcess.on('error', (err) => {
      console.error(`MCP process error: ${err.message}`);
      this.shutdown();
    });

    this.mcpProcess.on('exit', (code) => {
      console.log(`MCP process exited with code ${code}`);
      this.shutdown();
    });

    // Wait for MCP server to be ready (it sends initialize response)
    await this.initializeMcp();
  }

  private async initializeMcp(): Promise<void> {
    // Send MCP initialize request
    const initRequest = {
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'pw-daemon',
          version: '0.1.0',
        },
      },
    };

    this.sendToMcp(initRequest);

    // Wait for response
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('MCP initialization timeout'));
      }, 10000);

      const checkInit = () => {
        // The MCP server will respond, we'll see it in handleMcpOutput
        // For now, just wait a bit for the server to start
        setTimeout(() => {
          clearTimeout(timeout);
          resolve();
        }, 2000);
      };

      checkInit();
    });

    // Send initialized notification
    const initializedNotification = {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    };
    this.sendToMcp(initializedNotification);

    console.log('MCP server initialized');
  }

  private sendToMcp(message: object): void {
    if (!this.mcpProcess?.stdin) {
      throw new Error('MCP process not running');
    }
    const json = JSON.stringify(message);
    this.mcpProcess.stdin.write(json + '\n');
  }

  private handleMcpOutput(data: string): void {
    this.mcpBuffer += data;

    // Try to parse complete JSON messages (newline-delimited)
    const lines = this.mcpBuffer.split('\n');
    this.mcpBuffer = lines.pop() || ''; // Keep incomplete line in buffer

    for (const line of lines) {
      if (!line.trim()) continue;

      try {
        const response = JSON.parse(line) as JsonRpcResponse;

        // Check if this is a response to a pending request
        if (response.id !== undefined && response.id !== null) {
          const pending = this.pendingRequests.get(response.id);
          if (pending) {
            pending.resolve(response);
            this.pendingRequests.delete(response.id);
          }
        }
      } catch (err) {
        console.error(`Failed to parse MCP output: ${line}`);
      }
    }
  }

  private startSocketServer(): void {
    this.server = createServer((socket) => {
      let buffer = '';

      socket.on('data', (data) => {
        buffer += data.toString();

        // Try to parse complete messages
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim()) continue;
          this.handleClientRequest(socket, line);
        }
      });

      socket.on('error', (err) => {
        console.error(`Socket error: ${err.message}`);
      });
    });

    this.server.listen(SOCKET_PATH, () => {
      console.log(`Listening on ${SOCKET_PATH}`);
    });

    this.server.on('error', (err) => {
      console.error(`Server error: ${err.message}`);
      this.shutdown();
    });
  }

  private async handleClientRequest(socket: Socket, data: string): Promise<void> {
    let request: JsonRpcRequest;

    try {
      request = JSON.parse(data) as JsonRpcRequest;
    } catch {
      const errorResponse = createErrorResponse(null, ErrorCodes.PARSE_ERROR, 'Parse error');
      socket.write(JSON.stringify(errorResponse) + '\n');
      return;
    }

    // Handle daemon control commands
    if (request.method === 'daemon/shutdown') {
      const response = createResponse(request.id, { status: 'shutting_down' });
      socket.write(JSON.stringify(response) + '\n');
      socket.end();
      this.shutdown();
      return;
    }

    if (request.method === 'daemon/status') {
      const response = createResponse(request.id, {
        running: true,
        pid: process.pid,
        uptime: Date.now() - this.startTime,
        browserConnected: this.mcpProcess !== null,
      });
      socket.write(JSON.stringify(response) + '\n');
      return;
    }

    if (request.method === 'daemon/ping') {
      const response = createResponse(request.id, { pong: true });
      socket.write(JSON.stringify(response) + '\n');
      return;
    }

    // Forward to MCP server
    try {
      const mcpResponse = await this.forwardToMcp(request);
      socket.write(JSON.stringify(mcpResponse) + '\n');
    } catch (err) {
      const errorResponse = createErrorResponse(
        request.id,
        ErrorCodes.MCP_ERROR,
        err instanceof Error ? err.message : 'MCP error'
      );
      socket.write(JSON.stringify(errorResponse) + '\n');
    }
  }

  private forwardToMcp(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(request.id);
        reject(new Error('MCP request timeout'));
      }, 60000); // 60 second timeout for tool calls

      this.pendingRequests.set(request.id, {
        resolve: (response) => {
          clearTimeout(timeout);
          resolve(response);
        },
        socket: null as any, // Not used for forwarding
      });

      try {
        this.sendToMcp(request);
      } catch (err) {
        clearTimeout(timeout);
        this.pendingRequests.delete(request.id);
        reject(err);
      }
    });
  }

  private shutdown(): void {
    console.log('\nShutting down daemon...');

    // Close socket server
    if (this.server) {
      this.server.close();
    }

    // Remove socket file
    if (existsSync(SOCKET_PATH)) {
      unlinkSync(SOCKET_PATH);
    }

    // Remove PID file
    if (existsSync(PID_FILE)) {
      unlinkSync(PID_FILE);
    }

    // Kill MCP process
    if (this.mcpProcess) {
      this.mcpProcess.kill('SIGTERM');
    }

    process.exit(0);
  }
}

// Entry point when run directly
export async function startDaemon(options: DaemonOptions = {}): Promise<void> {
  const daemon = new PlaywrightDaemon(options);
  await daemon.start();
}

// Check if daemon is running
export function isDaemonRunning(): boolean {
  if (!existsSync(PID_FILE)) return false;

  try {
    const pid = parseInt(readFileSync(PID_FILE, 'utf-8').trim());
    // Check if process is alive
    process.kill(pid, 0);
    return true;
  } catch {
    // Process not running, clean up stale files
    if (existsSync(PID_FILE)) unlinkSync(PID_FILE);
    if (existsSync(SOCKET_PATH)) unlinkSync(SOCKET_PATH);
    return false;
  }
}

// Get daemon PID
export function getDaemonPid(): number | null {
  if (!existsSync(PID_FILE)) return null;
  try {
    return parseInt(readFileSync(PID_FILE, 'utf-8').trim());
  } catch {
    return null;
  }
}
