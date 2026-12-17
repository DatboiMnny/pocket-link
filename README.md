# Pocket Link

A phone-friendly player for Game Boy Advance and Nintendo DS ROM hacks and classics, with GBA link cable support, for GitHub Pages. Built on the
[mGBA](https://mgba.io) WebAssembly core ([thenick775/mgba-wasm](https://www.npmjs.com/package/@thenick775/mgba-wasm), MPL-2.0).

**No games are included.** You add your own game file from your device; it is stored only in your
browser (IndexedDB) and never uploaded.

## The card table

Home is a green felt table of pixel-art cards (`cardtable.js`). Three cards to start: **ROM hacks**, **Classics** (then **GBA** or **DS**, then your games) and **Friends**. Tap a card to open it; press and hold a game for its options (export save, remove). Each game card shows its trainer, badges and play time from the save; games you've beaten get rainbow foil.
- The cards lean with the phone's gyroscope (the angle you hold it at becomes "flat", so it works sitting or lying down), or under your finger, and a dithered foil stripe slides across the frame as they lean, never over the picture. On iPhone, tap **Tilt on** once (or any card) to allow motion. The foil also sweeps across on its own every few seconds. Without a gyroscope they sway gently; with "reduce motion" on they stay still.
- Frames, foil and the felt are drawn pixel by pixel in code; the pictures and the app icon were made with SpriteCook (original art: no game logos or characters).

## ROM hacks

**Add a hack** on the ROM hacks card builds a GBA or DS hack on the phone: pick the hack's patch (.ups, .bps, .ips or .xdelta, or the .zip it comes in) and the game it patches (one of your games, or a file), name it, and tap **Build it**. Patches that carry a checksum of the game they need (UPS, BPS, xdelta) refuse the wrong game instead of making a broken one. An already-patched .gba or .nds can be added too. Hacks are kept apart from the classics (`pl-hacks` in local storage): the game they're built on doesn't give them its extras (shiny odds, the world map, Quick start). Pokémon Unbound keeps its own guided setup.
- **Recommended** cards until you've added them: Pokémon Unbound (GBA, from FireRed), Boundless Black 2 (DS, from Black 2) and Radical Red (GBA, from FireRed US 1.0). Each says what game it needs and where its creators share the patch; Pocket Link never downloads games or patches. DS hacks are built in pieces on storage, not in memory, so big games (Black 2 is 512 MB) fit.
- Each game is its own cartridge on the table: a GBA cartridge (drawn pixel by pixel) or a DS game card, with the game's title on the label in a 3×5 pixel font. DS games show their own icon (read from the banner in your game file); any game can get your own label picture (press and hold → Change label picture). No official box art is included.
- Below the table: World map, Progress, Link cable and Settings (Games, Saves, Skins and Options tabs). A game's options (play, label picture, export save, remove) open from its card.
- 3DS and 2DS games aren't supported: no 3DS emulator runs in a web browser at playable speed.

## Features
- Play GBA (and GB/GBC) games with touch controls (multi-touch, sliding D-pad, diagonals) or a keyboard
- In-game saves kept on the device automatically, plus import/export of `.sav` files
- 4 save-state slots and fast forward (1×/2×/4×)
- Screen effects (in the in-game Menu): **HD-2D diorama**, our own shader (`shaders/hd2d/`: OmniScale smoothing, then a tilted "model village" camera (the far side narrower, softer and hazy), soft shadows cast down-left from outlined buildings, trees and characters, contact shadows, bloom, local contrast and bright warm colour grading; text boxes at the bottom stay sharp), plus mGBA's built-in shaders, e.g. real GBA colours, original GBA / SP screen, LCD grid, scanlines, retro TV, xBR and OmniScale smoothing. The choice is remembered. With an effect on, the core renders at about 3× GBA resolution so grids and smoothing have room; in link sessions the core keeps its own render size (the device's pixel density)
- **Link cable on one device**: two linked GBAs, each with its own save. *Take turns* (one screen, swap players) or *Two players* (both screens at once, face to face in portrait, side by side in landscape)
- **Link cable online**: the host's phone runs both linked GBAs; the friend joins with a 6-character code, sees their screen as a live video stream and sends button presses back (WebRTC via PeerJS). The friend can bring their own save and take it home with "Save to my phone"

