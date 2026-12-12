// Play together: friends playing the same game see each other walking around.
// Each phone reads where its own player is from the game's memory (map, camera, and the player
// sprite's pixels) and sends that to online friends. When a friend is on the same map, their
// character is drawn over your screen at their spot, and you get Battle and Trade buttons.
// English releases only (the addresses come from the pret decompilations).

const GAMES = {
  // saveBlock1: pointer (FRLG, Emerald) or fixed address (Ruby/Sapphire)
  frlg: { sb1Ptr: 0x03005008, avatar: 0x02037078, objects: 0x02036E38, sprites: 0x0202063C },
  e: { sb1Ptr: 0x03005D8C, avatar: 0x02037590, objects: 0x02037350, sprites: 0x02020630 },
  rs: { sb1: 0x02025734, avatar: 0x0202E858, objects: 0x030048A0, sprites: 0x02020004 },
};
const SIZES = [[[8, 8], [16, 16], [32, 32], [64, 64]], [[16, 8], [32, 8], [32, 16], [64, 32]], [[8, 16], [8, 32], [16, 32], [32, 64]]];
const SEND_MS = 66, IDLE_MS = 1000, DELAY_MS = 110, GONE_MS = 5000;

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
const inEwram = (p) => p >= 0x02000000 && p < 0x02040000;

// ---------- reading your own player ----------
function makeReader(kind) {
  const A = GAMES[kind];
  // camera in world pixels: the map layers' scroll, re-anchored to the player's tile whenever you stand still
  let lastH = null, lastV = null, accX = 0, accY = 0, kx = 0, ky = 0, cal = false, still = 0, lastTile = null, lastMap = "";
  function camera(bus, tx, ty, mapKey) {
    const io = bus.at.io, h = bus.dv.getUint16(io + 0x14, true) & 0xFF, v = bus.dv.getUint16(io + 0x16, true) & 0xFF;
    let dx = 0, dy = 0;
    if (lastH != null) { dx = ((h - lastH + 384) & 255) - 128; dy = ((v - lastV + 384) & 255) - 128; }
    lastH = h; lastV = v; accX += dx; accY += dy;
    // the map's coordinates are rebased when you walk onto a connected map: shift by the same amount
    if (lastTile && mapKey !== lastMap) { kx += (tx - lastTile[0]) * 16; ky += (ty - lastTile[1]) * 16; }
    still = dx || dy || !lastTile || tx !== lastTile[0] || ty !== lastTile[1] ? 0 : still + 1;
    lastTile = [tx, ty]; lastMap = mapKey;
    if (!cal || still >= 4 || Math.abs(kx + accX - tx * 16) > 24 || Math.abs(ky + accY - ty * 16) > 24) {
      kx = tx * 16 - accX; ky = ty * 16 - accY; cal = true;
    }
    return [kx + accX, ky + accY];
  }
  function sprite(bus, sid) {
    const s = A.sprites + sid * 0x44;
    const flags = bus.u16(s + 0x3E);
    if (!(flags & 1) || flags & 4) return null; // not in use, or hidden
    const a0 = bus.u16(s), a1 = bus.u16(s + 2), a2 = bus.u16(s + 4);
    if ((a0 >> 8) & 3 || a0 & 0x2000) return null; // affine, off, or 256-colour: not the walking player
    const shape = a0 >> 14, size = a1 >> 14;
    if (shape > 2) return null;
    const [w, h] = SIZES[shape][size];
    if (!((w === 16 && h === 32) || (w === 32 && h === 32))) return null;
    let x = a1 & 0x1FF, y = a0 & 0xFF;
    if (x >= 256) x -= 512; if (y >= 160) y -= 256;
    // the player always stands in the middle of the screen
    if (Math.abs(x + w / 2 - 120) > 24 || y + h < 40 || y + h > 112) return null;
    return { x, y, w, h, flip: !!(a1 & 0x1000), tile: a2 & 0x3FF, pal: a2 >> 12 };
  }
  function pixels(bus, sp) {
    const { w, h } = sp, vram = bus.at.vram + 0x10000, pram = bus.at.pram + 0x200 + sp.pal * 32, u8 = bus.u8;
    let px = "";
    const tw = w >> 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const t = ((sp.tile + (y >> 3) * tw + (x >> 3)) & 0x3FF) * 32, b = u8[vram + t + (y & 7) * 4 + ((x & 7) >> 1)];
      px += ((x & 1 ? b >> 4 : b) & 15).toString(16);
    }
    const pal = [];
    for (let i = 0; i < 16; i++) pal.push(bus.dv.getUint16(pram + i * 2, true));
    return { w, h, px, pal };
  }
  return function read(bus) {
    bus.refresh();
    const sb1 = A.sb1 || bus.u32(A.sb1Ptr);
    if (!inEwram(sb1)) return null;
    const tx = bus.s16(sb1), ty = bus.s16(sb1 + 2), mg = bus.b8(sb1 + 4), mn = bus.b8(sb1 + 5);
    if (tx < -16 || ty < -16 || tx > 1024 || ty > 1024) return null;
    const sid = bus.b8(A.avatar + 4), oid = bus.b8(A.avatar + 5);
    if (oid >= 16 || sid >= 64) return null;
    const ob = A.objects + oid * 0x24;
    if (!(bus.u32(ob) & 1) || bus.b8(ob + 4) !== sid) return null;
    const mapKey = mg + "." + mn;
    const [cx, cy] = camera(bus, tx, ty, mapKey);
    const sp = sprite(bus, sid);
    if (!sp) return { map: mapKey, cx, cy, ow: false };
    return { map: mapKey, cx, cy, ow: true, sp, look: () => pixels(bus, sp) };
  };
}

