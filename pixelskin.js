// Pocket Link's own controller: a pixel-art handheld in the cards' gold, drawn here pixel by
// pixel and lit like a 3D object. Every part is a shape with a height (domed buttons, a bevelled body,
// sunken recesses); each pixel is shaded by how it faces a light at the top left, then
// snapped to a small colour ramp with ordered dithering, so it stays pixel art. Raised parts cast
// shadows. It's drawn for the exact shape of your screen: in portrait the game runs edge to edge
// across the top and the controls fill the rest; in landscape the game sits in the middle, as big as
// the D-pad and A/B either side allow.
//
// It's built as a Delta skin in memory (info.json and PNGs), so the same skin code draws it, places the
// game and turns touches into presses. One art pixel per layout unit; 3 image pixels per unit.
const U = 3;
const RAMP = {
  gold: ["#3d2306", "#6b420c", "#9c6618", "#c08420", "#dba432", "#eebf45", "#f8d564", "#ffe993", "#fff6cf"],
  bezel: ["#0b0908", "#15110f", "#1f1a17", "#29231f", "#332c27", "#3f3731", "#4d443d", "#5e544b"],
  btn: ["#17151b", "#221f27", "#2f2b35", "#3d3944", "#4c4854", "#5c5865", "#6f6a79", "#88838f", "#a9a4b0", "#d6d2dc"],
  led: ["#0d3a10", "#1d6b1f", "#36a632", "#62dd52", "#a8ff8a", "#e6ffd8"],
};
const OUT = [42, 26, 12];
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16 - 0.5);
const LIGHT = (() => { const l = [-0.5, -0.72, 0.62], n = Math.hypot(...l); return l.map((v) => v / n); })();
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const RGB = Object.fromEntries(Object.entries(RAMP).map(([k, v]) => [k, v.map(hex)]));