## Shinies

For Pokémon Ruby, Sapphire, Emerald, FireRed and LeafGreen:
- **Better shiny odds, the same in every game**: shinies are about 1 in 1000 (1 in 993) instead of 1 in 8192, always, so you and your friends play with the same odds. The game's own shiny check is raised in the copy that runs, in memory only, so your game file isn't changed. Because the check itself changes, a Pokémon you already have that was just short of shiny shows as shiny too.
- **Shiny alert**: when a shiny appears in battle you get a gold message with its name, a flash and a buzz, so you can't miss it. The Menu shows a shiny hunt count: encounters since your last shiny and how many you've found. English releases.

## World map and fast travel
START opens a pixel-art map one region at a time: Kanto (with the Sevii Islands), Hoenn, Johto, Sinnoh and Unova.
- **Moving between regions:** swipe sideways, or use the arrows, dots or arrow keys, to glide across the sea to the next region. Other regions fade into the haze.
- **Opening region:** the map opens on the region you last played.
- **Fast travel:** only towns you've been to light up and can be flown to.
- **Kanto and Hoenn** read your save: towns you can Fly to in the game light up, and a pin marks where you saved. Choose *Fly* and the app sets your save to continue at that town (the same "continue somewhere else" warp the games use after the Hall of Fame or a link-room save), then starts the game: pick CONTINUE and you're there. A copy of the save from before the trip is kept as `<game> (before fast travel).sav` in the save list.
- **Johto, Sinnoh and Unova** open the DS game where you last saved.
- A region with no save yet starts a new game from its first town.
- **Quick start (FireRed and LeafGreen):** skips the opening and hands over in Professor Oak's lab, as you pick your starter.
  - It plays the real game at high speed, pressing the buttons a player would, and steers by reading the player's map and position from the game's memory: through the intro, down the stairs, out the door and north until Oak stops you.
  - It writes in your trainer name and boy or girl, and moves the text along with B, which can't pick a Poké Ball.
  - About 30 seconds on FireRed US. Every story event still happens, so the save is normal (`quickstart.js`).

### Journey mode
On by default (switch under Games, saves & settings, with "Start over").
- You pick the region your journey starts in. Every other region stays locked until you beat the first gym in the last region you unlocked. Then you pick one more region, go there, and beat its first gym to unlock the next.
- **Badges:** GBA badges are read from the save. DS saves can't be read for that yet, so for a DS region you tap "I beat the first gym" once you have.
- **Existing players** keep every region they've already been playing.
- **Locked regions** can't be started from the map or the games list.

### Bring your team along
Under Your progress: move a Pokémon from one GBA game to another (FireRed, LeafGreen, Ruby, Sapphire, Emerald), from its team or PC into the other game's PC.
- They all keep Pokémon the same way, so the 80-byte Pokémon moves as it is, and its checksums stay valid.
- Both saves are backed up first.
- It won't take the last team Pokémon that can battle.
- Unbound numbers its Pokémon differently, so it isn't part of this.
- Save offsets, Fly flags and Fly spots come from the pret decompilations (`world.js`). Checksums are verified before and recomputed after the edit; a save that doesn't check out is left alone. Japanese versions are not edited.
- The map art is generated (`worldmap.js`): terrain painted pixel by pixel, scaled up with crisp pixels, a built-in 5×7 pixel font for town names, and a CSS-transform camera for smooth zooming.

