# Playwright CLI

Persistent Playwright daemon with Unix socket for pipe-friendly browser automation.

## The Problem

Standard `playwright-cli` (MCPorter-generated) spawns a new browser for each command. This means:
- No session persistence (auth state lost between commands)
- High overhead for multi-command workflows
- Can't pipe outputs through grep/jq efficiently

## The Solution

`pw` runs a daemon that keeps `@playwright/mcp` alive across commands:

```bash
# Start daemon (browser stays open)
pw start

# Run multiple commands against same session
pw browser-navigate --url "https://slack.com"
# ... authenticate once ...
pw browser-navigate --url "https://slack.com/archives/C123/p456"
pw browser-snapshot | grep "img" | jq -r '.src'

# Stop when done
pw stop
```

## Installation

```bash
git clone https://github.com/alosec/playwright-cli.git
cd playwright-cli
./install.sh
```

This builds the project and symlinks `pw` to `~/.local/bin/pw`.

Alternatively, install manually:

```bash
npm install
npm run build
npm link  # or add bin/pw to your PATH
```

## Usage

### Daemon Control

```bash
# Start daemon (headed by default)
pw start

# Start headless
pw start --headless

# Start with custom browser profile
pw start --user-data-dir ~/.my-browser-profile

# Run in foreground (for debugging)
pw start --foreground

# Check status
pw status

# Stop daemon
pw stop
```

### Browser Commands

All commands output JSON by default for piping:

```bash
# Navigation
pw browser-navigate --url "https://example.com"
pw browser-navigate-back

# Get page state
pw browser-snapshot
pw browser-snapshot | jq '.[] | .text'

# Screenshots
pw browser-take-screenshot --filename shot.png
pw browser-take-screenshot --full-page true

# Interaction
pw browser-click --element "button" --ref "Submit"
pw browser-type --element "input" --ref "email" --text "user@example.com"
pw browser-press-key --key "Enter"

# Page info
pw browser-console-messages
pw browser-console-messages --only-errors true
pw browser-network-requests

# JavaScript evaluation
pw browser-evaluate --function "document.title"
```

### Pipe Workflows

The whole point - filter large outputs before loading into context:

```bash
# Find all images on page
pw browser-snapshot | grep -i "img"

# Extract links
pw browser-evaluate --function "Array.from(document.querySelectorAll('a')).map(a => a.href)" | jq -r '.[]'

# Count network requests
pw browser-network-requests | jq 'length'

# Get only errors from console
pw browser-console-messages --only-errors true | jq -r '.[].text'
```

### Output Formats

```bash
# JSON (default) - for piping
pw browser-snapshot -o json

# Text - human readable
pw browser-snapshot -o text

# Raw - full JSON-RPC response
pw browser-snapshot -o raw
```

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│  pw CLI                                                 │
│  (stateless client, sends single request, exits)        │
└─────────────────────┬───────────────────────────────────┘
                      │ JSON-RPC over Unix socket
                      ▼
┌─────────────────────────────────────────────────────────┐
│  pw daemon                                              │
│  - Keeps @playwright/mcp running                        │
│  - Manages Unix socket at /tmp/pw-daemon.sock           │
│  - Forwards requests to MCP server                      │
└─────────────────────┬───────────────────────────────────┘
                      │ JSON-RPC over stdio
                      ▼
┌─────────────────────────────────────────────────────────┐
│  @playwright/mcp                                        │
│  - Browser automation                                   │
│  - --user-data-dir for session persistence              │
└─────────────────────────────────────────────────────────┘
```

## Session Persistence

Browser profile persists at `~/.playwright-session` by default. This means:
- Cookies survive daemon restarts
- localStorage persists
- Auth state maintained

To use a fresh profile:
```bash
pw start --user-data-dir /tmp/fresh-profile
```

## Environment

For headed mode, ensure DISPLAY is set:
```bash
export DISPLAY=:1
pw start
```

## Files

- `/tmp/pw-daemon.sock` - Unix socket for communication
- `/tmp/pw-daemon.pid` - Daemon PID file
- `~/.playwright-session/` - Default browser profile directory
