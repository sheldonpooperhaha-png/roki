# Wobble Brawl Online: Design

Status: draft, waiting for approval.
Date: 2026-12-03

## Intent

ROKI's friends want to fight each other in Wobble Brawl over the internet, not only on one screen. Players sign in with their ROKI account, make or join a room with a short code, and fight in teams of any size the server owner allows. Empty spots are filled by the game's current bots (called NPCs here). The rules stay the same as the current game.

## Goals

- Online rooms with a 4-letter join code.
- Players are the ROKI accounts already signed in. No new login.
- Team setups are flexible: 1v3, 2v2, 3v1, 1v1, 4 players vs NPCs, 3 players vs NPCs, and so on. Up to 4 human players per room.
- Current rules: same fighters, skins, weapons, abilities, bosses, waves, and modes as the single-screen game.
- Lag is as low as practical: the fight should feel responsive for players on the same continent, and stay fair for everyone.

## Non-goals (first version)

- Spectators, replays, and ranked ladders.
- Voice chat.
- Cross-room matchmaking. Players join by code only.
- Changing game balance for online play.

## Constraints

- The game is one browser file (`public/games/wobble-brawl/game.js`, about 2,500 lines) that runs the physics, AI, input, and drawing together in the browser, using Matter.js 0.20.0.
- The ROKI server is Fastify on Node (`src/index.js`). It already uses the `ws` package for WebSocket upgrades (chat), and sign-in is a cookie checked by `accounts.userFromCookie(...)`.
- The server runs on one AWS Lightsail instance. It has limited CPU, so each room's physics has to be cheap.

## Approaches

### A. Server runs the game (chosen)

The server runs the same physics simulation as the browser, once per room, 60 times a second. Each player's browser only sends button presses and draws what the server reports.

- Pros: everyone sees the same fight. Nobody can cheat by changing their own stats or position. Only one copy of the physics is authoritative.
- Cons: the simulation has to be moved out of the browser file so the server can run it. That is the biggest part of the work. It also needs careful handling of lag (see Lag below).

### B. Each browser runs the game, and they stay in sync (lockstep)

Every browser runs the full physics and they exchange only button presses. This needs bit-identical physics on every device, which Matter.js does not promise across browsers and machines, so fights would drift apart. Rejected.

### C. One player's browser is the host

Simpler to run, but the host's connection and computer decide the fight, and anyone can cheat. Rejected.

I recommend A.

## Design

### Simulation module

Move the game's core into a shared file, `public/games/wobble-brawl/sim.js` (or a similar name), that both the browser and the server load:

- Fighter creation, movement, grabbing, hurting, abilities, bosses, NPC AI, weapons, orbs, and the wave/round flow.
- No drawing, no sound, no DOM. Input comes in as a plain object per fighter per tick.
- The browser keeps the drawing, sound, touch controls, and menus.

The server loads the same file with Node, using `matter-js` 0.20.0 from npm (the same version the browser uses, so the physics matches).

### Server

- A new file `src/wobble-online.js` handles rooms. It attaches to the same HTTP upgrade hook as chat, under a path such as `/games/wobble-brawl/ws`, and checks the ROKI cookie the same way chat does.
- A room holds: a code, the host, up to 4 human seats, the chosen team layout, the game state, and the tick timer.
- Room codes are 4 letters, with no look-alike letters (no 0/O or 1/I). A code is removed when the room has been empty for 60 seconds.
- Each room ticks at 60 Hz (the same step as the game) and sends snapshots at 20 Hz.
- Snapshots only send what changed since the last one, and round positions to whole pixels, to keep bandwidth low.

### Team setup

- The host picks the setup in the lobby from presets the server owner allows. The owner's list lives in a config file on the server. Examples: 1v1, 2v2, 1v3, 3v1, 4 vs NPCs, 3 vs NPCs, and free-for-all.
- Any seats not taken by a human become NPCs of the usual kinds, following the current wave and boss rules.
- The owner can set the default preset and the max number of rooms.

### Lag

- **Own fighter:** the browser moves its own fighter right away from the player's input, then corrects it when the server's snapshot arrives. This is called client-side prediction.
- **Other fighters:** drawn a little behind real time, interpolating between the last two snapshots. The browser never guesses where they are going.
- **Inputs:** sent as they happen with a sequence number. The server replays any inputs that arrive late, so presses are not lost.
- **Server:** no work is done per frame that could be skipped. Only fighters near each other check for hits, and the per-tick work is measured with the built-in profiler during testing.
- **Testing:** I will test with simulated delays of 50, 100, and 200 ms, and report how it feels at each. Your friends' real connections are the final test.

### Disconnects

- If a player drops, their fighter becomes an NPC for up to 30 seconds. The same player can rejoin the room with their code during that time and take the fighter back.
- If the host leaves, the next human in the room becomes the host.

### Security

- Only signed-in ROKI accounts can open the socket. A missing or bad cookie gets a 401, like the chat does.
- The server decides everything about the fight. It ignores any client message that is not a button press, and it limits how many messages a client can send per second.
- Names are cleaned with the same rules as chat.

## Testing plan

- Unit tests for the room code, seat logic, team presets, and disconnect handling.
- Headless tests that run two or more browser clients against a local server, and check that both see the same fighter positions within a small tolerance.
- The existing 14 single-screen test suites must still pass, since the simulation is moved, not changed.
- A load test with several rooms on the server to measure CPU use.

## Open questions

1. Which presets should exist at first? My suggestion: 1v1, 2v2, 1v3, 3v1, 4 vs NPCs, and 3 vs NPCs, with the host choosing from the owner's list.
2. Should any signed-in player be able to make a room, or only the owner account at first? My suggestion: any signed-in player, with a cap on rooms, so friends can play without you being online.
3. The NPC count and skill: should NPCs use the current wave logic, or a fixed difficulty you set per preset?

## Next steps after approval

1. Write the implementation plan in `docs/superpowers/plans/`.
2. Move the simulation into a shared file, with all 14 existing suites still passing (no behavior change).
3. Add the room server and the matching lobby page.
4. Add prediction, interpolation, and the lag tests.
5. Test with friends.
