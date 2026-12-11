EmulatorJS 4.2.3 (GPL-3.0, see LICENSE) from npm `@emulatorjs/emulatorjs`, with the DeSmuME 2015 libretro core
(GPL-2.0, `@emulatorjs/core-desmume2015` 4.2.3; source: https://github.com/EmulatorJS/desmume2015).
Used only for Nintendo DS games, inside ds.html.

- `emulator.min.js` is the package's `data/src/*.js` files joined in the order loader.js uses (not minified).
- `emulator.min.css` is `data/emulator.css`.
- `compression/extract7z.js` unpacks the core (cores ship as 7z archives).
- `cores/desmume2015-wasm.data` (WebGL 2) and `desmume2015-legacy-wasm.data` (WebGL 1 fallback).
- `emulator.min.js`: the update check against cdn.emulatorjs.org is switched off (one line, marked "Pocket Link").