// ---------- shapes as signed distances (negative inside) ----------
const sdRRect = (x0, y0, x1, y1, r) => (x, y) => {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hx = (x1 - x0) / 2 - r, hy = (y1 - y0) / 2 - r;
  const qx = Math.abs(x - cx) - hx, qy = Math.abs(y - cy) - hy;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const sdCircle = (cx, cy, r) => (x, y) => Math.hypot(x - cx, y - cy) - r;
const sdCapsule = (ax, ay, bx, by, r) => (x, y) => {
  const vx = bx - ax, vy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
  return Math.hypot(x - (ax + vx * t), y - (ay + vy * t)) - r;
};
const sdOct = (cx, cy, r) => (x, y) => { // a squared-off diamond (octagon)
  const dx = Math.abs(x - cx), dy = Math.abs(y - cy);
  return Math.max(Math.max(dx, dy) - r, (dx + dy) / 1.3 - r);
};
const union = (...f) => (x, y) => Math.min(...f.map((g) => g(x, y)));

// ---------- a pixel buffer we light shapes into ----------
class Art {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Uint8ClampedArray(w * h * 4); this.tag = new Uint8Array(w * h); }
  set(x, y, [r, g, b], a = 255) { if (x < 0 || y < 0 || x >= this.w || y >= this.h) return; const i = (y * this.w + x) * 4; this.d[i] = r; this.d[i + 1] = g; this.d[i + 2] = b; this.d[i + 3] = a; }
  clear(x, y) { if (x < 0 || y < 0 || x >= this.w || y >= this.h) return; this.d[(y * this.w + x) * 4 + 3] = 0; }
  // a shape lit from the top left. profile: "slab" (bevelled edge), "dome", "dish" (sunken), "barrel" (rounded across y)
  shape(sd, { ramp, profile = "slab", size = 3, height = 3, outline = true, flat = 0.62, bbox, spec = 0 }) {
    const R = RGB[ramp], n = R.length;
    const x0 = Math.max(0, (bbox || [0])[0]), y0 = Math.max(0, (bbox || [0, 0])[1]);
    const x1 = Math.min(this.w - 1, bbox ? bbox[2] : this.w - 1), y1 = Math.min(this.h - 1, bbox ? bbox[3] : this.h - 1);
    // distance and height once per pixel (with a 1-pixel margin), then normals from the neighbours
    const gw = x1 - x0 + 3, gh = y1 - y0 + 3, sg = new Float32Array(gw * gh), hg = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const v = sd(x0 - 1 + x + 0.5, y0 - 1 + y + 0.5), i = y * gw + x;
      sg[i] = v;
      if (v > 0) continue;
      const t = Math.min(1, -v / size);
      hg[i] = profile === "dome" ? height * Math.sqrt(1 - (1 - t) * (1 - t)) : profile === "dish" ? -height * (t * t * (3 - 2 * t)) : height * (t * t * (3 - 2 * t));
    }
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = (y - y0 + 1) * gw + (x - x0 + 1), s = sg[i];
      if (s > 0) continue;
      if (outline && s > -1) { this.set(x, y, OUT); continue; }
      let nx, ny;
      if (profile === "barrel") { nx = 0; ny = this.barrel(y, bbox) * 2.2; }
      else { nx = (hg[i - 1] - hg[i + 1]) / 2; ny = (hg[i - gw] - hg[i + gw]) / 2; }
      const len = Math.hypot(nx, ny, 1), dot = (nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / len;
      let t = flat + (dot - LIGHT[2]) * 1.7;
      if (spec) t += spec * Math.max(0, dot - 0.97) * 18;
      const k = Math.max(0, Math.min(n - 1, Math.round(t * (n - 1) + BAYER[(y & 3) * 4 + (x & 3)] * 0.9)));
      this.set(x, y, R[k]);
    }
  }
  barrel(y, bbox) { const [, y0, , y1] = bbox; const c = (y0 + y1) / 2, r = (y1 - y0) / 2; return (y + 0.5 - c) / r; }
  // a shadow cast down and to the right by a raised part (darkens what's already there)
  shadow(sd, dx = 2, dy = 3, k = 0.62, bbox) {
    const [x0, y0, x1, y1] = bbox || [0, 0, this.w - 1, this.h - 1];
    for (let y = Math.max(0, y0); y <= Math.min(this.h - 1, y1 + dy); y++) for (let x = Math.max(0, x0); x <= Math.min(this.w - 1, x1 + dx); x++) {
      if (sd(x - dx + 0.5, y - dy + 0.5) > 0 || sd(x + 0.5, y + 0.5) <= 0) continue;
      const i = (y * this.w + x) * 4;
      if (!this.d[i + 3]) continue;
      const f = (x + y) % 2 && sd(x - dx + 0.5, y - dy + 0.5) > -1.2 ? (1 + k) / 2 : k; // a dithered soft edge
      this.d[i] *= f; this.d[i + 1] *= f; this.d[i + 2] *= f;
    }
  }
  hole(x0, y0, w, h) { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) this.clear(x, y); }
  toCanvas() {
    const small = document.createElement("canvas"); small.width = this.w; small.height = this.h;
    small.getContext("2d").putImageData(new ImageData(this.d, this.w, this.h), 0, 0);
    const c = document.createElement("canvas"); c.width = this.w * U; c.height = this.h * U;
    const x = c.getContext("2d"); x.imageSmoothingEnabled = false; x.drawImage(small, 0, 0, c.width, c.height);
    return c;
  }
}
const tick = () => new Promise((r) => setTimeout(r, 0)); // let the page breathe between steps
const toPNG = (c) => new Promise((res) => c.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), "image/png"));

// ---------- type: a 3x5 pixel font, engraved (dark with a light lip below) ----------
const FONT = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", E: "111100110100111", I: "111010010010111", K: "101101110101101",
  L: "100100100100111", M: "101111111101101", N: "110101101101101", O: "010101101101010", P: "110101110100100", R: "110101110101101",
  S: "011100010001110", T: "111010010010010", U: "101101101101111", ">": "100010001010100", " ": "000000000000000",
};
function engraveText(a, s, cx, y, scale, ramp, dark = 1, lip = 7) {
  const R = RGB[ramp], w = s.length * 4 * scale - scale, sx = Math.round(cx - w / 2);
  const each = (fn) => [...s].forEach((ch, i) => { const g = FONT[ch] || FONT[" "]; for (let r = 0; r < 5; r++) for (let q = 0; q < 3; q++) if (g[r * 3 + q] === "1") for (let v = 0; v < scale; v++) for (let u = 0; u < scale; u++) fn(sx + (i * 4 + q) * scale + u, y + r * scale + v); });
  each((x, yy) => a.set(x, yy + 1, R[Math.min(R.length - 1, lip)]));
  each((x, yy) => a.set(x, yy, R[dark]));
}

