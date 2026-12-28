# bionic

**Describe a robot. Get a working simulation, a list of parts to buy, and files to print the rest.**

Runs on your computer, in your browser. No API key. Bring your ChatGPT or Claude plan if you want an AI to do the work.

![A sentence becomes a walking robot, its motor goes out of stock, and the printed parts reshape around the replacement](.github/bionic.gif)

## What it does

| | |
|---|---|
| **Start from a sentence** | "a small robot dog", "an arm that picks things up". Or pick one of four robots: arm, walker, rover, desk companion. |
| **Every piece is on the list** | Motors, sensors, controller, power supply and every printed part. Each one is something to buy, something to make, or still open. |
| **Can't buy it? Design it.** | Open any part on its own, move the sliders, save it as 3MF or STL. Works for a single part with no robot at all. |
| **Parts change the physics** | Swap a motor and the simulated joint gets its real torque limit and weight, and the prints around it change shape to fit. |
| **It checks the design** | Are the motors strong enough, do the voltages match, does each print fit your printer, does it stay upright? |
| **One download to build from** | Shopping list, print files and the project itself in one zip. Open it again in any browser. |

## Run it

```sh
npx -y github:inthepond/bionic
```

It opens in your browser. The first run takes a minute or two to build. From a clone: `npm install`, then `npm start`.

## Use the AI plan you already have

The built-in guide needs nothing and knows a short list of requests: build, resize, speed up, swap a motor, change material, check, cost. It is not an AI and says so. For anything else, bring the AI you already pay for. No API key.

| You have | Do this once | Then |
|---|---|---|
| **ChatGPT** Plus or Pro | In Bionic, choose *Your ChatGPT plan* and press *Continue with ChatGPT* | Ask in Bionic |
| **Claude** on a Mac or PC | Open `bionic.mcpb` in Claude Desktop and press *Install* | Ask in Claude, watch the Bionic window |
| **Claude Code** | `claude mcp add --scope user bionic -- npx -y github:inthepond/bionic mcp` | Ask in Claude Code, watch the window |
| **Codex** or another app that speaks MCP | `codex mcp add bionic -- npx -y github:inthepond/bionic mcp` | Ask there, watch the window |
| An Anthropic **API key** | In Bionic, choose *An Anthropic API key* | Ask in Bionic, pay per use |

Why two directions? OpenAI lets open-source apps on your own computer use a ChatGPT plan, so that works inside Bionic. Anthropic does not let other apps sign in with a Claude plan, so Claude calls Bionic instead.

Make `bionic.mcpb` with `npm run build && npm run mcpb`. It lands in `release/`.

**What stays private.** Bionic listens on your own computer only. Your ChatGPT sign-in is stored in `~/.bionic`, readable by you alone, and the page never sees it. Bionic never sees your Claude account.

Whoever answers uses the same tools, so every number they report was measured in the simulation a moment earlier. One Undo takes back a whole session of changes.

## Under the surface

Press **Code**. The whole robot is a folder of text files.

| File | What it is |
|---|---|
| `robot.xml` | The robot in [MJCF](https://mujoco.readthedocs.io/en/stable/XMLreference.html). The file you edit is the file the physics runs. |
| `main.control.js` or `.py` | `control(t, obs)`, called 50 times per simulated second. Returns a target for each motor. |
| `design.<id>.js` and `.json` | A part you make: a short script that returns a solid, plus its sliders, material and infill. |
| `robot.manifest.json` | Which real part, or which design, fills each place on the robot. |

A part script looks like this:

```js
var params = {
  length: { label: 'Length', value: 60, min: 20, max: 200, unit: 'mm' },
  screw: { label: 'Screw hole', value: 3.2, min: 2, max: 6, step: 0.1, unit: 'mm' },
};

function build(p, cad) {
  var plate = cad.box([p.length, 30, 4], { center: 'xy', round: 5 });
  var hole = cad.cylinder({ d: p.screw, h: 20, center: true });
  var x = p.length / 2 - 8;
  return cad.subtract(plate, cad.move([x, 0, 0], hole), cad.move([-x, 0, 0], hole));
}
```

**Same script, same seed, same run.** Physics ([MuJoCo](https://www.npmjs.com/package/@mujoco/mujoco) as WebAssembly) and the script advance in lockstep, so a run is bit-identical on every machine, and so is every printed shape. CI checks this with hashes.

## What to be careful about

- Motor pockets come from datasheet case sizes. **The horn screw circle and shaft position are defaults, not measurements.** Print one mount and test it on the real motor first.
- Weights assume your material, wall and infill. Against PrusaSlicer the starter parts came out 5 to 16% high, before support.
- Prices are typical ones on record, not live. Bionic can't see stock.
- Nobody has built one of the four starter robots from these files yet. If you do, please open an issue.

## Working on it

```sh
npm run determinism     # physics and scripts: same hash as last time?
npm run test:parts      # shapes, print files, parts lists, all four robots
npm run catalog:check   # every part record against its schema
npm run e2e             # the real app in Chrome, no tokens spent
npm run build && npm run test:host   # ChatGPT sign-in and MCP, against stand-ins
```

What comes next is in [ROADMAP.md](ROADMAP.md), how it is built is in [DESIGN.md](DESIGN.md). Adding a part to the catalog is one JSON file with its sources: see `src/catalog/parts/`.

[Apache-2.0](LICENSE). Contributions welcome under DCO (`git commit -s`).
