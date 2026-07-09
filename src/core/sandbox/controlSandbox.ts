import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten';
import type { QuickJSContext, QuickJSHandle, QuickJSRuntime } from 'quickjs-emscripten';

export type SandboxLog = (level: 'log' | 'warn' | 'error', text: string) => void;

// Wall-clock only bounds runaway scripts (a kill is an error, never a result),
// so it does not participate in determinism.
const TICK_CPU_BUDGET_MS = 250;
const MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
const STACK_LIMIT_BYTES = 1024 * 1024;

/**
 * Runs the user's control script inside a QuickJS-WASM interpreter.
 * The script sees only: its own code, a seeded PRNG, and sim time.
 * Math.random / Date.now / performance.now are all deterministic.
 */
export class ControlSandbox {
  private constructor(
    private readonly runtime: QuickJSRuntime,
    private readonly ctx: QuickJSContext,
    private readonly tickFn: QuickJSHandle,
  ) {}

  static async create(script: string, seed: number, onLog: SandboxLog): Promise<ControlSandbox> {
    const QuickJS = await getQuickJS();
    const runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
    runtime.setMaxStackSize(STACK_LIMIT_BYTES);
    const ctx = runtime.newContext();

    try {
      const consoleObj = ctx.newObject();
      for (const level of ['log', 'warn', 'error'] as const) {
        const fn = ctx.newFunction(level, (...args) => {
          const text = args
            .map((a) => {
              const v = ctx.dump(a);
              return typeof v === 'string' ? v : JSON.stringify(v);
            })
            .join(' ');
          onLog(level, text);
        });
        ctx.setProp(consoleObj, level, fn);
        fn.dispose();
      }
      ctx.setProp(ctx.global, 'console', consoleObj);
      consoleObj.dispose();

      const prelude = `
(function () {
  var s = ${seed >>> 0};
  Math.random = function () {
    s = (s + 0x6D2B79F5) | 0;
    var t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  globalThis.__now_ms = 0;
  Date.now = function () { return globalThis.__now_ms; };
  Date.prototype.getTime = function () { return globalThis.__now_ms; };
  globalThis.performance = { now: function () { return globalThis.__now_ms; } };
})();
`;
      runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + TICK_CPU_BUDGET_MS));
      ctx.unwrapResult(ctx.evalCode(prelude, 'prelude.js')).dispose();
      ctx.unwrapResult(ctx.evalCode(script, 'main.control.js')).dispose();

      const check = ctx.unwrapResult(ctx.evalCode(`typeof control === 'function'`));
      const hasControl = ctx.dump(check) === true;
      check.dispose();
      if (!hasControl) {
        throw new Error('script must define a function `control(t, obs)`');
      }

      const tickFn = ctx.unwrapResult(
        ctx.evalCode(
          `(function (t, obsJson) {
  globalThis.__now_ms = t * 1000;
  var a = control(t, JSON.parse(obsJson));
  return a == null ? 'null' : JSON.stringify(a);
})`,
          'tick.js',
        ),
      );
      return new ControlSandbox(runtime, ctx, tickFn);
    } catch (e) {
      ctx.dispose();
      runtime.dispose();
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  /**
   * Defines a global from a JSON payload (e.g. `robot` with the feature
   * spec). Deterministic: pure data, no clocks or entropy. Runs after the
   * script's top level, so scripts read it inside control(), not at load.
   */
  setGlobalJson(name: string, json: string): void {
    const jsonHandle = this.ctx.newString(json);
    try {
      const fn = this.ctx.unwrapResult(
        this.ctx.evalCode(`(function (j) { globalThis[${JSON.stringify(name)}] = JSON.parse(j); })`, 'setGlobal.js'),
      );
      this.ctx.unwrapResult(this.ctx.callFunction(fn, this.ctx.undefined, jsonHandle)).dispose();
      fn.dispose();
    } finally {
      jsonHandle.dispose();
    }
  }

  /** Runs one control callback. Returns the action as a JSON string ('null' if none). */
  tick(t: number, obsJson: string): string {
    this.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + TICK_CPU_BUDGET_MS));
    const tHandle = this.ctx.newNumber(t);
    const obsHandle = this.ctx.newString(obsJson);
    try {
      const result = this.ctx.unwrapResult(
        this.ctx.callFunction(this.tickFn, this.ctx.undefined, tHandle, obsHandle),
      );
      const out = this.ctx.getString(result);
      result.dispose();
      return out;
    } finally {
      tHandle.dispose();
      obsHandle.dispose();
    }
  }

  dispose(): void {
    this.tickFn.dispose();
    this.ctx.dispose();
    this.runtime.dispose();
  }
}