// ---------- the whole feature ----------
export function createTogether({ getBus, net, $, onNear }) {
  let kind = null, read = null, raf = 0, lastSend = 0, lastMsg = "", me = null, curLook = null;
  const looks = new Map(); // id -> { w, h, pal, px, canvas }
  const peers = new Map(); // friend code -> { name, samples: [], nearSince }
  let canvas = null, ctx = null;

  function overlay() {
    if (canvas?.isConnected) return canvas;
    canvas = document.createElement("canvas");
    canvas.id = "ghosts"; canvas.setAttribute("aria-hidden", "true");
    $("#mainBezel").append(canvas);
    ctx = canvas.getContext("2d");
    return canvas;
  }

  function lookCanvas(L) {
    if (L.canvas) return L.canvas;
    const c = document.createElement("canvas"); c.width = L.w; c.height = L.h;
    const x = c.getContext("2d"), img = x.createImageData(L.w, L.h);
    for (let i = 0; i < L.w * L.h; i++) {
      const k = parseInt(L.px[i], 16);
      if (!k) continue;
      const col = L.pal[k] | 0, r = col & 31, g = (col >> 5) & 31, b = (col >> 10) & 31;
      img.data.set([(r << 3) | (r >> 2), (g << 3) | (g >> 2), (b << 3) | (b >> 2), 255], i * 4);
    }
    x.putImageData(img, 0, 0);
    return (L.canvas = c);
  }

  // ---------- sending ----------
  function tick(now) {
    raf = requestAnimationFrame(tick);
    const bus = getBus();
    me = null;
    if (bus && read) { try { me = read(bus); } catch (e) { me = null; } }
    if (me?.ow) {
      const L = me.look(), id = hash(L.px + L.pal.join());
      if (!looks.has(id)) { looks.set(id, L); if (looks.size > 200) looks.delete(looks.keys().next().value); }
      curLook = id;
    }
    const msg = me ? { t: "where", fam: kind, map: me.map, cx: me.cx, cy: me.cy, ow: me.ow, ...(me.ow ? { sx: me.sp.x, sy: me.sp.y, f: me.sp.flip ? 1 : 0, look: curLook } : {}) } : { t: "where", fam: kind, off: 1 };
    const key = JSON.stringify(msg);
    if ((key !== lastMsg && now - lastSend >= SEND_MS) || now - lastSend >= IDLE_MS) {
      net.broadcast(msg); lastMsg = key; lastSend = now;
    }
    draw(now);
  }

  // ---------- receiving ----------
  function onMessage(code, name, m) {
    if (m.t === "where") {
      let p = peers.get(code);
      if (!p) peers.set(code, (p = { samples: [], near: false }));
      p.name = name;
      const s = { at: performance.now(), fam: String(m.fam || ""), map: String(m.map || ""), off: !!m.off, ow: !!m.ow, cx: +m.cx || 0, cy: +m.cy || 0, sx: +m.sx || 0, sy: +m.sy || 0, f: !!m.f, look: typeof m.look === "string" ? m.look.slice(0, 16) : "" };
      p.samples.push(s);
      if (p.samples.length > 40) p.samples.shift();
      if (s.look && !looks.has(s.look) && !p.asked?.has(s.look)) { (p.asked ||= new Set()).add(s.look); net.send(code, { t: "needlook", id: s.look }); }
    } else if (m.t === "needlook") {
      const L = looks.get(String(m.id));
      if (L) net.send(code, { t: "look", id: m.id, w: L.w, h: L.h, pal: L.pal, px: L.px });
    } else if (m.t === "look") {
      const w = m.w | 0, h = m.h | 0, px = String(m.px || ""), pal = Array.isArray(m.pal) ? m.pal.slice(0, 16).map((n) => n | 0) : [];
      if (![16, 32].includes(w) || h !== 32 || px.length !== w * h || !/^[0-9a-f]+$/.test(px) || pal.length !== 16) return;
      if (hash(px + pal.join()) !== m.id) return;
      looks.set(m.id, { w, h, pal, px });
      peers.forEach((p) => p.asked?.delete(m.id));
    }
  }

  // where a friend was DELAY_MS ago, smoothed between the updates they sent
  function sampleAt(p, t) {
    const s = p.samples;
    if (!s.length) return null;
    let i = s.length - 1;
    while (i > 0 && s[i].at > t) i--;
    const a = s[i], b = s[i + 1];
    if (!b || a.map !== b.map || a.fam !== b.fam || !a.ow || !b.ow) return a;
    const k = Math.max(0, Math.min(1, (t - a.at) / Math.max(1, b.at - a.at)));
    const big = Math.abs(b.cx - a.cx) > 48 || Math.abs(b.cy - a.cy) > 48;
    const L = (u, v) => big ? (k < 0.5 ? u : v) : u + (v - u) * k;
    return { ...(k < 0.5 ? a : b), cx: L(a.cx, b.cx), cy: L(a.cy, b.cy), sx: L(a.sx, b.sx), sy: L(a.sy, b.sy) };
  }

  function draw(now) {
    const c = overlay(), scr = $("#screen");
    const w = scr.offsetWidth, h = scr.offsetHeight;
    if (c.style.left !== scr.offsetLeft + "px") c.style.left = scr.offsetLeft + "px";
    if (c.style.top !== scr.offsetTop + "px") c.style.top = scr.offsetTop + "px";
    c.style.width = w + "px"; c.style.height = h + "px";
    const dpr = Math.min(3, window.devicePixelRatio || 1), W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    ctx.clearRect(0, 0, W, H);
    const near = [];
    for (const [code, p] of peers) {
      const last = p.samples[p.samples.length - 1];
      if (!last || now - last.at > GONE_MS) { p.near = false; continue; }
      const s = sampleAt(p, now - DELAY_MS);
      const here = !!(me && s && !s.off && s.fam === kind && s.map === me.map);
      if (here) near.push({ code, name: p.name });
      if (!here || !me.ow || !s.ow) continue;
      const L = looks.get(s.look);
      if (!L) continue;
      const x = s.cx + s.sx - me.cx, y = s.cy + s.sy - me.cy;
      if (x < -L.w || y < -L.h || x > 240 || y > 160) continue;
      const sc = W / 240, sy = H / 160;
      ctx.imageSmoothingEnabled = false;
      ctx.save();
      if (s.f) { ctx.translate((x + L.w) * sc, y * sy); ctx.scale(-1, 1); ctx.drawImage(lookCanvas(L), 0, 0, L.w * sc, L.h * sy); }
      else ctx.drawImage(lookCanvas(L), x * sc, y * sy, L.w * sc, L.h * sy);
      ctx.restore();
      // their name above their head
      const fs = Math.max(9, Math.round(7 * sy)), tx = (x + L.w / 2) * sc, ty = (y + (L.h === 32 && L.w === 16 ? 4 : 2)) * sy;
      ctx.font = `700 ${fs}px system-ui, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      ctx.lineWidth = Math.max(2, fs / 4); ctx.strokeStyle = "rgba(20,20,28,.85)"; ctx.fillStyle = "#fff";
      ctx.strokeText(p.name, tx, ty); ctx.fillText(p.name, tx, ty);
    }
    // tell the app who's here (it shows Battle/Trade buttons)
    const sig = near.map((n) => n.code).join();
    if (sig !== draw.sig) { draw.sig = sig; onNear(near); }
  }

  return {
    supported: (k) => !!GAMES[k],
    start(k) {
      this.stop();
      if (!GAMES[k]) return;
      kind = k; read = makeReader(k); lastMsg = ""; lastSend = 0;
      raf = requestAnimationFrame(tick);
    },
    stop() {
      if (kind) net.broadcast({ t: "where", fam: kind, off: 1 });
      cancelAnimationFrame(raf); raf = 0; kind = null; read = null; me = null;
      canvas?.remove(); canvas = null;
      if (draw.sig) { draw.sig = ""; onNear([]); }
    },
    onMessage,
    get me() { return me; },
    peers,
  };
}
