# bionic — The AI-Native IDE for Robotic Engineering

**Architecture and design document. Drafted July 2026 from a verified multi-agent research pass (9 research lenses, ~30 fact-check agents against primary sources: repos, npm registry, license files, vendor docs). Every load-bearing claim below was checked against a primary source in June–July 2026; links inline.**

---

## 1. Vision

A web IDE where people build robots with natural language. Four panels:

1. **File tree** — the scripts, robot description, and configs the AI writes. Everything is a plain text file.
2. **Component tree** — the robot's parts (actuation, sensing, compute, power, structure), drillable, with recommendations backed by real part data.
3. **3D simulation viewport** — the robot responds *exactly* as the scripts dictate. Deterministic script-to-sim coupling is the core differentiator.
4. **Chat panel** — an AI agent purpose-built for robotics engineering that edits the files, the robot model, runs simulations, and reads telemetry.

The unifying principle, borrowed from Zoo's text-to-CAD architecture ("everything is code under the hood"): **the file tree, component tree, and 3D viewport are three views of one source of truth — a directory of files where everything authored is human-diffable text** (derived binary assets like meshes are permitted, always with text sidecars describing their source). The agent edits files; the panels render them.

## 2. Is this new? (Landscape, verified July 2026)

Nobody ships this combination, but every pillar has prior art and the space is crowding. Honest framing: *no one has built THIS*, not *no one has tried the category*.

