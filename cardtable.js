// The card table: every place in Pocket Link is a pixel-art card lying on green felt. The cards lean with the
// phone (gyroscope), or under your finger, and a dithered foil stripe slides across them as they lean.
// The frame and the foil are drawn here, pixel by pixel; the picture in each card is a small pixel-art image.
const W = 50, H = 68, K = 3; // card size in pixels, shown at 3x
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const C = { out: "#2a1a0c", hi: "#fff1a8", gold: "#f2c84b", mid: "#dba432", lo: "#9c6618", plate: "#f3dba6", plateLo: "#d2ae72", gem: "#7b3fd0" };
const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));
const hash = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; };
const CALM = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const inWindow = (x, y) => x >= 6 && x <= 43 && y >= 17 && y <= 46;

// ---------- the felt ----------
export function feltDataURL() {
  const c = document.createElement("canvas"); c.width = c.height = 32;
  const x = c.getContext("2d");
  x.fillStyle = "#245533"; x.fillRect(0, 0, 32, 32);
  let r = 7;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 9; i++) { // little tufts: a dark "v" with a light tip
    const px = Math.floor(rnd() * 30) + 1, py = Math.floor(rnd() * 30) + 1;
    x.fillStyle = "#1b4427"; x.fillRect(px - 1, py, 1, 1); x.fillRect(px + 1, py, 1, 1); x.fillRect(px, py + 1, 1, 1);
    x.fillStyle = "#2f6a40"; x.fillRect(px, py - 1, 1, 1);
  }
  for (let i = 0; i < 14; i++) { x.fillStyle = rnd() > 0.5 ? "#28603a" : "#20502f"; x.fillRect(Math.floor(rnd() * 32), Math.floor(rnd() * 32), 1, 1); }
  return c.toDataURL();
}

// ---------- one card's pixels (everything but the foil) ----------
function drawBase(win) {
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d");
  const px = (col, a, b, w = 1, h = 1) => { x.fillStyle = col; x.fillRect(a, b, w, h); };
  // outline with clipped corners, then the gold band, lit from the top left
  px(C.out, 1, 0, W - 2, H); px(C.out, 0, 1, W, H - 2);
  px(C.gold, 1, 1, W - 2, H - 2);
  px(C.hi, 1, 1, W - 2, 1); px(C.hi, 1, 1, 1, H - 2);
  px(C.lo, 1, H - 2, W - 2, 1); px(C.lo, W - 2, 1, 1, H - 2);
  for (let yy = 3; yy < H - 3; yy++) for (let xx = 3; xx < W - 3; xx++) if ((xx + yy) % 4 === 0) px(C.mid, xx, yy);
  // corner gems
  for (const [a, b] of [[2, 2], [W - 5, 2], [2, H - 5], [W - 5, H - 5]]) { px(C.out, a, b + 1, 3, 1); px(C.out, a + 1, b, 1, 3); px(C.gem, a + 1, b + 1); }
  // plates and the window
  const plate = (a, b, w, h) => { px(C.out, a, b, w, h); px(C.plate, a + 1, b + 1, w - 2, h - 2); px(C.plateLo, a + 1, b + h - 2, w - 2, 1); };
  plate(5, 4, 40, 10);
  plate(5, 50, 40, 14);
  px(C.out, 5, 16, 40, 32);
  // the window: a sunburst in the card's two colours
  const [c1, c2] = win;
  for (let yy = 17; yy <= 46; yy++) for (let xx = 6; xx <= 43; xx++) {
    const a = Math.atan2(yy - 31.5, xx - 24.5);
    px(Math.floor((a + Math.PI) / (Math.PI / 8)) % 2 ? c1 : c2, xx, yy);
  }
  px("rgba(255,255,255,.35)", 6, 17, 38, 1);
  return x.getImageData(0, 0, W, H);
}

