// Applies a ROM hack patch to your own game file, on the phone. Supports the three common formats:
// xdelta (VCDIFF, RFC 3284, including xdelta's default .xz compression), BPS, UPS and IPS.
// The game is read a piece at a time, and the result goes to a "sink" piece by piece (on the phone's
// storage, see ds-store.js), so a 512 MB DS game never has to sit in memory whole.
//
// Result: { blob, mismatches, checked }. A mismatch means part of the result didn't match the
// patch's own checksum (usually a slightly different copy of the game); the caller decides
// whether to keep it, like the "checksum validation" switch in desktop patchers.

import { XzStream } from "./xz.js?v=2026.12.17-10";
import { undjw } from "./djw.js?v=2026.12.17-10";

export class PatchError extends Error {}

export function patchKind(p) {
  const s = (n) => String.fromCharCode(...p.subarray(0, n));
  if (p.length >= 4 && p[0] === 0xD6 && p[1] === 0xC3 && p[2] === 0xC4 && p[3] === 0x00) return "xdelta";
  if (p.length >= 4 && s(4) === "BPS1") return "bps";
  if (p.length >= 4 && s(4) === "UPS1") return "ups";
  if (p.length >= 5 && s(5) === "PATCH") return "ips";
  return null;
}

export function memorySink() {
  const parts = [];
  return { async write(b) { parts.push(b); }, async blob() { return new Blob(parts, { type: "application/octet-stream" }); }, async clear() { parts.length = 0; } };
}

// patch: Uint8Array. source: Blob (or File). sink: where the result goes (default: memory).
export async function applyPatch(patch, source, onProgress = () => {}, sink = memorySink()) {
  const kind = patchKind(patch);
  if (kind === "xdelta") return applyVcdiff(patch, source, onProgress, sink);
  if (kind === "bps") return applyBps(patch, source, onProgress, sink);
  if (kind === "ups") return applyUps(patch, source, onProgress, sink);
  if (kind === "ips") return applyIps(patch, source, sink);
  throw new PatchError("That isn't a patch file Pocket Link can read (.xdelta, .bps, .ups or .ips).");
}

const tick = () => new Promise((r) => setTimeout(r, 0)); // let the page breathe (and draw progress)
const SHORT = "The patch file is cut short. Try downloading it again.";

// Reads [at, at+len) of a Blob. Past the end of the file it reads 0xFF: DS games are often
// "trimmed" (the 0xFF padding at the end removed), and patches may still refer to that padding.
async function readPadded(blob, at, len) {
  const out = new Uint8Array(len);
  const end = Math.min(blob.size, at + len);
  if (end > at) out.set(new Uint8Array(await blob.slice(at, end).arrayBuffer()), 0);
  if (end < at + len) out.fill(0xFF, Math.max(0, end - at));
  return out;
}

// ---------- xdelta / VCDIFF ----------
const NOOP = 0, ADD = 1, RUN = 2, COPY = 3;
const CODE_TABLE = (() => {
  const t = [];
  const e = (t1, s1, m1, t2 = NOOP, s2 = 0, m2 = 0) => t.push([t1, s1, m1, t2, s2, m2]);
  e(RUN, 0, 0);
  for (let s = 0; s <= 17; s++) e(ADD, s, 0);
  for (let m = 0; m < 9; m++) { e(COPY, 0, m); for (let s = 4; s <= 18; s++) e(COPY, s, m); }
  for (let m = 0; m < 6; m++) for (let a = 1; a <= 4; a++) for (let c = 4; c <= 6; c++) e(ADD, a, 0, COPY, c, m);
  for (let m = 6; m < 9; m++) for (let a = 1; a <= 4; a++) e(ADD, a, 0, COPY, 4, m);
  for (let m = 0; m < 9; m++) e(COPY, 4, m, ADD, 1, 0);
  return t;
})();

function adler32(b) {
  let a = 1, s = 0;
  for (let i = 0; i < b.length;) {
    const end = Math.min(b.length, i + 3800);
    for (; i < end; i++) { a += b[i]; s += a; }
    a %= 65521; s %= 65521;
  }
  return ((s << 16) | a) >>> 0;
}

