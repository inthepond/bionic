# bionic

The AI-native IDE for robotic engineering: a browser IDE where people build robots with natural language. Four panels — file tree, robot component tree, 3D simulation viewport, AI chat agent — that are all views of one source of truth: a directory of human-diffable text files. The core differentiator is **deterministic script-to-sim coupling**: the simulated robot responds exactly as the scripts dictate, bit-reproducibly, on every machine.

**Read `DESIGN.md` before making architectural decisions.** It is the canonical architecture document, synthesized July 2026 from a multi-agent research pass with every load-bearing claim verified against primary sources. This file is the working guide; DESIGN.md is the constitution.

**The parts list is the centre of the product.** Every physical piece of the robot, bought or printed, is a slot on it. A piece nobody sells is designed here, on its own, and saved for printing. Bionic must stay useful with no API key.

## Status

- December 2026, the parts-first rebuild. Start from a sentence with no key (`core/agent/guide.ts`, rules rather than a model, and it says so). Four robot families (`core/robots/generate.ts`). Parts you make (`core/design`): a part script runs in QuickJS, returns a JSON tree of solids, Manifold turns it into a mesh, and the mesh goes to the physics, the viewport and 3MF/STL. Slots and checks (`core/bom`). Build pack, project zip and replay import (`core/pack`, `store.openFromDisk`). Replay import, Python highlighting and a phone layout came with it.

