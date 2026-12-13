// Decoder for xdelta3's "djw" secondary compression (multi-table Huffman coding, like bzip2's).
// Ported from xdelta3-djw.h and xdelta3-second.h by Joshua MacDonald (xdelta 3.1),
// licensed under the Apache License, Version 2.0: http://www.apache.org/licenses/LICENSE-2.0
// Only the decoder is here, translated to JavaScript.

const MAX_CODELEN = 20, TOTAL_CODES = MAX_CODELEN + 2, RUN_1 = 1;
const EXTRA_12OFFSET = 7, EXTRA_CODE_BITS = 4, CLCLEN_BITS = 4, MAX_CLCLEN = 15;
const GROUP_BITS = 3, SECTORSZ_BITS = 5, SECTORSZ_MULT = 5, GBCLEN_BITS = 3, MAX_GBCLEN = 7;
const ENCODE_12EXTRA = [9, 10, 3, 11, 2, 12, 13, 1, 14, 15, 16, 17, 18, 19, 20];
const ENCODE_12BASIC = [4, 5, 6, 7, 8];

class Bits {
  constructor(src) { this.src = src; this.i = 0; this.cur = 0; this.mask = 0x100; }
  next() { if (this.i >= this.src.length) throw new Error("djw: end of input"); this.cur = this.src[this.i++]; this.mask = 1; }
  bit() { if (this.mask === 0x100) this.next(); const b = this.cur & this.mask ? 1 : 0; this.mask <<= 1; return b; }
  bits(n) { let v = 0; for (let k = 0; k < n; k++) v = (v << 1) | this.bit(); return v; } // most significant first
}

// canonical prefix decoder tables from code lengths
function buildDecoder(clen, asize, absMax) {
  const nr = new Array(absMax + 2).fill(0);
  for (let i = 0; i < asize; i++) nr[clen[i]]++;
  let min = 1; while (min <= absMax && !nr[min]) min++;
  let max = absMax; while (max > 0 && !nr[max]) max--;
  const base = new Array(absMax + 2).fill(0), limit = new Array(absMax + 2).fill(-1), tmp = new Array(absMax + 2).fill(0);
  const inorder = new Uint8Array(asize);
  if (max >= min) {
    tmp[min] = 0; base[min] = 0; limit[min] = nr[min] - 1;
    for (let i = min + 1; i <= max; i++) {
      const last = (limit[i - 1] + 1) << 1;
      tmp[i] = tmp[i - 1] + nr[i - 1];
      limit[i] = last + nr[i] - 1;
      base[i] = last - tmp[i];
    }
    for (let i = 0; i < asize; i++) { const l = clen[i]; if (l) inorder[tmp[l]++] = i; }
  }
  return { inorder, base, limit, min, max };
}

function symbol(b, t, maxSym) {
  let code = 0, n = 0;
  for (;;) {
    if (n === t.max) throw new Error("djw: invalid code");
    n++;
    code = (code << 1) | b.bit();
    if (n >= t.min && code <= t.limit[n]) break;
  }
  if (t.base[n] <= code) { const off = code - t.base[n]; if (off <= maxSym) return t.inorder[off]; }
  throw new Error("djw: invalid code");
}

function mtfTake(mtf, i) { const s = mtf[i]; for (let k = i; k; k--) mtf[k] = mtf[k - 1]; mtf[0] = s; return s; }

// move-to-front values with run-length codes RUN_0 / RUN_1
function decode12(b, t, mtf, elts, skip, values) {
  let n = 0, rep = 0, m = 0, s = 0;
  while (n < elts) {
    if (skip && n >= skip && values[n - skip] === 0) { values[n++] = 0; continue; }
    if (rep) { values[n++] = mtf[0]; rep--; continue; }
    if (m) { values[n++] = mtfTake(mtf, m); m = 0; continue; }
    m = symbol(b, t, TOTAL_CODES);
    if (m <= RUN_1) { rep = (m + 1) << s; m = 0; s++; }
    else { m -= 1; s = 0; }
  }
  if (rep) throw new Error("djw: invalid repeat");
}

// src: compressed bytes of one section; returns outSize bytes
export function undjw(src, outSize) {
  if (!outSize) throw new Error("djw: empty output");
  const b = new Bits(src), out = new Uint8Array(outSize);
  const groups = b.bits(GROUP_BITS) + 1;
  const sector = groups > 1 ? (b.bits(SECTORSZ_BITS) + 1) * SECTORSZ_MULT : outSize;
  const sectors = 1 + Math.floor((outSize - 1) / sector);
  // the code-length code
  const numCodes = b.bits(EXTRA_CODE_BITS) + EXTRA_12OFFSET;
  const clClen = new Uint8Array(TOTAL_CODES);
  for (let i = 0; i < numCodes; i++) clClen[i] = b.bits(CLCLEN_BITS);
  const cl = buildDecoder(clClen, TOTAL_CODES, MAX_CLCLEN);
  const clMtf = new Uint8Array(TOTAL_CODES);
  { let k = 0; clMtf[k++] = 0; for (const x of ENCODE_12BASIC) clMtf[k++] = x; for (const x of ENCODE_12EXTRA) clMtf[k++] = x; }
  // each group's code lengths, then its decoder
  const clen = new Uint8Array(256 * groups);
  decode12(b, cl, clMtf, 256 * groups, 256, clen);
  const tables = [];
  for (let g = 0; g < groups; g++) {
    const c = clen.subarray(g * 256, g * 256 + 256);
    for (const x of c) if (x > MAX_CODELEN) throw new Error("djw: bad code length");
    tables.push(buildDecoder(c, 256, MAX_CODELEN));
  }
  // which group each sector uses
  let sel = null;
  if (groups > 1) {
    const selClen = new Uint8Array(groups + 1), selMtf = new Uint8Array(groups + 2);
    for (let g = 0; g < groups + 1; g++) { selClen[g] = b.bits(GBCLEN_BITS); selMtf[g] = g; }
    const st = buildDecoder(selClen, groups + 1, MAX_GBCLEN);
    sel = new Uint8Array(sectors);
    decode12(b, st, selMtf, sectors, 0, sel);
  }
  let o = 0;
  for (let c = 0; c < sectors; c++) {
    const t = tables[sel ? sel[c] : 0];
    if (!t) throw new Error("djw: bad group");
    const n = Math.min(sector, outSize - o);
    for (let k = 0; k < n; k++) out[o++] = symbol(b, t, 256);
  }
  return out;
}
