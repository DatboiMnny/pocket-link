// 3D view for the Gen 3 Pokémon overworld (Ruby, Sapphire, Emerald, FireRed, LeafGreen).
//
// Every frame it reads the running game's memory (the map, the tile graphics, the palettes and
// the sprites) and redraws the overworld as a small 3D diorama: buildings and trees rise out of
// the map with their own pixel art on them, people and Pokémon stand up as cut-outs, a sun casts
// soft shadows, and the top and bottom of the view blur like a photo of a miniature.
// Battles, menus and anything that isn't the overworld fall back to the normal 2D picture.

const GW = 26, GH = 22;             // the part of the map we build, in 16px map cells
const PW = GW * 16, PH = GH * 16;   // same, in pixels
const ROMB = 0x08000000;

// ---------------------------------------------------------------------------------------------
// 1. Finding the GBA's memory inside the emulator.
// The emulator is WebAssembly; the GBA's RAM, video memory, palettes and sprite table all live
// somewhere inside its heap. We keep a handle on the heap when it's created, then find each
// region by taking a save state (which holds a copy of every region) and looking for it.

export function captureWasmMemory() {
  if (window.__plMems) return;
  const Orig = WebAssembly.Memory, mems = (window.__plMems = []);
  function Memory(desc) { const m = new Orig(desc); mems.push(m); return m; }
  Memory.prototype = Orig.prototype;
  WebAssembly.Memory = Memory;
}
function heapMemory() {
  const ms = window.__plMems || [];
  return ms.reduce((a, m) => (!a || m.buffer.byteLength > a.buffer.byteLength ? m : a), null);
}

// where each region sits inside an mGBA save state, and how long it is
const REGIONS = { io: [0x400, 0x60], pram: [0x800, 0x400], oam: [0xC00, 0x400], vram: [0x1000, 0x18000], iwram: [0x19000, 0x8000], ewram: [0x21000, 0x40000] };

