# Plan: Persistent Playwright CLI with Pipe Support

## What We're Building

A persistent Playwright CLI daemon that keeps the MCP server running across commands, enabling Unix pipe workflows against an authenticated browser session. This solves two problems: (1) browser state persists via `--user-data-dir`, and (2) the MCP server stays alive so multiple filtered queries can run against the same session without restart overhead.

The architecture: a daemon process wraps `@playwright/mcp`, keeps it running, and exposes a Unix socket for JSON-RPC commands. A thin CLI client sends commands to that socket, enabling `pw navigate --url ... && pw snapshot | grep "login" | jq ...` workflows.

```
playwright-cli/
├── [C] package.json              - Node.js project with typescript, minimal deps
├── [C] tsconfig.json             - TypeScript config
├── [C] src/
│   ├── [C] daemon.ts             - Long-running process, spawns @playwright/mcp, manages socket
│   ├── [C] client.ts             - CLI client that sends JSON-RPC to daemon socket
│   ├── [C] protocol.ts           - Shared JSON-RPC types and message formatting
│   └── [C] cli.ts                - Commander-based CLI entry point (pw start/stop/status + tool commands)
├── [C] bin/
│   └── [C] pw                    - Executable wrapper script
├── [C] README.md                 - Usage documentation
└── [C] .gitignore                - Node artifacts
```

## Execution Tasks

1. Initialize the project directory with `package.json` (deps: commander, typescript) and tsconfig

2. Create `src/protocol.ts` with JSON-RPC message types shared between daemon and client

3. Create `src/daemon.ts`:
   - Spawn `npx @playwright/mcp@latest --user-data-dir ~/.playwright-session` as child process
   - Pipe its stdin/stdout for JSON-RPC communication
   - Create Unix socket at `/tmp/pw-daemon.sock`
   - Accept connections, forward JSON-RPC to MCP server, return responses
   - Handle graceful shutdown (SIGTERM/SIGINT)

4. Create `src/client.ts`:
   - Connect to Unix socket
   - Send JSON-RPC request, wait for response
   - Return result to stdout (JSON format for piping)
   - Exit after single request (stateless client)

5. Create `src/cli.ts` with Commander:
   - `pw start` - Start daemon in background (daemonize or use screen/tmux hint)
   - `pw stop` - Send shutdown signal to daemon
   - `pw status` - Check if daemon is running
   - `pw <tool> [args]` - Forward tool call to daemon (e.g., `pw browser-navigate --url ...`)
   - Auto-generate tool subcommands from MCP server's tool list (or hardcode initial set)

6. Create `bin/pw` executable wrapper that runs the compiled CLI

7. Build and test locally:
   - `pw start` launches daemon
   - `pw browser-navigate --url https://example.com` works
   - `pw browser-snapshot | jq '.[] | .name'` pipes correctly
   - `pw stop` shuts down cleanly

8. Document usage patterns in README.md, especially the pipe workflows

## Key Design Decisions

- **Unix socket over TCP**: Simpler, no port conflicts, natural file-based lifecycle
- **Stateless client**: Each `pw` invocation connects, sends one request, exits. Daemon holds state.
- **--user-data-dir by default**: Browser profile persists at `~/.playwright-session`
- **JSON output default**: Optimized for pipe workflows with jq/grep
- **No authentication complexity**: Rely on Playwright's persistent context for auth state

## Success Criteria

```bash
# Start daemon with persistent browser profile
pw start

# Navigate and authenticate (session saved to ~/.playwright-session)
pw browser-navigate --url "https://slack.com"
# ... manual OAuth if needed first time ...

# Later commands reuse authenticated session
pw browser-navigate --url "https://app.slack.com/client/T12345/C67890"
pw browser-snapshot | grep -i "img" | jq -r '.src'

# Stop when done
pw stop
```
