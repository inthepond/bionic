<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
    <img src="brand/logo.svg" alt="bionic" height="76">
  </picture>
</h1>

**Describe a robot. Get a working simulation, a list of parts to buy, and files to print the rest.**

Runs on your computer, in your browser. No API key. Bring your ChatGPT or Claude plan if you want an AI to do the work.

![Typing "a small robot dog" builds a walking robot with its parts list. Asking for longer legs rebuilds it.](.github/media/describe.gif)

## Can't buy a part? Change it, or make it.

Every piece of the robot is on the list: something to buy, something to make, or still open. Swap a motor and the printed parts around it change shape to fit, and the simulation gets the new motor's real strength and weight.

![A motor is marked as impossible to get, another is chosen, and the legs and body reshape around it](.github/media/out-of-stock.gif)

Any part opens on its own, even with no robot at all. Move the sliders, save it as 3MF or STL, print it.

![Sliders widen a motor bracket, it turns to its printing position, and it is saved as 3MF](.github/media/design-a-part.gif)

## Put something in its way

Press **Environment**, press a shape, drag it where you want it. Or pick a ready-made place: an obstacle course, a maze, rough ground, a warehouse aisle, a cluttered desk, a living room. Or say it: "two loose crates and a ramp".

![A box is added in front of a rover and dragged aside, then the rover sets off on an obstacle course, then "a maze" is typed and walls appear around it](.github/media/environment.gif)

Everything is solid. Things can be fixed or loose enough to push, floors can be ice or carpet, and the checks run against whatever stands there. The robot does not see obstacles unless its script has a sensor for them.

| Also | |
|---|---|
| **Four robots to start from** | Arm, walker, rover, desk companion. |
| **It checks the design** | Are the motors strong enough, do the voltages match, does each print fit your printer, does it stay upright? |
| **One download to build from** | Shopping list, print files and the project itself in one zip. Open it again in any browser. |

## Run it

```sh
npx -y github:inthepond/bionic
```

It opens in your browser. The first run takes a minute or two to build. From a clone: `npm install`, then `npm start`.

## Use the AI plan you already have

![Claude builds an arm, tests it, swaps the motors and tests it again, while the Bionic window follows](.github/media/ask-in-claude.gif)

The built-in guide needs nothing and knows a short list of requests: build, resize, speed up, swap a motor, change material, put things around the robot, check, cost. It is not an AI and says so. For anything else, bring the AI you already pay for. No API key.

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

![In Code, SPEED changes from 1 to 2 and the arm moves twice as fast](.github/media/code.gif)

| File | What it is |
|---|---|
| `robot.xml` | The robot in [MJCF](https://mujoco.readthedocs.io/en/stable/XMLreference.html). The file you edit is the file the physics runs. |
| `scene.xml` | What stands around the robot, in the same format. Delete it and the floor is bare again. |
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
npm run test:environments   # obstacles, ready-made places, every robot in each
npm run catalog:check   # every part record against its schema
npm run e2e             # the real app in Chrome, no tokens spent
npm run build && npm run test:host   # ChatGPT sign-in and MCP, against stand-ins
```

The films above come from the real app: `npm run build && npm run film`. Waiting is shortened, and in the Claude one a script makes the calls Claude would. The logo is a robot part, and comes as a [keyring to print](brand/keyring.3mf). All its files are in [`brand/`](brand).

What comes next is in [ROADMAP.md](ROADMAP.md), how it is built is in [DESIGN.md](DESIGN.md). Adding a part to the catalog is one JSON file with its sources: see `src/catalog/parts/`.

[Apache-2.0](LICENSE). Contributions welcome under DCO (`git commit -s`).