// ---------- the buttons (each its own picture, so a pressed one can sink) ----------
function roundButton(w, letter) {
  const a = new Art(w, w), r = w / 2;
  a.shape(sdCircle(r, r, r - 0.5), { ramp: "btn", profile: "dome", size: r, height: r * 0.45, flat: 0.66, spec: 1 });
  const sc = w > 40 ? 3 : 2;
  if (letter) engraveText(a, letter, r, Math.round(r - (5 * sc) / 2), sc, "btn", 8, 1); // a light letter with a dark shadow
  return a.toCanvas();
}
function dpadButton(w) {
  const a = new Art(w, w), t = Math.round(w * 0.34), m = w / 2;
  const cross = union(sdRRect(t, 0.5, w - t, w - 0.5, 4), sdRRect(0.5, t, w - 0.5, w - t, 4));
  a.shape(cross, { ramp: "btn", size: 5, height: 5, flat: 0.6 });
  // a sunken ring in the middle: dark where it faces away from the light, light where it faces it
  const rr = t * 0.36;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x + 0.5 - m, y + 0.5 - m);
    if (Math.abs(d - rr) < 0.75) a.set(x, y, RGB.btn[(x + y) < 2 * m ? 2 : 7]);
  }
  // arrows pressed into each arm
  const R = RGB.btn, at = Math.max(4, Math.round(t / 3));
  for (let i = 0; i < at; i++) for (const [x, y, dx, dy] of [[m - i - 0.5, 6 + i, 1, 0], [m - i - 0.5, w - 7 - i, 1, 0], [6 + i, m - i - 0.5, 0, 1], [w - 7 - i, m - i - 0.5, 0, 1]])
    for (let k = 0; k < 2 * i + 1; k++) { a.set(Math.round(x + dx * k), Math.round(y + dy * k), R[2]); a.set(Math.round(x + dx * k) + (dy ? 1 : 0), Math.round(y + dy * k) + (dx ? 1 : 0), R[7]); }
  return a.toCanvas();
}
function shoulderButton(w, h, letter, left) {
  const a = new Art(w, h);
  a.shape(sdRRect(0.5, 0.5, w - 0.5, h - 0.5, h / 2 - 1), { ramp: "btn", size: h / 2.4, height: 4, flat: 0.66, spec: 0.6 });
  const R = RGB.btn;
  for (let i = 0; i < 5; i++) for (let y = 5; y < h - 5; y++) { const x = (left ? w - 18 : 10) + i * 2; a.set(x, y, R[2]); a.set(x + 1, y, R[6]); }
  engraveText(a, letter, left ? w * 0.38 : w * 0.62, Math.round(h / 2 - 7.5), 3, "btn", 8, 1);
  return a.toCanvas();
}
function pillButton(w, h, glyph) {
  const a = new Art(w, h);
  a.shape(sdRRect(0.5, 0.5, w - 0.5, h - 0.5, h / 2 - 1), { ramp: "btn", size: h / 2.2, height: 4, flat: 0.6 });
  engraveText(a, glyph, w / 2, Math.round(h / 2 - 5), 2, "btn", 8, 1);
  return a.toCanvas();
}

