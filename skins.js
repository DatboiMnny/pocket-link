// Delta skins (.deltaskin): controller skins made for the Delta emulator, which many people already
// have. A skin is a zip with info.json (where the game screen and each button go, per device and
// orientation) and its artwork (a PDF, or PNGs at 1x/2x/3x). Pocket Link draws the artwork, puts the
// game screen where the skin says, and turns touches on the skin's buttons into presses.
// Format: https://noah978.gitbook.io/delta-docs/skins (community docs of Delta's skin format).

export class SkinError extends Error {}

// Skins made for the systems Pocket Link plays fit those games. A skin for another system (NES, SNES…)
// works too: its buttons drive the game's buttons with the same names (A, B, L, R, Start, Select, D-pad).
const SYSTEMS = {
  "com.rileytestut.delta.game.gba": "gba",
  "com.rileytestut.delta.game.gbc": "gbc",
  "com.rileytestut.delta.game.ds": "ds",
};
export const SYSTEM_NAMES = { gba: "Game Boy Advance", gbc: "Game Boy Color", ds: "Nintendo DS", nes: "NES", snes: "SNES", n64: "Nintendo 64", genesis: "Sega Genesis", gb: "Game Boy" };
export const OWN_SYSTEMS = new Set(["gba", "gbc", "ds"]);

// every file in a .zip (stored or deflate), by name
async function unzipAll(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new SkinError("That isn't a .deltaskin file (it should be a zip inside).");
  const files = new Map();
  let p = dv.getUint32(eocd + 16, true);
  for (let n = dv.getUint16(eocd + 10, true); n--;) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/") || name.startsWith("__MACOSX") || /(^|\/)\._/.test(name)) continue;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + csize);
    let out;
    if (method === 0) out = data.slice();
    else if (method === 8) out = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    else continue;
    files.set(name, out);
  }
  // skins zipped with their folder: use the folder that holds info.json
  const info = [...files.keys()].find((k) => /(^|\/)info\.json$/i.test(k));
  if (!info) throw new SkinError("That .deltaskin has no info.json, so it isn't a Delta skin.");
  const dir = info.slice(0, info.length - "info.json".length);
  if (dir) { const m = new Map(); for (const [k, v] of files) if (k.startsWith(dir)) m.set(k.slice(dir.length), v); return m; }
  return files;
}

// Reads a .deltaskin: { name, id, system, info, files }
export async function readSkin(bytes) {
  const files = await unzipAll(bytes);
  let info;
  try { info = JSON.parse(new TextDecoder().decode(files.get("info.json") || files.get([...files.keys()].find((k) => /^info\.json$/i.test(k))))); }
  catch { throw new SkinError("That skin's info.json is damaged."); }
  const system = SYSTEMS[info.gameTypeIdentifier] || String(info.gameTypeIdentifier || "").split(".").pop().toLowerCase().replace(/[^a-z0-9]/g, "") || "other";
  if (!info.representations || typeof info.representations !== "object") throw new SkinError("That skin has no layouts in its info.json.");
  return { name: String(info.name || "Skin"), id: String(info.identifier || info.name || "skin"), system, info, files };
}

// The layout for this screen: device (iPhone or iPad), edge-to-edge or standard, orientation.
export function pickLayout(info, vw, vh) {
  const reps = info.representations || {};
  const portrait = vh >= vw;
  const tablet = Math.min(vw, vh) >= 600;
  const tall = Math.max(vw, vh) / Math.min(vw, vh) > 1.9;
  const devices = tablet ? ["ipad", "iphone"] : ["iphone", "ipad"];
  const kinds = tall ? ["edgeToEdge", "standard", "splitView"] : ["standard", "edgeToEdge", "splitView"];
  const orients = portrait ? ["portrait", "landscape"] : ["landscape", "portrait"];
  for (const o of orients) for (const d of devices) for (const k of kinds) {
    const r = reps[d]?.[k]?.[o];
    if (r && r.mappingSize) return { ...r, orientation: o, device: d, kind: k };
  }
  return null;
}

const asNum = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
const rect = (f) => f && { x: asNum(f.x), y: asNum(f.y), w: asNum(f.width), h: asNum(f.height) };

