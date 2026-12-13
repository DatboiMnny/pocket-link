// Applies a ROM hack patch to your own game file, on the phone. Supports the three common formats:
// xdelta (VCDIFF, RFC 3284), BPS and IPS. The game is read from a Blob a piece at a time and the
// result is built as a Blob, so a 512 MB DS game doesn't have to sit in memory twice.

import { XzStream } from "./xz.js";

export class PatchError extends Error {}

export function patchKind(p) {
  const s = (n) => String.fromCharCode(...p.subarray(0, n));
  if (p.length >= 4 && p[0] === 0xD6 && p[1] === 0xC3 && p[2] === 0xC4 && p[3] === 0x00) return "xdelta";
  if (p.length >= 4 && s(4) === "BPS1") return "bps";
  if (p.length >= 5 && s(5) === "PATCH") return "ips";
  return null;
}

// patch: Uint8Array. source: Blob (or File). Returns a Blob.
export async function applyPatch(patch, source, onProgress = () => {}) {
  const kind = patchKind(patch);
  if (kind === "xdelta") return applyVcdiff(patch, source, onProgress);
  if (kind === "bps") return applyBps(patch, new Uint8Array(await source.arrayBuffer()), onProgress);
  if (kind === "ips") return applyIps(patch, new Uint8Array(await source.arrayBuffer()));
  throw new PatchError("That isn't a patch file Pocket Link can read (.xdelta, .bps or .ips).");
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

async function applyVcdiff(p, source, onProgress) {
  let pos = 4;
  const byte = () => { if (pos >= p.length) throw new PatchError("The patch file is cut short. Try downloading it again."); return p[pos++]; };
  const int = () => { let v = 0, b; do { b = byte(); v = v * 128 + (b & 127); } while (b & 128); return v; };
  const hdr = byte();
  let second = 0;
  if (hdr & 1) {
    second = byte(); // 2 = lzma (xdelta's default); 1 (djw) and 16 (fgk) are rare
    if (second !== 2) throw new PatchError("This patch was made with a kind of compression Pocket Link can't read. Look for a .bps version of the patch, or one made with xdelta's default settings.");
  }
  if (hdr & 2) throw new PatchError("This patch uses a custom layout Pocket Link can't read.");
  if (hdr & 4) { const n = int(); pos += n; }

  const parts = []; let outLen = 0;
  const xz = { 1: new XzStream(), 2: new XzStream(), 4: new XzStream() }; // one stream per kind of section, across windows
  let cache = null; // the last piece of the game we read
  const readSource = async (at, len) => {
    if (cache && at >= cache.at && at + len <= cache.at + cache.b.length) return cache.b.subarray(at - cache.at, at - cache.at + len);
    if (at + len > source.size) throw new PatchError("This patch is for a bigger file than the game you picked. Check it's the right game.");
    const b = new Uint8Array(await source.slice(at, at + len).arrayBuffer());
    cache = { at, b };
    return b;
  };
  const readTarget = async (at, len) => new Uint8Array(await new Blob(parts).slice(at, at + len).arrayBuffer());

  while (pos < p.length) {
    const win = byte();
    let seg = null;
    if (win & 3) {
      const len = int(), at = int();
      seg = win & 1 ? await readSource(at, len) : await readTarget(at, len);
    }
    int(); // length of this window's delta encoding
    const tlen = int(), delta = byte();
    if (delta && !second) throw new PatchError("The patch file looks damaged. Try downloading it again.");
    const dataLen = int(), instLen = int(), addrLen = int();
    let sum = null;
    if (win & 4) { sum = ((p[pos] << 24) | (p[pos + 1] << 16) | (p[pos + 2] << 8) | p[pos + 3]) >>> 0; pos += 4; }
    const s0 = pos, s1 = s0 + dataLen, s2 = s1 + instLen, s3 = s2 + addrLen;
    if (s3 > p.length) throw new PatchError("The patch file is cut short. Try downloading it again.");
    pos = s3;
    // each section may be compressed: a length, then an .xz stream
    const section = (a, b, bit) => {
      const raw = p.subarray(a, b);
      if (!(delta & bit)) return raw;
      let k = 0, n = 0, x;
      do { x = raw[k++]; n = n * 128 + (x & 127); } while (x & 128);
      try { return xz[bit].read(raw.subarray(k), n); } catch (e) { throw new PatchError("Couldn't unpack the patch (" + e.message + "). Try downloading it again."); }
    };
    const D = section(s0, s1, 1), I = section(s1, s2, 2), A = section(s2, s3, 4);
    let d = 0;
    const iEnd = I.length;
    const sint = (buf, at) => { let v = 0, b; do { b = buf[at.v++]; v = v * 128 + (b & 127); } while (b & 128); return v; };
    const ip = { v: 0 }, ap = { v: 0 };
    const out = new Uint8Array(tlen), slen = seg ? seg.length : 0;
    const near = [0, 0, 0, 0], same = new Array(768).fill(0);
    let next = 0, o = 0;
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
      if (o + size > tlen) throw new PatchError("The patch doesn't fit this game file. Check it's the right game.");
      if (type === ADD) { out.set(D.subarray(d, d + size), o); d += size; o += size; }
      else if (type === RUN) { out.fill(D[d++], o, o + size); o += size; }
      else {
        let x = addr(slen + o, mode);
        if (x < slen) {
          const n = Math.min(size, slen - x);
          out.set(seg.subarray(x, x + n), o); o += n; size -= n; x = slen;
        }
        for (let k = x - slen; size > 0; size--) out[o++] = out[k++]; // may overlap what it writes
      }
    };
    while (ip.v < iEnd) {
      const [t1, z1, m1, t2, z2, m2] = CODE_TABLE[I[ip.v++]];
      run(t1, z1, m1); run(t2, z2, m2);
    }
    if (o !== tlen) throw new PatchError("The patch doesn't fit this game file. Check it's the right game.");
    if (sum != null && adler32(out) !== sum) throw new PatchError("This patch doesn't match your game file. It needs a clean, unmodified copy of the right game and version.");
    parts.push(new Blob([out])); outLen += tlen;
    onProgress(pos / p.length);
    await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
  }
  return new Blob(parts, { type: "application/octet-stream" });
}

