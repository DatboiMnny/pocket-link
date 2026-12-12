// Reads the running GBA game's memory (RAM, video memory, palettes, sprite table, I/O registers).
// The emulator is WebAssembly, so the GBA's memory lives somewhere inside its heap. We keep a handle on
// the heap when it's created, then find each region by taking a save state (which holds a copy of
// every region) and looking for it. Used by the shiny alert.

export function captureWasmMemory() {
  if (window.__plMems) return;
  const Orig = WebAssembly.Memory, mems = (window.__plMems = []);
  function Memory(desc) { const m = new Orig(desc); mems.push(m); return m; }
  Memory.prototype = Orig.prototype;
  WebAssembly.Memory = Memory;
}
export function heapMemory() {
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


// Reads bytes at GBA addresses (work RAM only: 0x02xxxxxx and 0x03xxxxxx).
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


// Finds the GBA's memory for the game that's running, once per game, and hands out a reader.
// Used by the shiny alert.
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