- July 2026: project renamed from `bionic-dash` to `bionic`; old dashboard code deleted (clean slate).
- Phase 1 shipped: deterministic lockstep loop (MuJoCo WASM + QuickJS sandbox in one worker), four-panel IDE, OPFS project store, Node determinism harness with golden hash. Browser and Node verified bit-identical.
- Phase 2 v0 shipped: the agent. BYOK browser-direct Anthropic (`@anthropic-ai/sdk` with `dangerouslyAllowBrowser`; key in localStorage), manual tool loop with the five DESIGN.md tools (`edit_file`, `edit_robot_model` validated by compiling in MuJoCo before commit, `run_sim` via worker fast-forward, `read_telemetry` over a 12k-tick ring buffer, `query_robot`), per-turn file checkpoints with undo, adaptive thinking, cacheable static system-prompt prefix. E2E-verified against a mocked API.
- Phase 3 v0 shipped: the parts catalog. Git-native records in `src/catalog/parts/*.json` with source-verified specs and a provenance line on every record; `catalog/part.schema.json` is the contributor contract, implemented once in `src/catalog/validate.ts` and enforced by `npm run catalog:check`. `robot.manifest.json` (sidecar, never in MJCF) maps `<facet>:<name>` (actuator/compute/power/gripper/sensor) to part ids; the component tree shows part badges, a detail card with specs/sources/alternatives (assign rewrites the manifest), and a BOM strip; `query_robot` returns assignments plus the catalog. E2E-verified in a real browser.
- Phase 3.1 shipped: catalog growth mechanisms. (1) Structured-source importers: `npm run catalog:import:dynamixel` regenerates the whole Dynamixel X-series (33 models) from the e-Manual's own `_data/dxl_x_info.yml`, preserving curated summary/notes/price fields on re-run — the pattern for future vendor importers. (2) Agent research: the chat agent has the Anthropic server-side `web_search` tool (billed per search to the user's key) and a `save_part` tool that validates and writes `part.<id>.json` project files; those merge into the catalog at runtime (a custom id shadows a built-in). (3) Hand-curated records in the power and end-effector facets. The catalog stays git-native and local — no hosted database; if the built-in set outgrows bundling, build a local index from the same JSON files at build time.
- Streaming responses shipped: the agent loop uses `client.messages.stream` (SSE); text deltas stream into the chat bubble via per-block `text` snapshots, server tool calls render on the `contentBlock` event, and the tool loop runs off `stream.finalMessage()`. E2E-verified against a mocked SSE API.
- Phase 4 shipped: checkpoints capture the sim moment (tick + state hash) with the files snapshot; restore rewrites files, rebuilds the sim, fast-forwards to the tick, and verifies the hash reproduces. ChatPanel lists every checkpoint for restore.
- Phase 5 shipped: `bionic-replay` v1 artifact (files + seed/decimation + tick count + chained hashes every 100 ticks; mesh assets base64 when present). Toolbar export re-runs from t=0; `npm run replay -- <file>` verifies headlessly. Chrome-exported artifacts verify bit-for-bit in Node.
- Phase 6 shipped: `src/core/spec/features.ts` derives LeRobot-style Obs/Action feature dicts from the model; exposed as the `robot.spec` sandbox global, the `features` key of query_robot, and an "interface" group in the component tree.
- Phase 7 shipped: Menagerie import. `trs_so_arm100` vendored under `src/assets/robots/` (Apache-2.0, pinned commit in SOURCE.json); engine compiles MJCF through a MuJoCo VFS when binary assets exist; viewport renders real mesh geometry (group-3 collision geoms hidden); OPFS store handles nested paths + binary; toolbar "Load robot" writes files + meshes (checkpointed, undoable).
- Phase 8 shipped: Pyodide script tier (pinned 314.0.2). `project.json "script": "main.control.py"` runs Python under Pyodide in the same lockstep worker via a common `ControlRuntime` interface; seeded random/os.urandom, sim-time clocks, PYTHONHASHSEED=0, per-run namespace isolation. Pyodide runtime files are copied to `/pyodide/` by vite config (gitignored) and imported at runtime through a Function-wrapped import. The harness runs both tiers against goldens; the Python template reproduces the JS checksum exactly.
- Browser E2E suite checked in (`harness/e2e/`, `npm run e2e`): playwright-core drives installed Chrome against a Vite dev server; the Anthropic API is the only mock (scripted SSE via `page.route`, zero tokens). Six tests: boot/OPFS persistence, streaming agent turn (its run_sim tool result must equal the Node golden hash — a browser-vs-Node determinism check), checkpoint restore, replay export verified bit-for-bit by `harness/replay.ts`, SO-ARM100 Menagerie load (mesh replay round-trip included), and Python-tier hash-trail equality with the JS tier. Tests read app state through `window.__bionicStore`, a dev-only handle exposed in `main.tsx`.
- December 2026, plans instead of keys. `host/` is a dependency-free Node server on 127.0.0.1 that serves the built app and does two jobs. (1) `chatgpt.mjs`: OpenAI's "Sign in with ChatGPT" open-source flow, tokens in `~/.bionic`, requests proxied so the page never sees them; the loop is `core/agent/chatgpt.ts`. (2) `mcp.mjs`: an MCP server over stdio; calls travel to the open window over server-sent events and run there through `core/agent/remote.ts`, so the user watches the change happen. `bin/bionic.mjs` starts either. `npm run mcpb` packs the Claude Desktop extension.
- December 2026, obstacles and environments. `scene.xml` holds what stands around the robot and includes `robot.xml`; without it the floor is bare (`core/project/scene.ts`, `modelSource` decides what the engine compiles). Nine shapes (`obstacles.ts`) and six ready-made places (`environments.ts`), edited through one operation, `ops.editEnvironment`, behind the Environment panel, the guide (`core/agent/surroundings.ts`) and the agent's `edit_environment` tool. The robot file never knows about the scene, so either can be swapped.
- Next: see ROADMAP.md. Older open items: replay URLs, per-tick CPU budget and js-bridge lockdown for the py tier, qacc_warmstart in checksums, URDF import.

## Rules about AI plans (checked December 2026)

- **Never add "sign in with Claude".** Anthropic does not permit third-party apps to offer Claude.ai login or to route requests through Free, Pro or Max credentials (code.claude.com/docs/en/legal-and-compliance). Claude plans are used by letting the user's own Claude app call Bionic over MCP. Don't start their Claude Code from inside Bionic either.
- **ChatGPT plans work only from the local host.** The flow is for open-source and locally run apps, needs a 127.0.0.1 callback, and forbids keeping tokens in the browser. A hosted Bionic would have to apply to OpenAI.
- Their wording is fixed: the button says "Continue with ChatGPT", requests show "Using ChatGPT plan", and limits link to "Manage usage".
- Requests need `store: false`, `stream: true`, `input` as a list, and only `response.completed` counts as success.

