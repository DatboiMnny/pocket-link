# Pocket Link

A phone-friendly Game Boy Advance player with link cable support, for GitHub Pages. Built on the
[mGBA](https://mgba.io) WebAssembly core ([thenick775/mgba-wasm](https://www.npmjs.com/package/@thenick775/mgba-wasm), MPL-2.0).

**No games are included.** You add your own game file from your device; it is stored only in your
browser (IndexedDB) and never uploaded.

## Features
- Play GBA (and GB/GBC) games with touch controls (multi-touch, sliding D-pad, diagonals) or a keyboard
- In-game saves kept on the device automatically, plus import/export of `.sav` files
- 4 save-state slots and fast forward (1×/2×/4×)
- Screen effects (in the in-game Menu): **HD-2D diorama**, our own shader (`shaders/hd2d/`: OmniScale smoothing, then depth blur toward the top of the screen, bloom, soft haze, local contrast and warm/cool colour grading; text boxes at the bottom stay sharp), plus mGBA's built-in shaders, e.g. real GBA colours, original GBA / SP screen, LCD grid, scanlines, retro TV, xBR and OmniScale smoothing. The choice is remembered. With an effect on, the core renders at about 3× GBA resolution so grids and smoothing have room; in link sessions the core keeps its own render size (the device's pixel density)
- **Link cable on one device**: two linked GBAs, each with its own save. *Take turns* (one screen, swap players) or *Two players* (both screens at once, face to face in portrait, side by side in landscape)
- **Link cable online**: the host's phone runs both linked GBAs; the friend joins with a 6-character code, sees their screen as a live video stream and sends button presses back (WebRTC via PeerJS). The friend can bring their own save and take it home with "Save to my phone"

## Mixed regions
On by default (switch under Your games). When FireRed, LeafGreen, Ruby, Sapphire or Emerald starts, the app rewrites the wild encounter tables of an in-memory copy so each Kanto game has both Kanto versions' wild Pokémon and each Hoenn game has all three Hoenn versions'. The game file and saves are never changed. Table data comes from the public pret decompilations (`mix/region-mix.json`, generator logic in `mix.js` comments). A few Emerald-only areas (e.g. Artisan Cave, Desert Underpass) have no Ruby/Sapphire equivalent, so Ditto, Smeargle, Wooper, Quagsire, Remoraid and Octillery still need Emerald or a trade.

## Keyboard
Arrows = D-pad, X = A, Z = B, A/S = L/R, Enter = Start, Backspace = Select. In two-player mode, player 2 uses IJKL, M = A, N = B, U/O = L/R, P = Start, [ = Select.

## Notes
- The emulator uses threads, which need cross-origin isolation. GitHub Pages can't send the headers, so `coi-serviceworker.js` adds them (the page reloads itself once on first visit).
- Online link uses the free PeerJS cloud server for the handshake and its public STUN/TURN servers.

## Look
Play screen: a classic grey handheld (framed screen with power light, recessed D-pad, tilted A/B, slanted Select/Start, speaker grille). Home screen: retro-futuristic, 70s space-age console hardware (cream plastic panels, chunky keycaps, amber CRT readouts), Space Grotesk / Space Mono / VT323 fonts (SIL OFL, `vendor/fonts/`). A one-time welcome pop-up explains the app (reopen with the ? button), and the home screen lists the supported games and recognises each added file from its cartridge header.

## Third-party code (in `vendor/`)
- mGBA wasm build: MPL-2.0 (`vendor/mgba/LICENSE`)
- PeerJS 1.5.5: MIT (`vendor/LICENSE-peerjs`)
- coi-serviceworker 0.1.7: MIT (`vendor/LICENSE-coi-serviceworker`)
