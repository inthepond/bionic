/**
 * Packs bionic.mcpb, the Claude Desktop extension: one file, double-click,
 * Install. Claude Desktop brings its own Node, so nothing else is needed.
 *
 *   npm run build && npm run mcpb
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mcpToolList } from '../../src/core/agent/remote';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string; license: string };
if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('run "npm run build" first');

const stage = mkdtempSync(join(tmpdir(), 'bionic-mcpb-'));
for (const part of ['bin', 'host', 'dist', 'LICENSE']) cpSync(join(root, part), join(stage, part), { recursive: true });
writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'bionic', version: pkg.version, type: 'module', license: pkg.license }, null, 2));
writeFileSync(
  join(stage, 'manifest.json'),
  JSON.stringify(
    {
      manifest_version: '0.3',
      name: 'bionic',
      display_name: 'Bionic',
      version: pkg.version,
      description: 'Design a robot by describing it: a working simulation, a parts list, and files to print.',
      long_description: 'Ask Claude for a robot and watch it appear in the Bionic window in your browser. Claude can build and change robots, design parts for 3D printing, swap motors you cannot buy, and check that the design holds up. Everything runs on your computer, on your own Claude plan.',
      author: { name: 'INTHEPOND', url: 'https://inthepond.com.au' },
      repository: { type: 'git', url: 'https://github.com/inthepond/bionic' },
      homepage: 'https://github.com/inthepond/bionic',
      license: pkg.license,
      icon: 'host/icon.png',
      keywords: ['robotics', '3d-printing', 'simulation', 'cad'],
      server: { type: 'node', entry_point: 'bin/bionic.mjs', mcp_config: { command: 'node', args: ['${__dirname}/bin/bionic.mjs', 'mcp'], env: {} } },
      tools: mcpToolList().map((t) => ({ name: t.name, description: t.description.split('. ')[0].slice(0, 200) })),
      compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=20' } },
    },
    null,
    2,
  ),
);
const out = join(root, 'release', 'bionic.mcpb');
mkdirSync(dirname(out), { recursive: true });
const cli = join(root, 'node_modules', '@anthropic-ai', 'mcpb', 'dist', 'cli', 'cli.js');
execFileSync(process.execPath, [cli, 'validate', join(stage, 'manifest.json')], { stdio: 'inherit' });
execFileSync(process.execPath, [cli, 'pack', stage, out], { stdio: ['ignore', 'ignore', 'inherit'] });
rmSync(stage, { recursive: true, force: true });
console.log(`wrote ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB)`);