// ---------- the table ----------
export function createCardTable(root, { levels, active, haptic }) {
  root.classList.add("ctable");
  root.innerHTML = `<div class="ct-head"><button class="ct-back" hidden aria-label="Back">‹</button><h2 class="ct-title"></h2><button class="ct-tilt" hidden aria-label="Tilt the cards with your phone">Tilt on</button></div><div class="ct-cards"></div><p class="ct-hint"></p>`;
  const grid = root.querySelector(".ct-cards"), backBtn = root.querySelector(".ct-back"), tiltBtn = root.querySelector(".ct-tilt");
  let cards = [], level = "home", back = null;
  const tilt = { x: 0, y: 0, tx: 0, ty: 0, gyro: 0 };
  let base = null, raf = 0, last = 0;

  function show(key, dir = 1) {
    const L = levels(key);
    if (!L) return;
    level = key; back = L.back || null;
    root.querySelector(".ct-title").textContent = L.title;
    root.querySelector(".ct-hint").textContent = L.hint || "";
    backBtn.hidden = !back;
    grid.replaceChildren();
    cards = L.cards.map((spec, i) => makeCard(spec, i, dir));
    wake();
  }
  root.addEventListener("pointerup", () => askTilt()); // tilt is on by default: any tap on the table turns it on
  backBtn.onclick = () => { haptic?.("tap"); if (back) show(back, -1); };

  function makeCard(spec, i, dir) {
    const el = document.createElement("button");
    el.className = "pcard" + (spec.ghost ? " ghost" : "") + (spec.foil === "rainbow" ? " rainbow" : "") + (spec.cart ? " cart cart-" + spec.cart.kind : "");
    el.style.setProperty("--rot", ((hash(spec.key) - 0.5) * 5).toFixed(2) + "deg");
    el.style.animationDelay = i * 60 + "ms";
    if (dir && !CALM) el.classList.add(dir < 0 ? "deal-back" : "deal");
    el.innerHTML = `<span class="pc-shadow"></span><span class="pc-body"><canvas width="${W}" height="${H}"></canvas><img class="pc-art" alt=""><b class="pc-title"></b><span class="pc-lines"><small></small><small></small></span><em class="pc-badge" hidden></em></span>`;
    el.setAttribute("aria-label", [spec.title, ...(spec.lines || [])].filter(Boolean).join(", "));
    const tt = el.querySelector(".pc-title");
    tt.textContent = spec.title;
    if (spec.title.length > 13) tt.classList.add("longer"); else if (spec.title.length > 9) tt.classList.add("long");
    const sm = el.querySelectorAll(".pc-lines small");
    (spec.lines || []).slice(0, 2).forEach((t, j) => (sm[j].textContent = t || ""));
    const img = el.querySelector(".pc-art");
    if (spec.art) img.src = spec.art; else img.hidden = true;
    if (spec.artFit) img.classList.add("fill");
    if (spec.badge) { const b = el.querySelector(".pc-badge"); b.hidden = false; b.textContent = spec.badge; }
    const cv = el.querySelector("canvas"), ctx = cv.getContext("2d");
    // a game is its own cartridge (spec.cart: its pixels and the label picture the foil stays off);
    // everything else is a gold-framed card
    let base, w = W, h = H, noFoil = inWindow;
    if (spec.cart) {
      const cc = spec.cart.canvas; w = cv.width = cc.width; h = cv.height = cc.height;
      base = cc.getContext("2d").getImageData(0, 0, w, h);
      const a = spec.cart.art; noFoil = (x, y) => x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h;
      img.hidden = true;
    } else base = drawBase(spec.win || ["#3a7bd5", "#2a5fb0"]);
    const card = { el, spec, ctx, base, w, h, noFoil, phase: (hash(spec.key + "p") - 0.5) * 0.5, lx: 0, ly: 0, press: false, drawnAt: null };
    paint(card, true);
    // finger: the card leans toward where you hold it; a tap opens it, holding opens its options
    let down = null, holdT = 0;
    el.addEventListener("pointerdown", (e) => {
      const r = el.getBoundingClientRect();
      down = { x: e.clientX, y: e.clientY, moved: false, held: false };
      card.press = true; lean(e, r);
      clearTimeout(holdT);
      if (spec.hold) holdT = setTimeout(() => { if (down && !down.moved) { down.held = true; haptic?.("success"); spec.hold(); } }, 550);
      wake();
    });
    el.addEventListener("pointermove", (e) => {
      if (!down) return;
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12) down.moved = true;
      lean(e, el.getBoundingClientRect());
    });
    const end = (fire) => () => {
      if (fire) askTilt(); // iPhones only allow the motion question from a finished tap
      clearTimeout(holdT);
      const d = down; down = null; card.press = false; card.lx = card.ly = 0; wake();
      if (fire && d && !d.moved && !d.held) { haptic?.("tap"); spec.tap?.(); }
    };
    el.addEventListener("pointerup", end(true));
    el.addEventListener("pointercancel", end(false));
    el.addEventListener("pointerleave", end(false));
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); spec.tap?.(); } });
    function lean(e, r) { card.lx = clamp(((e.clientX - r.left) / r.width - 0.5) * 2); card.ly = clamp(((e.clientY - r.top) / r.height - 0.5) * 2); }
    grid.append(el);
    return card;
  }

  // the foil: a diagonal stripe (two, on rainbow cards), dithered, never over the picture
  // The stripe sweeps across every few seconds by itself; leaning the phone or the card pushes it along.
  function paint(card, force, now = performance.now()) {
    const ax = clamp(tilt.x * 0.9 + card.lx * 0.8), ay = clamp(tilt.y * 0.9 + card.ly * 0.8);
    const sweep = CALM ? 0.5 + card.phase : ((now / 3200 + card.phase + 1) % 1.7) - 0.35;
    const c = sweep + ax * 0.35 + ay * 0.25;
    const key = Math.round(c * 60);
    if (!force && card.drawnAt === key) return;
    card.drawnAt = key;
    const W = card.w, H = card.h, step = W > 80 ? 2 : 1; // cartridges are drawn at 2x: dither in their own pixels
    const rainbow = card.spec.foil === "rainbow", out = new ImageData(new Uint8ClampedArray(card.base.data), W, H), d = out.data;
    const width = rainbow ? 0.16 : 0.09;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (!d[i + 3] || card.noFoil(x, y)) continue;
      const t = (x / W + (y / H) * 0.75) / 1.75;
      const bx = (x / step) & 3, by = (y / step) & 3;
      let I = 1 - Math.abs(t - c) / width;
      if (rainbow) I = Math.max(I, 0.7 * (1 - Math.abs(t - (c - 0.32)) / (width * 0.6)));
      if (I <= BAYER[by * 4 + bx]) continue;
      let r = 255, g = 255, b = 255;
      if (rainbow) { const h = ((x * 9 + y * 6 + c * 240) % 360 + 360) % 360; [r, g, b] = hsl(h, 0.9, 0.78); }
      const k = rainbow ? 0.85 : 0.6;
      d[i] += (r - d[i]) * k; d[i + 1] += (g - d[i + 1]) * k; d[i + 2] += (b - d[i + 2]) * k;
    }
    card.ctx.putImageData(out, 0, 0);
  }
  function hsl(h, s, l) {
    const f = (n) => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
    return [f(0), f(8), f(4)];
  }

  // ---------- motion ----------
  function frame(now) {
    raf = 0;
    if (!active() || document.hidden) return;
    if (now - last < 30) { raf = requestAnimationFrame(frame); return; } // about 30 frames a second is plenty
    last = now;
    const gyroLive = now - tilt.gyro < 1500;
    if (!gyroLive && !CALM) { tilt.tx = Math.sin(now / 1900) * 0.22; tilt.ty = Math.cos(now / 2600) * 0.16; } // a gentle idle sway
    tilt.x += (tilt.tx - tilt.x) * 0.25; tilt.y += (tilt.ty - tilt.y) * 0.25;
    for (const card of cards) {
      const ax = clamp(tilt.x + card.lx * 0.9), ay = clamp(tilt.y + card.ly * 0.9);
      const lift = card.press ? 1.05 : 1;
      card.el.style.setProperty("--ry", (ax * 16).toFixed(2) + "deg");
      card.el.style.setProperty("--rx", (-ay * 16).toFixed(2) + "deg");
      card.el.style.setProperty("--mx", (tilt.x * 5).toFixed(1) + "px");
      card.el.style.setProperty("--my", (tilt.y * 5).toFixed(1) + "px");
      card.el.style.setProperty("--sx", (-ax * 9).toFixed(1) + "px");
      card.el.style.setProperty("--sy", (8 - ay * 6).toFixed(1) + "px");
      card.el.style.setProperty("--lift", lift);
      paint(card, false, now);
    }
    raf = requestAnimationFrame(frame);
  }
  function wake() { if (!raf && active()) raf = requestAnimationFrame(frame); }
  document.addEventListener("visibilitychange", wake);

  // ---------- the gyroscope ----------
  const needsAsk = typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function";
  let listening = false, wanted = (() => { try { return localStorage.getItem("pl-tilt") !== "0"; } catch { return true; } })();
  function onOrient(e) {
    if (e.beta == null || e.gamma == null) return;
    const a = screen.orientation?.angle ?? window.orientation ?? 0;
    let gx = e.gamma, gy = e.beta;
    if (a === 90) [gx, gy] = [gy, -gx]; else if (a === -90 || a === 270) [gx, gy] = [-gy, gx]; else if (a === 180) [gx, gy] = [-gx, -gy];
    if (!base) base = { x: gx, y: gy };
    base.x += (gx - base.x) * 0.015; base.y += (gy - base.y) * 0.015; // however you hold the phone becomes "flat"
    tilt.tx = clamp((gx - base.x) / 18); tilt.ty = clamp((gy - base.y) / 18);
    tilt.gyro = performance.now();
    wake();
  }
  function listen() { if (listening) return; listening = true; addEventListener("deviceorientation", onOrient); }
  async function askTilt(fromButton) {
    if (listening || (!wanted && !fromButton)) return;
    if (!needsAsk) return listen();
    try {
      if ((await DeviceOrientationEvent.requestPermission()) !== "denied") { // some browsers answer "prompt" and still send it
        listen(); wanted = true; try { localStorage.setItem("pl-tilt", "1"); } catch {}
        tiltBtn.hidden = true;
      } else if (fromButton) { wanted = false; try { localStorage.setItem("pl-tilt", "0"); } catch {} }
    } catch {}
  }
  if (needsAsk) { tiltBtn.hidden = false; tiltBtn.onclick = () => askTilt(true); }
  else if (typeof DeviceOrientationEvent !== "undefined") listen();

  return {
    show, wake,
    get level() { return level; },
    refresh() { show(level, 0); },
    _tilt: tilt, // for tests
  };
}
