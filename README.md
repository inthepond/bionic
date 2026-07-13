# bionic

**The AI-native IDE for robotic engineering.** A browser IDE where you build robots with natural language: a file tree of scripts, a drillable robot component tree, a central 3D simulation that responds *exactly* as your scripts dictate, and an AI engineering agent.

![Animated tour of bionic: the four-panel IDE, the AI agent editing and verifying a control script, and the SO-ARM100 simulation running deterministically](.github/bionic-intro.gif)

The differentiator is determinism: same script + same seed = a bit-identical run on every machine. A run is reproducible from a URL-sized artifact, and CI can verify simulation behavior with a hash.

Status: **Phase 3 — the parts catalog is live.** MuJoCo (official WASM build) and a sandboxed control script advance in lockstep in a Web Worker; the viewport, file tree, and component tree are live views of the project files. The chat panel is a real engineering agent: bring your own Anthropic API key (stored in your browser, requests go browser-direct to the API) and it edits the control script, patches the robot model (validated by the MuJoCo compiler before committing), runs deterministic simulations, and reads telemetry to verify its work — with a one-click undo checkpoint per turn. The component tree binds simulated components to real parts: `robot.manifest.json` maps actuators, compute, power, and gripper slots to records in a git-native catalog (source-verified specs with provenance, no guessed numbers), with a detail card, one-click alternatives, and a live BOM total. The catalog grows three ways: structured-source importers (the whole Dynamixel X-series is generated from ROBOTIS's own e-Manual data file), the agent researching parts on demand (server-side web search plus a validated `save_part` tool writing project-local records), and hand-curated records. The hardware bridge (Phase 4) comes next. See [DESIGN.md](DESIGN.md) for the full architecture and roadmap.

## Quickstart

```sh
npm install
npm run dev            # open the printed URL (Chromium recommended)
npm run determinism    # headless Node run, verifies the golden state hash
npm run e2e            # browser end-to-end suite (installed Chrome; the agent API is mocked)
```

Edit `main.control.js` in the IDE and press Run (or Cmd+Enter). The `control(t, obs)` callback runs at a fixed 50 Hz of simulated time and returns actuator targets by name.

## How it works

- **Physics**: official [`@mujoco/mujoco`](https://www.npmjs.com/package/@mujoco/mujoco) WebAssembly bindings (Apache-2.0, by Google DeepMind), single-threaded build — no special headers, deterministic stepping.
- **Robot**: plain MJCF (`robot.xml`) — the file you edit is the file the physics executes. Vendor metadata lives in `robot.manifest.json`, a sidecar mapping components to catalog parts, never in the physics file.
- **Parts**: one JSON record per part in `src/catalog/parts/`, validated by `npm run catalog:check` against [catalog/part.schema.json](catalog/part.schema.json). Every spec cites a source; sparse records beat plausible guesses. Vendor importers (`npm run catalog:import:dynamixel`) generate records from structured vendor data, and projects add their own as `part.<id>.json` files — everything stays local and git-diffable, no hosted database.
- **Scripts**: run in a QuickJS-WASM sandbox that sees only sim time and a seeded PRNG. The sim does not advance until your callback returns, and vice versa.
- **Verification**: `harness/run.ts` executes the identical engine in Node and compares a chained FNV-1a hash of the full physics state against `harness/golden.json`.

## License

[Apache-2.0](LICENSE). Contributions welcome under DCO (`git commit -s`).