## Friends
The Friends button on the home screen opens a trainer card with your name (read from your save) and an 8-character friend code. Each friend is one line (online dot, what they're playing, a peek at their party). Tap it to see their games, badges, Pokédex, play time and party, plus Trade and Battle. "Send my code" shares a link that adds you when opened.
- The Friends tab has three tabs: **Friends** (your list; **Edit** shows Remove), **Requests** (Poké Balls, friend requests, and what you sent that's still waiting, with Cancel) and **Add friend** (by code, a gift to any code, and People you may know).
- Add friends by code. They get a request and add you back. Friends show as online while they have Pocket Link open. The app listens for requests whenever it's open, even before you have any friends, and a request waits in Friends until you answer it.
- Friends see what you're playing (or that you're on the home screen) and your progress in each Game Boy Advance Pokémon game you have a save for. For FireRed, LeafGreen, Ruby, Sapphire and Emerald that's badges, Pokédex caught, play time, Champion. For Pokémon Unbound it's your name and play time (and your party). Switch it off under Privacy. Offline friends show when they were last seen.
- Friends see your party in each game, unless you switch that off under Privacy. In the game you're playing it's your party right now, read from the game's memory. In your other games it's the party in your save. That covers normal games and Pokémon Unbound (whose Pokémon names come from the Unbound game file itself). Under "What friends see", tap a Pokémon to show it to every online friend as a pop-up. They can ask to trade for it.
- **Trade** and **Battle** send an invite. Your phone opens an online link room with your game; when your friend taps YES, they join it automatically as Player 2 with their own save for that region (or a fresh one). Then both of you go to the Cable Club on the 2nd floor of any Pokémon Center. Pokémon only change hands through the game's own trades: nothing is copied into a save.
- There's no server of our own. While the app is open it listens on a PeerJS id made from your friend code (`friends.js`), and friends talk directly over WebRTC when they can.
- Direct links often fail on mobile data, and they need both phones open at once. So friend requests, names, status, progress, party, Show and Trade/Battle invites also go through a mailbox on the public relay [ntfy.sh](https://ntfy.sh) (plain HTTPS). Each code has a mailbox and a status board, named by a hash of the code. ntfy.sh keeps messages for 12 hours, so a request waits until your friend opens the app. Anyone who knows your code could read your status board, so it only holds what the Privacy switches allow. Friends, codes and names stay in this browser's storage.
- The app checks for a newer version when it opens or comes back, and reloads to get it (never during a game).

## Play together

When you and a friend are both online and playing the same game (FireRed/LeafGreen, Ruby/Sapphire, or Emerald), each of you sees the other's character walking around on the same map, with their name over their head. Each phone reads its own player's map, position and sprite from the game's memory and sends it to friends; nothing else is shared.
- When a friend is on your map, a bar shows their name with **Battle** and **Trade** buttons. These open the usual link cable from your last save, so save in the game first, then meet on the 2nd floor of a Pokémon Center.
- You can turn it off in Friends ("Play together").
- Works with the English releases. Friends are drawn on top of the game, so they show over tall grass and menus.

## Nintendo DS (Johto, Sinnoh, Unova)
Add a `.nds` file (or a zip with one) and Pokémon HeartGold/SoulSilver show up as **Johto**, Diamond/Pearl/Platinum as **Sinnoh**, Black/White/Black 2/White 2 as **Unova** (other DS games appear under "Other games").
- DS games run in `ds.html`, a frame with [EmulatorJS](https://emulatorjs.org) and the DeSmuME 2015 core (`vendor/emulatorjs/`). The frame is only loaded while a DS game runs, so its memory is freed when you quit.
- DS games, saves and save states are kept in their own IndexedDB database (`ds-store.js`), as Blobs, because a DS game can be 128–256 MB.
- The handheld controls add X and Y; you tap the bottom screen directly. Touches are replayed to the core as mouse events, because the core misplaces raw touches on high-density screens.
- Menu: 4 save-state slots, fast forward, sound, export save. Import a `.sav`/`.dsv` under Save files and pick the DS game.
- Not on DS: link cable, screen effects.

## Pokémon Unbound

The **Play Pokémon Unbound** button on the home screen sets up the fan-made FireRed game. Pocket Link doesn't include it or download it: you pick your own Pokémon FireRed (US, version 1.0; .gba, or a .zip/.7z with it inside, or the one already added) and Unbound's official patch (the .ups, or the .zip it comes in). The phone applies the patch (`patch.js`: UPS, BPS, IPS and xdelta) in a few seconds and keeps the result as "Pokémon Unbound", separate from FireRed. The patch's checksum rejects any FireRed that isn't the exact clean copy it was made for, and the app names the problem (LeafGreen, version 1.1, another region). A game already patched elsewhere can be picked directly.
- The first time, a warning lists what doesn't work with it: Friends features, the link cable, shiny odds and alerts, and the world map and fast travel.
- Unbound uses the cartridge clock for day and night and daily events. FireRed carts have none and Unbound keeps FireRed's game code, so while Unbound loads, the app tells mGBA to add a clock (`[override.BPRE] hardware=1` in mGBA's config), and removes that for other games.
- Saving works like Delta's auto save: Unbound keeps one save state, "Where you left off" (slot 8), saved every 2 minutes, when the app goes to the background and when you close the game; **Save now** in the menu (and a skin's quick save) overwrites it. Opening Unbound asks: where you left off, or your last in-game save. If the in-game save changed since (a trade, a gift, a Delta import, or a save from another device), it starts from that save without asking.
- To update Unbound, remove "Pokémon Unbound" in Games, saves & settings (the save stays) and build it again with the new patch.

### Unbound trades, gifts and team comparison
Unbound has no link cable trading, so Pocket Link moves Pokémon between the two saves itself.
- **Poké Balls:** a trade or gift arrives as a Poké Ball (a pop-up, and under Friends → Requests). Tap it, it wobbles open, and there's the Pokémon: name, level, types, and stats if it came from a team.
- **Trade** (on a friend's card):
  1. You pick a Pokémon from your **Team or PC** (boxes 1-13).
  2. Your friend opens your ball and picks one of theirs to send back.
  3. You open theirs and say yes. Both saves change.
- **Send a gift:** from a friend's card, or **to any friend code** under Add friend, friend or not.
  - They get a pop-up next time they open Pocket Link (within 12 hours): "You received a Pokémon for Unbound!" They open the ball and it goes to their PC. Then they load Unbound and check their PC.
  - It leaves your save only once they've taken it. If you're playing at that moment, it leaves when you quit.
- **Where it lands:** the same team spot for a team-for-team trade, the same PC spot if you gave from the PC, otherwise the first free spot in PC boxes 1-13.
- **Rules:** you can't give away the last team Pokémon that can battle. Both people need to save in Unbound and quit to the home screen first. Each phone keeps a backup from before each trade (the last five), and if the other side fails, yours is put back. Trades wait 30 minutes, gifts 12 hours.
- **What was checked on the real game:** Unbound marks its save sections with its own signature (0x01121999). It fills the whole 4,080 bytes of each sector, including the PC. PC boxes 1-13 hold the usual 80-byte Pokémon in the usual order. Box 1 slot 1 and box 13 slot 30 were both checked, and boxes 14-25 live elsewhere. Saves changed by Pocket Link load with "Continue", with the Pokémon in the team or PC. A PC Pokémon's level is worked out from its experience and growth rate.
- **Compare teams** plays out every one-on-one matchup between your party and your friend's, in any GBA Pokémon game, including Unbound against Unbound. It uses each Pokémon's real stats from the save, its types and its moves' power and type, read from each game file, with the modern type chart (Fairy included). It shows who'd win more often and how each Pokémon does. It's an estimate: no abilities, held items, status moves or switching.

## Your progress
**Sync between your devices** (your GitHub account as storage): play on your phone, carry on on your laptop and back again.
- **Setup:** make a GitHub token that can only create gists (the link pre-ticks "gist"), paste it on one device, then pair the others with a one-time code from "Add another device". The code carries the token and the key, encrypted, through the relay.
- **Storage:** everything is kept in one private gist. Each file is compressed and encrypted (AES-GCM) with a key only your devices have, so GitHub sees scrambled text. File names in the gist are hashes.
- **When it syncs:**
  - Within about 15 seconds of saving in the game, even while you keep playing, so the save is already up if the app is closed straight after.
  - When you quit a game or switch away, when the app comes back, and every few minutes.
  - Right away when the app opens. Start and Continue wait for that sync (a few seconds at most), so a game never starts from an older save.
  - Phones don't let web apps run while they're closed, so nothing syncs while the app is fully closed. Each device remembers what it last synced (a hash per file), pulls what changed elsewhere and pushes what changed here.
- **Matching games:** a save goes to whichever file holds that game on each device (by cartridge ID). The save of the game you're playing right now comes in when you quit.
- **When both devices changed something:**
  - A game save: you're asked which one to keep, and the other is backed up.
  - Settings: combined (friends lists merged, the furthest journey, the highest shiny counts).
  - Save states and skins: the newer one wins.
- **What doesn't sync:** game files, backups, and files over 6 MB.
- You can revoke the token on GitHub any time.

**Bring a save from Delta** (or any emulator):
- Your in-game save comes over, not the emulator's save states, so save in the game first.
- In Delta, press and hold the game, then tap Export Save File → Save to Files. In Pocket Link, go to Your progress → Choose save file.
- Pocket Link reads the save and works out which game it's for: FireRed/LeafGreen, Ruby/Sapphire, Emerald or Unbound (by the save's own signature and checksums). It shows the trainer, play time, badges and party, and picks the matching game.
- If you already have a save for that game, it's backed up first, and you're warned if it has more play time. DS saves work too; pick the game.

**Move to another device** (no account):
- "Send from this device" packs your saves, save states, skins, settings and friends into one file. It's compressed, then encrypted (AES-GCM) with a key made from a random 12-character code, and sent to the public relay (ntfy.sh) as an attachment.
- The relay only sees encrypted bytes and deletes them after about 3 hours.
- On the other device, type the code, or open the link from "Send the link to my other device". Each save goes to the matching game there by its cartridge ID (or Unbound), whatever the game file is called. Saves already there are backed up first.
- Games that aren't on the new device yet get their save as soon as you add them. Game files never move.
- If everything is over 15 MB, save states are left out first, then skins.

## Full-screen controls

Menu → Controls → **Full screen** puts the game edge to edge with see-through buttons floating over it: a joystick (the knob follows your thumb), A and B in one tilted pill, small L/R and SELECT/START. A blurred copy of the game fills the rest of the screen. In portrait, **Zoom** shows the middle of the screen bigger (handy for walking around); **Fit** shows the whole screen again, for menus and battles. Classic handheld is still the default.

## Controller skins (Delta)

Pocket Link can use controller skins made for the Delta emulator (`.deltaskin` files) for Game Boy Advance, Game Boy Color and DS games. Add one from Menu → Controls → **Add a Delta skin**, or from **Controller skins** on the home screen. A skin is remembered for its system, and you can switch back to Classic in the same menu. The skin's art fills the screen and the game sits where the skin puts it. Portrait and landscape layouts, see-through (translucent) skins, D-pads, thumbsticks and extended touch edges all work. The skin's Menu, Fast Forward, Quick Save and Quick Load buttons work too. PNG and PDF artwork both work: PDF art is drawn with pdf.js when the browser can't show it directly.

**Pocket Link's own controller** (`pixelskin.js`, the default for GBA games; Menu → Controls switches): a pixel-art handheld in the cards' gold, drawn in code and lit like a 3D object. Every part is a shape with a height (domed buttons, a bevelled body, sunken recesses); each pixel is shaded by how it faces a light at the top left and snapped to a small colour ramp with ordered dithering, and raised parts cast shadows. It's drawn for the exact shape of the screen, so nothing is cropped or letterboxed: portrait runs the game edge to edge across the top with the controls filling the rest, and landscape puts the game in the middle as big as the D-pad and A/B either side allow. Rotating redraws it for the new shape. A touch that just misses a button still presses it, a finger can slide from one button to the next (B to A), and drifting a little off a button doesn't let go. It's built as a Delta skin in memory, so touches, the D-pad's diagonals and pressed buttons work like any skin, and it's drawn in small steps while you're on the home screen so starting a game doesn't wait for it.

Skins made for other systems (Delta's NES or SNES skins, for example) work too: their buttons drive the same-named buttons (A, B, L, R, Start, Select, the D-pad; X and Y do nothing on a GBA), and the game screen sits above the controller. Newer skins that draw each button as its own picture are supported, and a pressed button dims.

## Haptics
On-screen buttons, the D-pad and skin buttons give a short buzz, with longer ones for a shiny or a friend's invite. Choose On, Strong or Off in the in-game menu. Android uses the vibration motor. iPhone (iOS 18 and later) has no web vibration, so Pocket Link flicks a hidden system switch, which plays the iPhone's own haptic tick (`haptics.js`).

## Keyboard
Arrows = D-pad, X = A, Z = B, A/S = L/R, Enter = Start, Backspace = Select. In two-player mode, player 2 uses IJKL, M = A, N = B, U/O = L/R, P = Start, [ = Select.

## Notes
- The emulator uses threads, which need cross-origin isolation. GitHub Pages can't send the headers, so `coi-serviceworker.js` adds them (the page reloads itself once on first visit).
- Online link uses the free PeerJS cloud server for the handshake and its public STUN/TURN servers.

## Look
Play screen: a classic grey handheld (framed screen with power light, recessed D-pad, tilted A/B, slanted Select/Start, speaker grille). Home screen: retro-futuristic, 70s space-age console hardware (cream plastic panels, chunky keycaps, amber CRT readouts), Space Grotesk / Space Mono / VT323 fonts (SIL OFL, `vendor/fonts/`). A one-time welcome pop-up explains the app (reopen with the ? button), and the home screen lists the supported games and recognises each added file from its cartridge header.

## Desktop and iPhone apps
The site itself needs no build: GitHub Pages serves the files as they are. For the apps there's a Vite build (`vite.config.js`). It bundles the app's code into `dist/` and copies the emulators (`vendor/`), the DS page and the data the app loads at run time.
- `npm install`, then:
  - `npm run dev`: a local dev server.
  - `npm run build`: builds `dist/`.
  - `npm run preview`: serves the build.
- **The headers:** the emulator runs on threads (SharedArrayBuffer), which browsers only allow on a cross-origin isolated page. So the dev server, the preview, the desktop app and the iPhone app all send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. On GitHub Pages, `coi-serviceworker.js` does it instead.
- **Desktop (Electron, `electron/main.cjs`):**
  - `npm run electron:dev` runs it.
  - `npm run electron:build` makes installers in `release/`: a Mac .dmg, a Windows installer or a Linux AppImage. Build each on its own system.
  - The app shows `dist/` from an `app://` address with the isolation headers. Links to other sites open in the normal browser.
- **iPhone (Capacitor, `ios/`):**
  - Needs a Mac with Xcode, Node 24 or later, and iOS 15.2 or later on the phone.
  - `npm run ios:sync` builds and copies the site into the Xcode project, then `npm run ios:open` opens it in Xcode. Set your team under Signing & Capabilities and run it on your iPhone.
  - Capacitor serves the app from `capacitor://localhost` and has no setting for the isolation headers. So `AppDelegate.swift` wraps its file server at launch and adds them to every response, which lets the emulator use threads.
  - The app icon is in `Assets.xcassets`.

## Third-party code (in `vendor/`)
- mGBA wasm build: MPL-2.0 (`vendor/mgba/LICENSE`)
- EmulatorJS 4.2.3: GPL-3.0, with the DeSmuME 2015 libretro core: GPL-2.0 (`vendor/emulatorjs/`, see its README for sources)
- PeerJS 1.5.5: MIT (`vendor/LICENSE-peerjs`)
- coi-serviceworker 0.1.7: MIT (`vendor/LICENSE-coi-serviceworker`)
- pdf.js 4.10.38 (legacy build), for PDF skin art: Apache-2.0 (`vendor/pdfjs/LICENSE`)

## Ported code
- `sevenz.js` opens .7z archives (LZMA, LZMA2 or stored), written from 7-Zip's public format notes; it unpacks big games in pieces, like the patcher
- `djw.js` is a JavaScript port of the DJW decoder from xdelta3 (`xdelta3-djw.h`, Copyright Joshua MacDonald), Apache-2.0
