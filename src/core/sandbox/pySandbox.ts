import type { SandboxLog } from './controlSandbox';
import type { PyodideInterface } from 'pyodide';
import type { PyProxy } from 'pyodide/ffi';

/**
 * The Python script tier: runs the user's control script in Pyodide
 * (CPython on WASM). Same contract as the QuickJS tier — the script defines
 * control(t, obs), sees only sim time and seeded entropy, and one tick is
 * one call. Pyodide is pinned exactly in package.json: CPython float
 * arithmetic is IEEE-754 on WASM, so equal runs hash equal.
 *
 * One interpreter per worker (it is a large download); each sandbox executes
 * its script into a fresh namespace and re-runs the prelude, so runs cannot
 * leak state into each other.
 *
 * Determinism measures: random.seed(seed); os.urandom is a seeded PRNG;
 * time.time/monotonic/perf_counter return sim time; PYTHONHASHSEED=0.
 * Not yet enforced (documented gaps): no per-tick CPU budget (QuickJS has
 * one), and the pyodide `js` bridge module is importable by user code.
 */
export class PyControlSandbox {
  private constructor(
    private readonly tickFn: PyProxy,
    private readonly setFn: PyProxy,
  ) {}

  static async create(script: string, seed: number, onLog: SandboxLog): Promise<PyControlSandbox> {
    const py = await loadRuntime(onLog);

    const prelude = `
import json, random, time, os

random.seed(${seed >>> 0})
_bionic_urandom = random.Random(${seed >>> 0} ^ 0x5DEECE66D)
os.urandom = lambda n: bytes(_bionic_urandom.getrandbits(8) for _ in range(n))

_bionic_now = [0.0]
time.time = lambda: _bionic_now[0]
time.monotonic = lambda: _bionic_now[0]
time.perf_counter = lambda: _bionic_now[0]

def _bionic_load(script_src):
    global _bionic_tick, _bionic_set_global
    ns = {'__name__': '__main__'}
    exec(compile(script_src, 'main.control.py', 'exec'), ns)
    if not callable(ns.get('control')):
        raise RuntimeError('script must define a function \`control(t, obs)\`')

    def _tick(t, obs_json):
        _bionic_now[0] = t
        action = ns['control'](t, json.loads(obs_json))
        return 'null' if action is None else json.dumps(action)

    def _set_global(name, j):
        ns[name] = json.loads(j)

    _bionic_tick = _tick
    _bionic_set_global = _set_global
`;
    try {
      py.runPython(prelude);
      py.globals.set('_bionic_script_src', script);
      py.runPython('_bionic_load(_bionic_script_src)');
      py.runPython('del _bionic_script_src');
      const tickFn = py.globals.get('_bionic_tick') as PyProxy;
      const setFn = py.globals.get('_bionic_set_global') as PyProxy;
      return new PyControlSandbox(tickFn, setFn);
    } catch (e) {
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  /** Defines a global (in the script's namespace) from a JSON payload. */
  setGlobalJson(name: string, json: string): void {
    (this.setFn as unknown as (n: string, j: string) => void)(name, json);
  }

  /** Runs one control callback. Returns the action as a JSON string ('null' if none). */
  tick(t: number, obsJson: string): string {
    return (this.tickFn as unknown as (t: number, o: string) => string)(t, obsJson);
  }

  dispose(): void {
    this.tickFn.destroy();
    this.setFn.destroy();
    // Pyodide has no teardown API; the interpreter is dropped with the worker.
  }
}

let runtimePromise: Promise<PyodideInterface> | null = null;
let activeLog: SandboxLog = () => {};

/** One Pyodide interpreter per worker, created on first use. */
function loadRuntime(onLog: SandboxLog): Promise<PyodideInterface> {
  activeLog = onLog;
  if (!runtimePromise) {
    const isNode = typeof process !== 'undefined' && !!process.versions?.node;
    runtimePromise = (async () => {
      if (isNode) {
        // @vite-ignore keeps the bundler from pulling the Node package into
        // the browser worker chunk; only Node ever executes this branch.
        const { loadPyodide } = (await import(/* @vite-ignore */ 'pyodide')) as typeof import('pyodide');
        return loadPyodide({
          stdout: (text: string) => activeLog('log', text),
          stderr: (text: string) => activeLog('error', text),
          env: { PYTHONHASHSEED: '0' },
        });
      }
      // Browser: pyodide's own files are served statically from /pyodide/
      // (copied out of the pinned npm package by the vite config). The
      // import goes through Function so no bundler rewrite touches it —
      // Vite's ?import wrapper would return the asset URL, not the module.
      const importModule = new Function('u', 'return import(u)') as (
        u: string,
      ) => Promise<{ loadPyodide: typeof import('pyodide').loadPyodide }>;
      // The built worker sits in assets/, next to pyodide/, wherever the app is hosted.
      const home = import.meta.env.DEV ? '/pyodide/' : new URL('../pyodide/', self.location.href).href;
      const mod = await importModule(`${home}pyodide.mjs`);
      return mod.loadPyodide({
        indexURL: home,
        stdout: (text: string) => activeLog('log', text),
        stderr: (text: string) => activeLog('error', text),
        env: { PYTHONHASHSEED: '0' },
      });
    })();
    runtimePromise.catch(() => {
      runtimePromise = null; // allow retry after a failed load
    });
  }
  return runtimePromise;
}
