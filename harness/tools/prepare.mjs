// Runs after `npm install`. When someone starts Bionic straight from GitHub
// (npx github:inthepond/bionic) there is no built app yet, so build it once.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

if (!existsSync('dist/index.html') && existsSync('node_modules/vite') && !process.env.CI) {
  const r = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