async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function readStateBytes(M) {
  const dir = "/data/states", ls = () => { try { return M.FS.readdir(dir).filter((f) => /\.ss9$/.test(f)); } catch { return []; } };
  const old = new Map(ls().map((f) => [f, +M.FS.stat(dir + "/" + f).mtime]));
  if (!M.saveState(9)) throw new Error("couldn't take a state");
  const f = ls().sort((a, b) => +M.FS.stat(dir + "/" + b).mtime - +M.FS.stat(dir + "/" + a).mtime)
    .find((n) => !old.has(n) || +M.FS.stat(dir + "/" + n).mtime !== old.get(n)) || ls()[0];
  if (!f) throw new Error("state file missing");
  const png = M.FS.readFile(dir + "/" + f);
  try { M.FS.unlink(dir + "/" + f); } catch {}
  // the state is a PNG screenshot with the real state in a private chunk ("gbAs", zlib)
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let p = 8; p + 8 <= png.length;) {
    const len = dv.getUint32(p), type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    if (type === "gbAs") return inflate(png.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  throw new Error("no state chunk");
}

function pickProbe(s32, start, words) {
  // the 4-word window with the most varied bytes: least likely to appear anywhere else by chance
  let best = -1, bk = 0;
  const stride = words > 4096 ? 3 : 1;
  for (let k = 0; k + 4 <= words; k += stride) {
    const a = s32[start + k], b = s32[start + k + 1], c = s32[start + k + 2], d = s32[start + k + 3];
    if (!a || !b || a === b) continue;
    const seen = new Set();
    for (const w of [a, b, c, d]) { seen.add(w & 255); seen.add((w >>> 8) & 255); seen.add((w >>> 16) & 255); seen.add(w >>> 24); }
    if (seen.size > best) { best = seen.size; bk = k; if (best >= 15) break; }
  }
  return best < 0 ? null : bk;
}

async function locateRegions(M) {
  const memory = heapMemory();
  if (!memory) throw new Error("emulator memory not captured");
  // the game is paused while we look, so its memory matches the snapshot
  try { M.pauseGame(); } catch {}
  try {
    const regs = scanFor(await readStateBytes(M), memory);
    // An earlier game's memory can still hold an identical copy. Mark each candidate, take another
    // snapshot, and keep the one the emulator actually saved; then put the original values back.
    const heap = new Uint32Array(memory.buffer), marks = [];
    for (const r of regs) {
      if (r.live.length < 2) continue;
      r.live.forEach((c, j) => { const at = (c.at >> 2) + r.q; marks.push({ r, c, at, old: heap[at], v: (0x5A3C0000 ^ (j * 0x9E37) ^ (r.off << 4)) >>> 0 }); });
    }
    if (marks.length) {
      for (const m of marks) heap[m.at] = m.v;
      let st2;
      try { st2 = await readStateBytes(M); } finally { for (const m of marks) heap[m.at] = m.old; }
      const s2 = new Uint32Array(st2.buffer, 0, st2.length >> 2);
      for (const m of marks) if (s2[m.r.off + m.r.q] === m.v) m.r.live = [m.c];
    }
    const out = {};
    for (const r of regs) if (r.live.length) out[r.name] = r.live[0].at;
    for (const need of ["io", "pram", "oam", "vram", "iwram", "ewram"]) if (out[need] == null) throw new Error("couldn't find " + need);
    return out;
  } finally { try { M.resumeGame(); } catch {} }
}
function scanFor(st, memory) {
  const s32 = new Uint32Array(st.buffer, 0, st.length >> 2), magic = s32[0];
  const heap = new Uint32Array(memory.buffer), n = heap.length;
  const regs = [];
  for (const [name, [off, len]] of Object.entries(REGIONS)) {
    // skip the I/O registers that tick on their own (status, scanline counter)
    const skip = name === "io" ? 2 : 0;
    const k0 = pickProbe(s32, (off >> 2) + skip, (len >> 2) - skip);
    if (k0 == null) continue;
    const k = k0 + skip;
    regs.push({ name, off: off >> 2, len: len >> 2, k, q: name === "io" ? 2 : k, w: [0, 1, 2, 3].map((i) => s32[(off >> 2) + k + i]), found: [] });
  }
  const mask = new Uint8Array(256);
  for (const r of regs) mask[r.w[0] & 255] = 1;
  for (let i = 0; i < n; i++) {
    const w = heap[i];
    if (!mask[w & 255]) continue;
    for (const r of regs) {
      if (w !== r.w[0] || heap[i + 1] !== r.w[1] || heap[i + 2] !== r.w[2] || heap[i + 3] !== r.w[3]) continue;
      const base = i - r.k;
      if (base < 0 || base + r.len > n) continue;
      if (base - r.off >= 0 && heap[base - r.off] === magic) continue; // a leftover save-state buffer, not the live one
      let same = 0, tot = 0;
      const step = Math.max(1, (r.len / 512) | 0);
      for (let j = 0; j < r.len; j += step, tot++) if (heap[base + j] === s32[r.off + j]) same++;
      r.found.push({ at: base * 4, score: same / tot });
    }
  }
  for (const r of regs) {
    r.found.sort((a, b) => b.score - a.score);
    const top = r.found[0]?.score || 0;
    r.live = top > 0.6 ? r.found.filter((c) => c.score >= top - 0.02).slice(0, 8) : [];
  }
  return regs;
}

// ---------------------------------------------------------------------------------------------
// 2. Reading the game: map, tilesets, camera.

class Bus {
  constructor(memory, at) { this.memory = memory; this.at = at; this.refresh(); }
  refresh() {
    if (this.buf === this.memory.buffer) return;
    this.buf = this.memory.buffer;
    this.u8 = new Uint8Array(this.buf);
    this.dv = new DataView(this.buf);
  }
  off(a) {
    const h = a >>> 24;
    if (h === 2) return this.at.ewram + (a & 0x3FFFF);
    if (h === 3) return this.at.iwram + (a & 0x7FFF);
    return -1;
  }
  b8(a) { const o = this.off(a); return o < 0 ? 0 : this.u8[o]; }
  u16(a) { const o = this.off(a); return o < 0 ? 0 : this.dv.getUint16(o, true); }
  u32(a) { const o = this.off(a); return o < 0 ? 0 : this.dv.getUint32(o, true); }
  s16(a) { const o = this.off(a); return o < 0 ? 0 : this.dv.getInt16(o, true); }
  copy(name, len) { return this.u8.slice(this.at[name], this.at[name] + len); }
}

class Rom {
  constructor(bytes) {
    this.b = bytes; this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const code = String.fromCharCode(...bytes.subarray(0xAC, 0xB0));
    this.code = code;
    this.kind = /^BP[RG]/.test(code) ? "frlg" : /^BPE/.test(code) ? "e" : /^AX[VP]/.test(code) ? "rs" : null;
    this.nPrim = this.kind === "frlg" ? 640 : 512;
  }
  ok(p, len = 4) { return p >= ROMB && p - ROMB + len <= this.b.length; }
  u8(p) { return this.b[p - ROMB]; }
  u16(p) { return this.dv.getUint16(p - ROMB, true); }
  u32(p) { return this.dv.getUint32(p - ROMB, true); }
  layout(p) {
    if (!this.ok(p, 0x18)) return null;
    const w = this.u32(p), h = this.u32(p + 4), border = this.u32(p + 8), map = this.u32(p + 12), t1 = this.u32(p + 16), t2 = this.u32(p + 20);
    if (w < 1 || h < 1 || w > 400 || h > 400) return null;
    if (!this.ok(map, w * h * 2) || !this.ok(border) || !this.ok(t1, 0x18) || !this.ok(t2, 0x18)) return null;
    if (this.u8(t1 + 1) > 1 || this.u8(t2 + 1) > 1) return null;
    return { w, h, t1, t2 };
  }
  // every metatile: 8 tile entries (4 bottom layer, 4 top layer), behaviour and layer type
  metatiles(t1, t2) {
    const mt = new Uint16Array(1024 * 8), beh = new Uint16Array(1024), lay = new Uint8Array(1024);
    const fr = this.kind === "frlg";
    const load = (ts, first, count) => {
      const tiles = this.u32(ts + 0xC), attrs = this.u32(ts + (fr ? 0x14 : 0x10));
      for (let i = 0; i < count; i++) {
        const m = first + i;
        if (this.ok(tiles + i * 16, 16)) for (let j = 0; j < 8; j++) mt[m * 8 + j] = this.u16(tiles + i * 16 + j * 2);
        if (fr) { if (this.ok(attrs + i * 4)) { const a = this.u32(attrs + i * 4); beh[m] = a & 0x1FF; lay[m] = (a >>> 29) & 3; } }
        else if (this.ok(attrs + i * 2, 2)) { const a = this.u16(attrs + i * 2); beh[m] = a & 0xFF; lay[m] = (a >> 12) & 0xF; }
      }
    };
    load(t1, 0, this.nPrim); load(t2, this.nPrim, 1024 - this.nPrim);
    return { mt, beh, lay };
  }
}

const hash12 = (a) => { let h = 2166136261; for (let i = 0; i < 12; i++) { h ^= a[i]; h = Math.imul(h, 16777619); } return h >>> 0; };

class Gen3 {
  constructor(bus, rom) { this.bus = bus; this.rom = rom; this.hdr = 0; this.bk = 0; this.metaKey = ""; this.prev = null; this.fails = 0; }

  find() {
    const { bus, rom } = this;
    const backs = [];
    const scan = (base, size, fn) => { for (let a = base; a < base + size - 12; a += 4) fn(a); };
    const look = (a) => {
      const w = bus.u32(a), h = bus.u32(a + 4), p = bus.u32(a + 8);
      if (w >= 16 && w <= 420 && h >= 15 && h <= 420 && p >>> 18 === 0x02000000 >>> 18 && (p & 1) === 0 && (p & 0x3FFFF) + w * h * 2 <= 0x40000) backs.push({ a, w, h, p });
    };
    scan(0x03000000, 0x8000, look); scan(0x02000000, 0x40000, look);
    if (!backs.length) return false;
    let found = null;
    const tryHdr = (a) => {
      const L = bus.u32(a);
      if (found || L >>> 25 !== 4) return;
      for (let i = 4; i < 16; i += 4) { const q = bus.u32(a + i); if (q && !rom.ok(q)) return; }
      const lay = rom.layout(L);
      if (!lay) return;
      const b = backs.find((x) => x.w === lay.w + 15 && x.h === lay.h + 14);
      if (b) found = { hdr: a, bk: b.a };
    };
    scan(0x02000000, 0x40000, tryHdr);
    if (!found) scan(0x03000000, 0x8000, tryHdr);
    if (!found) return false;
    this.hdr = found.hdr; this.bk = found.bk;
    return true;
  }

  // the camera's top-left map cell, kept by the game in its save block
  pos() {
    const { bus, rom } = this;
    let sb = 0;
    if (rom.kind === "e") sb = bus.u32(0x03005D8C);
    else if (rom.kind === "frlg") sb = bus.u32(0x03005008);
    else if (rom.kind === "rs") sb = 0x02025734;
    if (sb >>> 24 !== 2) return null;
    return { x: bus.s16(sb), y: bus.s16(sb + 2) };
  }

  // Read everything the 3D view needs for this frame. Returns null when we aren't in the overworld.
  read(io16, vram) {
    const { bus, rom } = this;
    const disp = io16[0];
    if ((disp & 7) !== 0 || (disp & 0x80) || (disp & 0xC00) !== 0xC00) return null;
    if (!this.hdr) {
      if ((this.findWait = (this.findWait || 0) - 1) > 0) return null;
      this.findWait = 45;
      if (!this.find()) return null;
    }
    const lay = rom.layout(bus.u32(this.hdr));
    const bw = bus.u32(this.bk), bh = bus.u32(this.bk + 4), bp = bus.u32(this.bk + 8);
    if (!lay || bw !== lay.w + 15 || bh !== lay.h + 14) { if (++this.fails > 120) { this.fails = 0; this.hdr = 0; } return null; }
    const key = lay.t1 + ":" + lay.t2;
    if (key !== this.metaKey) {
      this.meta = rom.metatiles(lay.t1, lay.t2); this.metaKey = key;
      const sig = new Uint16Array(12), mh = (this.metaHash = new Uint32Array(1024)), { mt, lay: L } = this.meta;
      for (let m = 0; m < 1024; m++) {
        const b = mt.subarray(m * 8, m * 8 + 4), t = mt.subarray(m * 8 + 4, m * 8 + 8);
        for (let i = 0; i < 4; i++) {
          if (L[m] === 1) { sig[i] = b[i]; sig[4 + i] = t[i]; sig[8 + i] = 0; }
          else if (L[m] === 2) { sig[i] = b[i]; sig[4 + i] = 0; sig[8 + i] = t[i]; }
          else { sig[i] = 0x3014; sig[4 + i] = b[i]; sig[8 + i] = t[i]; }
        }
        mh[m] = hash12(sig);
      }
    }
    const mo = bus.off(bp);
    if (mo < 0) return null;
    const map = new Uint16Array(bus.buf.slice(mo, mo + bw * bh * 2));
    const cam = this.camera(io16, vram, map, bw, bh);
    if (!cam) { this.fails++; return null; }
    this.fails = 0;
    return { map, bw, bh, cam, meta: this.meta, kind: rom.kind };
  }

  camera(io16, vram, map, bw, bh) {
    const sbase = (n) => ((io16[4 + n] >> 8) & 31) * 0x800;
    const s1 = sbase(1), s2 = sbase(2), s3 = sbase(3);
    const hofs = io16[0x18 >> 1] & 0x1FF, vofs = io16[0x1A >> 1] & 0x1FF;
    const ring = new Uint32Array(256), sig = new Uint16Array(12);
    const v16 = (o) => vram[o] | (vram[o + 1] << 8);
    for (let my = 0; my < 16; my++) for (let mx = 0; mx < 16; mx++) {
      for (let i = 0; i < 4; i++) {
        const o = ((my * 2 + (i >> 1)) * 32 + mx * 2 + (i & 1)) * 2;
        sig[i] = v16(s3 + o); sig[4 + i] = v16(s2 + o); sig[8 + i] = v16(s1 + o);
      }
      ring[my * 16 + mx] = hash12(sig);
    }
    const s0 = (hofs >> 4) & 15, t0 = (vofs >> 4) & 15, mh = this.metaHash;
    const score = (bx0, by0, need) => {
      let ok = 0, n = 0;
      for (let l = 0; l < 10; l++) {
        const by = by0 + l;
        if (by < 0 || by >= bh) continue;
        for (let k = 0; k < 15; k++) {
          const bx = bx0 + k;
          if (bx < 0 || bx >= bw) continue;
          n++;
          if (ring[((t0 + l) & 15) * 16 + ((s0 + k) & 15)] === mh[map[by * bw + bx] & 0x3FF]) ok++;
          else if (need && n - ok > 150 * (1 - need)) return 0;
        }
      }
      return n > 60 ? ok / n : 0;
    };
    const cands = [];
    const p = this.pos();
    if (p) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) cands.push([p.x + dx, p.y + dy, dx || dy ? 1 : 2]);
    if (this.prev) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) cands.push([this.prev[0] + dx, this.prev[1] + dy, dx || dy ? 0 : 3]);
    let best = null;
    for (const [x, y, pref] of cands) {
      const s = score(x, y, 0);
      if (!best || s > best.s + 1e-6 || (Math.abs(s - best.s) <= 1e-6 && pref > best.pref)) best = { x, y, s, pref };
    }
    if (!best || best.s < 0.7) {
      // lost: search the whole map (not every frame)
      if ((this.searchWait = (this.searchWait || 0) - 1) > 0) return null;
      this.searchWait = 20;
      best = null;
      for (let y = -2; y < bh - 4; y++) for (let x = -2; x < bw - 8; x++) {
        const s = score(x, y, 0.7);
        if (s >= 0.7 && (!best || s > best.s)) best = { x, y, s };
      }
      if (!best) return null;
    }
    this.prev = [best.x, best.y];
    return { x: best.x * 16 + (hofs & 15), y: best.y * 16 + (vofs & 15), score: best.s };
  }
}

