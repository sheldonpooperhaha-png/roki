# Wobble Brawl Online Implementation Plan

> **For agentic workers:** Work through the tasks in order. Each task ends with a passing test run. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let signed-in ROKI players fight Wobble Brawl online in rooms of up to 4 humans, with NPCs filling the rest, using the same rules as the current game.

**Spec:** `docs/superpowers/specs/2026-12-03-wobble-brawl-online-design.md`

**Architecture:** The fight simulation moves out of the browser file into a shared module, `public/games/wobble-brawl/sim.js`. The browser and a new server room runner (`src/wobble-online.js`, using `matter-js` 0.20.0 from npm) both load it. The server runs each room at 60 Hz and sends snapshots at 20 Hz over WebSocket. Browsers send only button presses, predict their own fighter, and interpolate the others.

**Tech Stack:** Node (ESM), Fastify, `ws`, Matter.js 0.20.0, Playwright tests in `scratchpad/ui` (the existing 14 Wobble Brawl suites).

## Global Constraints

- Physics version: `matter-js` 0.20.0 on both client and server.
- Step: `STEP = 1000 / 60` ms, with at most 4 steps per frame on the client; the server runs one step per tick.
- Snapshots: 20 Hz. Positions rounded to whole pixels.
- Max humans per room: 4. Room codes: 4 letters, no 0, O, 1, or I.
- Empty room removed after 60 seconds. Disconnected seat held for 30 seconds.
- Only signed-in ROKI accounts can open the socket (same cookie check as chat).
- Single-screen game behavior must not change. All 14 existing suites pass after each task.

## Coupling inventory (done, Task 1)

Measured in `public/games/wobble-brawl/game.js` (2554 lines):

| Coupling | Count | What it does | How the sim will handle it |
|---|---|---|---|
| `sfx.*` calls | 14 | Plays sounds on hits, jumps, and KOs | Sim emits an event; browser plays the sound |
| `audio()` | 11 | Starts or resumes the audio context | Browser only |
| `popups.push` | 12 | Floating text such as "BLOCK!" | Sim emits an event; browser draws it |
| `burst`, `particles`, `shake`, `hitStop`, `slowmo` | 19 | Visual effects | Sim emits events; browser animates them |
| DOM (`$()`, `document`, `screens`, `show`, storage) | 59 | Menus, screens, saves | Stays in the browser, not in the sim |
| Save and coins (`save.coins`, `persist`) | 11 | Coin reward and shop state | Sim reports the result; browser saves |
| Canvas and `ctx` | 264 | Drawing | Stays in the browser |

Ruling: the sim may call `emit(name, data)`. In the browser, `emit` maps to the existing sound, popup, and effect code. On the server, `emit` only collects events to send to clients. This keeps behavior identical and keeps drawing and audio out of the server.

---

## Task 2: Extract the simulation into `sim.js` (no behavior change)

**Files:**
- Create: `public/games/wobble-brawl/sim.js`
- Modify: `public/games/wobble-brawl/game.js`
- Test: the 14 existing suites in `scratchpad/ui` (`run-wb.sh`, `run-wb5.sh` to `run-wb17.sh`)

**Interfaces:**
- Produces: `WBSim.create({ emit, rand, random })` returns `{ startLevel, tick, fighters, enemies, humans, weapons, state, level, ... }`. `WBSim` is a global in the browser and a `module.exports` / ESM export on the server.
- Consumes: `window.Matter` in the browser; `import Matter from "matter-js"` on the server.

- [ ] **Step 1: Write a failing test for the emit seam**

Add a test hook `window.__wobbleBrawl.events()` that returns the list of events emitted since the last call. Write a new suite `wb18.js`-style test (`wb19.js`) that starts level 1, places a fighter, lands a hit with `hit`, and expects a `hit` event in the list.

Run: `bash run-wb19.sh`
Expected: FAIL with `events is not a function`.

- [ ] **Step 2: Add the emit seam to the current file**

Replace the direct `sfx.*`, `popups.push`, and `burst(...)` calls inside the simulation functions with `emit("hit", {...})`, `emit("popup", {...})`, and so on. Keep the browser's existing handlers mapped onto those event names.

Run: `bash run-wb19.sh`
Expected: PASS. Then run the 14 existing suites: all PASS.

- [ ] **Step 3: Move the pure simulation code into `sim.js`**

Move constants, helpers, the `WEAPONS`, `SKINS`, `TYPES`, `ARENAS` tables, fighter and weapon creation, `control`, `humanInput`, `enemyThink`, `tick`, `hurt`, `strike`, abilities, orbs, and mirror logic into `sim.js`. Leave drawing, audio, DOM, and save code in `game.js`.

Run: all 15 suites.
Expected: all PASS.

- [ ] **Step 4: Commit**

```bash
git add public/games/wobble-brawl/sim.js public/games/wobble-brawl/game.js
git commit -m "Wobble Brawl: move the fight simulation into sim.js (no behavior change)"
```