| Who | What they are | What they lack |
|---|---|---|
| [URDF-Studio](https://github.com/OpenLegged/URDF-Studio) (Apache-2.0, v1.0 Mar 2026, pushed weekly) | Browser robot **modeler**: Three.js/React, NL robot generation, motor library, URDF/MJCF/USD export | No scripting IDE, no agent loop, no live deterministic sim. **Closest competitor and pace-setter: repo-to-v1.0 in 4 months.** |
| [Antioch](https://techcrunch.com/2026/04/16/this-simulation-startup-wants-to-be-the-cursor-for-physical-ai/) ($8.5M seed, Apr 2026) | AI-assisted cloud sensor/perception sim for AVs, drones | Validates existing autonomy stacks; doesn't build robots. Owns the adjacent brand — position against it explicitly. |
| [Genesis](https://github.com/Genesis-Embodied-AI/Genesis) (Apache-2.0, 29.5k stars) | Fast multi-physics engine | The NL "generative robotics framework" announced Dec 2024 **still hasn't shipped** (July 2026). Cautionary tale: don't launch on the promise of the generative layer. |
| Zoo/KittyCAD, Adam (YC W25) | Text-to-CAD agents | Parts, not robots. Prove the chat-to-physical-design interaction model and code-as-artifact moat. |
| [Text2Robot](https://github.com/generalroboticslab/Text2Robot) (Duke, Apache-2.0) | Academic text→walking quadruped pipeline | Research-grade, quadrupeds only, never productized. Minable. |
| Viam, Foxglove, The Construct, Intrinsic Flowstate | Operate/observe/educate on existing robots | None create robots; none couple an agent to a deterministic sim. |
| [LeRobot](https://github.com/huggingface/lerobot) (Apache-2.0, 25k stars, very active) | Robot learning runtime + open hardware ecosystem, 58k+ community datasets | Not an IDE. **Best evidence of demand and the natural ecosystem to plug into.** |

Assessment from the research: the window for an open-source general-purpose AI robotics IDE is genuinely open, but likely **6–18 months**. The counter-positioning that a funded startup can't cheaply copy: free, static, local-first, deterministic, Apache-2.0-forever.

## 3. The stack (decisions)

### 3.1 Robot representation: MJCF is the native source of truth

- **MJCF** (MuJoCo XML) is what the agent reads/writes and the sim executes — zero lossy conversion between the artifact and the physics. It natively models actuators, sensors, tendons, and closed kinematic loops (URDF can express none of these), which are exactly the entities the component tree renders. It is plain XML: LLM-diffable, git-friendly.
- **URDF** is a first-class *import* (MuJoCo's compiler ingests URDF directly; [urdf2mjcf](https://github.com/kscalelabs/urdf2mjcf) for edge cases) and a lossy *export* for ROS users. [gkjohnson/urdf-loaders](https://github.com/gkjohnson/urdf-loaders) (Apache-2.0, active) gives instant kinematic preview of imports.
- **USD**: watch, don't adopt. It's the industry trajectory (Newton, Isaac) but a composition system with binary crates, hostile to agent text-edits; web runtime immature (OpenUSD WASM only landed v26.03). Offer USD export later via Newton's converters. SDFormat: optional export only.
- **Sidecar manifest** (JSON/YAML) carries what physics files shouldn't: vendor part metadata, SKUs, prices, recommendations — referencing MJCF element names. This mirrors the emerging "URDF + sidecar" pattern (Extended URDF, URDD) and keeps the MJCF valid for any MuJoCo consumer.

### 3.2 Simulation: MuJoCo WASM + three.js

The decisive 2026 fact: **Google DeepMind ships official MuJoCo WebAssembly/TypeScript bindings** — npm [`@mujoco/mujoco`](https://registry.npmjs.org/@mujoco%2Fmujoco), Apache-2.0, v3.10.0 (June 2026), versions tracking core MuJoCo ([wasm/README](https://github.com/google-deepmind/mujoco/blob/main/wasm/README.md)). Best-in-class articulated dynamics, contacts, actuator/torque-limit semantics, documented deterministic pipeline, loads MJCF and URDF. A public Google demo already wires Gemini → MuJoCo WASM → three.js in-browser.

- **Render layer: three.js** (+ react-three-fiber, which we already use). Every MuJoCo-in-browser precedent uses it. Gotcha: MuJoCo is Z-up, three.js is Y-up.
- **Default to the single-threaded build** — works everywhere, no COOP/COEP headers, deterministic. The `/mt` build (SharedArrayBuffer) is an opt-in that may break bit-reproducibility.
- **Known WIP caveats** (pin versions): mjspec procedural-editing bindings untested, Windows dev experimental, explicit `.delete()` memory management.
- **Contingency**: [`@dimforge/rapier3d-deterministic`](https://rapier.rs/docs/user_guides/rust/determinism/) (Apache-2.0) — the only alternative with a published bit-level cross-platform-deterministic build plus multibody joints. Held as a fallback, **not** a co-equal backend: do not build a physics-abstraction layer in v1; MJCF/actuator semantics *are* MuJoCo's value.
- **Fidelity ladder, near-zero rewrite because everything speaks MJCF**: browser WASM → headless server MuJoCo (long rollouts, CI) → [MuJoCo-Warp](https://github.com/google-deepmind/mujoco_warp) / [Newton 1.0](https://github.com/newton-physics/newton) (GPU; Linux Foundation, NVIDIA+DeepMind+Disney) → Genesis/Isaac Lab for RL at scale. Ruled out for core: cannon-es (dead), ammo.js (legacy), Babylon+Havok (closed-source physics binary), Jolt (game semantics), PhysX WASM (single-maintainer bindings).

### 3.3 Script runtime: lockstep in one worker (the differentiator, engineered)

The lesson from ROS/Gazebo (not deterministic by default; PX4 had to bolt on "lockstep") and game netcode: **own the loop**. Sim must not advance until the script's callback returns, and vice versa.

- **Physics and the script sandbox run in the SAME Web Worker.** Per control tick: call user callback → write `mjData.ctrl` → `mj_step` × decimation → publish state. Main thread only renders (interpolated), so sim can also run faster-than-realtime headless.
- **Control API shape** — the one every incumbent converges on (Webots `robot.step`, MuJoCo `mjcb_control`, Isaac Lab decimation, ros2_control read/update/write):
  ```python
  def control(t: float, obs: Observation) -> Action
  ```
  fixed `control_dt = decimation × physics_dt` (e.g. 20ms over 2ms), zero-order hold across substeps, plus an advanced `while sim.step():` escape hatch. `Observation`/`Action` are named feature dicts **generated from the component tree** — each actuator/sensor node contributes fields. One machine-readable robot interface keeps script, sim binding, and future firmware binding in agreement.
- **Languages, two tiers**: Python via [Pyodide](https://github.com/pyodide/pyodide) (MPL-2.0, active; numpy/scipy/casadi/clarabel included; ~4–5s cold start hidden behind IDE boot) as the roboticist default; JS/TS via [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten) (MIT, ~500KB, memory limits + interrupt-deadline kill) as the hard-sandboxed fast path. Pyodide has no interrupt-kill equivalent, so a **main-thread watchdog terminates a hung worker and restarts it from the last state snapshot** (the same snapshots that power replay — a runaway script must not destroy the live sim). Don't plan around ShadowRealm (still Stage 2.7). No WebContainers (commercial license, wrong tool).
- **Determinism contract**: (1) fixed physics_dt, never frame-scaled; (2) engine **and script-runtime (Pyodide/QuickJS) versions** pinned per project in the lockfile (bit-exactness breaks across MuJoCo versions; Pyodide/scipy results are deterministic per-build only), solver iterations fixed; (3) seeded PRNG injected into the sandbox — `Math.random`/`Date.now`/`performance.now` frozen, sim time is the only clock scripts see; (4) **replay = model hash + initial state snapshot + seed + ordered event log**, applied on tick boundaries — a URL-sized exact reproduction of any run; (5) periodic state checksums (hash MjData incl. `qacc_warmstart`) in CI to catch regressions.
- **Sim-to-real is a backend swap**: a `RobotBackend` with LeRobot's exact semantics — `connect()` / `get_observation() -> dict` / `send_action(dict)` — implemented by (a) SimBackend (MuJoCo WASM), (b) SerialBackend (Web Serial to ESP32/Feetech bus; esptool-js flashing from the page — our existing `useDataBridge` code seeds this), (c) RosBackend (rosbridge / micro-ROS) later.

### 3.4 Kinematics and planning

- **v1, fully client-side**: damped-least-squares differential IK in TypeScript on MuJoCo's exposed Jacobians (`mj_jacBody`/`mj_jacSite` — the WASM bindings ship *no* IK), exposed to scripts as `move_to(pose)`/`servo_to(pose)`. Deterministic, dependency-free, a few hundred lines. In-house trapezoidal + jerk-limited S-curve trajectory generator sampled exactly at physics_dt.
- **Upgrade path**: port [mink](https://github.com/kevinzakka/mink)'s QP formulation (Apache-2.0; can't run in Pyodide — no mujoco wasm wheel) solved with Clarabel (Apache-2.0, already in Pyodide); avoid the LGPL qpsolvers wrapper in core. Ruckig-class trajectories later by compiling its MIT community core to WASM ourselves — never its cloud waypoint API.
- **Deferred: sampling-based planning.** When added: [VAMP](https://github.com/KavrakiLab/vamp) (Apache-2.0, compiles to WASM, deterministic Halton sampling) for curated catalog robots (needs per-robot precompilation); a stateless server service (Drake BSD-3 default; cuRobo now Apache-2.0 on GPU) for arbitrary robots. **Hard rule: planners return persisted trajectory artifacts; replay executes trajectories, never re-plans.** Viewport pose gizmos: [closed-chain-ik-js](https://github.com/gkjohnson/closed-chain-ik-js) (Apache-2.0, JPL-proven; pin it, pre-1.0).

### 3.5 Component tree and parts database

> **December 2026:** the parts list is now the centre of the product, not a side panel. Each body, motor, sensor, controller and supply is a slot with a state (open, buy, can't get, make, have), and parts drive the sim as described below: a motor's stall torque and mass from its record become the joint's limits. See `src/core/bom`.

No single source of truth exists — this is an open niche (LeRobotDepot is unstructured markdown; servodatabase is structured but hobby-servo-only; none is parametric or sim-aware). **Nobody has built the structured, parametric, sim-aware component database; it's a moat if we do.** Federate four source types:

1. **Open robot BOMs as ground truth**: SO-ARM100/SO-101 (Apache-2.0, ~$122 arm, Feetech STS3215-based — the LeRobot standard), Berkeley Humanoid Lite (MIT/CC-BY-SA, itemized $4,312 BOM, ships URDF/MJCF/USD), Stanford Pupper v3 (~$1,000), Open Dynamic Robot Initiative (BSD-3), archived K-Bot (hardware CERN-OHL-S, software **GPLv3** — reference, don't vendor). ~200–400 battle-tested parts across every facet.
2. **Vendor spec pages**: ROBOTIS eManual is best-in-class (full control tables, torque-speed data per servo) — scrape with per-field provenance.
3. **Distributor APIs** for the electronics subset: Nexar/Octopart GraphQL (free tier now ~100 matched parts/month — Evaluation plan) and DigiKey Product Information V4 (OAuth2, royalty-free). Robotics-specialty vendors (Feetech, CubeMars, mjbots) aren't in distributor indexes: vendor scrapers + manual curation with a staleness field.
4. **Robot model libraries**: [MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie) (70+ curated MJCF models; per-directory permissive licenses — vendor with LICENSE files preserved, verify at ingest), plus the [robot_descriptions.py](https://github.com/robot-descriptions/robot_descriptions.py) pattern for the long tail: ship a CC0 index with license metadata, fetch from canonical upstreams on demand, cache; hard-block GPL/restricted models from being vendored.

**Schema decisions:**
- Pragmatic **5-facet taxonomy**: actuation, sensing, compute, power, structure (2–3 subcategory levels). ISO 8373 / IEEE 1872 CORA are optional term-alignment annotations only — the ontologies are too abstract to be the backbone.
- Model **two actuation composition patterns**: integrated actuator (Dynamixel, STS3215, CubeMars QDD) vs. assembly (motor + driver + encoder + gearbox, Berkeley-Humanoid-Lite-style) with compatibility edges (bus protocol, voltage, mounting, shaft interface).
- **Every part record carries simulation-grade parameters as first-class fields** (torque-speed curve, gear ratio, backlash, encoder resolution, mass, Kv/Kt, control modes) plus an asset bundle (datasheet URL, mesh, MJCF joint/actuator fragment). This is what makes the component tree *drive the sim* instead of being a shopping list.
- **Git-native**: one JSON/YAML file per part, JSON Schema validation, community PRs (LeRobotDepot's energy, structured), compiled to a queryable index at build time. Track vendor viability and driver license/maintenance as schema fields (K-Scale's Nov 2025 shutdown; ODrive's new hardware went closed — prefer moteus, Apache-2.0 and active).
- Ecosystem tiers for recommendations: entry (STS3215 ~$15, ESP32/RPi, AS5600, OAK-D Lite), mid (Dynamixel X, moteus, RPi 5/Orin Nano Super, Livox Mid-360, RealSense D4xx), high (QDD actuators, Jetson AGX Thor, tactile).

### 3.6 Structure and custom geometry

> **December 2026, shipped:** code-CAD on Manifold rather than OCCT. A part script (QuickJS, same sandbox as control scripts) returns a tree of solids, Manifold builds the mesh, and named parameters become sliders. That is the CADAM pattern below, at 230 KB gzipped instead of OCCT's many megabytes. What it gives up: true fillets and STEP. OCCT stays the plan for those, behind the same `source` slot.

Four-slot part record for "structure" components, decided now so v1 primitives, v2 code-CAD, and v3 text-to-CAD fill the same slots without a rewrite:

1. **source** — `{kind: primitive | mesh-import | code-cad | text-to-mesh, script + named parameters + generator version}` (sidecar file)
2. **visual mesh** (baked STL/OBJ in the project FS)
3. **collision set** (convex hulls + decomposition params)
4. **inertial** (mass/density, computed inertia, method)

- **v1**: primitives + imported catalog meshes; MuJoCo's own compiler computes exact mesh inertia (`inertia="exact"`); [Manifold](https://github.com/elalish/manifold) (Apache-2.0, official npm WASM) for repair/booleans; meshoptimizer for LOD; ship pre-decomposed hulls with catalog assets.
- **Known gap**: no WASM convex decomposition exists. [CoACD](https://github.com/SarahWeiii/CoACD) (MIT, active) has no published WASM port — compiling it is both our dependency risk and a high-visibility OSS contribution. Interim: vhacd-js (stale) or a stateless geometry service. Never ship a concave visual mesh as its own collision geom.
- **v2**: OCCT B-rep for agent-written parametric parts — build123d on [OCP.wasm](https://github.com/Yeicor/OCP.wasm) (MIT, Pyodide) primary, [Replicad](https://github.com/sgenoud/replicad) (MIT, TS) fallback; gives fillets and STEP export. CadQuery-style Python is where 2025–26 text-to-CAD research concentrates. OpenSCAD WASM only as an optional import engine (GPL-2.0, mesh-only). Steal CADAM's pattern: agent emits script + named parameters, UI renders sliders, re-run without re-invoking the LLM.
- **v3**: text-to-CAD/mesh as pluggable cloud generators (Zoo API — metered, free-tier data may train their models, surface that; Meshy/Tripo) with a mandatory repair gate (Manifold check → decimate → decompose → exact inertia) before anything attaches to the robot. Store prompt + provider + seed in the source slot.
- Ruled out: Fornjot (project declared over), Zoo's KCL runtime as a kernel (engine is hosted/proprietary; its MIT app is a UX reference), JSCAD as primary CSG.

### 3.7 The AI agent

The research confirms the gap: robotics agents (ROSA, RAI) operate robots but don't write code; coding agents (Cline, OpenHands, aider) write code but know nothing of sims. **Nothing combines coding-agent file editing with deterministic robot simulation — that's the defensible territory.**

- **Spine: OpenHands-style event stream.** Every action (edit, sim run) and observation (diff, telemetry frame, validation error) is a typed event over websocket/in-page bus. Chat, file tree, component tree, and viewport consume one stream; sessions are replayable — reinforcing the determinism story.
- **December 2026:** the tool list grew from five to eleven, and a keyless built-in guide uses the same ones. The reason for "exactly five" (the tree and the sim must not desync) still holds: every tool that touches parts goes through `src/core/project/ops.ts`.
- **Exactly five tools** (original decision), all returning structured observations:
  1. `edit_file` — aider-style search/replace or unified diff, per-model fallbacks
  2. `edit_robot_model` — **schema-validated structured patch** against MJCF/manifest, never free text, so the component tree and sim can't desync
  3. `run_sim(seed, duration, script)` — deterministic given seed + script + model hash
  4. `read_telemetry(query)` — over the recorded trace of the last run
  5. `query_robot` — ROSA-style introspection of components, interfaces, limits
- **Script-generation contract** (Code as Policies' validated lesson): the agent writes against the small, typed, documented control API from §3.3 — not free-form robot code. Feed it an aider-style **"robot map"**: compact graph-ranked summary of component tree + API signatures, not raw files.
- **Checkpoints** (Cline's model, widened): shadow-git commit after every tool call capturing **code + robot model + sim seed/state together** — "rewind the robot" is one click. Plan/Act gating before the agent may mutate the robot model.
- **December 2026:** the plan people already pay for now comes first, the API key last. ChatGPT plans run inside the app through the local host; Claude plans drive it over MCP. See "Rules about AI plans" in CLAUDE.md for why the two differ.
- **December 2026:** what stands around the robot is its own file, `scene.xml`, which includes `robot.xml`. The robot never knows about its surroundings, so either can be swapped, and a scene may not set physics options. One tool, `edit_environment`, edits it for every agent; the result is compiled before it is saved.
- **Pluggable LLM harness.** Do not hard-depend on the Claude Agent SDK (TypeScript SDK is under Anthropic Commercial ToS, not OSI); emulate its hooks (PreToolUse validation denying constraint-violating edits) and subagents (a sim-analysis subagent reads telemetry without bloating main context) in our own Apache-2.0 loop. BYOK browser-direct works day one for Anthropic (`anthropic-dangerous-direct-browser-access`) and Gemini; OpenAI-compatible providers need the stateless proxy (§3.8).
- **Learned policies (VLAs)** — openpi, GR00T via LeRobot's interface — are an optional "learned skill" node type scripts can invoke, explicitly flagged non-deterministic (pin checkpoint hash + seed). Not the core control path.

### 3.8 Deployment, persistence, collaboration

- **Static-first, local-first** (JupyterLite/marimo precedent): agent loop, script execution, and physics all run client-side. Near-zero hosting cost; offline-capable; maximal community trust. **No server sandboxes in v1** — the agent only edits files and runs sims, which the browser already sandboxes.
- **One tiny stateless edge worker**, two duties: LLM passthrough for CORS-blocked providers, and git smart-HTTP CORS proxy (GitHub doesn't send CORS headers).
- **Persistence**: project = plain directory of text files. OPFS default store behind a pluggable fs layer + [isomorphic-git](https://github.com/isomorphic-git/isomorphic-git) (active, v1.38.6 June 2026) to any git remote. File System Access "open local folder" is a Chromium-only enhancement (Safari/Firefox ship only OPFS), never a requirement. **Hard rule: all authored state is human-diffable text; binary files are allowed only as derived assets (meshes, textures) with a text sidecar recording their source — no opaque project state.**
- **Collaboration v1: git is the collab layer** (branches/PRs) plus deterministic replay URLs (the full §3.3 artifact: model hash + initial state snapshot + seed + event log) covering the dominant robotics review workflow — "look at this behavior" — without CRDT machinery. Live co-editing later follows VS Code Live Share's host-authoritative model; a Yjs multiplayer workspace is a hosted-cloud-tier feature, synced at domain granularity (Figma's lesson), not a generic CRDT.
- **Headless CI**: a Node runner executing the exact same MuJoCo WASM + sandbox — sim tests in GitHub Actions, bit-identical to the viewport. This turns determinism into a product surface no competitor offers.

### 3.9 License and governance

- **Apache-2.0 core** — the uncontested norm across every dependency and peer (MuJoCo, LeRobot, Cline, URDF-Studio), with the patent grant robotics needs. No AGPL (contribution chill at day one), no BSL/FSL (Terraform→OpenTofu fork precedent).
- **DCO, not CLA** (OpenStack's 2025 direction). This deliberately burns the relicensing bridge — a credible "Apache-2.0 forever" commitment funded competitors can't match.
- **Monetization structure** (OpenHands precedent, proven at 74k stars): permissive core + clearly-bounded `cloud/` or `enterprise/` directory under a commercial license in the same monorepo (collab server, GPU training orchestration, SSO/RBAC). Register the trademark early — with a permissive core, brand + hosted cloud are the moat. Antioch's raise confirms cloud sim/GPU is where paying customers are; that sits *on top of* the free static core, never inside it.

## 4. What carries over from the current codebase

The existing app (~1,800 lines) is a wearable-telemetry dashboard; the architecture does not carry, but:

- `src/hooks/useDataBridge.ts` — Web Serial + Web Bluetooth handling, packet parsing, recording. Seeds the **SerialBackend** hardware path (§3.3).
- react-three-fiber + drei viewport experience carries directly into the new sim viewport.
- `templates/` (ESP32/Arduino) seed the future firmware-bridge story.
- Charts/gait analytics UI patterns may return later as the telemetry panel.

Recommendation: start a fresh `app/` (or fresh repo layout) rather than refactoring — keep the old dashboard in a branch for reference.

## 5. Roadmap — ship the deterministic loop first

> The current roadmap is [ROADMAP.md](ROADMAP.md). This section is the original July 2026 plan.

Genesis's unshipped generative layer is the anti-pattern. Narrow scope first, agent second, generation third.

**Phase 0 — Foundation (repo hygiene)**
Monorepo layout with `core/` (Apache-2.0) boundary drawn for a future `cloud/`. DCO, license headers, trademark check. Static hosting with the COOP/COEP decision made (default: not required; single-threaded MuJoCo).

**Phase 1 — The differentiator, on one robot class (v0.1)**
SO-ARM-class arm (SO-101 MJCF from the LeRobot ecosystem) + a Menagerie scene loaded in MuJoCo WASM + three.js. Fixed-timestep worker loop, `control(t, obs)` in sandboxed JS (QuickJS), file tree over OPFS, replay files (model hash + initial state snapshot + seed + event log), DLS `move_to`, and a minimal headless checksum harness (Node, same WASM binary) guarding determinism from day one. **Success criterion: a script drives the arm identically on every machine, and a replay URL reproduces it bit-for-bit.**

**Phase 2 — The agent (v0.2)**
Event-stream loop with the five tools, BYOK (Anthropic/Gemini direct), robot map context, shadow-git checkpoints (code + model + sim state), Plan/Act gating. The demo: "make the arm pick up the cube" → agent edits script → sim shows it.

**Phase 3 — The component tree (v0.3)**
Parts schema + JSON Schema validation, seeded from SO-101 + Berkeley Humanoid Lite + Pupper BOMs; component tree UI bound to MJCF + manifest; Observation/Action schema generated from the tree; Pyodide tier for Python scripts; Menagerie catalog with license-verified ingest.

**Phase 4 — Real hardware + CI (v0.4)**
SerialBackend over Web Serial (Feetech bus / ESP32; esptool-js flashing), LeRobot-compatible backend semantics, Node CI runner ("sim tests in GitHub Actions"), export to LeRobot training as the ecosystem bridge no one else offers.

**Later**: quadrupeds/mobile bases, QP IK, VAMP-WASM planning, build123d code-CAD, CoACD-WASM contribution, text-to-mesh generators, hosted cloud tier.

## 6. Risks and watch items

1. **MuJoCo WASM bindings are officially WIP** — pin versions; mjspec bindings (procedural model editing) untested; until they mature, the host applies the agent's validated structured patches by re-serializing the MJCF itself rather than calling mjspec. Review quarterly.
2. **URDF-Studio's velocity** — repo-to-v1.0 in four months, weekly pushes; expect it to add scripting/sim. Interop with its formats; differentiate on the deterministic loop + agent.
3. **The category window (6–18 months)** — Antioch owns adjacent branding; state bionic's own category ("the AI-native IDE for robotic engineering") in the README with a comparison table now.
4. **Component data staleness** — distributor APIs cover electronics only; specialty actuator vendors need scrapers/curation; every record carries provenance + staleness fields.
5. **Convex decomposition gap** — no WASM CoACD exists; budget the port or accept the server-service interim.
6. **Determinism regressions** — the differentiator dies quietly without checksum tests; that is why the headless harness ships inside Phase 1, not later.
