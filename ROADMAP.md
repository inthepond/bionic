# Roadmap

The aim: anyone can go from an idea to a robot on their desk, and the parts list is the thing that gets them there.

## Where it stands

| Step | Today | Missing |
|---|---|---|
| **Describe it** | Four robot types from plain words. Anything else on a ChatGPT or Claude plan you already have. | A try-out for people with no plan |
| **See it move** | Deterministic simulation, checked by hash. Obstacles and six ready-made places, by hand or in plain words | Better walking, robots that sense what is in the way, tasks with a score |
| **Source it** | 52 real parts with sources, 6 with prices | Live prices and stock, more makers |
| **Make it** | Any piece as an editable part, 3MF and STL | STEP files, stress check, prints that need less support |
| **Check it** | Motors, voltage, print bed, balance | Cable and screw fit, heat, battery life |
| **Build it** | One zip with everything to buy and print | Assembly steps, screw list, wiring |
| **Run it for real** | Not started | The bridge to real motors |

## Next, in order

1. **Build one.** Print the desk arm, bolt in real STS3215 motors, and correct the horn screw circle and shaft position in the templates. Until this is done the files are unproven.
2. **A real sign-in.** Try *Continue with ChatGPT* and the Claude Desktop extension with real accounts. Both are built to the published rules and tested against stand-ins only.
3. **Shorter installs.** Publish to npm so `npx @inthepond/bionic` starts at once, and attach `bionic.mcpb` to a GitHub release.
4. **Claude on the web and phone, nothing to install.** Today Claude needs the desktop app or Claude Code. A hosted connector would remove that, and needs a server.
5. **A link to try.** Turn on GitHub Pages and run the `pages` workflow. Plans can't be used from a plain web page, so this one has the guide only.
6. **Real motors.** Web Serial to a Feetech bus: read positions, then send the same `control(t, obs)` output the simulation gets.
7. **Assembly steps and a screw list,** generated from the same files, added to the build pack.
8. **Prices and stock.** One adapter per shop, each price stamped with its date. No price beats a stale one.

## Later

- Distance sensors as parts, so a robot can steer around what is in its way. The surroundings are there; the starter scripts are blind to them.
- Hills and scanned rooms. Obstacles are plain shapes today; MuJoCo can take a height map or a mesh.
- More robot types: biped, two arms on a base, pan and tilt for a phone. Each is one function in `src/core/robots/generate.ts`.
- A shared library of parts people have printed and tested, with photos.
- STEP export, which needs a different solid kernel (OpenCascade) beside the current one.
- Export to LeRobot for training.
- URDF import.
- Opening zips made by other tools. Bionic reads its own uncompressed ones only.
