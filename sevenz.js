// Opens .7z archives, so a game kept compressed as .7z can be added without unpacking it first.
// Handles the usual ways 7-Zip packs a file: LZMA, LZMA2 or no compression ("copy"), solid or not,
// with compressed headers. The game comes out in pieces (to a sink like the patcher's), so even a
// 512 MB DS game never sits in memory whole. Written from 7-Zip's public format description (7zFormat.txt).
import { Lzma } from "./xz.js?v=2026.12.17-10";

export class ArchiveError extends Error {}
export const is7z = (b) => b.length >= 6 && b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf && b[4] === 0x27 && b[5] === 0x1c;

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(c, b) { c = ~c; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }

const LZMA = "030101", LZMA2 = "21", COPY = "00";
const NAMES = { "06f10701": "a password", "040108": "Deflate", "040109": "Deflate64", "040202": "BZip2", "030401": "PPMd", "21": "LZMA2", "03030103": "x86 filter", "03030501": "ARM filter", "0a": "ARM64 filter" };

class R {
  constructor(b) { this.b = b; this.p = 0; }
  byte() { if (this.p >= this.b.length) throw new ArchiveError("The .7z file is damaged (header ended early)."); return this.b[this.p++]; }
  bytes(n) { const s = this.b.subarray(this.p, this.p + n); this.p += n; return s; }
  u32() { return (this.byte() | (this.byte() << 8) | (this.byte() << 16) | (this.byte() << 24)) >>> 0; }
  num() {
    const f = this.byte();
    let mask = 0x80, v = 0;
    for (let i = 0; i < 8; i++) {
      if (!(f & mask)) return v + (f & (mask - 1)) * 2 ** (8 * i);
      v += this.byte() * 2 ** (8 * i);
      mask >>= 1;
    }
    return v;
  }
  bits(n) { const out = []; let b = 0, m = 0; for (let i = 0; i < n; i++) { if (!m) { b = this.byte(); m = 0x80; } out.push(!!(b & m)); m >>= 1; } return out; }
  digests(n) { const all = this.byte(), def = all ? new Array(n).fill(true) : this.bits(n); return def.map((d) => (d ? this.u32() : null)); }
  expect(id) { const b = this.byte(); if (b !== id) throw new ArchiveError("The .7z file has a layout Pocket Link can't read."); }
}

function readFolder(r) {
  const coders = [];
  let totIn = 0, totOut = 0;
  for (let n = r.num(); n--;) {
    const f = r.byte();
    const id = [...r.bytes(f & 15)].map((x) => x.toString(16).padStart(2, "0")).join("");
    const nIn = f & 0x10 ? r.num() : 1, nOut = f & 0x10 ? r.num() : 1;
    const props = f & 0x20 ? r.bytes(r.num()).slice() : new Uint8Array(0);
    if (f & 0x80) throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
    coders.push({ id, props, nIn, nOut });
    totIn += nIn; totOut += nOut;
  }
  const pairs = [];
  for (let i = 0; i < totOut - 1; i++) pairs.push([r.num(), r.num()]);
  const nPacked = totIn - pairs.length;
  if (nPacked > 1) for (let i = 0; i < nPacked; i++) r.num();
  return { coders, totOut, pairs, nPacked };
}

