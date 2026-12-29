import { copyFileSync, mkdirSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Pyodide loads its own runtime files at runtime (never bundled); copy them
 * out of the pinned npm package into public/pyodide so both the dev server
 * and the static build serve them from /pyodide/. This runs in `config`, the
 * first hook: Vite lists the public folder once when the server starts, and a
 * file copied after that is not served on the first run of a fresh clone.
 */
function pyodideAssets(): Plugin {
  return {
    name: 'bionic-pyodide-assets',
    config() {
      mkdirSync('public/pyodide', { recursive: true });
      for (const f of [
        'pyodide.mjs',
        'pyodide.asm.mjs',
        'pyodide.asm.wasm',
        'python_stdlib.zip',
        'pyodide-lock.json',
      ]) {
        copyFileSync(`node_modules/pyodide/${f}`, `public/pyodide/${f}`);
      }
    },
  };
}

export default defineConfig({
  // Relative paths, so the built site works from any folder or host.
  base: './',
  // Robot meshes are fetched, and strict hosts refuse to fetch inlined data: URLs.
  build: { assetsInlineLimit: (file) => (file.endsWith('.stl') ? false : undefined) },
  plugins: [react(), pyodideAssets()],
  // Vendored robot meshes (Menagerie pattern) ship as static assets.
  assetsInclude: ['**/*.stl'],
  // Emscripten packages resolve their .wasm via `new URL(..., import.meta.url)`;
  // keep them out of the dep optimizer so those URLs stay intact. pyodide is
  // excluded too: the browser loads it from /pyodide/ (the npm package is the
  // Node harness's copy), and letting the optimizer discover it mid-session
  // forces a full page reload on the first Python-tier run.
  optimizeDeps: {
    exclude: ['@mujoco/mujoco', 'quickjs-emscripten', 'pyodide', 'manifold-3d'],
  },
  worker: {
    format: 'es',
  },
});
