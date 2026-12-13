// A small .xz / LZMA2 decoder. xdelta patches made with default settings compress their
// sections this way ("secondary compression"): one .xz stream per kind of section, continued
// window after window, so the decoder keeps its state (and recent output) between calls.
// Written from the public LZMA specification (LzmaSpec) and the .xz file format description.

export class XzStream {
  constructor() { this.started = false; this.d = new Lzma(); this.hist = new Uint8Array(0); this.total = 0; }

  // src: the compressed bytes for this piece; returns the next outSize bytes of output
  read(src, outSize) {
    let ip = 0;
    if (!this.started) {
      if (!(src[0] === 0xFD && src[1] === 0x37 && src[2] === 0x7A && src[3] === 0x58 && src[4] === 0x5A && src[5] === 0)) throw new Error("not xz");
      ip = 12;
      const start = ip, hs = src[ip];
      if (hs === 0) throw new Error("xz: no block");
      ip += 2;
      const flags = src[ip - 1];
      const vli = () => { let v = 0, m = 1, b; do { b = src[ip++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
      if (flags & 0x40) vli();
      if (flags & 0x80) vli();
      for (let f = 0, nf = (flags & 3) + 1; f < nf; f++) {
        const id = vli(), ps = vli();
        if (id !== 0x21) throw new Error("xz: unsupported filter");
        const b = src[ip];
        this.dict = b >= 40 ? 0xFFFFFFFF : (2 | (b & 1)) * 2 ** ((b >> 1) + 11);
        ip += ps;
      }
      ip = start + (hs + 1) * 4;
      this.started = true;
    }
    // output goes after the last part of earlier output that matches may still refer to
    const keep = Math.min(this.hist.length, this.dict || 0);
    const out = new Uint8Array(keep + outSize);
    out.set(this.hist.subarray(this.hist.length - keep), 0);
    const d = this.d;
    d.out = out; d.pos = keep; d.base = keep; d.total = this.total;
    while (d.pos < out.length) {
      const c = src[ip++];
      if (c === undefined) throw new Error("xz: data ended early");
      if (c === 0) throw new Error("xz: stream ended early");
      if (c === 1 || c === 2) {
        const n = ((src[ip] << 8) | src[ip + 1]) + 1; ip += 2;
        if (d.pos + n > out.length) throw new Error("xz: too much data");
        out.set(src.subarray(ip, ip + n), d.pos); d.pos += n; ip += n;
        continue;
      }
      if (c < 0x80) throw new Error("xz: bad chunk");
      const unpacked = ((c & 0x1F) << 16) + ((src[ip] << 8) | src[ip + 1]) + 1;
      const packed = ((src[ip + 2] << 8) | src[ip + 3]) + 1;
      ip += 4;
      const reset = (c >> 5) & 3;
      if (reset >= 2) d.props(src[ip++]);
      if (reset >= 1) d.resetState();
      if (d.pos + unpacked > out.length) throw new Error("xz: too much data");
      d.rc(src, ip);
      d.decode(unpacked);
      ip += packed;
    }
    this.total += outSize;
    this.hist = out.length > (this.dict || 0) ? out.subarray(out.length - Math.min(out.length, this.dict)) : out;
    if (this.hist.length > 64 << 20) this.hist = this.hist.slice(this.hist.length - (64 << 20));
    return out.subarray(keep);
  }
}

export class Lzma {
  constructor() { this.lc = 3; this.lp = 0; this.pb = 2; this.lit = null; this.pend = 0; }
  props(b) { this.lc = b % 9; b = (b / 9) | 0; this.lp = b % 5; this.pb = (b / 5) | 0; this.lit = null; }
  resetState() {
    const P = (n) => new Uint16Array(n).fill(1024);
    this.lit = P(0x300 << (this.lc + this.lp));
    this.isMatch = P(192); this.isRep = P(12); this.isRepG0 = P(12); this.isRepG1 = P(12); this.isRepG2 = P(12); this.isRep0Long = P(192);
    this.posSlot = P(256); this.posDec = P(115); this.align = P(16);
    this.lenC = P(2); this.lenLow = P(128); this.lenMid = P(128); this.lenHigh = P(256);
    this.repC = P(2); this.repLow = P(128); this.repMid = P(128); this.repHigh = P(256);
    this.state = 0; this.r0 = this.r1 = this.r2 = this.r3 = 0; this.pend = 0;
  }
  rc(src, ip) { this.src = src; this.ip = ip + 5; this.range = 0xFFFFFFFF; this.code = ((src[ip + 1] << 24) | (src[ip + 2] << 16) | (src[ip + 3] << 8) | src[ip + 4]) >>> 0; }
  bit(p, i) {
    const v = p[i], bound = (this.range >>> 11) * v;
    let b;
    if (this.code < bound) { this.range = bound; p[i] = v + ((2048 - v) >> 5); b = 0; }
    else { this.range -= bound; this.code -= bound; p[i] = v - (v >> 5); b = 1; }
    if (this.range < 0x1000000) { this.range = this.range * 256; this.code = this.code * 256 + this.src[this.ip++]; }
    return b;
  }
  direct(n) {
    let r = 0;
    while (n--) {
      this.range = this.range >>> 1;
      let b = 0;
      if (this.code >= this.range) { this.code -= this.range; b = 1; }
      r = r * 2 + b;
      if (this.range < 0x1000000) { this.range = this.range * 256; this.code = this.code * 256 + this.src[this.ip++]; }
    }
    return r;
  }
  tree(p, off, n) { let m = 1; for (let i = 0; i < n; i++) m = (m << 1) + this.bit(p, off + m); return m - (1 << n); }
  rtree(p, off, n) { let m = 1, s = 0; for (let i = 0; i < n; i++) { const b = this.bit(p, off + m); m = (m << 1) + b; s |= b << i; } return s; }
  len(C, low, mid, high, ps) {
    if (!this.bit(C, 0)) return this.tree(low, ps * 8, 3);
    if (!this.bit(C, 1)) return 8 + this.tree(mid, ps * 8, 3);
    return 16 + this.tree(high, 0, 8);
  }
  dist(len) {
    const ls = len < 3 ? len : 3, slot = this.tree(this.posSlot, ls * 64, 6);
    if (slot < 4) return slot;
    const nd = (slot >> 1) - 1;
    let d = (2 | (slot & 1)) * 2 ** nd;
    if (slot < 14) d += this.rtree(this.posDec, d - slot, nd);
    else d += this.direct(nd - 4) * 16 + this.rtree(this.align, 0, 4);
    return d;
  }
  // decodes n bytes into this.out at this.pos; this.total + (pos - base) is the position in the whole stream
  decode(n) {
    const out = this.out, end = this.pos + n, pbm = (1 << this.pb) - 1, lpm = (1 << this.lp) - 1, lc = this.lc;
    if (!this.lit) throw new Error("no LZMA properties");
    const off = this.total - this.base;
    // the rest of a match cut off by the end of the last call (only when output is asked for in steps)
    while (this.pend > 0 && this.pos < end) { out[this.pos] = out[this.pos - this.r0 - 1]; this.pos++; this.pend--; }
    while (this.pos < end) {
      const tp = off + this.pos, ps = tp & pbm, st = this.state;
      if (!this.bit(this.isMatch, (st << 4) + ps)) {
        const prev = tp > 0 ? out[this.pos - 1] : 0;
        const base = 0x300 * (((tp & lpm) << lc) + (prev >> (8 - lc)));
        let sym = 1;
        if (st >= 7) {
          let mb = out[this.pos - this.r0 - 1];
          do {
            const m = (mb >> 7) & 1; mb <<= 1;
            const b = this.bit(this.lit, base + ((1 + m) << 8) + sym);
            sym = (sym << 1) | b;
            if (m !== b) break;
          } while (sym < 0x100);
        }
        while (sym < 0x100) sym = (sym << 1) | this.bit(this.lit, base + sym);
        out[this.pos++] = sym & 255;
        this.state = st < 4 ? 0 : st < 10 ? st - 3 : st - 6;
        continue;
      }
      let len;
      if (!this.bit(this.isRep, st)) {
        this.r3 = this.r2; this.r2 = this.r1; this.r1 = this.r0;
        len = this.len(this.lenC, this.lenLow, this.lenMid, this.lenHigh, ps);
        this.state = st < 7 ? 7 : 10;
        this.r0 = this.dist(len);
      } else {
        if (!this.bit(this.isRepG0, st)) {
          if (!this.bit(this.isRep0Long, (st << 4) + ps)) {
            this.state = st < 7 ? 9 : 11;
            out[this.pos] = out[this.pos - this.r0 - 1]; this.pos++;
            continue;
          }
        } else {
          let dd;
          if (!this.bit(this.isRepG1, st)) dd = this.r1;
          else { if (!this.bit(this.isRepG2, st)) dd = this.r2; else { dd = this.r3; this.r3 = this.r2; } this.r2 = this.r1; }
          this.r1 = this.r0; this.r0 = dd;
        }
        len = this.len(this.repC, this.repLow, this.repMid, this.repHigh, ps);
        this.state = st < 7 ? 8 : 11;
      }
      len += 2;
      const from = this.pos - this.r0 - 1;
      if (from < 0) throw new Error("bad distance");
      let k = 0;
      for (; k < len && this.pos < end; k++) out[this.pos++] = out[from + k];
      this.pend = len - k;
    }
  }
}
