TAG — ROKI GAME FOLDER

This folder contains the WeLoPlay TAG browser build served by Poki, plus the game runtime and asset files listed in Poki's offline manifest. The package includes the Construct 3 runtime, game data, maps, character sheets, effects, and audio.

INSTALL
Copy this entire folder into:
  public/games/Tag/
Keep the directory structure intact. The game entry point is index.html.

NOTES
- The 85 available files listed in the build's offline manifest are included. Poki's current manifest also lists seven app icons that return 404; those stale references were removed from the PWA manifest and offline cache list because they are not used by gameplay.
- The original Poki SDK CDN call is replaced by a small local compatibility layer. Gameplay stays local; ad and analytics calls are disabled so the game can start when Poki is blocked.
- The uploaded cover image is Poki's own TAG logo artwork from the official game page.

Source build: Poki game ID 4cbd654e-3f3e-4507-92b1-572521364188
Game version: 00dae3d4-c760-4f62-a2c5-6ec53808e160