async function applyVcdiff(p, source, onProgress, sink) {
  let pos = 4;
  const byte = () => { if (pos >= p.length) throw new PatchError(SHORT); return p[pos++]; };
  const int = () => { let v = 0, b; do { b = byte(); v = v * 128 + (b & 127); } while (b & 128); return v; };
  const hdr = byte();
  let second = 0;
  if (hdr & 1) {
    second = byte(); // 2 = lzma (xdelta's default), 1 = djw, 16 = fgk
    if (second !== 2 && second !== 1) throw new PatchError("This patch was made with a kind of compression Pocket Link can't read yet. Look for a .bps version of the patch, or one made with xdelta's default settings.");
  }
  if (hdr & 2) throw new PatchError("This patch uses a custom layout Pocket Link can't read.");
  if (hdr & 4) { const n = int(); pos += n; }

  let mismatches = 0, checked = 0, tOff = 0;
  const badAt = [];
  let srcNeeded = 0; // how much of the game file the patch reads // where in the result the pieces that didn't match are: [start, length]
  const xz = { 1: new XzStream(), 2: new XzStream(), 4: new XzStream() }; // one stream per kind of section, across windows
  // The game is read in 64 KB pages, and only the pages a window actually copies from: a first pass
  // over the window's instructions finds them (addresses don't depend on the data), then they're
  // loaded and the second pass builds the window. Memory stays small however the patch was made.
  const PG = 65536, MAXPAGES = 768; // up to 48 MB of the game kept between windows
  const pages = new Map(); // page number -> bytes (Map order = least recently used first)
  const loadPages = async (want) => {
    const missing = [...want].filter((n) => !pages.has(n)).sort((a, b) => a - b);
    for (let i = 0; i < missing.length;) {
      let j = i; // read runs of neighbouring pages in one go
      while (j + 1 < missing.length && missing[j + 1] === missing[j] + 1 && j - i < 255) j++;
      const first = missing[i], n = missing[j] - first + 1, bytes = await readPadded(source, first * PG, n * PG);
      for (let k = 0; k < n; k++) pages.set(first + k, bytes.slice(k * PG, (k + 1) * PG));
      i = j + 1;
    }
    for (const n of want) { const b = pages.get(n); pages.delete(n); pages.set(n, b); } // mark as recently used
    for (const n of pages.keys()) { if (pages.size <= Math.max(MAXPAGES, want.size)) break; if (!want.has(n)) pages.delete(n); }
  };
  let outBuf = null; // reused for every window
  const readTarget = async (at, len) => new Uint8Array(await (await sink.blob()).slice(at, at + len).arrayBuffer());
  const sint = (buf, at) => { let v = 0, b; do { b = buf[at.v++]; v = v * 128 + (b & 127); } while (b & 128); return v; };
  const bad = () => new PatchError("The patch doesn't fit this game file. Check it's the right game.");

  while (pos < p.length) {
    const win = byte();
    let seg = null, segAt = 0, slen = 0;
    if (win & 3) {
      slen = int(); segAt = int();
      if (win & 1) { srcNeeded = Math.max(srcNeeded, segAt + slen); if (segAt > source.size + (64 << 20)) throw new PatchError("This patch is for a different, bigger game file. Check you picked the right game."); }
      else seg = await readTarget(segAt, slen); // copies from earlier output (rare)
    }
    int(); // length of this window's delta encoding
    const tlen = int(), delta = byte();
    if (delta && !second) throw new PatchError("The patch file looks damaged. Try downloading it again.");
    const dataLen = int(), instLen = int(), addrLen = int();
    let sum = null;
    if (win & 4) { sum = ((p[pos] << 24) | (p[pos + 1] << 16) | (p[pos + 2] << 8) | p[pos + 3]) >>> 0; pos += 4; }
    const s0 = pos, s1 = s0 + dataLen, s2 = s1 + instLen, s3 = s2 + addrLen;
    if (s3 > p.length) throw new PatchError(SHORT);
    pos = s3;
    // each section may be compressed: a length, then that section's compressed bytes
    const section = (a, b, bit) => {
      const raw = p.subarray(a, b);
      if (!(delta & bit)) return raw;
      let k = 0, n = 0, x;
      do { x = raw[k++]; n = n * 128 + (x & 127); } while (x & 128);
      try { return second === 1 ? undjw(raw.subarray(k), n) : xz[bit].read(raw.subarray(k), n); } catch (e) { throw new PatchError("Couldn't unpack the patch (" + e.message + "). Try downloading it again."); }
    };
    const D = section(s0, s1, 1), I = section(s1, s2, 2), A = section(s2, s3, 4);
    if (!outBuf || outBuf.length < tlen) outBuf = null, outBuf = new Uint8Array(tlen);
    const out = outBuf.subarray(0, tlen);
    const fromGame = !seg && slen > 0;

    // dry: only work out which pages of the game are needed
    const pass = (dry, need) => {
      const near = [0, 0, 0, 0], same = new Array(768).fill(0), ip = { v: 0 }, ap = { v: 0 };
      let next = 0, o = 0, d = 0;
      const addr = (here, mode) => {
        let x;
        if (mode === 0) x = sint(A, ap);
        else if (mode === 1) x = here - sint(A, ap);
        else if (mode < 6) x = near[mode - 2] + sint(A, ap);
        else x = same[(mode - 6) * 256 + A[ap.v++]];
        near[next] = x; next = (next + 1) & 3; same[x % 768] = x;
        return x;
      };
      const run = (type, size, mode) => {
        if (type === NOOP) return;
        if (!size) size = sint(I, ip);
        if (o + size > tlen) throw bad();
        if (type === ADD) { if (!dry) out.set(D.subarray(d, d + size), o); d += size; o += size; return; }
        if (type === RUN) { if (!dry) out.fill(D[d], o, o + size); d++; o += size; return; }
        let x = addr(slen + o, mode);
        if (x < 0 || x >= slen + o) throw bad();
        if (x < slen) {
          const n = Math.min(size, slen - x);
          if (seg) { if (!dry) out.set(seg.subarray(x, x + n), o); }
          else if (dry) { for (let pg = Math.floor((segAt + x) / PG), last = Math.floor((segAt + x + n - 1) / PG); pg <= last; pg++) need.add(pg); }
          else {
            for (let at = segAt + x, m = n, w = o; m > 0;) {
              const pg = Math.floor(at / PG), off = at - pg * PG, k = Math.min(m, PG - off);
              out.set(pages.get(pg).subarray(off, off + k), w); at += k; w += k; m -= k;
            }
          }
          o += n; size -= n; x = slen;
        }
        if (dry) { o += size; return; }
        for (let k = x - slen; size > 0; size--) out[o++] = out[k++]; // may overlap what it writes
      };
      while (ip.v < I.length) {
        const [t1, z1, m1, t2, z2, m2] = CODE_TABLE[I[ip.v++]];
        run(t1, z1, m1); run(t2, z2, m2);
      }
      return o;
    };
    if (fromGame) { const need = new Set(); pass(true, need); await loadPages(need); }
    const o = pass(false);
    if (o !== tlen) throw bad();
    if (sum != null) { checked++; if (adler32(out) !== sum) { mismatches++; badAt.push([tOff, tlen]); } }
    tOff += tlen;
    await sink.write(new Blob([out]));
    onProgress(pos / p.length);
    await tick();
  }
  return { blob: await sink.blob(), mismatches, checked, badAt, srcNeeded };
}