// ---------- the body ----------
function rivet(a, cx, cy, r = 6) {
  a.shape(sdCircle(cx, cy, r + 1.5), { ramp: "gold", profile: "dish", size: 2, height: 3, outline: false, bbox: [cx - r - 3, cy - r - 3, cx + r + 3, cy + r + 3] });
  a.shape(sdCircle(cx, cy, r), { ramp: "gold", profile: "dome", size: r, height: r * 0.6, flat: 0.62, spec: 0.8, bbox: [cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1] });
  for (let i = -r + 3; i <= r - 3; i++) { a.set(Math.round(cx + i - 0.5), Math.round(cy - 0.5), RGB.gold[1]); a.set(Math.round(cx + i - 0.5), Math.round(cy + 0.5), RGB.gold[7]); } // a screw slot
}
function speaker(a, x0, y0, cols, rows, step) {
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
    const cx = x0 + q * step, cy = y0 + r * step;
    a.shape(sdCircle(cx, cy, 2.6), { ramp: "gold", profile: "dish", size: 2.6, height: 4, outline: false, flat: 0.25, bbox: [cx - 4, cy - 4, cx + 4, cy + 4] });
    a.set(Math.round(cx - 0.5), Math.round(cy - 0.5), RGB.gold[0]); a.set(Math.round(cx + 0.5), Math.round(cy - 0.5), RGB.gold[0]);
  }
}
function well(a, sd, bbox, depth = 5) { a.shape(sd, { ramp: "gold", profile: "dish", size: 6, height: depth, outline: false, flat: 0.5, bbox }); }
function led(a, x, y) {
  a.shape(sdRRect(x, y, x + 4, y + 12, 2), { ramp: "led", profile: "dome", size: 2, height: 2, flat: 0.65, spec: 1, bbox: [x - 1, y - 1, x + 5, y + 13] });
}
const box = (f, m = 4) => [Math.floor(f[0] - m), Math.floor(f[1] - m), Math.ceil(f[0] + f[2] + m), Math.ceil(f[1] + f[3] + m)];
const centre = (f) => [f[0] + f[2] / 2, f[1] + f[3] / 2];

function bodyCommon(a, items, buttonsOn) {
  // recesses for the controls, then the shadows the buttons cast into them
  const [dx, dy] = centre(items.dpad), dr = items.dpad[2] / 2 + 12;
  well(a, sdOct(dx, dy, dr), [dx - dr - 2, dy - dr - 2, dx + dr + 2, dy + dr + 2], 6);
  const [ax, ay] = centre(items.a), [bx, by] = centre(items.b), cr = items.a[2] / 2 + 8;
  well(a, sdCapsule(ax, ay, bx, by, cr), [Math.min(ax, bx) - cr - 2, Math.min(ay, by) - cr - 2, Math.max(ax, bx) + cr + 2, Math.max(ay, by) + cr + 2], 6);
  for (const k of ["menu", "select", "start"]) { const [cx, cy] = centre(items[k]), r = items[k][2] / 2 + 4; well(a, sdCircle(cx, cy, r), [cx - r - 2, cy - r - 2, cx + r + 2, cy + r + 2], 4); }
  for (const k of buttonsOn) {
    const f = items[k], [cx, cy] = centre(f);
    const sd = k === "dpad" ? union(sdRRect(f[0] + f[2] * 0.34, f[1], f[0] + f[2] * 0.66, f[1] + f[3], 4), sdRRect(f[0], f[1] + f[3] * 0.34, f[0] + f[2], f[1] + f[3] * 0.66, 4))
      : k === "l" || k === "r" || k === "ff" ? sdRRect(f[0], f[1], f[0] + f[2], f[1] + f[3], f[3] / 2 - 1) : sdCircle(cx, cy, f[2] / 2);
    a.shadow(sd, 2, 3, 0.6, box(f, 2));
  }
}