## Platform decision: browser, no desktop shell

bionic is a **static web app**. No Electron, no Tauri for v1. Rationale:

- Every runtime dependency is browser-native WASM: `@mujoco/mujoco` (physics), QuickJS/Pyodide (script sandboxing), OPFS + isomorphic-git (persistence), Web Serial (hardware, Chromium).
- Static hosting is the strategy, not a convenience: zero hosting cost, offline-capable, replay URLs as the sharing/growth loop, maximal OSS trust (JupyterLite/marimo precedent).
- Desktop shells add a build/signing/update burden with no capability gain today.

If a desktop shell is ever needed (native ROS builds, serial beyond Chromium): prefer **Electron over Tauri** — Electron bundles Chromium (Web Serial, OPFS, SharedArrayBuffer parity with the web app); Tauri uses the system WebView (WKWebView on macOS has no Web Serial), which would fork the platform code. Revisit only when a concrete capability demands it.

## Architecture invariants (summary — details in DESIGN.md)

1. **MJCF is the native robot representation.** The agent reads/writes MJCF; the sim executes the same file. URDF is import/export only. Part/vendor metadata lives in a JSON sidecar manifest, never in the physics file.
2. **Sim = official `@mujoco/mujoco` WASM (single-threaded build) + three.js.** Single-threaded means no COOP/COEP headers required and deterministic stepping. MuJoCo is Z-up, three.js is Y-up — convert at the render boundary only. Pin the engine version; bit-exactness breaks across MuJoCo versions.
3. **Lockstep runtime**: physics and the user-script sandbox run in the SAME Web Worker. Fixed `physics_dt`; `control_dt = decimation × physics_dt`; the sim never advances until the script's `control(t, obs) -> action` returns. Zero-order hold across substeps. Main thread only renders (interpolated).
4. **Determinism contract** (violations are bugs, enforced by checksum tests): fixed dt never frame-scaled; engine and script-runtime versions pinned in the project lockfile; sandbox sees only sim time and a seeded PRNG (`Math.random`/`Date.now`/`performance.now` frozen); replay = model hash + initial state snapshot + seed + ordered event log; state checksums (including `qacc_warmstart`) in CI.
5. **`Observation`/`Action` are named feature dicts generated from the component tree** (LeRobot semantics: `get_observation()`/`send_action()`), so sim-to-real is a `RobotBackend` swap, not a rewrite.
6. **Everything authored is human-diffable text.** Binary files only as derived assets (meshes, textures) with a text sidecar recording their source. Project store is OPFS behind a pluggable fs interface; git is the sync/collab layer.
7. **The agent and the built-in guide share one set of tools** (`core/agent/tools.ts`): the original five (`edit_file`, `edit_robot_model`, `run_sim`, `read_telemetry`, `query_robot`), `save_part`, five for robots and parts (`create_robot`, `choose_part`, `design_part`, `set_sourcing`, `check_robot`), and `edit_environment` for what stands around the robot. The guide has no private powers: if it can do something, so can the agent. Pluggable LLM backends; BYOK browser-direct (Anthropic/Gemini); checkpoints snapshot code + robot model + sim state together.
8. **Parts are code.** `design.<id>.js` plus `design.<id>.json` is the source; `assets/made_<id>.stl` is derived and rebuilt. `core/project/ops.ts` is the only place that changes parts and physics together, so the list, the robot and the prints cannot drift apart.
9. **The physics follows the parts.** Choosing a motor sets its joint's torque limit and weight from the catalog record, and reshapes the printed parts around it.
10. **License: Apache-2.0 + DCO, forever, for the core.** Monetizable server components go in a separate clearly-bounded directory later. No GPL dependencies in the core; verify licenses of vendored robot models per directory at ingest.

