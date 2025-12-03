#!/usr/bin/env node
/**
 * Playwright CLI - Persistent browser automation with pipe support
 *
 * Usage:
 *   pw start                     Start the daemon
 *   pw stop                      Stop the daemon
 *   pw status                    Check daemon status
 *   pw browser-navigate --url    Navigate to URL
 *   pw browser-snapshot          Get page snapshot (pipe to jq/grep)
 *   pw browser-click             Click element
 *   ... etc
 */

import { Command } from 'commander';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { startDaemon, isDaemonRunning, getDaemonPid, listRunningInstances } from './daemon.js';
import { callTool, daemonCommand, extractTextContent, listTools } from './client.js';
import { getDefaultUserDataDir } from './protocol.js';
import { formatTerseOutput, type TerseFormatOptions } from './format.js';

// Get instance name from env or default
const getInstanceName = () => process.env.PW_INSTANCE || 'default';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const program = new Command();

program
  .name('pw')
  .description('Persistent Playwright CLI with daemon mode for pipe workflows')
  .version('0.1.0')
  .option('-n, --name <name>', 'Instance name (or set PW_INSTANCE env)', getInstanceName());

// ============ Daemon Commands ============

program
  .command('start')
  .description('Start the Playwright daemon')
  .option('--user-data-dir <path>', 'Browser profile directory')
  .option('--headless', 'Run browser in headless mode', false)
  .option('--browser <browser>', 'Browser to use (chromium, firefox, webkit)', 'chromium')
  .option('--foreground', 'Run in foreground (don\'t daemonize)', false)
  .action(async (options) => {
    const instanceName = program.opts().name;
    const userDataDir = options.userDataDir || getDefaultUserDataDir(instanceName);

    if (isDaemonRunning(instanceName)) {
      console.error(`Daemon "${instanceName}" is already running`);
      console.error(`PID: ${getDaemonPid(instanceName)}`);
      process.exit(1);
    }

    if (options.foreground) {
      // Run in foreground
      await startDaemon({
        name: instanceName,
        userDataDir: userDataDir,
        headless: options.headless,
        browser: options.browser,
      });
    } else {
      // Spawn daemon in background
      const daemonScript = join(__dirname, 'daemon-entry.js');
      const args = [
        daemonScript,
        '--name', instanceName,
        '--user-data-dir', userDataDir,
        '--browser', options.browser,
      ];
      if (options.headless) args.push('--headless');

      const child = spawn('node', args, {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, PW_DAEMON_MODE: '1' },
      });

      child.unref();
      console.log(`Daemon "${instanceName}" starting in background...`);
      console.log(`User data dir: ${userDataDir}`);

      // Wait a moment and check if it started
      await new Promise((r) => setTimeout(r, 2000));
      if (isDaemonRunning(instanceName)) {
        console.log(`Daemon "${instanceName}" started (PID: ${getDaemonPid(instanceName)})`);
      } else {
        console.error('Failed to start daemon. Try running with --foreground to see errors.');
        process.exit(1);
      }
    }
  });

program
  .command('stop')
  .description('Stop the Playwright daemon')
  .action(async () => {
    const instanceName = program.opts().name;

    if (!isDaemonRunning(instanceName)) {
      console.log(`Daemon "${instanceName}" is not running`);
      return;
    }

    const response = await daemonCommand('shutdown', { instanceName });
    if (response.error) {
      console.error(`Error: ${response.error.message}`);
      process.exit(1);
    }
    console.log(`Daemon "${instanceName}" stopped`);
  });

program
  .command('status')
  .description('Check daemon status')
  .option('--all', 'List all running instances')
  .action(async (options) => {
    if (options.all) {
      const instances = listRunningInstances();
      if (instances.length === 0) {
        console.log('No running instances');
        return;
      }
      console.log('Running instances:');
      for (const name of instances) {
        const pid = getDaemonPid(name);
        console.log(`  ${name} (PID: ${pid})`);
      }
      return;
    }

    const instanceName = program.opts().name;

    if (!isDaemonRunning(instanceName)) {
      console.log(`Daemon "${instanceName}" is not running`);
      process.exit(1);
    }

    const response = await daemonCommand('status', { instanceName });
    if (response.error) {
      console.error(`Error: ${response.error.message}`);
      process.exit(1);
    }

    const status = response.result as {
      pid: number;
      uptime: number;
      browserConnected: boolean;
    };

    console.log(`Daemon "${instanceName}" is running`);
    console.log(`  PID: ${status.pid}`);
    console.log(`  Uptime: ${Math.round(status.uptime / 1000)}s`);
    console.log(`  Browser: ${status.browserConnected ? 'connected' : 'disconnected'}`);
  });