// The controller is drawn for the shape of your screen, so nothing is cropped or letterboxed and the
// game gets as much room as the controls allow.
// Portrait: 360 units wide, as tall as your screen. The game runs edge to edge across the top; the
// controls fill everything below it.
const r2 = (v) => Math.round(v);
function portraitLayout(H) {
  const W = 360, ctrl = 300; // the least height the controls need
  const sh = Math.min(240, H - ctrl), sw = r2(sh * 1.5), full = sw >= W - 1;
  const screen = full ? [0, 0, W, 240] : [r2((W - sw) / 2), 12, sw, r2(sh)];
  const top = screen[1] + screen[3] + (full ? 10 : 18), bottom = H - 6;
  const y1 = top + 6;                       // L, Menu, R
  const yb = bottom - 58;                   // Select, Start, fast forward
  const midTop = y1 + 44, midBot = yb - 10, cy = r2((midTop + midBot) / 2);
  const k = Math.max(0.78, Math.min(1.22, (midBot - midTop) / 210));
  const D = r2(Math.min(150, 128 * k)), S = r2(Math.min(76, 64 * k));
  const ax = 336 - S, bx = ax - r2(S * 1.08), ay = cy - r2(S * 0.78), by = ay + r2(S * 0.92);
  return {
    size: [W, H], screen, full, top, cy,
    items: {
      l: [6, y1, 100, 36], r: [W - 106, y1, 100, 36],
      menu: [162, y1, 36, 36],
      dpad: [r2(Math.max(D / 2 + 24, 96) - D / 2), cy - r2(D / 2), D, D], a: [ax, ay, S, S], b: [bx, by, S, S],
      select: [118, yb, 34, 34], start: [208, yb, 34, 34], ff: [W - 62, yb + 6, 48, 24],
    },
  };
}
function drawPortrait(P) {
  const [W, H] = P.size, a = new Art(W, H), [sx, sy, sw, sh] = P.screen;
  a.shape(sdRRect(1, P.full ? -30 : 1, W - 1, H + 30, 22), { ramp: "gold", size: 8, height: 6 }); // runs on under the home bar
  if (P.full) {
    // the game runs edge to edge; a dark lip under it, then the body
    a.shape(sdRRect(-10, sy + sh - 20, W + 10, sy + sh + 6, 6), { ramp: "bezel", size: 4, height: 4, flat: 0.5, outline: false, bbox: [0, sy + sh - 2, W - 1, sy + sh + 7] });
    a.shadow(sdRRect(-10, -20, W + 10, sy + sh + 6, 6), 0, 3, 0.62, [0, sy + sh, W - 1, sy + sh + 8]);
  } else {
    a.shape(sdRRect(sx - 10, sy - 10, sx + sw + 10, sy + sh + 10, 8), { ramp: "bezel", size: 6, height: 4, flat: 0.5, bbox: [sx - 11, sy - 11, sx + sw + 11, sy + sh + 11] });
  }
  a.hole(sx, sy, sw, sh);
  const it = P.items;
  bodyCommon(a, it, Object.keys(it));
  // the speaker between the D-pad and A/B, the name along the bottom
  const spx = r2((it.dpad[0] + it.dpad[2] + it.b[0]) / 2) - 10;
  if (it.b[0] - (it.dpad[0] + it.dpad[2]) > 46) speaker(a, spx, P.cy - 34, 3, 3, 10);
  engraveText(a, "MENU", W / 2, it.menu[1] + 42, 2, "gold", 2, 7);
  engraveText(a, "SELECT", centre(it.select)[0], it.select[1] + 40, 2, "gold", 2, 7);
  engraveText(a, "START", centre(it.start)[0], it.start[1] + 40, 2, "gold", 2, 7);
  if (it.select[1] - (it.dpad[1] + it.dpad[3]) > 40) engraveText(a, "POCKET LINK", W / 2, it.select[1] - 26, 2, "gold", 2, 7);
  for (const [x, y] of [[16, H - 17], [W - 17, H - 17]]) rivet(a, x, y, 5);
  led(a, W - 8, P.cy - 60);
  return a.toCanvas();
}

// Landscape: 360 units tall, as wide as your screen. The game takes the middle at the biggest size
// that leaves room for the D-pad on the left and A/B on the right.
function landscapeLayout(W) {
  const H = 360;
  let C = Math.max(130, Math.min(176, (W - 540) / 2));
  let sw = W - 2 * C, sh = sw / 1.5;
  if (sh > H) { sh = H; sw = 540; C = (W - sw) / 2; }
  C = r2(C); sw = W - 2 * C; sh = r2(Math.min(H, sw / 1.5));
  const screen = [C, r2((H - sh) / 2), sw, sh];
  const lc = r2((C - 4) / 2), rc = W - lc;
  const D = r2(Math.min(124, 2 * lc - 30)), S = r2(Math.min(58, (C - 28) / 2.04));
  const bx = W - C + 14, ax = bx + r2(S * 1.04), ay = 150 - r2(S / 2), by = ay + r2(S * 0.95);
  const bw = Math.min(C - 22, 116);
  return {
    size: [W, H], screen, C,
    items: {
      l: [lc - r2(bw / 2), 10, bw, 34], r: [rc - r2(bw / 2), 10, bw, 34], menu: [lc - 50, 300, 34, 34],
      dpad: [lc - r2(D / 2), 186 - r2(D / 2), D, D], a: [ax, ay, S, S], b: [bx, by, S, S],
      select: [lc + 14, 300, 34, 34], start: [rc - 17, 300, 34, 34], ff: [rc - 24, 64, 48, 24],
    },
  };
}
function drawLandscape(G) {
  const [W, H] = G.size, a = new Art(W, H), [sx, sy, sw, sh] = G.screen;
  a.shape(sdRRect(1, 1, W - 1, H - 1, 22), { ramp: "gold", size: 8, height: 6 });
  a.shape(sdRRect(sx - 7, sy - 7, sx + sw + 7, sy + sh + 7, 6), { ramp: "bezel", size: 5, height: 4, flat: 0.5, bbox: [sx - 8, sy - 8, sx + sw + 8, sy + sh + 8] });
  a.hole(sx, sy, sw, sh);
  const it = G.items;
  bodyCommon(a, it, Object.keys(it));
  engraveText(a, "MENU", centre(it.menu)[0], it.menu[1] - 16, 2, "gold", 2, 7);
  engraveText(a, "SELECT", centre(it.select)[0], it.select[1] - 16, 2, "gold", 2, 7);
  engraveText(a, "START", centre(it.start)[0], it.start[1] - 16, 2, "gold", 2, 7);
  led(a, 6, H / 2 - 6);
  return a.toCanvas();
}