// ---------- BPS ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b, c = 0xFFFFFFFF) { for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return c >>> 0; }
const crcEnd = (c) => (c ^ 0xFFFFFFFF) >>> 0;

// The game, read in 1 MB pages and kept in a small cache.
class Pages {
  constructor(blob, size) { this.blob = blob; this.size = size; this.map = new Map(); }
  async page(i) {
    let b = this.map.get(i);
    if (b) { this.map.delete(i); this.map.set(i, b); return b; }
    b = await readPadded(this.blob, i * 1048576, Math.min(1048576, Math.max(0, this.size - i * 1048576)));
    this.map.set(i, b);
    if (this.map.size > 48) this.map.delete(this.map.keys().next().value);
    return b;
  }
  // copies len bytes from at into out[o]
  async copy(out, o, at, len) {
    while (len > 0) {
      const i = Math.floor(at / 1048576), off = at - i * 1048576, pg = await this.page(i), n = Math.min(len, pg.length - off);
      if (n <= 0) throw new PatchError("The patch reads past the end of the game. Check it's the right game.");
      out.set(pg.subarray(off, off + n), o); o += n; at += n; len -= n;
    }
  }
}

// The result, written in 8 MB chunks to the sink. Remembers recent chunks for copies within the result.
class Out {
  constructor(sink, total) { this.sink = sink; this.total = total; this.buf = new Uint8Array(Math.min(total, 8 << 20) || 1); this.n = 0; this.flushed = 0; this.crc = 0xFFFFFFFF; this.back = null; }
  get pos() { return this.flushed + this.n; }
  async flush() {
    if (!this.n) return;
    const chunk = this.buf.subarray(0, this.n);
    this.crc = crc32(chunk, this.crc);
    await this.sink.write(new Blob([chunk]));
    this.back = { at: this.flushed, b: chunk.slice() };
    this.flushed += this.n; this.n = 0;
    this.buf = new Uint8Array(Math.min(this.total - this.flushed, 8 << 20) || 1);
  }
  async bytes(src, s, len) { // from a Uint8Array
    while (len > 0) {
      const n = Math.min(len, this.buf.length - this.n);
      this.buf.set(src.subarray(s, s + n), this.n); this.n += n; s += n; len -= n;
      if (this.n === this.buf.length) await this.flush();
    }
  }
  async byteAt(at) { // a byte already written
    if (at >= this.flushed) return this.buf[at - this.flushed];
    if (this.back && at >= this.back.at && at < this.back.at + this.back.b.length) return this.back.b[at - this.back.at];
    const blob = await this.sink.blob(), at0 = Math.max(0, at - (4 << 20));
    this.back = { at: at0, b: new Uint8Array(await blob.slice(at0, Math.min(this.flushed, at0 + (8 << 20))).arrayBuffer()) };
    return this.back.b[at - at0];
  }
  async push(v) { this.buf[this.n++] = v; if (this.n === this.buf.length) await this.flush(); }
}