program
  .command('tools')
  .description('List available tools')
  .action(async () => {
    const instanceName = program.opts().name;

    if (!isDaemonRunning(instanceName)) {
      console.error(`Daemon "${instanceName}" is not running. Start it with: pw start`);
      process.exit(1);
    }

    const response = await listTools({ instanceName });
    if (response.error) {
      console.error(`Error: ${response.error.message}`);
      process.exit(1);
    }

    console.log(JSON.stringify(response.result, null, 2));
  });

// ============ Browser Tool Commands ============

// Helper to create tool command
function createToolCommand(
  name: string,
  mcpName: string,
  description: string,
  options: Array<{ flag: string; desc: string; required?: boolean; parser?: (v: string) => unknown }>
) {
  const cmd = program.command(name).description(description);

  for (const opt of options) {
    if (opt.required) {
      if (opt.parser) {
        cmd.requiredOption(opt.flag, opt.desc, opt.parser);
      } else {
        cmd.requiredOption(opt.flag, opt.desc);
      }
    } else {
      if (opt.parser) {
        cmd.option(opt.flag, opt.desc, opt.parser);
      } else {
        cmd.option(opt.flag, opt.desc);
      }
    }
  }

  cmd.option('-o, --output <format>', 'Output format: terse (default), json, text, raw', 'terse');

  cmd.action(async (opts) => {
    const instanceName = program.opts().name;

    if (!isDaemonRunning(instanceName)) {
      console.error(`✗ Daemon "${instanceName}" not running. Start: pw start`);
      process.exit(1);
    }

    // Build args from options (exclude output format)
    const args: Record<string, unknown> = {};
    for (const opt of options) {
      // Extract option name from flag (e.g., "--url <url>" -> "url")
      const match = opt.flag.match(/--([a-z-]+)/);
      if (match) {
        const key = match[1].replace(/-/g, '_'); // Convert kebab to snake
        const camelKey = match[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (opts[camelKey] !== undefined) {
          args[key] = opts[camelKey];
        }
      }
    }

    const response = await callTool(mcpName, args, { instanceName });

    // Output based on format
    switch (opts.output) {
      case 'raw':
        console.log(JSON.stringify(response, null, 2));
        break;
      case 'text':
        const text = extractTextContent(response);
        console.log(text || '');
        break;
      case 'json':
        // Extract just the result content for piping
        const result = response.result as { content?: unknown[] } | undefined;
        if (response.error) {
          console.error(JSON.stringify(response.error, null, 2));
          process.exit(1);
        }
        if (result?.content) {
          console.log(JSON.stringify(result.content, null, 2));
        } else {
          console.log(JSON.stringify(response.result, null, 2));
        }
        break;
      case 'terse':
      default:
        // Token-efficient single-line output
        const output = formatTerseOutput(response, { toolName: mcpName, args });
        console.log(output);
        if (response.error) {
          process.exit(1);
        }
    }
  });

  return cmd;
}

// Navigation
createToolCommand('browser-navigate', 'browser_navigate', 'Navigate to a URL', [
  { flag: '--url <url>', desc: 'URL to navigate to', required: true },
]);

createToolCommand('browser-navigate-back', 'browser_navigate_back', 'Go back to previous page', []);

// Snapshots & Screenshots
createToolCommand('browser-snapshot', 'browser_snapshot', 'Get accessibility snapshot of page', []);

createToolCommand('browser-take-screenshot', 'browser_take_screenshot', 'Take a screenshot', [
  { flag: '--filename <filename>', desc: 'Output filename' },
  { flag: '--full-page', desc: 'Capture full page', parser: (v) => v === 'true' },
  { flag: '--type <type>', desc: 'Image type: png, jpeg' },
]);

// Interaction
createToolCommand('browser-click', 'browser_click', 'Click an element', [
  { flag: '--element <element>', desc: 'Element description', required: true },
  { flag: '--ref <ref>', desc: 'Element reference', required: true },
  { flag: '--double-click', desc: 'Double click', parser: (v) => v === 'true' },
]);

createToolCommand('browser-type', 'browser_type', 'Type text into element', [
  { flag: '--element <element>', desc: 'Element description', required: true },
  { flag: '--ref <ref>', desc: 'Element reference', required: true },
  { flag: '--text <text>', desc: 'Text to type', required: true },
  { flag: '--submit', desc: 'Submit after typing', parser: (v) => v === 'true' },
]);

createToolCommand('browser-fill-form', 'browser_fill_form', 'Fill multiple form fields', [
  { flag: '--fields <fields>', desc: 'Comma-separated field:value pairs', required: true },
]);

createToolCommand('browser-select-option', 'browser_select_option', 'Select dropdown option', [
  { flag: '--element <element>', desc: 'Element description', required: true },
  { flag: '--ref <ref>', desc: 'Element reference', required: true },
  { flag: '--values <values>', desc: 'Comma-separated values', required: true },
]);

createToolCommand('browser-hover', 'browser_hover', 'Hover over element', [
  { flag: '--element <element>', desc: 'Element description', required: true },
  { flag: '--ref <ref>', desc: 'Element reference', required: true },
]);

createToolCommand('browser-press-key', 'browser_press_key', 'Press a key', [
  { flag: '--key <key>', desc: 'Key to press (e.g., Enter, Tab)', required: true },
]);

// Page info
createToolCommand('browser-console-messages', 'browser_console_messages', 'Get console messages', [
  { flag: '--only-errors', desc: 'Only show errors', parser: (v) => v === 'true' },
]);

createToolCommand('browser-network-requests', 'browser_network_requests', 'Get network requests', []);

// Evaluation
createToolCommand('browser-evaluate', 'browser_evaluate', 'Evaluate JavaScript', [
  { flag: '--function <function>', desc: 'JavaScript to evaluate', required: true },
  { flag: '--element <element>', desc: 'Element context' },
  { flag: '--ref <ref>', desc: 'Element reference' },
]);

createToolCommand('browser-run-code', 'browser_run_code', 'Run Playwright code snippet', [
  { flag: '--code <code>', desc: 'Playwright code to run', required: true },
]);

// Tabs
createToolCommand('browser-tabs', 'browser_tabs', 'Manage browser tabs', [
  { flag: '--action <action>', desc: 'Action: list, new, close, select', required: true },
  { flag: '--index <index>', desc: 'Tab index for close/select', parser: parseInt },
]);

// Wait
createToolCommand('browser-wait-for', 'browser_wait_for', 'Wait for condition', [
  { flag: '--time <time>', desc: 'Time in ms', parser: parseInt },
  { flag: '--text <text>', desc: 'Wait for text to appear' },
  { flag: '--text-gone <text>', desc: 'Wait for text to disappear' },
]);

// Dialog
createToolCommand('browser-handle-dialog', 'browser_handle_dialog', 'Handle dialog', [
  { flag: '--accept <accept>', desc: 'Accept or dismiss', required: true, parser: (v) => v === 'true' },
  { flag: '--prompt-text <text>', desc: 'Text for prompt dialog' },
]);

// File upload
createToolCommand('browser-file-upload', 'browser_file_upload', 'Upload files', [
  { flag: '--paths <paths>', desc: 'Comma-separated file paths' },
]);

// Resize
createToolCommand('browser-resize', 'browser_resize', 'Resize browser window', [
  { flag: '--width <width>', desc: 'Width in pixels', required: true, parser: parseInt },
  { flag: '--height <height>', desc: 'Height in pixels', required: true, parser: parseInt },
]);

// Close
createToolCommand('browser-close', 'browser_close', 'Close the page', []);

// Install
createToolCommand('browser-install', 'browser_install', 'Install browser', []);

// Parse and run
program.parse();
