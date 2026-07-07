# bionic

**Cursor for robotic engineering.** A browser IDE where you build robots with natural language: a file tree of scripts, a drillable robot component tree, a central 3D simulation that responds *exactly* as your scripts dictate, and an AI engineering agent.

The differentiator is determinism: same script + same seed = a bit-identical run on every machine. A run is reproducible from a URL-sized artifact, and CI can verify simulation behavior with a hash.

Status: **Phase 2 — the agent is live.** MuJoCo (official WASM build) and a sandboxed control script advance in lockstep in a Web Worker; the viewport, file tree, and component tree are live views of the project files. The chat panel is a real engineering agent: bring your own Anthropic API key (stored in your browser, requests go browser-direct to the API) and it edits the control script, patches the robot model (validated by the MuJoCo compiler before committing), runs deterministic simulations, and reads telemetry to verify its work — with a one-click undo checkpoint per turn. The parts catalog (Phase 3) and hardware bridge (Phase 4) come next. See [DESIGN.md](DESIGN.md) for the full architecture and roadmap.

## Quickstart

```sh
npm install
npm run dev            # open the printed URL (Chromium recommended)
npm run determinism    # headless Node run, verifies the golden state hash
```

Edit `main.control.js` in the IDE and press Run (or Cmd+Enter). The `control(t, obs)` callback runs at a fixed 50 Hz of simulated time and returns actuator targets by name.

## How it works

- **Physics**: official [`@mujoco/mujoco`](https://www.npmjs.com/package/@mujoco/mujoco) WebAssembly bindings (Apache-2.0, by Google DeepMind), single-threaded build — no special headers, deterministic stepping.
- **Robot**: plain MJCF (`robot.xml`) — the file you edit is the file the physics executes.
- **Scripts**: run in a QuickJS-WASM sandbox that sees only sim time and a seeded PRNG. The sim does not advance until your callback returns, and vice versa.
- **Verification**: `harness/run.ts` executes the identical engine in Node and compares a chained FNV-1a hash of the full physics state against `harness/golden.json`.

## License

[Apache-2.0](LICENSE). Contributions welcome under DCO (`git commit -s`).