## Planned layout

```
bionic/
  DESIGN.md            # canonical architecture (do not casually edit)
  CLAUDE.md            # this file
  catalog/             # part.schema.json — the contributor contract for part records
  src/
    core/              # future extraction target: sim, sandbox, fs, replay (UI-free)
      sim/             # worker, lockstep loop, MJCF scene meta, snapshots
      sandbox/         # QuickJS (JS/TS tier), later Pyodide (Python tier)
      fs/              # pluggable fs: OPFS default, lightning-fs/FSA adapters
      project/         # template files, project.json + robot.manifest.json parsing
      replay/          # replay artifact format + checksums
    catalog/           # parts catalog: types.ts, parts/*.json, Vite glob loader
    ui/                # React panels: FileTree, ComponentTree, Viewport, Chat, Editor
    assets/robots/     # seed MJCF models (license-verified)
  harness/             # Node determinism harness + catalog validator
```

Single npm package for now; the `core/` vs `ui/` boundary is drawn so `core/` can later become a package consumed by both the app and the Node CI harness.

## Working rules for this repo

- **Verify, don't assert.** The `@mujoco/mujoco` WASM bindings, Pyodide 314.x, and several other dependencies postdate model training data. Read the installed package's `.d.ts` and README before writing code against an API. Do not write MuJoCo-WASM code from memory.
- **Determinism is tested, not assumed.** Any change touching `core/sim` or `core/sandbox` must keep the harness checksums green. Never introduce wall-clock time, `Math.random`, unordered iteration, or thread scheduling into the sim path.
- **Agent code follows the claude-api rules.** Manual tool loop with SDK types (`Anthropic.Tool`, `ToolUseBlock`, `ToolResultBlockParam`); all parallel tool results in ONE user message; a failed turn truncates back to `turnStart` (a dangling `tool_use` 400s the next request); adaptive thinking blocks echo back unchanged in history; typed error classes, most-specific first. Default model `claude-opus-4-8`.
- **Browser E2E without spending tokens:** playwright-core + installed Chrome, `page.route('https://api.anthropic.com/**')` with scripted tool_use responses. This exercises the real executor, worker RPC, and OPFS.
- **Ship narrow, real slices** (the Genesis lesson in DESIGN.md §2): a working deterministic loop on one robot class beats a broad promise. Phase 1 success criterion: a script drives the arm identically on every machine, and a replay URL reproduces it bit-for-bit.
- Robot models and parts enter the catalog only with their per-directory LICENSE verified and preserved (Menagerie pattern). GPL-licensed models/parts are referenced, never vendored.
- No emojis anywhere in this repo (code, docs, UI copy, commits).

## Build & run

Vite + React + TypeScript. No special headers needed (single-threaded MuJoCo build).

```sh
npm run dev              # IDE at http://localhost:5173 (Chromium recommended)
npm run build            # tsc -b + vite production build
npm run determinism      # headless Node run of the same engine; verifies harness/golden.json
npm run determinism -- --update   # re-golden after an INTENTIONAL determinism-relevant change
npm run test:parts       # shapes, print files, slots, checks, all four families (--update to re-golden)
npm run test:environments  # every shape, every place under every robot, edits, guide phrases (--update to re-golden, ONLY=guide for one section)
npm run test:host        # after a build: ChatGPT sign-in and MCP end to end, with stand-ins
npm run host:tools       # rewrites host/tools.json after changing a tool
npm run mcpb             # packs release/bionic.mcpb for Claude Desktop
npm run brand            # after a build: redraws every logo file from src/ui/logoShapes.ts
npm run film             # after a build: re-films the README GIFs (needs ffmpeg; gifski looks better)
npm run ascii            # re-films the start screen's text robots after changing a family
npm run catalog:check    # validates every src/catalog/parts/*.json record
npm run catalog:import:dynamixel   # regenerate Dynamixel X-series records from the vendor data file
npm run e2e              # browser E2E suite (installed Chrome, mocked Anthropic API, zero tokens)
npm run e2e -- python    # run only tests whose name matches; E2E_DEBUG=1 for vite/nav logging
```

