# TOREVIEW

## Obstacles and environments, 30 December 2026

1. **`scene.xml` is the convention here.** If it exists it is the model that runs, and it includes `robot.xml`.
2. **Robots can't sense obstacles yet.** The guide says so when asked to avoid them. An AI plan can add a rangefinder and rewrite the script.
3. **Limbs now touch obstacles.** They used to pass through everything. Runs on a bare floor are bit-identical to before.
4. **The SO-ARM100 does not fit the maze or the warehouse,** because it starts stretched out. The checks say so.
5. **Default ramps and steps are low** (20 and 24 mm), because the walker falls off anything higher.

## Parts-first rebuild, 29 December 2026

Decisions made while you were asleep. Delete each one as you settle it.

1. **Horn screw circle and shaft position are guesses.** About 14 mm and 12 mm for the STS3215, scaled for other motors. No source I trusted gives them. The app, the build pack and the README all say to measure first.
2. **The STS3215 price ($15) may be low.** I left the record alone. Shops I found list it higher.
3. **Four robot families are generated, not drawn.** Nobody has built one.
4. **The start screen comes first.** Returning visitors go straight to their robot; the old four-panel view is now "Code".
5. **Five new GIFs replace the old one,** in `.github/media/`. `npm run film` makes them again after the interface changes. The one with Claude uses a script that makes the calls, not Claude itself.
6. **AI plans.** ChatGPT signs in inside Bionic (OpenAI's open-source flow, local only). Claude drives Bionic over MCP, because Anthropic does not allow other apps to sign in with a Claude plan. Neither has met a real account yet.
7. **Default model is still `claude-opus-4-8`.** Newer ones exist. I did not switch because the agent was only tested against the mocked API.
8. **Two GitHub workflows.** `ci` runs on push. `pages` publishes the app and only runs when you press the button.
9. **The package is now `@inthepond/bionic`** and still marked private. `bionic` on npm belongs to someone else, so never tell people to run `npx bionic`. Everything moved to devDependencies, because the started app is prebuilt and the host has none.
10. **`design.<id>.*` files now appear in the project.** Old projects open unchanged; their manifest is upgraded when it is next saved.
11. **The logo is settled.** Dekko chose direction A, the b as a printed link, on 30 December. `src/ui/logoShapes.ts` holds the shapes and `npm run brand` redraws every file from them, so a tweak is one file.
12. **The claude.ai page stays private.** Your call, 29 December. The code for it (`claudeHost.ts`) is still there and does nothing anywhere else.

# Earlier notes

Assumptions, interpretation calls, and open questions from the autonomous
build run of 2026-07-09 (phases 2.1 and 4 through 8, commits `a55311a` ..
`22358be`). Review and delete/resolve items as you go.

## Assumptions and interpretation calls

1. **Committing.** CLAUDE.md says commit only when asked. "Keep building,
   you don't need to stop" (in reply to a commit-or-continue question) was
   read as approval for one commit per phase. Nothing was pushed. Say the
   word to squash or rework the seven commits.
2. **"Last phase" scope.** The CLAUDE.md "Next" list was treated as the
   roadmap. Deliberately deferred (now listed as "Next" in CLAUDE.md):
   replay import/viewing in the browser (export + Node verify shipped),
   per-tick CPU budget and `js`-bridge lockdown for the Python sandbox,
   Python syntax highlighting in the editor, `qacc_warmstart` in the state
   checksum, URDF import.
3. **Checkpoint sim snapshots** are tick + state hash, re-derived on
   restore by deterministic fast-forward — not raw state dumps. Cheaper and
   self-verifying, but restore cost grows with tick count (fine at 50 Hz
   for minutes-long runs).
4. **Replay artifacts embed mesh assets as base64** so the Node verifier is
   self-contained; SO-ARM100 replays are ~4 MB. The artifact's `engine`
   field is informational only — verification depends on files, seed,
   decimation, tick count, and the recorded hashes.
5. **Menagerie robot choice: SO-ARM100** (`trs_so_arm100`), because it
   pairs with the Feetech STS3215 already in the parts catalog. Upstream
   files are vendored pristine; only `bionic.robot.xml` is derived (adds
   the determinism options and a floor), recorded in SOURCE.json with the
   pinned commit.
6. **Binary assets** live in OPFS under `assets/`, are excluded from
   checkpoints and the agent's context, and are treated as immutable per
   robot load. The agent cannot edit them (`edit_file` rejects paths
   containing `/`).
7. **Python-tier sandboxing is weaker than the JS tier for now:** no
   per-tick interrupt budget, and Pyodide's `js` bridge module is
   importable by user scripts. Documented in `src/core/sandbox/pySandbox.ts`
   and CLAUDE.md; acceptable for v0 since scripts are the user's own code.
8. **Dependency changes.** `package-lock.json` drifted on `npm install`
   (transitive `@emnapi/*` build tooling only; engine pins untouched,
   golden hashes unchanged). `pyodide` was added `--save-exact` at 314.0.2
   per the determinism contract.

## Open questions

- **E2E scripts:** RESOLVED 2026-07-13 — rebuilt and checked in under
  `harness/e2e/` (`npm run e2e`, six tests, mocked SSE Anthropic API, zero
  tokens). Root-caused a real dev-mode bug along the way: vite's dep
  optimizer discovered `pyodide` on the first Python run and force-reloaded
  the page; now in `optimizeDeps.exclude`.
- **Replay sharing:** next step would be loading `.replay.json` (or a URL
  fragment) back into the IDE. Prioritize that over URDF import / more
  Menagerie robots?
- **Checkpoint UI:** the dedicated one-click "undo last turn" button was
  folded into the collapsible checkpoint list (the last entry is labeled
  "(last turn)"). If the dedicated button was preferred, it is a two-line
  revert in `src/ui/ChatPanel.tsx`.
