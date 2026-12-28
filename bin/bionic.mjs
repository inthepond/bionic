#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, findHost, openInBrowser, startHost } from '../host/server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const port = Number(args[args.indexOf('--port') + 1] && has('--port') ? args[args.indexOf('--port') + 1] : process.env.BIONIC_PORT) || DEFAULT_PORT;
const command = args.find((a) => !a.startsWith('-') && a !== String(port)) ?? 'open';
const dist = join(root, 'dist');

const HELP = `Bionic ${version}

  bionic            open Bionic in your browser
  bionic mcp        let an AI app drive Bionic (Claude, Codex, and others that speak MCP)

  --port <number>   use another port (default ${DEFAULT_PORT})
  --no-browser      don't open a browser window
`;

if (has('--help') || has('-h') || command === 'help') {
  console.log(HELP);
} else if (has('--version')) {
  console.log(version);
} else {
  if (!existsSync(join(dist, 'index.html'))) {
    console.error('Bionic has not been built yet. Run "npm run build" first.');
    process.exit(1);
  }
  if (has('--no-browser')) process.env.BIONIC_NO_BROWSER = '1';
  if (command === 'mcp') {
    const { runMcp } = await import('../host/mcp.mjs');
    await runMcp({ port, version, dist });
    process.exit(0);
  } else if (command === 'open') {
    const url = `http://127.0.0.1:${port}/`;
    if (await findHost(port)) {
      console.log(`Bionic is already running: ${url}`);
      openInBrowser(url);
    } else {
      try {
        const host = await startHost({ port, dist, version });
        console.log(`Bionic is running: ${host.url}\nPress Ctrl+C to stop it.`);
        openInBrowser(host.url);
      } catch (e) {
        console.error(e.code === 'EADDRINUSE' ? `Port ${port} is taken by another program. Try: bionic --port ${port + 1}` : e.message);
        process.exit(1);
      }
    }
  } else {
    console.error(`Unknown command: ${command}\n\n${HELP}`);
    process.exit(1);
  }
}
