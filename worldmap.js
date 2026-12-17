// The world map, drawn as GBA-style pixel art: every region is an island on one sea.
// Terrain is painted pixel by pixel into a small canvas and scaled up with crisp pixels.
// The camera is a CSS transform, so zooming and panning run smoothly on the GPU.
import { REGION_MAP } from "./world.js?v=2026.12.17-10";

// art canvas: 1 pixel here = 1 "GBA pixel". World units (world.js) are scaled by A.
const AW = 400, AH = 520, OX = 40, OY = 44, A = 0.32;
const LR = 2; // labels are drawn at twice the art resolution
const toArt = (x, y) => [Math.round(x * A + OX), Math.round(y * A + OY)];

const PAL = {
  deep: [72, 120, 200], deep2: [88, 140, 216], wave: [160, 200, 240],
  shallow: [104, 168, 224], foam: [200, 232, 248],
  edge: [48, 64, 48], sand: [240, 216, 144], sand2: [224, 196, 120],
  grass: [120, 200, 80], grass2: [96, 176, 64], grass3: [152, 216, 112],
};
function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function blobPts(cx, cy, rx, ry, seed, n = 72) {
  const r = rng(seed), ph = [r() * 6.3, r() * 6.3, r() * 6.3];
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const w = 1.03 + 0.05 * Math.sin(a * 3 + ph[0]) + 0.035 * Math.sin(a * 5 + ph[1]) + 0.02 * Math.sin(a * 9 + ph[2]);
    pts.push(toArt(cx + Math.cos(a) * rx * w, cy + Math.sin(a) * ry * w));
  }
  return pts;
}
const townXY = (r, t) => toArt(r.cx + t.u * r.rx, r.cy + t.v * r.ry);
export const shortName = (n) => n === "Cinnabar Island" ? "Cinnabar" : n.replace(/^(One|Two|Three|Four|Five|Six|Seven) Island$/, "$1 Is.").replace(/ (City|Town)$/, "");

// ---------- a 5x7 pixel font for map labels ----------
const GLYPHS = (() => {
  const src = {
    A: "01110100011000111111100011000110001", B: "11110100011000111110100011000111110", C: "01110100011000010000100001000101110",
    D: "11110100011000110001100011000111110", E: "11111100001000011110100001000011111", F: "11111100001000011110100001000010000",
    G: "01110100011000010111100011000101111", H: "10001100011000111111100011000110001", I: "01110001000010000100001000010001110",
    J: "00111000100001000010000101001001100", K: "10001100101010011000101001001010001", L: "10000100001000010000100001000011111",
    M: "10001110111010110101100011000110001", N: "10001100011100110101100111000110001", O: "01110100011000110001100011000101110",
    P: "11110100011000111110100001000010000", Q: "01110100011000110001101011001001101", R: "11110100011000111110101001001010001",
    S: "01111100001000001110000010000111110", T: "11111001000010000100001000010000100", U: "10001100011000110001100011000101110",
    V: "10001100011000110001100010101000100", W: "10001100011000110101101011010101010", X: "10001100010101000100010101000110001",
    Y: "10001100010101000100001000010000100", Z: "11111000010001000100010001000011111",
    0: "01110100011001110101110011000101110", 1: "00100011000010000100001000010001110", 2: "01110100010000100010001000100011111",
    3: "11110000010000101110000010000111110", 4: "00010001100101010010111110001000010", 5: "11111100001111000001000011000101110",
    6: "00110010001000011110100011000101110", 7: "11111000010001000100010000100001000", 8: "01110100011000101110100011000101110",
    9: "01110100011000101111000010001001100", ".": "00000000000000000000000000110001100", "-": "00000000000000001110000000000000000",
    "'": "00100001000100000000000000000000000", " ": "0".repeat(35),
  };
  const g = {};
  for (const k in src) g[k] = [...src[k]].map(Number);
  return g;
})();
function textWidth(s) { return s.length * 6 - 1; }
// draws outlined text into an ImageData-like pixel setter
function drawText(px, s, x, y, ink, halo) {
  s = s.toUpperCase();
  const on = [];
  for (let i = 0; i < s.length; i++) {
    const g = GLYPHS[s[i]] || GLYPHS[" "];
    for (let j = 0; j < 35; j++) if (g[j]) on.push([x + i * 6 + (j % 5), y + ((j / 5) | 0)]);
  }
  for (const [a, b] of on) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) px(a + dx, b + dy, halo);
  for (const [a, b] of on) px(a, b, ink);
}

