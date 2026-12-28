# Roadmap

The aim: anyone can go from an idea to a robot on their desk, and the parts list is the thing that gets them there.

## Where it stands

| Step | Today | Missing |
|---|---|---|
| **Describe it** | Four robot types from plain words, no key. Anything else through an AI agent with your own key. | An AI trial that needs no key |
| **See it move** | Deterministic simulation, checked by hash | Better walking, tasks to try the robot on |
| **Source it** | 52 real parts with sources, 6 with prices | Live prices and stock, more makers |
| **Make it** | Any piece as an editable part, 3MF and STL | STEP files, stress check, prints that need less support |
| **Check it** | Motors, voltage, print bed, balance | Cable and screw fit, heat, battery life |
| **Build it** | One zip with everything to buy and print | Assembly steps, screw list, wiring |
| **Run it for real** | Not started | The bridge to real motors |

## Next, in order

1. **Build one.** Print the desk arm, bolt in real STS3215 motors, and correct the horn screw circle and shaft position in the templates. Until this is done the files are unproven.
2. **A link to try.** Turn on GitHub Pages and run the `pages` workflow.
3. **AI without a key.** A small proxy with a daily limit per visitor. Needs an owner for the bill.
4. **Real motors.** Web Serial to a Feetech bus: read positions, then send the same `control(t, obs)` output the simulation gets.
5. **Assembly steps and a screw list,** generated from the same files, added to the build pack.
6. **Prices and stock.** One adapter per shop, each price stamped with its date. No price beats a stale one.

## Later

- More robot types: biped, two arms on a base, pan and tilt for a phone. Each is one function in `src/core/robots/generate.ts`.
- A shared library of parts people have printed and tested, with photos.
- STEP export, which needs a different solid kernel (OpenCascade) beside the current one.
- Export to LeRobot for training.
- URDF import.
- Opening zips made by other tools. Bionic reads its own uncompressed ones only.