## Task 3: Run the simulation headless on Node

**Files:**
- Modify: `package.json` (add `matter-js@0.20.0`)
- Create: `src/wobble-sim-node.js` (loads `sim.js` with Matter from npm)
- Test: `scratchpad/ui/node-sim.mjs`

- [ ] **Step 1: Write a failing test**

Create a Node script that creates a sim with two fighters and steps it 120 times. Expect a fighter's position to change and no exception to be thrown.

Run: `node scratchpad/ui/node-sim.mjs`
Expected: FAIL, the module is missing.

- [ ] **Step 2: Add `matter-js@0.20.0` and the loader**

Run: `pnpm add matter-js@0.20.0`, then implement `src/wobble-sim-node.js`.

Run: `node scratchpad/ui/node-sim.mjs`
Expected: PASS.

- [ ] **Step 3: Commit**

## Task 4: Room server (no network clients yet)

**Files:**
- Create: `src/wobble-online.js` (rooms, codes, seats, tick loop, snapshots)
- Modify: `src/index.js` (attach the upgrade for `/games/wobble-brawl/ws`, same cookie check as chat)
- Test: `scratchpad/ui/room-unit.mjs`

**Interfaces:**
- Produces: `createRooms({ maxRooms, sendEvery })` with `create(host)`, `join(code, user)`, `leave(code, user)`, `setPreset(code, preset)`, `start(code)`, and `tick()`.
- Consumes: `wobble-sim-node.js` from Task 3.

- [ ] **Step 1: Write failing unit tests**
  - Codes are 4 letters with no 0, O, 1, or I.
  - Room with 4 humans is full; a fifth join is refused.
  - A room with no humans for 60 seconds is removed.
  - A preset of `3v1` gives 3 human seats and 1 NPC side.

Run: `node scratchpad/ui/room-unit.mjs`
Expected: FAIL.

- [ ] **Step 2: Implement rooms and seats until the tests pass**

- [ ] **Step 3: Add the WebSocket upgrade and cookie check**

Expected: a request without a ROKI cookie gets a 401.

- [ ] **Step 4: Commit**

## Task 5: Snapshots and input protocol

**Files:**
- Modify: `src/wobble-online.js` (snapshot builder, input queue with sequence numbers)
- Test: `scratchpad/ui/protocol.mjs`

- [ ] **Step 1: Write failing tests**
  - A snapshot has positions rounded to whole pixels and sends only changed fighters.
  - An input with a sequence number lower than the last applied one is ignored.
  - More than 30 inputs per second from one client are dropped.

- [ ] **Step 2: Implement until passing. Commit.**

## Task 6: Browser lobby and online client

**Files:**
- Create: `public/games/wobble-brawl/online.js` (WebSocket client, lobby, interpolation, prediction)
- Modify: `public/games/wobble-brawl/index.html` (a "Play online" button and a lobby screen with a room code box)
- Modify: `public/games/wobble-brawl/game.js` (a render path that accepts snapshots)
- Test: two headless browser clients against a local server (`scratchpad/ui/online-2p.js`)

- [ ] **Step 1: Write a failing two-browser test**
  Two signed-in clients join a room by code. Both see the same fighter positions within 6 pixels after 2 seconds.

- [ ] **Step 2: Implement the lobby, the room code join flow, and snapshot rendering.**

- [ ] **Step 3: Implement prediction for the local fighter and interpolation for the others.**

- [ ] **Step 4: Run the two-browser test and the 14 existing suites. Commit.**

## Task 7: Disconnects and host changes

**Files:**
- Modify: `src/wobble-online.js`

- [ ] **Step 1: Write failing tests**
  - A dropped seat becomes an NPC; rejoining with the same account within 30 seconds takes the fighter back.
  - When the host leaves, the next human becomes host.

- [ ] **Step 2: Implement until passing. Commit.**

## Task 8: Lag and load testing

**Files:**
- Create: `scratchpad/ui/lag-test.js` (adds 50, 100, and 200 ms of delay to each client)
- Create: `scratchpad/ui/load-test.mjs` (runs several rooms and records CPU per room)

- [ ] **Step 1: Run the lag test at 50, 100, and 200 ms. Record how the fight feels in the report (position error and hit timing).**

- [ ] **Step 2: Run the load test. Record CPU per room on the test server. Set the room cap from that number.**

- [ ] **Step 3: Commit the cap and the measurements.**

## Task 9: Deploy and friend test

- [ ] **Step 1: Pull on Lightsail (`git -C /opt/roki pull`), restart (`sudo systemctl restart roki`), and invalidate `/games/*` in CloudFront if the old version still shows.**
- [ ] **Step 2: Have friends join a room from different connections and report back.**

## Review Focus

- A player who sends inputs faster than the tick rate. Covered by the rate limit test in Task 5.
- Two players in the same room pressing the same key at once. Covered by the seat test in Task 4.
- A room closed while a player is mid-fight. Covered by the leave test in Task 7.