// ---------- sprites (strings of palette keys, "." = transparent) ----------
const SPR = {
  tree: ["..kkk..", ".kgGgk.", "kgGggGk", "kggggdk", ".kgddk.", "..kbk..", "...k..."],
  mtn: ["....k....", "...kWk...", "..kWmLk..", ".kmmmLLk.", "kmmmmLLLk", "kkkkkkkkk"],
  snow: ["....k....", "...kWk...", "..kWWWk..", ".kmWmLLk.", "kmmmmLLLk", "kkkkkkkkk"],
  pin: ["..kkk..", ".kRRRk.", "kRwwRRk", "kRwwRRk", ".kRRRk.", "..kRk..", "...k..."],
};
const SPC = { k: "#283828", g: "#58a840", G: "#88d060", d: "#408030", b: "#806040", W: "#f8f8f8", m: "#b08858", L: "#886040", R: "#f05030", w: "#ffffff" };
function sprite(ctx, rows, x, y) {
  rows.forEach((row, j) => [...row].forEach((c, i) => { if (c !== ".") { ctx.fillStyle = SPC[c]; ctx.fillRect(x + i, y + j, 1, 1); } }));
}
function spriteCanvas(rows, scale = 1) {
  const c = document.createElement("canvas"); c.width = rows[0].length; c.height = rows.length;
  sprite(c.getContext("2d"), rows, 0, 0); return c;
}