// ---------- BPS ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

async function applyBps(p, src, onProgress) {
  let pos = 4;
  const num = () => { let v = 0, sh = 1; for (;;) { const x = p[pos++]; v += (x & 127) * sh; if (x & 128) return v; sh *= 128; v += sh; } };
  const srcSize = num(), tgtSize = num(), meta = num();
  pos += meta;
  const le32 = (at) => (p[at] | (p[at + 1] << 8) | (p[at + 2] << 16) | (p[at + 3] << 24)) >>> 0;
  if (src.length !== srcSize || crc32(src) !== le32(p.length - 12))
    throw new PatchError("This patch doesn't match your game file. It needs a clean, unmodified copy of the right game and version.");
  const out = new Uint8Array(tgtSize), end = p.length - 12;
  let o = 0, sRel = 0, tRel = 0, n = 0;
  while (pos < end) {
    const act = num(), cmd = act % 4; let len = Math.floor(act / 4) + 1;
    if (cmd === 0) { out.set(src.subarray(o, o + len), o); o += len; }
    else if (cmd === 1) { out.set(p.subarray(pos, pos + len), o); pos += len; o += len; }
    else {
      const d = num(), off = (d & 1 ? -1 : 1) * Math.floor(d / 2);
      if (cmd === 2) { sRel += off; out.set(src.subarray(sRel, sRel + len), o); sRel += len; o += len; }
      else { tRel += off; while (len--) out[o++] = out[tRel++]; }
    }
    if (++n % 200000 === 0) { onProgress(pos / end); await new Promise((r) => setTimeout(r, 0)); }
  }
  if (crc32(out) !== le32(p.length - 8)) throw new PatchError("Patching went wrong: the result doesn't match. Try downloading the patch again.");
  return new Blob([out], { type: "application/octet-stream" });
}

// ---------- IPS ----------
function applyIps(p, src) {
  let out = new Uint8Array(src), pos = 5;
  const grow = (n) => { if (n > out.length) { const b = new Uint8Array(n); b.set(out); out = b; } };
  while (pos + 3 <= p.length) {
    if (p[pos] === 0x45 && p[pos + 1] === 0x4F && p[pos + 2] === 0x46) { // "EOF"
      if (pos + 6 <= p.length) { const t = (p[pos + 3] << 16) | (p[pos + 4] << 8) | p[pos + 5]; out = out.slice(0, t); }
      break;
    }
    const at = (p[pos] << 16) | (p[pos + 1] << 8) | p[pos + 2], size = (p[pos + 3] << 8) | p[pos + 4];
    pos += 5;
    if (size) { grow(at + size); out.set(p.subarray(pos, pos + size), at); pos += size; }
    else { const n = (p[pos] << 8) | p[pos + 1], v = p[pos + 2]; pos += 3; grow(at + n); out.fill(v, at, at + n); }
  }
  return new Blob([out], { type: "application/octet-stream" });
}
