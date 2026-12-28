/**
 * Writes host/tools.json, the tool list that AI apps read before any Bionic
 * window is open. Run after changing a tool; `npm run test:host` fails if the
 * file is out of date.
 *
 *   npm run host:tools
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MCP_INSTRUCTIONS, mcpToolList } from '../../src/core/agent/remote';

const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'host', 'tools.json');
const tools = mcpToolList();
writeFileSync(file, `${JSON.stringify({ instructions: MCP_INSTRUCTIONS, tools }, null, 2)}\n`);
console.log(`wrote ${file} (${tools.length} tools)`);