export function createWorldMap(frame, { onRegion, onTown, onBackground, onSwipe }) {
  frame.innerHTML = "";
  const cam = document.createElement("div"); cam.className = "wm-cam";
  cam.style.width = AW + "px"; cam.style.height = AH + "px";
  const mk = (cls, w, h) => { const c = document.createElement("canvas"); c.className = cls; c.width = w; c.height = h; cam.append(c); return c; };
  const art = mk("wm-art", AW, AH), townC = mk("wm-towns", AW, AH), labC = mk("wm-labels", AW * LR, AH * LR);
  frame.append(cam);

  // ---------- terrain ----------
  const N = AW * AH, reg = new Uint8Array(N), isle = new Uint8Array(N);
  const mc = document.createElement("canvas"); mc.width = AW; mc.height = AH;
  const mx = mc.getContext("2d", { willReadFrequently: true });
  const regions = REGION_MAP.map((r, i) => {
    const shapes = [blobPts(r.cx, r.cy, r.rx, r.ry, r.seed)];
    for (const t of r.towns) if (t.isle) { const x = r.cx + t.u * r.rx, y = r.cy + t.v * r.ry; shapes.push(blobPts(x, y, t.isle * 1.25, t.isle, r.seed * 31 + t.id.length, 28)); }
    mx.clearRect(0, 0, AW, AH); mx.fillStyle = "#000";
    for (const s of shapes) { mx.beginPath(); s.forEach(([x, y], k) => (k ? mx.lineTo(x, y) : mx.moveTo(x, y))); mx.closePath(); mx.fill(); }
    const d = mx.getImageData(0, 0, AW, AH).data;
    let x0 = AW, y0 = AH, x1 = 0, y1 = 0;
    for (let p = 0; p < N; p++) if (d[p * 4 + 3] >= 128) { reg[p] = i + 1; const x = p % AW, y = (p / AW) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const towns = r.towns.map((t) => ({ ...t, xy: townXY(r, t) }));
    return { ...r, i: i + 1, towns, box: [x0, y0, x1 - x0 + 1, y1 - y0 + 1] };
  });
  // distance to the coast, inside (land) and outside (water), in pixels, up to 8
  function dist(isLand) {
    const D = new Uint8Array(N).fill(255), q = [];
    for (let p = 0; p < N; p++) if (!!reg[p] !== isLand) { D[p] = 0; q.push(p); }
    for (let h = 0; h < q.length; h++) {
      const p = q[h], x = p % AW; if (D[p] >= 8) continue;
      for (const n of [x > 0 ? p - 1 : -1, x < AW - 1 ? p + 1 : -1, p - AW, p + AW]) if (n >= 0 && n < N && D[n] === 255) { D[n] = D[p] + 1; q.push(n); }
    }
    return D;
  }
  const dLand = dist(true), dSea = dist(false);
  const roads = new Uint8Array(N); // 1 road, 2 sea route
  const line = (a, b, v) => {
    let [x0, y0] = a; const [x1, y1] = b, dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let e = dx + dy, k = 0;
    for (;;) {
      const p = y0 * AW + x0;
      if (v === 1 && reg[p]) roads[p] = 1; else if (v === 2 && !reg[p] && (k >> 1) % 2 === 0) roads[p] = roads[p] || 2;
      k++;
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * e; if (e2 >= dy) { e += dy; x0 += sx; } if (e2 <= dx) { e += dx; y0 += sy; }
    }
  };
  for (const r of regions) {
    // road network: shortest links that join every town; each road bends once, like a route on a GBA map
    const T = r.towns, done = [0];
    while (done.length < T.length) {
      let best = null;
      for (const i of done) for (let j = 0; j < T.length; j++) if (!done.includes(j)) {
        const d = Math.hypot(T[i].xy[0] - T[j].xy[0], T[i].xy[1] - T[j].xy[1]); if (!best || d < best[2]) best = [i, j, d];
      }
      done.push(best[1]);
      const a = T[best[0]].xy, b = T[best[1]].xy, sea = T[best[0]].isle || T[best[1]].isle, mid = [b[0], a[1]];
      if (sea) line(a, b, 2); else { line(a, mid, 1); line(mid, b, 1); }
    }
  }
  const img = new ImageData(AW, AH), D = img.data, nz = rng(42);
  const noise = new Float32Array(N); for (let p = 0; p < N; p++) noise[p] = nz();
  function paint(lockedSet, focusI) {
    for (let p = 0; p < N; p++) {
      const x = p % AW, y = (p / AW) | 0;
      let c;
      if (!reg[p]) {
        const s = dSea[p];
        if (roads[p] === 2) c = PAL.foam;
        else if (s === 1) c = PAL.foam;
        else if (s <= 4) c = PAL.shallow;
        else if (s <= 6) c = (x + y) % 2 ? PAL.shallow : PAL.deep;
        else c = PAL.deep;
        // little wave marks
        if (s > 7 && (y % 12 === 0 && ((x * 7 + y * 13) % 53) < 4 || y % 12 === 11 && ((x * 7 + (y + 1) * 13) % 53 + 53) % 53 === 4)) c = PAL.wave;
      } else {
        const l = dLand[p];
        if (l === 1) c = PAL.edge;
        else if (l <= 3) c = (x + y) % 2 && noise[p] < 0.35 ? PAL.sand2 : PAL.sand;
        else c = noise[p] < 0.12 && (x + y) % 2 ? PAL.grass2 : noise[p] > 0.94 ? PAL.grass3 : ((x >> 4) + (y >> 4)) % 2 && (x + y) % 2 ? PAL.grass2 : PAL.grass;
        if (roads[p] === 1) c = [248, 240, 192];
        else if (roads[p + AW] === 1 && reg[p]) c = [176, 152, 88];
      }
      if (reg[p] && focusI && reg[p] !== focusI) {
        // another region: faded into the sea haze, so the one you're looking at stands out
        c = [c[0] * 0.35 + 120 * 0.65, c[1] * 0.35 + 150 * 0.65, c[2] * 0.35 + 200 * 0.65];
      } else if (reg[p] && lockedSet.has(reg[p])) {
        const g = (c[0] * 0.3 + c[1] * 0.55 + c[2] * 0.15) * 0.75 + 50; c = [g, g, g + 6];
      } else if (!reg[p]) {
        // water around locked islands stays blue
      }
      D[p * 4] = c[0]; D[p * 4 + 1] = c[1]; D[p * 4 + 2] = c[2]; D[p * 4 + 3] = 255;
    }
    const ctx = art.getContext("2d");
    ctx.putImageData(img, 0, 0);
    // trees and mountains, clear of towns and roads
    for (const r of regions) {
      const rr = rng(r.seed * 7 + 1), locked = lockedSet.has(r.i);
      if (focusI && r.i !== focusI) continue; // no trees on faded regions
      if (locked) ctx.filter = "grayscale(1) brightness(1.05)";
      for (let i = 0, made = 0; i < 400 && made < 22; i++) {
        const u = rr() * 1.7 - 0.85, v = rr() * 1.7 - 0.85, [x, y] = toArt(r.cx + u * r.rx, r.cy + v * r.ry);
        const big = rr() < 0.4, w = big ? 9 : 7, h = big ? 6 : 7;
        let ok = true;
        for (let yy = y - 1; yy < y + h + 1 && ok; yy++) for (let xx = x - 1; xx < x + w + 1; xx++) { const p = yy * AW + xx; if (reg[p] !== r.i || dLand[p] < 4 || roads[p]) { ok = false; break; } }
        if (!ok || r.towns.some((t) => Math.abs(t.xy[0] - x - w / 2) < 9 && Math.abs(t.xy[1] - y - h / 2) < 9)) continue;
        made++;
        sprite(ctx, big ? (r.id === "Sinnoh" && v < -0.2 ? SPR.snow : SPR.mtn) : SPR.tree, x, y);
      }
      ctx.filter = "none";
    }
    // compass
    const cx = 52, cy = 92;
    ctx.fillStyle = "#283828"; ctx.fillRect(cx - 1, cy - 12, 3, 25); ctx.fillRect(cx - 12, cy - 1, 25, 3);
    ctx.fillStyle = "#f8f8f8"; ctx.fillRect(cx, cy - 11, 1, 23); ctx.fillRect(cx - 11, cy, 23, 1);
    ctx.fillStyle = "#f05030"; ctx.fillRect(cx, cy - 11, 1, 10);
  }

  // ---------- labels ----------
  function drawLabels(state) {
    const ctx = labC.getContext("2d"), W = AW * LR, H = AH * LR, im = ctx.createImageData(W, H), d = im.data;
    const px = (x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const o = (y * W + x) * 4; d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255; };
    const placed = [];
    const hit = (b) => placed.some((q) => b[0] < q[0] + q[2] + 4 && q[0] < b[0] + b[2] + 4 && b[1] < q[1] + q[3] + 1 && q[1] < b[1] + b[3] + 1);
    const shown = regions.filter((r) => !focus || r.id === focus);
    for (const r of shown) {
      for (const t of r.towns) { const [x, y] = t.xy; placed.push([(x - 3) * LR, (y - 3) * LR, 7 * LR, 7 * LR]); }
    }
    for (const r of shown) {
      const s = state[r.id] || {};
      for (const t of r.towns) {
        const name = shortName(t.name), w = textWidth(name) + 2, h = 9, [x, y] = t.xy.map((v) => v * LR);
        const opts = [[x - w / 2, y + 8], [x - w / 2, y - 8 - h], [x + 9, y - h / 2], [x - 9 - w, y - h / 2], [x - w / 2, y + 16], [x - w / 2, y - 16 - h]];
        let b = opts.map(([a, c]) => [Math.round(a), Math.round(c), w, h]).find((q) => !hit(q) && q[0] >= 0 && q[0] + w < W) || [Math.round(x - w / 2), Math.round(y + 8), w, h];
        placed.push(b);
        const lit = s.active?.has(t.id) && !s.locked;
        drawText(px, name, b[0] + 1, b[1] + 1, lit ? [40, 40, 48] : [104, 104, 112], [248, 248, 248]);
      }
    }
    ctx.putImageData(im, 0, 0);
  }

  // ---------- towns ----------
  function drawTowns(state) {
    const ctx = townC.getContext("2d");
    ctx.clearRect(0, 0, AW, AH);
    for (const r of regions) {
      if (focus && r.id !== focus) continue;
      const s = state[r.id] || {};
      for (const t of r.towns) {
        const [x, y] = t.xy, open = s.active?.has(t.id) && !s.locked, vis = s.visited?.has(t.id);
        const fill = s.locked ? "#a0a0a8" : vis || (open && !s.visited) ? "#f05830" : open ? "#f8b030" : "#c8c8d0";
        const hi = s.locked ? "#c8c8d0" : vis || (open && !s.visited) ? "#f8a080" : open ? "#f8e070" : "#f0f0f8";
        ctx.fillStyle = "#283028"; ctx.fillRect(x - 3, y - 3, 7, 7);
        ctx.fillStyle = fill; ctx.fillRect(x - 2, y - 2, 5, 5);
        ctx.fillStyle = hi; ctx.fillRect(x - 2, y - 2, 4, 1); ctx.fillRect(x - 2, y - 1, 1, 2);
      }
    }
  }

  // ---------- overlays: region plates, "you are here" pins, the cursor ----------
  const plates = {}, pins = {};
  for (const r of regions) {
    const p = document.createElement("div"); p.className = "wm-plate"; p.style.setProperty("--rc", r.color || "#f05830");
    p.innerHTML = `<b>${r.id.toUpperCase()}</b><small></small>`;
    p.style.left = r.cx * A + OX + "px"; p.style.top = r.cy * A + OY + "px";
    cam.append(p); plates[r.id] = p;
    const pin = spriteCanvas(SPR.pin); pin.className = "wm-pin"; pin.hidden = true; cam.append(pin); pins[r.id] = pin;
  }
  const cursor = document.createElement("canvas"); cursor.className = "wm-cursor"; cursor.width = cursor.height = 13; cursor.hidden = true;
  { const c = cursor.getContext("2d"); c.fillStyle = "#283028";
    for (const [x, y, w, h] of [[0, 0, 4, 2], [0, 0, 2, 4], [9, 0, 4, 2], [11, 0, 2, 4], [0, 11, 4, 2], [0, 9, 2, 4], [9, 11, 4, 2], [11, 9, 2, 4]]) c.fillRect(x, y, w, h);
    c.fillStyle = "#f8f8f8"; for (const [x, y, w, h] of [[0, 0, 3, 1], [0, 0, 1, 3], [10, 0, 3, 1], [12, 0, 1, 3], [0, 12, 3, 1], [0, 10, 1, 3], [10, 12, 3, 1], [12, 10, 1, 3]]) c.fillRect(x, y, w, h); }
  cam.append(cursor);

  // ---------- camera ----------
  let cx = 0, cy = 0, k = 1, focus = null, painted = false;
  function apply(animate) {
    cam.style.transition = animate && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "transform .75s cubic-bezier(.22,.8,.18,1)" : "none";
    cam.style.transform = `translate3d(${cx}px,${cy}px,0) scale(${k})`;
  }
  function clamp() {
    const fw = frame.clientWidth, fh = frame.clientHeight;
    cx = AW * k <= fw ? (fw - AW * k) / 2 : Math.min(0, Math.max(fw - AW * k, cx));
    cy = AH * k <= fh ? (fh - AH * k) / 2 : Math.min(0, Math.max(fh - AH * k, cy));
  }
  function look(box, animate) {
    const fw = frame.clientWidth || 1, fh = frame.clientHeight || 1;
    const [x, y, w, h] = box;
    k = Math.min(fw / w, fh / h);
    cx = fw / 2 - (x + w / 2) * k; cy = fh / 2 - (y + h / 2) * k;
    clamp(); apply(animate);
  }
  function regionBox(id) {
    const r = regions.find((q) => q.id === id);
    let [x0, y0, w, h] = r.box, x1 = x0 + w, y1 = y0 + h;
    for (const t of r.towns) { x0 = Math.min(x0, t.xy[0] - 14); x1 = Math.max(x1, t.xy[0] + 14); y1 = Math.max(y1, t.xy[1] + 10); }
    return [x0 - 4, y0 - 6, x1 - x0 + 8, y1 - y0 + 12];
  }
  const WORLD_BOX = [OX - 6, OY - 4, AW - 2 * OX + 12, AH - OY - 30];
  // one region fills the screen; moving to another glides the camera across the sea to it
  function zoomTo(id, ms) {
    const was = focus;
    focus = id || focus || regions[0].id;
    frame.classList.add("zoomed");
    if (was !== focus && painted) render();
    look(regionBox(focus), ms !== 0);
  }
  new ResizeObserver(() => { if (frame.clientWidth) zoomTo(focus, 0); }).observe(frame);

  // ---------- input: tap to pick, swipe sideways for the next region ----------
  let drag = null;
  frame.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, cx, cy, moved: false, id: e.pointerId, t: performance.now() }; });
  frame.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 8) return;
    if (!drag.moved) { drag.moved = true; frame.setPointerCapture(e.pointerId); frame.classList.add("dragging"); }
    // the map follows your finger a little, so it feels like flicking a page
    cam.style.transition = "none";
    cam.style.transform = `translate3d(${cx + dx * 0.45}px,${cy}px,0) scale(${k})`;
  });
  const end = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag; drag = null; frame.classList.remove("dragging");
    if (d.moved) {
      const dx = e.clientX - d.x, dy = e.clientY - d.y, fast = Math.abs(dx) / Math.max(1, performance.now() - d.t) > 0.35;
      if (e.type !== "pointercancel" && Math.abs(dx) > Math.abs(dy) && (Math.abs(dx) > 60 || (fast && Math.abs(dx) > 25)) && onSwipe?.(dx < 0 ? 1 : -1)) return;
      apply(true); // not a swipe: settle back
      return;
    }
    if (e.type === "pointercancel") return;
    const rc = frame.getBoundingClientRect(), ax = (e.clientX - rc.left - cx) / k, ay = (e.clientY - rc.top - cy) / k;
    // nearest town within reach (bigger reach when zoomed out)
    const reach = Math.max(6, 16 / k);
    let best = null;
    for (const r of regions) for (const t of r.towns) {
      if (focus && r.id !== focus) continue;
      const dd = Math.hypot(t.xy[0] - ax, t.xy[1] - ay);
      if (dd < reach && (!best || dd < best[2])) best = [r, t, dd];
    }
    let rid = best?.[0].id;
    if (!rid) {
      const p = Math.round(ay) * AW + Math.round(ax);
      for (let rad = 0; rad <= 10 && !rid; rad += 2) for (const [ox, oy] of [[0, 0], [rad, 0], [-rad, 0], [0, rad], [0, -rad]]) { const q = p + oy * AW + ox; if (reg[q]) { rid = regions[reg[q] - 1].id; break; } }
      // the region's name plate
      if (!rid) for (const r of regions) { const b = plates[r.id].getBoundingClientRect(); if (e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom) rid = r.id; }
    }
    if (!rid) return onBackground?.();
    if (focus !== rid) return onRegion(rid);
    if (best) onTown(rid, best[1].id);
  };
  frame.addEventListener("pointerup", end);
  frame.addEventListener("pointercancel", end);

  // ---------- state ----------
  let lockKey = null, lastState = {};
  function render(state) {
    lastState = state || lastState;
    state = lastState;
    const fi = regions.find((r) => r.id === focus)?.i || 0;
    const locked = new Set(regions.filter((r) => state[r.id]?.locked).map((r) => r.i)), key = [...locked].join() + "|" + fi;
    if (!painted || key !== lockKey) { paint(locked, fi); painted = true; lockKey = key; }
    drawTowns(state); drawLabels(state);
    for (const r of regions) {
      const s = state[r.id] || {}, p = plates[r.id];
      p.hidden = !!focus && r.id !== focus;
      p.classList.toggle("locked", !!s.locked);
      p.querySelector("small").textContent = s.locked ? s.lockText || "Locked" : s.status || "";
      const pin = pins[r.id], t = s.here && (!focus || r.id === focus) && r.towns.find((q) => q.id === s.here);
      pin.hidden = !t;
      if (t) { pin.style.left = t.xy[0] - 3 + "px"; pin.style.top = t.xy[1] - 11 + "px"; }
    }
  }
  function select(rid, tid) {
    const t = tid && regions.find((r) => r.id === rid)?.towns.find((q) => q.id === tid);
    cursor.hidden = !t;
    if (t) { cursor.style.left = t.xy[0] - 6 + "px"; cursor.style.top = t.xy[1] - 6 + "px"; cursor.style.animation = "none"; void cursor.offsetWidth; cursor.style.animation = ""; }
  }
  // screen position of a town, or of a region's middle (used by tests)
  function where(rid, tid) {
    const r = regions.find((q) => q.id === rid), rc = frame.getBoundingClientRect();
    const [x, y] = tid ? r.towns.find((q) => q.id === tid).xy : [r.box[0] + r.box[2] / 2, r.box[1] + r.box[3] / 2];
    return [rc.left + cx + x * k, rc.top + cy + y * k];
  }
  return { render, zoomTo, select, where, get focus() { return focus; }, regionIds: regions.map((r) => r.id) };
}