function readStreams(r) {
  const si = { packPos: 0, packSizes: [], folders: [], subCounts: null, subSizes: null, subCrcs: null };
  let id = r.byte();
  if (id === 6) {
    si.packPos = r.num();
    const n = r.num();
    while ((id = r.byte()) !== 0) {
      if (id === 9) for (let i = 0; i < n; i++) si.packSizes.push(r.num());
      else if (id === 10) r.digests(n);
      else throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
    }
    id = r.byte();
  }
  if (id === 7) {
    r.expect(11);
    const nf = r.num();
    if (r.byte()) throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
    for (let i = 0; i < nf; i++) si.folders.push(readFolder(r));
    r.expect(12);
    for (const f of si.folders) {
      f.sizes = []; for (let i = 0; i < f.totOut; i++) f.sizes.push(r.num());
      // the folder's result is the one output no other coder takes in
      const bound = new Set(f.pairs.map(([, o]) => o));
      f.size = f.sizes[f.sizes.findIndex((_, i) => !bound.has(i))];
    }
    id = r.byte();
    if (id === 10) { r.digests(nf).forEach((c, i) => (si.folders[i].crc = c)); id = r.byte(); }
    if (id !== 0) throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
    id = r.byte();
  }
  const counts = si.folders.map(() => 1);
  const sizes = [];
  if (id === 8) {
    id = r.byte();
    if (id === 13) { for (let i = 0; i < counts.length; i++) counts[i] = r.num(); id = r.byte(); }
    const hasSizes = id === 9;
    si.folders.forEach((f, i) => {
      if (!counts[i]) return;
      let sum = 0;
      if (hasSizes) for (let j = 0; j < counts[i] - 1; j++) { const s = r.num(); sizes.push(s); sum += s; }
      sizes.push(f.size - sum);
    });
    if (hasSizes) id = r.byte();
    let crcs = null;
    if (id === 10) {
      let n = 0;
      si.folders.forEach((f, i) => { if (!(counts[i] === 1 && f.crc != null)) n += counts[i]; });
      const d = r.digests(n);
      crcs = []; let k = 0;
      si.folders.forEach((f, i) => { if (counts[i] === 1 && f.crc != null) crcs.push(f.crc); else for (let j = 0; j < counts[i]; j++) crcs.push(d[k++]); });
      id = r.byte();
    }
    if (id !== 0) throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
    si.subCrcs = crcs;
    id = r.byte();
  } else si.folders.forEach((f) => sizes.push(f.size));
  si.subCounts = counts; si.subSizes = sizes;
  if (!si.subCrcs) si.subCrcs = si.folders.flatMap((f, i) => (counts[i] === 1 ? [f.crc ?? null] : new Array(counts[i]).fill(null)));
  if (id !== 0) throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
  return si;
}

function readFiles(r) {
  const n = r.num();
  const files = Array.from({ length: n }, () => ({ name: "", empty: false }));
  for (;;) {
    const type = r.num();
    if (type === 0) break;
    const size = r.num(), end = r.p + size;
    if (type === 14) r.bits(n).forEach((e, i) => (files[i].empty = e));
    else if (type === 17) {
      if (r.byte()) throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
      for (const f of files) {
        let s = "";
        for (;;) { const c = r.byte() | (r.byte() << 8); if (!c) break; s += String.fromCharCode(c); }
        f.name = s;
      }
    }
    r.p = end;
  }
  return files;
}

const read = async (blob, a, n) => new Uint8Array(await blob.slice(a, a + n).arrayBuffer());