async function applyBps(p, source, onProgress, sink) {
  let pos = 4;
  const num = () => { let v = 0, sh = 1; for (;;) { if (pos >= p.length) throw new PatchError(SHORT); const x = p[pos++]; v += (x & 127) * sh; if (x & 128) return v; sh *= 128; v += sh; } };
  const srcSize = num(), tgtSize = num(), meta = num();
  pos += meta;
  const le32 = (at) => (p[at] | (p[at + 1] << 8) | (p[at + 2] << 16) | (p[at + 3] << 24)) >>> 0;
  const end = p.length - 12;
  // the patch says which game it's for: check (a trimmed copy reads as padded with 0xFF)
  let c = 0xFFFFFFFF;
  for (let at = 0; at < srcSize; at += 8 << 20) { c = crc32(await readPadded(source, at, Math.min(8 << 20, srcSize - at)), c); await tick(); }
  let mismatches = crcEnd(c) !== le32(end) ? 1 : 0;
  const src = new Pages(source, srcSize), out = new Out(sink, tgtSize);
  const tmp = new Uint8Array(1 << 20);
  let sRel = 0, tRel = 0, n = 0;
  const fromSource = async (at, len) => {
    while (len > 0) { const k = Math.min(len, tmp.length); await src.copy(tmp, 0, at, k); await out.bytes(tmp, 0, k); at += k; len -= k; }
  };
  while (pos < end) {
    const act = num(), cmd = act % 4, len = Math.floor(act / 4) + 1;
    if (out.pos + len > tgtSize) throw new PatchError("The patch doesn't fit this game file. Check it's the right game.");
    if (cmd === 0) await fromSource(out.pos, len);
    else if (cmd === 1) { await out.bytes(p, pos, len); pos += len; }
    else {
      const d = num(), off = (d & 1 ? -1 : 1) * Math.floor(d / 2);
      if (cmd === 2) { sRel += off; await fromSource(sRel, len); sRel += len; }
      else { tRel += off; for (let k = 0; k < len; k++) await out.push(await out.byteAt(tRel++)); }
    }
    if (++n % 50000 === 0) { onProgress(pos / end); await tick(); }
  }
  await out.flush();
  if (out.pos !== tgtSize) throw new PatchError("The patch doesn't fit this game file. Check it's the right game.");
  if (crcEnd(out.crc) !== le32(end + 4)) mismatches++;
  return { blob: await sink.blob(), mismatches, checked: 2, sourceOk: crcEnd(c) === le32(end) };
}