const INPUTS = { l: ["l"], r: ["r"], menu: ["menu"], ff: ["toggleFastForward"], dpad: { up: "up", down: "down", left: "left", right: "right" }, a: ["a"], b: ["b"], select: ["select"], start: ["start"] };
const EDGES = { dpad: 22, a: 14, b: 14, l: 10, r: 10, menu: 8, ff: 8, select: 12, start: 12 };
async function buttons(files, prefix, items) {
  const make = {
    a: (w) => roundButton(w, "A"), b: (w) => roundButton(w, "B"), dpad: (w) => dpadButton(w),
    l: (w, h) => shoulderButton(w, h, "L", true), r: (w, h) => shoulderButton(w, h, "R", false),
    menu: (w) => roundButton(w, ""), ff: (w, h) => pillButton(w, h, ">>"),
    select: (w) => roundButton(w, ""), start: (w) => roundButton(w, ""),
  };
  const out = [];
  for (const [k, [x, y, w, h]] of Object.entries(items)) {
    const name = `${prefix}_${k}.png`;
    await tick();
    files.set(name, await toPNG(make[k](w, h)));
    const e = EDGES[k];
    out.push({ asset: { name }, inputs: INPUTS[k], frame: { x, y, width: w, height: h }, extendedEdges: { top: e, bottom: e, left: e, right: e } });
  }
  return out;
}

// The size the controller is drawn at for a play area of vw x vh pixels (rounded, so small changes
// reuse it; the skin code stretches it the last pixel or two to fit exactly).
export function pixelKey(vw, vh) {
  if (!vw || !vh) { vw = innerWidth; vh = innerHeight; }
  return vh >= vw ? "p" + Math.max(560, Math.min(1000, Math.round((360 * vh) / vw / 4) * 4)) : "l" + Math.max(560, Math.min(1000, Math.round((360 * vw) / vh / 4) * 4));
}
const built = new Map();
export function pixelSkin(vw, vh) {
  const key = pixelKey(vw, vh);
  if (!built.has(key)) built.set(key, (async () => {
    const files = new Map(), port = key[0] === "p", n = +key.slice(1);
    const G = port ? portraitLayout(n) : landscapeLayout(n);
    await tick(); const c = port ? drawPortrait(G) : drawLandscape(G); await tick(); files.set("bg.png", await toPNG(c));
    const frame = ([x, y, w, h]) => ({ x, y, width: w, height: h });
    const rep = { assets: { resizable: "bg.png" }, mappingSize: { width: G.size[0], height: G.size[1] }, gameScreenFrame: frame(G.screen), items: await buttons(files, "b", G.items) };
    const info = { name: "Pocket Link", identifier: "app.pocketlink.pixel", gameTypeIdentifier: "com.rileytestut.delta.game.gba",
      representations: { iphone: { standard: { [port ? "portrait" : "landscape"]: rep } } } };
    return { name: "Pocket Link", id: info.identifier, system: "gba", info, files, builtIn: true, key };
  })().catch((e) => { built.delete(key); throw e; }));
  return built.get(key);
}
