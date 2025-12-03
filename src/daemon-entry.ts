#!/usr/bin/env node
/**
 * Daemon entry point for background execution
 */

import { startDaemon } from './daemon.js';

// Parse command line args
const args = process.argv.slice(2);
const options: { name?: string; userDataDir?: string; headless?: boolean; browser?: string } = {};

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--name' && args[i + 1]) {
    options.name = args[++i];
  } else if (args[i] === '--user-data-dir' && args[i + 1]) {
    options.userDataDir = args[++i];
  } else if (args[i] === '--headless') {
    options.headless = true;
  } else if (args[i] === '--browser' && args[i + 1]) {
    options.browser = args[++i];
  }
}

startDaemon(options).catch((err) => {
  console.error('Daemon failed to start:', err);
  process.exit(1);
});