// ---------- UPS (used by many GBA hacks, e.g. Pokémon Unbound) ----------
// The result starts as a copy of the game; each record skips ahead, then XORs bytes in up to a 0.
// The footer holds the checksums of the game it's for, of the result, and of the patch.
async function applyUps(p, source, onProgress, sink) {
  let pos = 4;
  const end = p.length - 12;
  const num = () => { let v = 0, sh = 1; for (;;) { if (pos >= end) throw new PatchError(SHORT); const x = p[pos++]; v += (x & 127) * sh; if (x & 128) return v; sh *= 128; v += sh; } };
  const le32 = (at) => (p[at] | (p[at + 1] << 8) | (p[at + 2] << 16) | (p[at + 3] << 24)) >>> 0;
  if (crcEnd(crc32(p.subarray(0, p.length - 4))) !== le32(p.length - 4)) throw new PatchError("The patch file is damaged. Try downloading it again.");
  const inSize = num(), outSize = num();
  if (outSize > (64 << 20)) throw new PatchError("This patch makes a game too big for a GBA.");
  const src = new Uint8Array(await source.slice(0, inSize).arrayBuffer());
  const sourceOk = src.length === inSize && crcEnd(crc32(src)) === le32(end);
  const out = new Uint8Array(outSize);
  out.set(src.subarray(0, Math.min(src.length, outSize)));
  let at = 0, n = 0;
  while (pos < end) {
    at += num();
    for (;;) {
      if (pos >= end) throw new PatchError(SHORT);
      const x = p[pos++];
      if (at < outSize) out[at] = (at < src.length ? src[at] : 0) ^ x;
      at++;
      if (!x) break;
    }
    if (++n % 20000 === 0) { onProgress(pos / end); await tick(); }
  }
  const mismatches = (sourceOk ? 0 : 1) + (crcEnd(crc32(out)) !== le32(end + 4) ? 1 : 0);
  await sink.write(new Blob([out]));
  return { blob: await sink.blob(), mismatches, checked: 2, sourceOk };
}

// ---------- IPS (small patches, mostly Game Boy Advance) ----------
async function applyIps(p, source, sink) {
  let out = new Uint8Array(await source.arrayBuffer()), pos = 5;
  const grow = (n) => { if (n > out.length) { const b = new Uint8Array(n); b.set(out); out = b; } };
  while (pos + 3 <= p.length) {
    if (p[pos] === 0x45 && p[pos + 1] === 0x4F && p[pos + 2] === 0x46) { // "EOF"
      if (pos + 6 <= p.length) { const t = (p[pos + 3] << 16) | (p[pos + 4] << 8) | p[pos + 5]; out = out.slice(0, t); }
      break;
    }
    if (pos + 5 > p.length) throw new PatchError(SHORT);
    const at = (p[pos] << 16) | (p[pos + 1] << 8) | p[pos + 2], size = (p[pos + 3] << 8) | p[pos + 4];
    pos += 5;
    if (size) { grow(at + size); out.set(p.subarray(pos, pos + size), at); pos += size; }
    else { const n = (p[pos] << 8) | p[pos + 1], v = p[pos + 2]; pos += 3; grow(at + n); out.fill(v, at, at + n); }
  }
  await sink.write(new Blob([out]));
  return { blob: await sink.blob(), mismatches: 0, checked: 0 };
}