// Draws a skin into `layer` and handles its buttons.
// opts: { skin, layer, onInput(name, down), onScreen(rects, layout), vibrate(), fill, near (px: a touch this close to a button presses it) }
export class SkinView {
  constructor(opts) {
    Object.assign(this, opts);
    this.urls = [];
    this.layer.replaceChildren();
    this.art = document.createElement("div"); this.art.className = "skinart";
    this.knobs = document.createElement("div"); this.knobs.className = "skinknobs";
    this.itemArt = document.createElement("div"); this.itemArt.className = "skinitems"; // newer skins draw each button on its own
    this.layer.append(this.art, this.itemArt, this.knobs);
    this.itemKey = "";
    this.touches = new Map(); // pointerId -> Set of inputs held by that finger
    this.held = new Map();    // input -> how many fingers hold it
    this.renderKey = "";
    this.ac = new AbortController(); // so a skin that is taken off stops listening
    const on = (t, f) => { this.layer.addEventListener(t, f, { passive: false, signal: this.ac.signal }); };
    on("pointerdown", (e) => this.pointer(e, "down"));
    on("pointermove", (e) => this.pointer(e, "move"));
    on("pointerup", (e) => this.pointer(e, "up"));
    on("pointercancel", (e) => this.pointer(e, "up"));
    on("contextmenu", (e) => e.preventDefault());
    // iPhone: keep its own gestures (double-tap zoom, the text loupe, scrolling) from stealing fast taps
    for (const t of ["touchstart", "touchmove", "touchend"]) on(t, (e) => { if (e.cancelable) e.preventDefault(); });
    // lay out again whenever the play area changes size (rotating, the browser's bars coming and going)
    if (window.ResizeObserver) { this.ro = new ResizeObserver(() => { const k = this.layer.clientWidth + "x" + this.layer.clientHeight; if (k !== this.sizeKey) { try { this.layout(); } catch {} } }); this.ro.observe(this.layer); }
  }
  destroy() {
    this.ro?.disconnect(); this.ac.abort();
    this.releaseAll();
    this.layer.replaceChildren();
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = [];
  }
  url(name, type) {
    const f = this.skin.files.get(name) || this.skin.files.get([...this.skin.files.keys()].find((k) => k.toLowerCase() === String(name).toLowerCase()));
    if (!f) return null;
    const u = URL.createObjectURL(new Blob([f], { type }));
    this.urls.push(u);
    return u;
  }
  // lays the skin out for the current size of the layer
  layout() {
    const vw = this.layer.clientWidth, vh = this.layer.clientHeight;
    if (!vw || !vh) return;
    this.sizeKey = vw + "x" + vh;
    this.onResize?.(vw, vh);
    const L = pickLayout(this.skin.info, vw, vh);
    if (!L) throw new SkinError("That skin has no layout Pocket Link can use.");
    this.L = L;
    const mw = asNum(L.mappingSize.width), mh = asNum(L.mappingSize.height);
    // the skin keeps its shape: as big as fits, sitting at the bottom (like Delta)
    // (a skin drawn for this screen's shape, like Pocket Link's own, fills it exactly)
    let sx = Math.min(vw / mw, vh / mh), sy = sx;
    if (this.fill && Math.abs(vw / mw / (vh / mh) - 1) < 0.04) { sx = vw / mw; sy = vh / mh; }
    const s = Math.min(sx, sy), w = mw * sx, h = mh * sy, ox = (vw - w) / 2, oy = vh - h;
    this.map = { s, ox, oy, w, h };
    const toPx = (f) => f && { x: ox + f.x * sx, y: oy + f.y * sy, w: f.w * sx, h: f.h * sy };
    this.art.style.cssText = `left:${ox}px;top:${oy}px;width:${w}px;height:${h}px`;
    this.layer.classList.toggle("translucent", !!L.translucent);
    this.drawArt(L, w, h);
    // buttons, with their extended edges (the area around a button that still presses it)
    const ext = L.extendedEdges || {};
    this.items = (L.items || []).map((it) => {
      const f = rect(it.frame); if (!f) return null;
      const e = { ...ext, ...(it.extendedEdges || {}) };
      const hit = { x: f.x - asNum(e.left), y: f.y - asNum(e.top), w: f.w + asNum(e.left) + asNum(e.right), h: f.h + asNum(e.top) + asNum(e.bottom) };
      const inputs = it.inputs;
      const dirs = inputs && !Array.isArray(inputs) ? inputs : null; // a D-pad or thumbstick: { up: "up", ... }
      return { frame: toPx(f), hit: toPx(hit), buttons: Array.isArray(inputs) ? inputs.map(String) : [], dirs, thumb: it.thumbstick || null, asset: it.asset?.name || null };
    }).filter(Boolean);
    this.drawItemArt();
    // where the game goes
    let screens = (L.screens || []).map((sc) => toPx(rect(sc.outputFrame))).filter((r) => r && r.w && r.h);
    if (!screens.length && L.gameScreenFrame) screens = [toPx(rect(L.gameScreenFrame))];
    if (!screens.length) screens = [this.defaultScreen(vw, vh, oy, L)];
    this.knobs.replaceChildren();
    for (const it of this.items) if (it.thumb?.name) {
      const u = this.url(it.thumb.name, /\.pdf$/i.test(it.thumb.name) ? "application/pdf" : "image/png");
      if (!u) continue;
      const k = document.createElement("img"); k.src = u; k.alt = "";
      const kw = asNum(it.thumb.width) * s || it.frame.w / 2, kh = asNum(it.thumb.height) * s || it.frame.h / 2;
      k.style.cssText = `width:${kw}px;height:${kh}px`;
      it.knob = k; it.knobSize = [kw, kh];
      this.knobs.append(k); this.moveKnob(it, null);
    }
    this.onScreen?.(screens, L);
  }
  // no screen position in the skin: the space above the controller, or the top of the screen
  defaultScreen(vw, vh, top, L) {
    const sys = this.system || this.skin.system; // a skin for another console fits the game being played
    const ar = sys === "ds" ? 256 / 384 : sys === "gbc" ? 10 / 9 : 3 / 2;
    const t0 = this.safeTop || 0, pad = this.screenPad || 0; // clear of the notch; a little margin if asked
    const room = top > 60 + t0 && !L.translucent ? { x: pad, y: t0 + pad, w: vw - pad * 2, h: top - t0 - pad * 2 } : { x: 0, y: t0, w: vw, h: L.orientation === "portrait" ? vw / ar : vh - t0 };
    const w = Math.min(room.w, room.h * ar), h = w / ar;
    return { x: room.x + (room.w - w) / 2, y: room.y + (room.h - h) / 2, w, h };
  }
  async drawArt(L, w, h) {
    const a = L.assets || {};
    const dpr = window.devicePixelRatio || 1;
    const name = a.resizable || (dpr > 2 && a.large) || (dpr > 1 && (a.medium || a.large)) || a.small || a.medium || a.large;
    if (!name) { this.art.replaceChildren(); return; }
    const key = name + "@" + Math.round(w) + "x" + Math.round(h);
    if (key === this.renderKey) return;
    this.renderKey = key;
    const el = await this.asset(name, w);
    if (el && key === this.renderKey) this.art.replaceChildren(el);
  }
  // each button's own picture, where the skin puts it (pressed buttons dim, like in Delta)
  async drawItemArt() {
    const list = this.items.filter((i) => i.asset);
    const key = list.map((i) => `${i.asset}@${Math.round(i.frame.x)},${Math.round(i.frame.y)},${Math.round(i.frame.w)}`).join("|");
    if (key === this.itemKey) { for (const i of list) i.el = this.itemEls?.get(i.asset + "@" + i.frame.x); return; }
    this.itemKey = key; this.itemEls = new Map();
    this.itemArt.replaceChildren();
    for (const it of list) {
      const box = document.createElement("div"); box.className = "skinitem";
      box.style.cssText = `left:${it.frame.x}px;top:${it.frame.y}px;width:${it.frame.w}px;height:${it.frame.h}px`;
      this.itemArt.append(box); it.el = box; this.itemEls.set(it.asset + "@" + it.frame.x, box);
      this.asset(it.asset, it.frame.w).then((el) => { if (el && this.itemKey === key) box.replaceChildren(el); });
    }
  }
  // an image or PDF from the skin, at `w` CSS pixels wide
  async asset(name, w) {
    const pdf = /\.pdf$/i.test(name), dpr = window.devicePixelRatio || 1;
    const u = this.url(name, pdf ? "application/pdf" : /\.jpe?g$/i.test(name) ? "image/jpeg" : "image/png");
    if (!u) return null;
    const img = new Image(); img.alt = ""; img.src = u;
    try {
      await img.decode();
      if (!img.naturalWidth) throw new Error("no image");
      return img;
    } catch {
      if (!pdf) return null;
    }
    // this browser can't show a PDF as an image (iPhones can): draw it with PDF.js
    try {
      const lib = await import("./vendor/pdfjs/pdf.min.mjs");
      lib.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
      const file = this.skin.files.get(name) || this.skin.files.get([...this.skin.files.keys()].find((k) => k.toLowerCase() === String(name).toLowerCase()));
      const doc = await lib.getDocument({ data: file.slice() }).promise;
      const page = await doc.getPage(1);
      const vp0 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: (w * dpr) / vp0.width });
      const c = document.createElement("canvas");
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      await page.render({ canvasContext: c.getContext("2d"), viewport: vp, background: "rgba(0,0,0,0)" }).promise; // see-through, not white
      doc.destroy();
      return c;
    } catch (e) { console.warn("skin pdf", e); return null; }
  }
  moveKnob(it, pt) {
    if (!it.knob) return;
    const [kw, kh] = it.knobSize, f = it.frame;
    let cx = f.x + f.w / 2, cy = f.y + f.h / 2;
    if (pt) {
      const dx = pt.x - cx, dy = pt.y - cy, max = Math.min(f.w, f.h) / 2, d = Math.hypot(dx, dy) || 1, k = Math.min(1, max / d);
      cx += dx * k; cy += dy * k;
    }
    it.knob.style.transform = `translate(${cx - kw / 2}px,${cy - kh / 2}px)`;
  }
  // what a finger at (x, y) presses: the button it's on (its real frame wins over extended edges)
  inputsAt(x, y) {
    const inside = (r) => r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
    let it = this.items.find((i) => inside(i.frame)) || this.items.find((i) => inside(i.hit));
    if (!it && this.near) { // a finger that just misses: the closest button, if it's close
      let best = Infinity;
      for (const i of this.items) {
        const f = i.frame, d = Math.hypot(Math.max(f.x - x, 0, x - f.x - f.w), Math.max(f.y - y, 0, y - f.y - f.h));
        if (d < best && d < this.near) { best = d; it = i; }
      }
    }
    if (!it) return { set: new Set(), item: null };
    if (!it.dirs) return { set: new Set(it.buttons), item: it };
    return this.dirsOf(it, x, y);
  }
  // directions of a D-pad or stick from where the finger is, relative to its centre (diagonals too)
  dirsOf(it, x, y) {
    const f = it.frame, dx = x - (f.x + f.w / 2), dy = y - (f.y + f.h / 2), set = new Set();
    if (Math.hypot(dx / (f.w || 1), dy / (f.h || 1)) > 0.12) {
      const a = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (a > -67.5 && a < 67.5) set.add("right");
      if (a > 112.5 || a < -112.5) set.add("left");
      if (a > 22.5 && a < 157.5) set.add("down");
      if (a < -22.5 && a > -157.5) set.add("up");
    }
    return { set: new Set([...set].map((d) => String(it.dirs[d] || d))), item: it };
  }
  pointer(e, kind) {
    if (!this.items) return;
    if (kind !== "move" || this.touches.has(e.pointerId)) e.preventDefault();
    const r = this.layer.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (kind === "down") { try { this.layer.setPointerCapture(e.pointerId); } catch {} this.kick?.(); }
    if (kind === "move" && !this.touches.has(e.pointerId)) return;
    const prev = this.touches.get(e.pointerId) || { set: new Set(), item: null };
    // a finger that starts on a D-pad keeps steering it; one on a button can slide onto the next button
    // (A to B), and drifting a little off it doesn't let go
    let next;
    if (kind === "up") next = { set: new Set(), item: null };
    else if (kind === "move" && prev.item?.dirs) next = this.dirsOf(prev.item, x, y);
    else { next = this.inputsAt(x, y); if (kind === "move" && !next.item && prev.item) next = prev; }
    for (const n of prev.set) if (!next.set.has(n)) this.release(n);
    let pressed = false;
    for (const n of next.set) if (!prev.set.has(n)) { this.hold(n); pressed = true; }
    if (pressed) this.vibrate?.(kind === "move" ? "dir" : "tap");
    if (prev.item?.el && prev.item !== next.item) prev.item.el.classList.remove("down");
    if (next.item?.el) next.item.el.classList.toggle("down", next.set.size > 0);
    if (prev.item?.knob && prev.item !== next.item) this.moveKnob(prev.item, null);
    if (next.item?.knob) this.moveKnob(next.item, { x, y });
    if (kind === "up") this.touches.delete(e.pointerId); else this.touches.set(e.pointerId, next);
  }
  hold(n) { const c = this.held.get(n) || 0; this.held.set(n, c + 1); if (!c) this.onInput(n, true); }
  release(n) { const c = this.held.get(n) || 0; if (c <= 1) { this.held.delete(n); if (c) this.onInput(n, false); } else this.held.set(n, c - 1); }
  releaseAll() { for (const n of this.held.keys()) this.onInput(n, false); this.held.clear(); this.touches.clear(); }
}