// Unpacks the first `limit` bytes of one folder, handing each piece of output to take() in order.
async function unpack(blob, folder, start, packSize, limit, take) {
  if (folder.coders.some((c) => c.id === "06f10701")) throw new ArchiveError("This .7z is locked with a password, which Pocket Link can't open. Unpack it on a computer first.");
  if (folder.coders.length !== 1) {
    const ids = folder.coders.map((c) => NAMES[c.id] || c.id);
    throw new ArchiveError(`This .7z uses ${ids.join(" + ")}, which Pocket Link can't open. Unpack it on a computer, or pack it again as .zip.`);
  }
  const { id, props } = folder.coders[0];
  let inPos = start;
  const inEnd = start + packSize;
  // keeps at least `want` bytes of input ready after position ip
  const refill = async (src, ip, want) => {
    const left = src.length - ip;
    if (left >= want || inPos >= inEnd) return null;
    const k = Math.min(Math.max(want - left, 4 << 20), inEnd - inPos);
    const more = await read(blob, inPos, k);
    inPos += k;
    const pad = inPos >= inEnd ? 16 : 0; // the range decoder may look a few bytes past the end
    const next = new Uint8Array(left + k + pad);
    next.set(src.subarray(ip), 0); next.set(more, left);
    return next;
  };
  let produced = 0;
  if (id === COPY) {
    while (produced < limit) {
      const k = Math.min(8 << 20, limit - produced);
      await take(await read(blob, inPos + produced, k));
      produced += k;
    }
    return;
  }
  const d = new Lzma();
  const slide = (W, out) => {
    const keep = Math.min(W, d.pos), s = d.pos - keep;
    out.copyWithin(0, s, d.pos); d.pos = keep; d.base -= s;
  };
  if (id === LZMA) {
    d.props(props[0]); d.resetState();
    const dict = (props[1] | (props[2] << 8) | (props[3] << 16) | (props[4] << 24)) >>> 0;
    const STEP = 1 << 20, need = STEP * 1.2 + 65536;
    const W = Math.max(4096, Math.min(dict, folder.size));
    const out = new Uint8Array(W + STEP);
    let src = await refill(new Uint8Array(0), 0, need);
    d.rc(src, 0);
    d.out = out; d.pos = 0; d.base = 0; d.total = 0;
    while (produced < limit) {
      const s2 = await refill(d.src, d.ip, need);
      if (s2) { d.src = s2; d.ip = 0; }
      if (d.pos + STEP > out.length) slide(W, out);
      const n = Math.min(STEP, limit - produced), a = d.pos;
      d.decode(n);
      await take(out.subarray(a, d.pos));
      produced += n;
    }
    return;
  }
  if (id === LZMA2) {
    const b = props[0];
    const dict = b >= 40 ? 0xffffffff : (2 | (b & 1)) * 2 ** ((b >> 1) + 11);
    const CH = 1 << 21;
    const W = Math.max(4096, Math.min(dict, folder.size));
    const out = new Uint8Array(W + CH);
    let src = new Uint8Array(0), ip = 0;
    d.out = out; d.pos = 0; d.base = 0; d.total = 0;
    while (produced < limit) {
      const s2 = await refill(src, ip, 65536 + 64);
      if (s2) { src = s2; ip = 0; }
      if (d.pos + CH > out.length) slide(W, out);
      const c = src[ip++];
      if (c === 0 || c === undefined) break;
      const a = d.pos;
      // a dictionary reset starts over: position 0, and nothing before it to look back at
      if (c === 1 || c >= 0xe0) { d.total = 0; d.base = d.pos; }
      if (c === 1 || c === 2) {
        const n = ((src[ip] << 8) | src[ip + 1]) + 1; ip += 2;
        out.set(src.subarray(ip, ip + n), d.pos); d.pos += n; ip += n;
      } else {
        if (c < 0x80) throw new ArchiveError("The .7z file is damaged.");
        const unpacked = ((c & 0x1f) << 16) + ((src[ip] << 8) | src[ip + 1]) + 1;
        const packed = ((src[ip + 2] << 8) | src[ip + 3]) + 1;
        ip += 4;
        const reset = (c >> 5) & 3;
        if (reset >= 2) d.props(src[ip++]);
        if (reset >= 1) d.resetState();
        d.rc(src, ip);
        d.decode(unpacked);
        ip += packed;
      }
      await take(out.subarray(a, d.pos));
      produced += d.pos - a;
    }
    if (produced < limit) throw new ArchiveError("The .7z file is damaged (it ends early).");
    return;
  }
  throw new ArchiveError(`This .7z uses ${NAMES[id] ? NAMES[id] + " compression" : "a kind of compression"} Pocket Link can't open. Unpack it on a computer, or pack it again as .zip.`);
}

async function unpackAll(blob, folder, start, packSize) {
  const parts = [];
  await unpack(blob, folder, start, packSize, folder.size, async (c) => parts.push(c.slice()));
  const out = new Uint8Array(folder.size);
  let p = 0;
  for (const c of parts) { out.set(c.subarray(0, Math.min(c.length, out.length - p)), p); p += c.length; }
  return out;
}