Phase 1 status (verified July 2026): browser worker and Node harness produce bit-identical state
hashes for the template arm (e.g. tick 130 → `17827378364a4c54` in both). Gotchas already hit:

- `model.actuator_ctrllimited` (and other bool memory views) throw a BindingError in the WASM
  bindings — infer limitedness from `ctrlrange[0] < ctrlrange[1]` instead.
- React StrictMode double-runs effects: boot is single-flighted or concurrent OPFS
  `createWritable()` calls race.
- Headless-Chrome one-shot flags (`--screenshot`, `--dump-dom`) capture at the load event,
  before React effects; drive the app with playwright-core + the installed Chrome instead.
- `mj_id2name` returns heap garbage for unnamed entities; `SimEngine.objName` round-trips
  through `mj_name2id` to validate.
- Fixed grid tracks do not clip their items: `min-width: auto` lets one wide row (e.g. an
  actuator row with a part badge) push a whole column under its neighbor, where later DOM
  paints over it and clicks silently stop landing. Guard columns with `min-width: 0`.
- Vite's dep optimizer discovers `pyodide` on the first Python-tier run and force-reloads the
  page mid-session (dev only, breaks the running sim and any un-debounced file writes) — it is
  pinned in `optimizeDeps.exclude` alongside the emscripten packages; keep it there.

More gotchas, December 2026:

- Slicer facts behind the wording in the studio: `supportNeed` thresholds and the weight estimate were compared with PrusaSlicer 2.7 on all 14 starter parts. Redo that when changing `printTurn` or the mass estimate.
- Effort is the average over one control tick (20 ms). Per-step peaks are contact spikes and would condemn every motor.
- Robots start from rest and ease into motion. A script that jumps to its first target saturates the motors and fails its own check.
- MuJoCo skips contacts between two fixed bodies, so a post inside an arm's fixed base reports nothing. Start clashes are found with `mj_geomDistance` instead (`engine.startState`).
- Contact friction is the larger of the two geoms unless one has `priority`, so a slippery patch of floor needs `priority="1"`.
- Robot limbs carry `contype="2"` and obstacles `conaffinity="3"`: limbs ignore the robot and the floor but are stopped by obstacles. On a bare floor runs are bit-identical to before.
- A shape is only edited as a shape while its text is exactly what `renderObstacle` writes. Change it by hand and it is left alone except for place and turn.
- `base: './'` in the vite config: the app must run from any folder (GitHub Pages, a claude.ai page). Never write an absolute asset path.
- Browser storage can be missing. `core/fs/stores.ts` falls back from OPFS to IndexedDB to memory; read preferences through `prefs`.
- `claudeHost.ts` only does something when the app is published as a claude.ai page with the `sample` capability. Everywhere else it resolves to null.

The look: Build is the surface (bone and pale water), Code is deep water (`data-depth="deep"`). Colour shows state, never a score: rust is undecided, teal is made, slate is bought. Parts are drawn as text from their real geometry. Fraunces for names, Schibsted Grotesk for reading, Spline Sans Mono for values. Copy is plain, short, and has no em dashes.

Catalog rules: every spec value in `src/catalog/parts/*.json` must be verifiable against the
record's `sources`, with a `provenance` line saying when/against what it was verified. Sparse
records are correct; plausible-but-unverified numbers (and guessed prices) are bugs. The
research digest has already been caught wrong twice (Dynamixel torque, Mid-360 min range) —
always re-verify against the vendor page before adding numbers. Prefer structured vendor data
over hand-typing: the Dynamixel importer reads the e-Manual's Jekyll data YAML (note: it
patches one upstream typo'd alias before parsing). Projects extend the catalog with flat
`part.<id>.json` files (agent `save_part` tool or by hand), validated by the same
`src/catalog/validate.ts` and merged at runtime. The agent's `web_search` is the server-side
Anthropic tool — variant chosen per model in `webSearchToolFor`; handle `pause_turn` by
resending the conversation.