// ---------------------------------------------------------------------------------------------
// 3. Turning the map into 3D.
// The GBA draws the world in a straight-down "oblique" view: a wall's pixels sit above its base
// on screen. We lift each cell to the height that undoes that: walls stand up at the front of
// buildings, roofs and treetops sit on top of them. The whole map image is one sheet that we
// deform by a height for every pixel.

// metatile behaviours (pret: include/constants/metatile_behaviors.h)
const isWaterBeh = (b) => (b >= 0x10 && b <= 0x15) || b === 0x18 || b === 0x1A || b === 0x1B;
const isDoorBeh = (b, kind) => b === 0x60 || b === 0x69 || (kind !== "frlg" && (b === 0x6C || (b >= 0x8B && b <= 0x8D)));

function analyzeMap(st, decoder) {
  const { map, bw, bh, meta } = st;
  const n = bw * bh;
  const kind = new Uint8Array(n), base = new Int16Array(n), top = new Int16Array(n), height = new Uint8Array(n), cut = new Uint8Array(n), facade = new Uint8Array(n);
  const S = new Uint8Array(n), crown = new Uint8Array(n), anyTop = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = map[i], m = v & 0x3FF, col = (v >> 10) & 3, el = v >> 12;
    anyTop[i] = decoder.topVisible(m) ? 1 : 0;
    const top = anyTop[i] && meta.lay[m] !== 1;
    const water = el === 1 || isWaterBeh(meta.beh[m]);
    crown[i] = top ? 1 : 0;
    // doors can be walked into, but they're part of the wall
    S[i] = (col && !water) || top || isDoorBeh(meta.beh[m], st.kind) ? 1 : 0;
    if (!S[i] && water) kind[i] = 3;
  }
  // which bottom layers are plain ground: those we can cut away around trees
  const groundSig = new Set();
  const bsig = (m) => { const mt = meta.mt; return mt[m * 8] + "," + mt[m * 8 + 1] + "," + mt[m * 8 + 2] + "," + mt[m * 8 + 3]; };
  for (let i = 0; i < n; i++) if (!S[i]) groundSig.add(bsig(map[i] & 0x3FF));
  for (let x = 0; x < bw; x++) {
    let y = 0;
    while (y < bh) {
      if (!S[y * bw + x]) { y++; continue; }
      const s = y;
      y++;
      // a new tree/building starts where a top-layer cell sits under a plain solid one
      while (y < bh && S[y * bw + x] && !(crown[y * bw + x] && !crown[(y - 1) * bw + x])) y++;
      const e = y - 1, len = e - s + 1;
      let k = 0;
      while (k < len && !crown[(e - k) * bw + x]) k++;
      const W = k < len ? Math.max(1, Math.min(k, 3)) : len >= 4 ? 2 : 1;
      for (let r = s; r <= e; r++) {
        const i = r * bw + x;
        kind[i] = r > e - W ? 1 : 2; base[i] = e; top[i] = s; height[i] = W * 16; facade[i] = W;
        // trees, fences, posts: things drawn over plain ground get cut out of it
        cut[i] = anyTop[i] && groundSig.has(bsig(map[i] & 0x3FF)) ? 1 : 0;
      }
    }
  }
  return { kind, base, top, height, cut, facade };
}

// Decodes tiles from video memory into 16x16 RGBA metatile images (cached per frame).
class Decoder {
  constructor() { this.bot = []; this.top = []; this.stamp = new Int32Array(1024).fill(-1); this.frame = 0; this.topVis = new Int8Array(1024); }
  begin(vram, pram, meta, charBase) {
    this.vram = vram; this.meta = meta; this.cb = charBase; this.frame++;
    const pal = (this.pal = new Uint32Array(512));
    for (let i = 0; i < 512; i++) {
      const c = pram[i * 2] | (pram[i * 2 + 1] << 8);
      const r = c & 31, g = (c >> 5) & 31, b = (c >> 10) & 31;
      pal[i] = (255 << 24) | (((b << 3) | (b >> 2)) << 16) | (((g << 3) | (g >> 2)) << 8) | ((r << 3) | (r >> 2));
    }
    // the tile the game puts under "normal" metatiles (shows through their holes)
    this.under = new Uint32Array(256);
    for (let q = 0; q < 4; q++) this.tile(this.under, (q & 1) * 8, (q >> 1) * 8, 0x3014, 16);
  }
  tile(out, ox, oy, e, stride) {
    const t = e & 0x3FF, hf = (e >> 10) & 1, vf = (e >> 11) & 1, p = (e >> 12) << 4;
    const a = this.cb + t * 32, v = this.vram, pal = this.pal;
    let any = 0;
    for (let y = 0; y < 8; y++) {
      const row = a + (vf ? 7 - y : y) * 4;
      for (let x = 0; x < 8; x++) {
        const sx = hf ? 7 - x : x, byte = v[row + (sx >> 1)], idx = sx & 1 ? byte >> 4 : byte & 15;
        out[(oy + y) * stride + ox + x] = idx ? pal[p | idx] : 0;
        any |= idx;
      }
    }
    return any;
  }
  get(m) {
    if (this.stamp[m] !== this.frame) {
      const b = (this.bot[m] ||= new Uint32Array(256)), t = (this.top[m] ||= new Uint32Array(256)), mt = this.meta.mt;
      let tv = 0;
      for (let q = 0; q < 4; q++) {
        this.tile(b, (q & 1) * 8, (q >> 1) * 8, mt[m * 8 + q], 16);
        tv |= this.tile(t, (q & 1) * 8, (q >> 1) * 8, mt[m * 8 + 4 + q], 16);
      }
      this.topVis[m] = tv ? 1 : 0;
      this.stamp[m] = this.frame;
    }
    return m;
  }
  topVisible(m) { this.get(m); return this.topVis[m] === 1; }
}

// ---------------------------------------------------------------------------------------------
// 4. WebGL.

const m4 = {
  mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; },
  persp(fy, asp, n, f) { const t = 1 / Math.tan(fy / 2), o = new Float32Array(16); o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = (2 * f * n) / (n - f); return o; },
  ortho(l, r, b, t, n, f) { const o = new Float32Array(16); o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = -2 / (f - n); o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -(f + n) / (f - n); o[15] = 1; return o; },
  look(e, c, u) {
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], nrm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
    const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const z = nrm(sub(e, c)), x = nrm(cr(u, z)), y = cr(z, x);
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, e), -dot(y, e), -dot(z, e), 1]);
  },
};