// Lists the files in the archive: [{ name, size, folder, offset, crc }]
export async function list7z(blob) {
  const sig = await read(blob, 0, 32);
  if (!is7z(sig)) throw new ArchiveError("That isn't a .7z file.");
  const sv = new DataView(sig.buffer);
  const off = sv.getUint32(12, true) + sv.getUint32(16, true) * 2 ** 32;
  const size = sv.getUint32(20, true) + sv.getUint32(24, true) * 2 ** 32;
  if (!size) return { entries: [], si: null };
  if (32 + off + size > blob.size) throw new ArchiveError("The .7z file is incomplete. Download it again.");
  let hb = await read(blob, 32 + off, size);
  for (let guard = 0; guard < 4; guard++) {
    const r = new R(hb);
    const id = r.byte();
    if (id === 0x17) {
      const si = readStreams(r);
      const f = si.folders[0];
      hb = await unpackAll(blob, f, 32 + si.packPos, si.packSizes[0]);
      continue;
    }
    if (id !== 1) throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
    let t = r.byte(), si = null, files = [];
    if (t === 2) { for (;;) { const ty = r.num(); if (!ty) break; r.p += r.num(); } t = r.byte(); }
    if (t === 3) { readStreams(r); t = r.byte(); }
    if (t === 4) { si = readStreams(r); t = r.byte(); }
    if (t === 5) { files = readFiles(r); t = r.byte(); }
    // match files to unpacked streams, folder by folder
    const entries = [];
    if (si) {
      let fi = 0, inFolder = 0, offset = 0, k = 0;
      const packStart = []; let ps = 32 + si.packPos, pi = 0;
      for (const f of si.folders) { packStart.push([ps, si.packSizes[pi]]); for (let j = 0; j < f.nPacked; j++) ps += si.packSizes[pi++]; }
      for (const file of files) {
        if (file.empty) continue;
        while (fi < si.folders.length && inFolder >= si.subCounts[fi]) { fi++; inFolder = 0; offset = 0; }
        if (fi >= si.folders.length) break;
        const sz = si.subSizes[k];
        entries.push({ name: file.name, size: sz, folder: si.folders[fi], pack: packStart[fi], offset, crc: si.subCrcs[k] });
        offset += sz; inFolder++; k++;
      }
    }
    return { entries };
  }
  throw new ArchiveError("The .7z file has a layout Pocket Link can't read.");
}

// Takes one file out of the archive into sink (write(Blob) / blob()). want(name) picks it;
// otherwise the biggest file. onProgress(fraction). Returns { name, size }.
export async function extract7z(blob, want, sink, onProgress = () => {}) {
  const { entries } = await list7z(blob);
  const files = entries.filter((e) => !/(^|\/)__MACOSX\//.test(e.name));
  const e = files.find((x) => want(x.name)) || files.sort((a, b) => b.size - a.size)[0];
  if (!e) throw new ArchiveError("There's no game inside that .7z.");
  const stage = new Uint8Array(Math.min(8 << 20, Math.max(1, e.size)));
  let fill = 0, pos = 0, got = 0, crc = 0;
  const flush = async () => { if (fill) { await sink.write(new Blob([stage.slice(0, fill)])); fill = 0; } };
  const end = e.offset + e.size;
  await unpack(blob, e.folder, e.pack[0], e.pack[1], end, async (c) => {
    // keep only the part of the folder that is this file
    const a = Math.max(0, e.offset - pos), b = Math.min(c.length, end - pos);
    pos += c.length;
    if (b <= a) return;
    let piece = c.subarray(a, b);
    if (e.crc != null) crc = crc32(crc, piece);
    got += piece.length;
    while (piece.length) {
      const n = Math.min(piece.length, stage.length - fill);
      stage.set(piece.subarray(0, n), fill); fill += n; piece = piece.subarray(n);
      if (fill === stage.length) await flush();
    }
    onProgress(got / e.size);
  });
  await flush();
  if (got !== e.size) throw new ArchiveError("The .7z file is damaged (it ends early).");
  if (e.crc != null && crc !== e.crc) throw new ArchiveError("The .7z file is damaged (its check failed). Download it again.");
  return { name: e.name.split("/").pop(), size: e.size };
}
