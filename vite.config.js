// Vite build for Pocket Link: the same site that runs on GitHub Pages, bundled into dist/ for the
// Electron desktop app and the Capacitor iPhone app. The emulators (vendor/), the DS page and the data
// the app loads at runtime are copied as they are; the app's own code is bundled.
import { defineConfig } from "vite";
import { cpSync, existsSync } from "node:fs";
import { resolve } from "node:path";

// the emulator uses threads (SharedArrayBuffer), which browsers only allow on a cross-origin isolated page
export const ISOLATION = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
const COPY = ["vendor", "art", "shaders", "mix", "ds.html", "coi-serviceworker.js", "manifest.json", "icon.svg", "icon-180.png", "icon-512.png"];

export default defineConfig({
  base: "./",
  publicDir: false,
  server: { headers: ISOLATION },
  preview: { headers: ISOLATION },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
    rollupOptions: {
      input: resolve("index.html"),
      // the bundle sits next to index.html, so "./vendor/..." still points at the copied emulators
      output: { entryFileNames: "[name]-[hash].js", chunkFileNames: "[name]-[hash].js", assetFileNames: "assets/[name]-[hash][extname]" },
    },
  },
  plugins: [{
    name: "pocket-link-static",
    enforce: "pre",
    // the emulators stay as files: import them at run time, don't bundle them
    resolveId(source) { if (/(^|\/)vendor\//.test(source)) return { id: source, external: true }; },
    // the classic coi-serviceworker script stays as it is (Vite only bundles module scripts)
    transformIndexHtml: { order: "pre", handler: (html) => html.replace(/(<script src="coi-serviceworker\.js")/, '$1 data-vite-ignore') },
    closeBundle() {
      for (const f of COPY) if (existsSync(f)) cpSync(f, resolve("dist", f), { recursive: true });
    },
  }],
});