const VS_TERRAIN = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D uH; uniform ivec2 uGrid; uniform mat4 uVP, uLight; uniform float uK;
out vec3 vW; out vec2 vUV; out vec4 vL; out vec3 vN; out float vAO;
float H(int x, int y) { return texelFetch(uH, ivec2(clamp(x, 0, uGrid.x - 1), clamp(y, 0, uGrid.y - 1)), 0).r; }
void main() {
  int ix = gl_VertexID % uGrid.x, iy = gl_VertexID / uGrid.x;
  vec2 hv = texelFetch(uH, ivec2(ix, iy), 0).rg;
  float h = hv.x; vAO = hv.y;
  float hx = (H(ix + 1, iy) - H(ix - 1, iy)) * .5, hy = (H(ix, iy + 1) - H(ix, iy - 1)) * .5;
  vN = normalize(vec3(-uK * hx, 1. + hy, -uK * hy));
  vec2 p = vec2(float(ix), float(iy)) + .5;
  // heights are stretched by uK so walls keep the game's proportions under the tilted camera
  vec3 w = vec3(p.x, h * uK, p.y + h);
  vW = w; vUV = p / vec2(uGrid); vL = uLight * vec4(w, 1.);
  gl_Position = uVP * vec4(w, 1.);
}`;
const FS_LIT = `
uniform highp sampler2DShadow uShadow; uniform vec3 uSun;
float shade(vec4 l, vec3 n) {
  vec3 p = l.xyz / l.w * .5 + .5;
  if (p.x < 0. || p.x > 1. || p.y < 0. || p.y > 1.) return 1.;
  float bias = .0012 + .002 * (1. - max(dot(n, uSun), 0.));
  float s = 0.; vec2 t = vec2(1. / 2048.);
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) s += texture(uShadow, vec3(p.xy + vec2(i, j) * t * 1.5, p.z - bias));
  return s / 9.;
}
// Faithful lighting: sunlit flat ground keeps the game's exact colours; shade only darkens a little.
vec3 light(vec3 c, vec3 n, float sh, float amb) {
  float d = max(dot(n, uSun), 0.) / uSun.y;          // 1 for flat ground in the sun
  float k = mix(amb, 1., clamp(d, 0., 1.) * sh);
  return c * k;
}`;
const FS_TERRAIN = `#version 300 es
precision highp float;
uniform sampler2D uImg; uniform vec2 uTex;
in vec3 vW; in vec2 vUV; in vec4 vL; in vec3 vN; in float vAO;
out vec4 o;
${FS_LIT}
void main() {
  vec3 n = normalize(vN);
  vec2 uv = vUV;
  // the stretched sides of buildings take their colour from the building, not the ground
  if (abs(n.x) > .55) uv.x -= sign(n.x) * .5 * uTex.x;
  if (n.z < -.35) uv.y += .5 * uTex.y;
  vec4 c = texture(uImg, uv);
  if (c.a < .5 || (c.a < .998 && (abs(n.x) > .9 || n.z < -.6))) discard;
  float sh = shade(vL, n);
  o = vec4(light(c.rgb, n, sh, .74) * (1. - vAO * .3), 1.);
}`;
const FS_DEPTH = `#version 300 es
precision highp float;
uniform sampler2D uImg; in vec2 vUV; out vec4 o;
void main() { if (texture(uImg, vUV).a < .5) discard; o = vec4(1.); }`;
const FS_TDEPTH = `#version 300 es
precision highp float;
uniform sampler2D uImg; in vec2 vUV; in vec3 vN; out vec4 o;
void main() { vec3 n = normalize(vN); float a = texture(uImg, vUV).a; if (a < .5 || (a < .998 && (abs(n.x) > .9 || n.z < -.6))) discard; o = vec4(1.); }`;
const VS_QUAD3 = `#version 300 es
precision highp float;
uniform mat4 uVP, uLight;
in vec3 aP; in vec2 aT; in vec3 aN;
out vec2 vUV; out vec4 vL; out vec3 vN; out vec3 vW;
void main() { vUV = aT; vN = aN; vW = aP; vL = uLight * vec4(aP, 1.); gl_Position = uVP * vec4(aP, 1.); }`;
const FS_QUAD3 = `#version 300 es
precision highp float;
uniform sampler2D uImg; uniform float uAmb; uniform vec3 uEye; uniform vec2 uFogR;
in vec2 vUV; in vec4 vL; in vec3 vN; in vec3 vW;
out vec4 o;
${FS_LIT}
void main() {
  vec4 c = texture(uImg, vUV);
  if (c.a < .5) discard;
  vec3 n = normalize(vN);
  vec3 col = light(c.rgb, n, shade(vL, n), uAmb);
  // distance haze (block mode looks far ahead)
  float f = smoothstep(uFogR.x, uFogR.y, length(vW - uEye));
  o = vec4(mix(col, vec3(.86, .93, .98), f), 1.);
}`;
const VS_SCREEN = `#version 300 es
precision highp float;
out vec2 vUV;
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUV = p; gl_Position = vec4(p * 2. - 1., 0., 1.); }`;
const FS_POST = `#version 300 es
precision highp float;
uniform sampler2D uScene; uniform vec2 uPx; uniform float uFocus, uBlur; uniform vec3 uFade; uniform vec3 uFog;
in vec2 vUV; out vec4 o;
const vec2 K[12] = vec2[](vec2(-.326,-.406),vec2(-.840,-.074),vec2(-.696,.457),vec2(-.203,.621),vec2(.962,-.195),vec2(.473,-.480),vec2(.519,.767),vec2(.185,-.893),vec2(.507,.064),vec2(.896,.412),vec2(-.322,-.933),vec2(-.792,-.598));
void main() {
  float d = vUV.y - uFocus;
  float r = smoothstep(.30, .55, d) * uBlur;
  vec3 c = texture(uScene, vUV).rgb, acc = c, glow = vec3(0.);
  float wsum = 1.;
  for (int i = 0; i < 12; i++) {
    vec3 s = texture(uScene, vUV + K[i] * uPx * max(r, 2.5)).rgb;
    float w = r > .5 ? 1. : 0.;
    acc += s * w; wsum += w;
    glow += max(s - .72, 0.);
  }
  c = acc / wsum;

  // far haze at the top of the view

  float l = dot(c, vec3(.299, .587, .114));

  vec2 q = vUV - .5;

  if (uFade.x > .5) c = mix(c, vec3(1.), uFade.z); else if (uFade.y > .5) c = mix(c, vec3(0.), uFade.z);
  o = vec4(clamp(c, 0., 1.), 1.);
}`;
const FS_OVER = `#version 300 es
precision highp float;
uniform sampler2D uImg; uniform vec3 uFade; in vec2 vUV; out vec4 o;
void main() {
  vec4 c = texture(uImg, vec2(vUV.x, 1. - vUV.y));
  if (c.a < .5) discard;
  vec3 r = c.rgb;
  if (uFade.x > .5) r = mix(r, vec3(1.), uFade.z); else if (uFade.y > .5) r = mix(r, vec3(0.), uFade.z);
  o = vec4(r, 1.);
}`;

function program(gl, vs, fs) {
  const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  ["aP", "aT", "aN"].forEach((n, i) => gl.bindAttribLocation(p, i, n));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, ""); u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}
function tex(gl, w, h, fmt = "rgba", filter) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  const f = filter || gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (fmt === "rgba") gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  else if (fmt === "rg32f") gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, w, h, 0, gl.RG, gl.FLOAT, null);
  else if (fmt === "depth") {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  return t;
}

const SUN = (() => { const v = [-0.5, 1, 0.55], l = Math.hypot(...v); return v.map((x) => x / l); })();
const FOG = [0.86, 0.93, 0.98];

class Renderer {
  constructor(canvas) {
    const gl = (this.gl = canvas.getContext("webgl2", { antialias: true, alpha: false, preserveDrawingBuffer: true }));
    if (!gl) throw new Error("WebGL2 isn't available");
    this.canvas = canvas;
    this.pT = program(gl, VS_TERRAIN, FS_TERRAIN);
    this.pTD = program(gl, VS_TERRAIN, FS_TDEPTH);
    this.pQ = program(gl, VS_QUAD3, FS_QUAD3);
    this.pQD = program(gl, VS_QUAD3, FS_DEPTH);
    this.pPost = program(gl, VS_SCREEN, FS_POST);
    this.pOver = program(gl, VS_SCREEN, FS_OVER);
    this.tImg = tex(gl, PW, PH); this.tGround = tex(gl, PW, PH); this.tH = tex(gl, PW, PH, "rg32f");
    this.tSpr = tex(gl, 512, 256); this.tOver = tex(gl, 240, 160);
    this.tShadow = tex(gl, 2048, 2048, "depth");
    this.fbShadow = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbShadow);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.tShadow, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // terrain grid: one vertex per pixel
    const idx = new Uint32Array((PW - 1) * (PH - 1) * 6);
    let k = 0;
    for (let y = 0; y < PH - 1; y++) for (let x = 0; x < PW - 1; x++) {
      const a = y * PW + x, b = a + 1, c = a + PW, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    this.nIdx = k;
    this.vaoT = gl.createVertexArray();
    gl.bindVertexArray(this.vaoT);
    this.ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    // quads (ground plane, sprites)
    this.vaoQ = gl.createVertexArray();
    gl.bindVertexArray(this.vaoQ);
    this.qb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.qb);
    for (const [name, size, off] of [["aP", 3, 0], ["aT", 2, 12], ["aN", 3, 20]]) {
      const loc = ["aP", "aT", "aN"].indexOf(name);
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 32, off);
    }
    gl.bindVertexArray(null);
    this.vaoB = gl.createVertexArray();
    gl.bindVertexArray(this.vaoB);
    this.bb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.bb);
    for (const [loc, size, off] of [[0, 3, 0], [1, 2, 12], [2, 3, 20]]) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 32, off); }
    gl.bindVertexArray(null);
    this.nBlock = 0;
    this.vaoS = gl.createVertexArray();
    this.fbScene = null;
  }
  size() {
    const c = this.canvas, r = c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = Math.round((r.width || 480) * dpr), h = Math.round((r.height || 320) * dpr);
    const k = Math.min(1, 1440 / w); w = Math.max(240, Math.round(w * k)); h = Math.max(160, Math.round(h * k));
    if (c.width !== w || c.height !== h || !this.fbScene) {
      c.width = w; c.height = h;
      const gl = this.gl;
      if (this.fbScene) { gl.deleteFramebuffer(this.fbScene); gl.deleteTexture(this.tScene); gl.deleteRenderbuffer(this.rbDepth); }
      this.tScene = tex(gl, w, h, "rgba", gl.LINEAR);
      this.rbDepth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.rbDepth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      this.fbScene = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbScene);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tScene, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.rbDepth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    return [w, h];
  }
  upload(t, w, h, data, fmt = "rgba") {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (fmt === "rgba") gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RG, gl.FLOAT, data);
  }
  draw(f) {
    const gl = this.gl;
    const [w, h] = this.size();
    // camera: tilted down at the point under the middle of the GBA screen
    const T = [f.tx, 0, f.tz];
    const pitch = (f.pitch * Math.PI) / 180, D = f.dist;
    this.k = f.k;
    const eye = [T[0], D * Math.sin(pitch), T[2] + D * Math.cos(pitch)];
    this.eye = eye; this.fogR = f.fogR || [1e5, 2e5]; this.blocks = !!f.blocks;
    if (f.blockMesh) { gl.bindBuffer(gl.ARRAY_BUFFER, this.bb); gl.bufferData(gl.ARRAY_BUFFER, f.blockMesh, gl.STATIC_DRAW); this.nBlock = f.blockMesh.length / 8; }
    const proj = m4.persp((f.fov * Math.PI) / 180, w / h, f.near || 20, 2000);
    const VP = m4.mul(proj, m4.look(eye, T, [0, 1, 0]));
    const LE = [T[0] + SUN[0] * 700, SUN[1] * 700, T[2] + SUN[2] * 700];
    const LVP = m4.mul(m4.ortho(-300, 300, -300, 300, 100, 1500), m4.look(LE, T, [0, 1, 0]));
    if (f.quads) { gl.bindBuffer(gl.ARRAY_BUFFER, this.qb); gl.bufferData(gl.ARRAY_BUFFER, f.quads, gl.DYNAMIC_DRAW); }
    gl.enable(gl.DEPTH_TEST);
    // pass 1: shadows
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbShadow);
    gl.viewport(0, 0, 2048, 2048);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    if (!this.blocks) this.terrain(this.pTD, LVP, LVP);
    this.quads(this.pQD, LVP, LVP, f);
    // pass 2: the scene
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbScene);
    gl.viewport(0, 0, w, h);
    gl.clearColor(FOG[0], FOG[1], FOG[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.blocks) this.terrain(this.pT, VP, LVP);
    this.quads(this.pQ, VP, LVP, f);
    // pass 3: blur, glow, colour, fades
    gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    const pp = this.pPost;
    gl.useProgram(pp.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tScene); gl.uniform1i(pp.u.uScene, 0);
    gl.uniform2f(pp.u.uPx, 1 / w, 1 / h);
    gl.uniform1f(pp.u.uFocus, f.focus); gl.uniform1f(pp.u.uBlur, f.blur * (w / 480));
    gl.uniform3fv(pp.u.uFade, f.fade); gl.uniform3fv(pp.u.uFog, FOG);
    gl.bindVertexArray(this.vaoS);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // pass 4: text boxes and menus, sharp, on top
    if (f.overlay) {
      const po = this.pOver;
      gl.useProgram(po.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tOver); gl.uniform1i(po.u.uImg, 0);
      gl.uniform3fv(po.u.uFade, f.fade);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindVertexArray(null);
  }
  bindLit(pr, LVP) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tShadow);
    if (pr.u.uShadow) gl.uniform1i(pr.u.uShadow, 2);
    if (pr.u.uSun) gl.uniform3fv(pr.u.uSun, SUN);
    if (pr.u.uLight) gl.uniformMatrix4fv(pr.u.uLight, false, LVP);
  }
  terrain(pr, VP, LVP) {
    const gl = this.gl;
    gl.useProgram(pr.p);
    gl.uniformMatrix4fv(pr.u.uVP, false, VP);
    gl.uniform2i(pr.u.uGrid, PW, PH);
    gl.uniform1f(pr.u.uK, this.k);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tImg); gl.uniform1i(pr.u.uImg, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tH); gl.uniform1i(pr.u.uH, 1);
    if (pr.u.uTex) gl.uniform2f(pr.u.uTex, 1 / PW, 1 / PH);
    if (pr === this.pT) { this.bindLit(pr, LVP); } else if (pr.u.uLight) gl.uniformMatrix4fv(pr.u.uLight, false, LVP);
    gl.bindVertexArray(this.vaoT);
    gl.drawElements(gl.TRIANGLES, this.nIdx, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }
  quads(pr, VP, LVP, f) {
    const gl = this.gl;
    gl.useProgram(pr.p);
    gl.uniformMatrix4fv(pr.u.uVP, false, VP);
    if (pr === this.pQ) this.bindLit(pr, LVP); else if (pr.u.uLight) gl.uniformMatrix4fv(pr.u.uLight, false, LVP);
    if (pr.u.uEye) gl.uniform3fv(pr.u.uEye, this.eye);
    if (pr.u.uFogR) gl.uniform2fv(pr.u.uFogR, this.fogR);
    // block mode: the map's buildings and trees as textured blocks and cut-outs
    if (this.blocks && this.nBlock) {
      gl.bindVertexArray(this.vaoB);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tImg); gl.uniform1i(pr.u.uImg, 0);
      if (pr.u.uAmb) gl.uniform1f(pr.u.uAmb, 0.74);
      gl.drawArrays(gl.TRIANGLES, 0, this.nBlock);
    }
    gl.bindVertexArray(this.vaoQ);
    // the ground under everything (seen through the gaps around trees and fences)
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tGround); gl.uniform1i(pr.u.uImg, 0);
    if (pr.u.uAmb) gl.uniform1f(pr.u.uAmb, 0.74);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (f.nSpr) {
      gl.bindTexture(gl.TEXTURE_2D, this.tSpr);
      if (pr.u.uAmb) gl.uniform1f(pr.u.uAmb, 0.85);
      gl.drawArrays(gl.TRIANGLES, 6, f.nSpr * 6);
    }
    gl.bindVertexArray(null);
  }
}

// ---------------------------------------------------------------------------------------------
// 5. Putting it together.

// Finds the GBA's memory for the game that's running, once per game, and hands out a reader.
// Shared by the 3D view and the shiny alert.
export function createGbaMemory(M) {
  let bus = null, locating = null, gameId = 0, err = "", lastTry = -1e9, tries = 0;
  return {
    reset() { bus = null; gameId++; tries = 0; lastTry = -1e9; err = ""; },
    // the reader, or null while it's still being found (searches twice a second at first, then less)
    get() {
      if (bus) return bus;
      const now = performance.now();
      if (!locating && now - lastTry > (tries < 8 ? 500 : 2000)) {
        lastTry = now; tries++;
        const id = gameId;
        locating = locateRegions(M)
          .then((at) => { if (id === gameId) { bus = new Bus(heapMemory(), at); err = ""; } })
          .catch((e) => { err = String(e.message || e); })
          .finally(() => { locating = null; });
      }
      return null;
    },
    get error() { return err; },
    get tries() { return tries; },
  };
}

const OBJ_SIZE = [[[8, 8], [16, 16], [32, 32], [64, 64]], [[16, 8], [32, 8], [32, 16], [64, 32]], [[8, 16], [8, 32], [16, 32], [32, 64]]];

export function createView3D({ mem, parent }) {
  let enabled = false, raf = 0, rom = null, gen = null, bus = null, at = null, renderer = null;
  let lastErr = "", fieldFrames = 0, offFrames = 0, shown = false, stats = {};
  const dec = new Decoder();
  const canvas = document.createElement("canvas");
  canvas.id = "screen3d";
  canvas.hidden = true;
  const img = new Uint32Array(PW * PH), ground = new Uint32Array(PW * PH), ht = new Float32Array(PW * PH);
  const roofD = new Float32Array(PW * PH), hta = new Float32Array(PW * PH * 2);
  const spr = new Uint32Array(512 * 256), over = new Uint32Array(240 * 160);
  let anal = null, analKey = "", lastWin = "";
  const tune = {}; // camera overrides for testing: pitch, dist, fov, focus, blur
  let style = "diorama"; // or "blocks"

  function show(on) {
    if (on === shown) return;
    shown = on; canvas.hidden = !on;
  }


  function buildWindow(st, cbase) {
    const { map, bw, bh, cam, meta } = st;
    const wx0 = Math.floor(cam.x / 16) - 5, wy0 = Math.floor(cam.y / 16) - 9;
    const key = analKey;
    for (let cy = 0; cy < GH; cy++) for (let cx = 0; cx < GW; cx++) {
      const bx = Math.min(bw - 1, Math.max(0, wx0 + cx)), by = Math.min(bh - 1, Math.max(0, wy0 + cy));
      const i = by * bw + bx, m = map[i] & 0x3FF;
      dec.get(m);
      const b = dec.bot[m], t = dec.top[m], k = anal.kind[i], cut = anal.cut[i] && k !== 0, normal = meta.lay[m] === 0;
      for (let y = 0; y < 16; y++) {
        const row = (cy * 16 + y) * PW + cx * 16;
        for (let x = 0; x < 16; x++) {
          const j = y * 16 + x, tp = t[j], bp = b[j] || (normal ? dec.under[j] : 0) || dec.pal[0];
          // cut-out pixels are marked with alpha 254 so the shader doesn't stretch them into walls
          img[row + x] = cut ? (tp ? (tp & 0xFFFFFF) | 0xFE000000 : 0) : tp || bp;
          // the ground layer: the full picture on open ground, the bottom layer under buildings and trees
          ground[row + x] = k === 0 || k === 3 ? tp || bp : bp;
        }
      }
    }
    // heights change only when we move a cell or the map changes
    const wkey = wx0 + "," + wy0 + "," + key + "," + style;
    let blockMesh = null;
    if (wkey !== lastWin) {
      lastWin = wkey;
      if (style === "blocks") blockMesh = buildBlocks(st, wx0, wy0);
      for (let cy = 0; cy < GH; cy++) for (let cx = 0; cx < GW; cx++) {
        const bx = Math.min(bw - 1, Math.max(0, wx0 + cx)), by = Math.min(bh - 1, Math.max(0, wy0 + cy));
        const i = by * bw + bx, k = anal.kind[i], H = anal.height[i], e = anal.base[i];
        for (let y = 0; y < 16; y++) {
          const row = (cy * 16 + y) * PW + cx * 16, r = by * 16 + y + 0.5;
          const v = k === 0 ? 0 : k === 3 ? -2.5 : k === 1 ? (e + 1) * 16 - r : H;
          for (let x = 0; x < 16; x++) { ht[row + x] = v; roofD[row + x] = k === 2 ? 1e4 : 0; }
        }
        // a cut-out (fence, trunk) stands where its lowest pixels touch the ground
        if (k === 1 && anal.cut[i] && by === e) {
          for (let x = 0; x < 16; x++) {
            let low = -1;
            for (let y = 15; y >= 0 && low < 0; y--) if (img[(cy * 16 + y) * PW + cx * 16 + x]) low = y;
            if (low < 0 || low === 15) continue;
            for (let y = 0; y < 16; y++) {
              const r = by * 16 + y + 0.5;
              ht[(cy * 16 + y) * PW + cx * 16 + x] = Math.max(0, by * 16 + low + 1 - r);
            }
          }
        }
      }
      // round off roofs and treetops: distance to the roof's edge, then a soft dome
      for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
        const i = y * PW + x;
        if (!roofD[i]) continue;
        let d = roofD[i];
        if (x > 0) d = Math.min(d, roofD[i - 1] + 1);
        if (y > 0) d = Math.min(d, roofD[i - PW] + 1);
        if (x > 0 && y > 0) d = Math.min(d, roofD[i - PW - 1] + 1.4);
        if (x < PW - 1 && y > 0) d = Math.min(d, roofD[i - PW + 1] + 1.4);
        roofD[i] = d;
      }
      for (let y = PH - 1; y >= 0; y--) for (let x = PW - 1; x >= 0; x--) {
        const i = y * PW + x;
        if (!roofD[i]) continue;
        let d = roofD[i];
        if (x < PW - 1) d = Math.min(d, roofD[i + 1] + 1);
        if (y < PH - 1) d = Math.min(d, roofD[i + PW] + 1);
        if (x < PW - 1 && y < PH - 1) d = Math.min(d, roofD[i + PW + 1] + 1.4);
        if (x > 0 && y < PH - 1) d = Math.min(d, roofD[i + PW - 1] + 1.4);
        roofD[i] = d;
        const H = ht[i], R = H > 20 ? 14 : 7, B = Math.min(12, H * 0.42), q = Math.min(d, R) / R;
        ht[i] = H + B * (1 - (1 - q) * (1 - q));
      }
      // gentle bumps on leaves and roofs, from how light or dark each pixel is
      for (let i = 0; i < PW * PH; i++) {
        if (!roofD[i]) continue;
        const c = img[i], l = ((c & 255) * 0.3 + ((c >> 8) & 255) * 0.59 + ((c >> 16) & 255) * 0.11) / 255;
        ht[i] += (l - 0.45) * 3.5 * Math.min(1, roofD[i] / 4);
      }
      // ambient occlusion: ground near tall things gets a little darker
      const tmp = new Float32Array(PW * PH), blur = new Float32Array(PW * PH), R = 7;
      for (let y = 0; y < PH; y++) {
        let acc = 0;
        for (let x = -R; x < PW + R; x++) {
          acc += ht[y * PW + Math.min(PW - 1, Math.max(0, x))];
          if (x - 2 * R - 1 >= -R) acc -= ht[y * PW + Math.min(PW - 1, Math.max(0, x - 2 * R - 1))];
          if (x - R >= 0 && x - R < PW) tmp[y * PW + x - R] = acc / (2 * R + 1);
        }
      }
      for (let x = 0; x < PW; x++) {
        let acc = 0;
        for (let y = -R; y < PH + R; y++) {
          acc += tmp[Math.min(PH - 1, Math.max(0, y)) * PW + x];
          if (y - 2 * R - 1 >= -R) acc -= tmp[Math.min(PH - 1, Math.max(0, y - 2 * R - 1)) * PW + x];
          if (y - R >= 0 && y - R < PH) blur[(y - R) * PW + x] = acc / (2 * R + 1);
        }
      }
      for (let i = 0; i < PW * PH; i++) {
        hta[i * 2] = ht[i];
        hta[i * 2 + 1] = Math.min(1, Math.max(0, (blur[i] - Math.max(0, ht[i])) / 22));
      }
      renderer.upload(renderer.tH, PW, PH, hta, "rg32f");
    }
    renderer.upload(renderer.tImg, PW, PH, new Uint8Array(img.buffer));
    renderer.upload(renderer.tGround, PW, PH, new Uint8Array(ground.buffer));
    return { wx0, wy0, blockMesh };
  }

  // Block mode: every building, wall and cliff in the map becomes a textured block (gabled roof on
  // houses), and trees, fences and posts become stand-up cut-outs. Built from the map, so it works anywhere.
  function buildBlocks(st, wx0, wy0) {
    const { bw, bh } = st, out = [];
    const V = (p, n) => out.push(p[0], p[1], p[2], p[3] / PW, p[4] / PH, n[0], n[1], n[2]);
    // p = [x, y, z, image x, image y]; quad corners a (top-left), b (top-right), c (bottom-left), d (bottom-right)
    const Q = (a, b, c, d, n) => { for (const p of [a, b, c, c, b, d]) V(p, n); };
    const nrm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
    for (let cx = 0; cx < GW; cx++) for (let cy = 0; cy < GH; cy++) {
      const bx = wx0 + cx, by = wy0 + cy;
      if (bx < 0 || by < 0 || bx >= bw || by >= bh) continue;
      const i = by * bw + bx, k = anal.kind[i];
      if ((k !== 1 && k !== 2) || anal.base[i] !== by) continue;   // one piece per column run, built from its bottom cell
      const e = by, sTop = anal.top[i], W = anal.facade[i], len = e - sTop + 1, R = len - W, H = W * 16;
      const X0 = cx * 16, X1 = X0 + 16;
      const row = (r) => (r - wy0) * 16;
      const zf = row(e + 1), vfT = row(e - W + 1), vfB = row(e + 1), vrT = row(sTop);
      if (anal.cut[i]) {
        const hh = len * 16, z = zf - 3;
        Q([X0, hh, z, X0, vrT], [X1, hh, z, X1, vrT], [X0, 0, z, X0, vfB], [X1, 0, z, X1, vfB], [0, 0.35, 1]);
        continue;
      }
      const zb = R > 0 ? row(sTop) + H : zf - 8;
      // front wall
      Q([X0, H, zf, X0, vfT], [X1, H, zf, X1, vfT], [X0, 0, zf, X0, vfB], [X1, 0, zf, X1, vfB], [0, 0, 1]);
      let Hr = H, zm = zf, vm = vfT;
      if (R >= 2 && H >= 32) {
        // gabled roof with its ridge running left to right
        zm = (zb + zf) / 2; Hr = H + Math.min(14, (zf - zb) * 0.35); vm = (vrT + vfT) / 2;
        Q([X0, Hr, zm, X0, vm], [X1, Hr, zm, X1, vm], [X0, H, zf, X0, vfT], [X1, H, zf, X1, vfT], nrm([0, zf - zm, Hr - H]));
        Q([X0, H, zb, X0, vrT], [X1, H, zb, X1, vrT], [X0, Hr, zm, X0, vm], [X1, Hr, zm, X1, vm], nrm([0, zm - zb, -(Hr - H)]));
      } else if (R >= 1) {
        Q([X0, H, zb, X0, vrT], [X1, H, zb, X1, vrT], [X0, H, zf, X0, vfT], [X1, H, zf, X1, vfT], [0, 1, 0]);
      } else {
        Q([X0, H, zb, X0, vfT], [X1, H, zb, X1, vfT], [X0, H, zf, X0, vfT + 1], [X1, H, zf, X1, vfT + 1], [0, 1, 0]);
      }
      // side walls where the block ends, coloured from its edge
      for (const [x, u, nx, nb] of [[X0, X0 + 0.5, -1, bx - 1], [X1, X1 - 0.5, 1, bx + 1]]) {
        const j = by * bw + nb;
        if (nb >= 0 && nb < bw && anal.kind[j] && anal.base[j] === e && anal.top[j] === sTop && !anal.cut[j]) continue;
        Q([x, H, zb, u, vfT], [x, H, zf, u, vfT], [x, 0, zb, u, vfB], [x, 0, zf, u, vfB], [nx, 0, 0]);
        if (Hr > H) for (const p of [[x, H, zb, u, vrT], [x, Hr, zm, u, vm], [x, H, zf, u, vfT]]) V(p, [nx, 0, 0]);
      }
      // the back, for shadows
      Q([X1, H, zb, X1, vrT], [X0, H, zb, X0, vrT], [X1, 0, zb, X1, vrT], [X0, 0, zb, X0, vrT], [0, 0, -1]);
    }
    return new Float32Array(out);
  }

  function buildSprites(oam, vram, disp, ox, oy, k) {
    // GBA sprite table -> textured cut-outs standing at their feet (+ a flat 2D layer for menus)
    const quads = [], pal = dec.pal, oneD = disp & 0x40;
    spr.fill(0);
    let sx = 0, sy = 0, rowH = 0, n = 0, overAny = false;
    const q = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, u0, v0, u1, v1, nx, ny, nz) => {
      // two triangles: a b c / c b d with a=top-left, b=top-right, c=bottom-left, d=bottom-right
      quads.push(ax, ay, az, u0, v0, nx, ny, nz, bx, by, bz, u1, v0, nx, ny, nz, cx, cy, cz, u0, v1, nx, ny, nz,
        cx, cy, cz, u0, v1, nx, ny, nz, bx, by, bz, u1, v0, nx, ny, nz, dx, dy, dz, u1, v1, nx, ny, nz);
    };
    for (let i = 127; i >= 0; i--) {
      const a0 = oam[i * 8] | (oam[i * 8 + 1] << 8), a1 = oam[i * 8 + 2] | (oam[i * 8 + 3] << 8), a2 = oam[i * 8 + 4] | (oam[i * 8 + 5] << 8);
      const aff = a0 & 0x100, dbl = a0 & 0x200;
      if (!aff && dbl) continue;
      if (((a0 >> 10) & 3) === 2) continue;
      const shape = a0 >> 14;
      if (shape === 3) continue;
      const [w, h] = OBJ_SIZE[shape][a1 >> 14];
      let y = a0 & 255, x = a1 & 511;
      if (y >= 160) y -= 256;
      if (x >= 240) x -= 512;
      const bw = aff && dbl ? w * 2 : w, bh = aff && dbl ? h * 2 : h;
      if (x + bw <= 0 || x >= 240 || y + bh <= 0 || y >= 160) continue;
      const prio = (a2 >> 10) & 3, bpp8 = a0 & 0x2000, tile0 = a2 & 0x3FF, p = 256 + ((a2 >> 12) << 4);
      const hf = !aff && a1 & 0x1000, vf = !aff && a1 & 0x2000;
      const px = (tx, ty) => {
        const ct = (tx >> 3), rt = (ty >> 3);
        const tn = oneD ? tile0 + (rt * (w >> 3) + ct) * (bpp8 ? 2 : 1) : tile0 + rt * 32 + ct * (bpp8 ? 2 : 1);
        const base = 0x10000 + ((tn * 32) & 0x7FFF);
        if (bpp8) { const c = vram[base + (ty & 7) * 8 + (tx & 7)]; return c ? pal[256 + c] : 0; }
        const byte = vram[base + (ty & 7) * 4 + ((tx & 7) >> 1)], c = tx & 1 ? byte >> 4 : byte & 15;
        return c ? pal[p + c] : 0;
      };
      if (prio === 0) {
        // menus and other screen-fixed things stay flat and sharp
        for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
          const X = x + (aff && dbl ? w / 2 : 0) + xx, Y = y + (aff && dbl ? h / 2 : 0) + yy;
          if (X < 0 || X >= 240 || Y < 0 || Y >= 160) continue;
          const c = px(hf ? w - 1 - xx : xx, vf ? h - 1 - yy : yy);
          if (c) { over[Y * 240 + X] = c; overAny = true; }
        }
        continue;
      }
      if (sx + w > 512) { sx = 0; sy += rowH; rowH = 0; }
      if (sy + h > 256) break;
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) spr[(sy + yy) * 512 + sx + xx] = px(hf ? w - 1 - xx : xx, vf ? h - 1 - yy : yy);
      const u0 = sx / 512, v0 = sy / 256, u1 = (sx + w) / 512, v1 = (sy + h) / 256;
      const X0 = ox + x + (aff && dbl ? w / 2 : 0), Yb = oy + y + (aff && dbl ? h / 2 : 0) + h;
      const zf = Yb - 1 + (128 - i) * 0.01;
      if (h <= 8 && w >= 8) {
        // small flat things (shadows, ripples) lie on the ground
        q(X0, 0.35, Yb - h, X0 + w, 0.35, Yb - h, X0, 0.35, Yb, X0 + w, 0.35, Yb, u0, v0, u1, v1, 0, 1, 0);
      } else {
        q(X0, h * k, zf, X0 + w, h * k, zf, X0, 0, zf, X0 + w, 0, zf, u0, v0, u1, v1, 0, 0.35, 1);
      }
      n++;
      sx += w; rowH = Math.max(rowH, h);
    }
    renderer.upload(renderer.tSpr, 512, 256, new Uint8Array(spr.buffer));
    return { quads, n, overAny };
  }

  function buildOverlay(io16, vram, disp) {
    if (!(disp & 0x100)) return false;
    const cnt = io16[4], cb = ((cnt >> 2) & 3) * 0x4000, sb = ((cnt >> 8) & 31) * 0x800;
    const hs = io16[8] & 511, vs = io16[9] & 511, pal = dec.pal;
    let any = false;
    for (let y = 0; y < 160; y++) {
      const ry = (y + vs) & 255;
      for (let x = 0; x < 240; x++) {
        const rx = (x + hs) & 255, o = sb + ((ry >> 3) * 32 + (rx >> 3)) * 2, e = vram[o] | (vram[o + 1] << 8);
        const t = e & 0x3FF, fx = e & 0x400 ? 7 - (rx & 7) : rx & 7, fy = e & 0x800 ? 7 - (ry & 7) : ry & 7;
        const byte = vram[cb + t * 32 + fy * 4 + (fx >> 1)], c = fx & 1 ? byte >> 4 : byte & 15;
        if (c) { over[y * 240 + x] = pal[((e >> 12) << 4) | c]; any = true; }
      }
    }
    return any;
  }

  function frame() {
    raf = requestAnimationFrame(frame);
    if (!enabled || !rom?.kind) return show(false);
    const b = mem.get();
    if (!b) return show(false);
    if (b !== bus) { bus = b; at = b.at; gen = new Gen3(bus, rom); }
    const t0 = performance.now();
    bus.refresh();
    const u8 = bus.u8;
    const ioB = u8.slice(at.io, at.io + 0x60), io16 = new Uint16Array(ioB.buffer);
    const vram = u8.subarray(at.vram, at.vram + 0x18000);
    stats.disp = io16[0].toString(16);
    const st = gen.read(io16, vram);
    if (!st) { if (++offFrames > 2) { fieldFrames = 0; show(false); } return; }
    offFrames = 0;
    if (!renderer) {
      try { renderer = new Renderer(canvas); } catch (e) { lastErr = "WebGL: " + e.message; enabled = false; return show(false); }
    }
    const pram = u8.slice(at.pram, at.pram + 0x400), oam = u8.slice(at.oam, at.oam + 0x400), vr = vram.slice();
    const disp = io16[0], cbase = ((io16[6] >> 2) & 3) * 0x4000;
    dec.begin(vr, pram, st.meta, cbase);
    // map analysis is redone only when the map changes (doors, new maps)
    let h = st.bw * 131 + st.bh;
    for (let i = 0; i < st.map.length; i++) h = (Math.imul(h, 31) + st.map[i]) | 0;
    const key = gen.metaKey + ":" + h;
    if (key !== analKey) { anal = analyzeMap(st, dec); analKey = key; }
    const { wx0, wy0, blockMesh } = buildWindow(st, cbase);
    const ox = st.cam.x - wx0 * 16, oy = st.cam.y - wy0 * 16;
    over.fill(0);
    const blocks = style === "blocks";
    // diorama: high camera, heights stretched to undo its tilt (the game draws heights at ground scale);
    // blocks: a close camera following just behind the player, real heights, haze in the distance
    const cam = blocks
      ? { pitch: 30, dist: 215, fov: 50, focus: 0.5, blur: 0, near: 6, fogR: [250, 440], ahead: 22, ...tune }
      : { pitch: 52, dist: 470, fov: 20, focus: 0.5, blur: 1.6, ahead: 0, ...tune };
    cam.k = blocks ? 1 : Math.tan((cam.pitch * Math.PI) / 180);
    const s = buildSprites(oam, vr, disp, ox, oy, cam.k);
    const ovr = buildOverlay(io16, vr, disp) || s.overAny;
    if (ovr) renderer.upload(renderer.tOver, 240, 160, new Uint8Array(over.buffer));
    const g = (x, z) => [x * PW, -0.3, z * PH, x, z, 0, 1, 0];
    const ground = [...g(0, 0), ...g(1, 0), ...g(0, 1), ...g(0, 1), ...g(1, 0), ...g(1, 1)];
    const quads = new Float32Array(ground.concat(s.quads));
    // fades the game does with blending registers
    const bld = io16[0x50 >> 1], ev = Math.min(16, io16[0x54 >> 1] & 31) / 16, eff = (bld >> 6) & 3;
    const fade = [eff === 2 ? 1 : 0, eff === 3 ? 1 : 0, eff >= 2 ? ev : 0];
    renderer.draw({
      tx: ox + 120, tz: oy + 84 - cam.ahead, ...cam, blocks, blockMesh, quads, nSpr: s.n, overlay: ovr, fade,
    });
    if (++fieldFrames > 1) show(true);
    stats = { ...stats, ms: +(performance.now() - t0).toFixed(1), cam: st.cam, win: [wx0, wy0], map: [st.bw, st.bh], sprites: s.n, overlay: ovr };
  }

  return {
    canvas,
    get enabled() { return enabled; },
    supported() { return !!rom?.kind; },
    setEnabled(on) {
      enabled = !!on;
      if (enabled && !raf) raf = requestAnimationFrame(frame);
      if (!enabled) { cancelAnimationFrame(raf); raf = 0; show(false); }
      if (enabled && !canvas.parentNode) parent().append(canvas);
    },
    // call when a game starts (romBytes) or stops (null)
    game(romBytes) {
      rom = romBytes ? new Rom(romBytes) : null;
      at = null; gen = null; bus = null; anal = null; analKey = ""; lastWin = ""; stats = {}; fieldFrames = 0;
      show(false);
      if (enabled && !canvas.parentNode) parent().append(canvas);
    },
    tune,
    get style() { return style; },
    setStyle(s) { style = s === "blocks" ? "blocks" : "diorama"; lastWin = ""; },
    attach() { if (!canvas.parentNode || canvas.parentNode !== parent()) parent().append(canvas); },
    debug() {
      return { enabled, shown, kind: rom?.kind, code: rom?.code, regions: at, error: lastErr || mem.error, tries: mem.tries, hdr: gen?.hdr?.toString(16), backup: gen?.bk?.toString(16), ...stats };
    },
  };
}
