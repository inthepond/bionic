import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Emscripten packages resolve their .wasm via `new URL(..., import.meta.url)`;
  // keep them out of the dep optimizer so those URLs stay intact.
  optimizeDeps: {
    exclude: ['@mujoco/mujoco', 'quickjs-emscripten'],
  },
  worker: {
    format: 'es',
  },
});
