// Quick start: skip the opening of FireRed / LeafGreen and hand over in Professor Oak's lab, right as you pick
// your starter. It plays the real game at high speed, pressing the buttons a player would, and steers by
// reading where the player is from the game's memory (map and x/y in SaveBlock1). Your trainer's name is
// written in on the way. Nothing is skipped by hacking the story: every event in the game still happens.
//
// The route (checked on FireRed US): bedroom (map 4.1) → stairs at (10,2) → 1F (4.0) → door mat (4,8) →
// Pallet Town (3.0) → north to (12,1), where Oak stops you → his lab (4.3), standing at (6,4).
// Text after that is moved along with B, which can't pick a Poké Ball, so the choice is yours.

const SB1_PTR = 0x03005008, SB2_PTR = 0x0300500C, RIVAL = 0x3A4C;
const CH = (() => { const m = { " ": 0x00 }; for (let i = 0; i < 26; i++) { m[String.fromCharCode(65 + i)] = 0xBB + i; m[String.fromCharCode(97 + i)] = 0xD5 + i; } for (let i = 0; i < 10; i++) m[String(i)] = 0xA1 + i; return m; })();
export const quickStartGames = ["FireRed", "LeafGreen"];
export const cleanName = (s, n = 7) => [...String(s || "")].filter((c) => CH[c] != null && c !== " ").join("").slice(0, n);

export class QuickStartError extends Error {}

export async function quickStart({ M, getBus, name, rival = "GREEN", girl = false, onStep = () => {}, cancelled = () => false, speed = 6 }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = () => { if (cancelled()) throw new QuickStartError("Stopped"); };
  let bus = null;
  const u32 = (a) => (bus.b8(a) | (bus.b8(a + 1) << 8) | (bus.b8(a + 2) << 16) | (bus.b8(a + 3) << 24)) >>> 0;
  const s16 = (a) => ((bus.b8(a) | (bus.b8(a + 1) << 8)) << 16) >> 16;
  const where = () => {
    bus.refresh();
    const sb1 = u32(SB1_PTR);
    if (sb1 < 0x02000000 || sb1 > 0x0203FFFF) return null;
    return { map: bus.b8(sb1 + 4) + "." + bus.b8(sb1 + 5), x: s16(sb1), y: s16(sb1 + 2) };
  };
  const press = async (k, hold = 45, gap = 45) => { check(); M.buttonPress(k); await sleep(hold); M.buttonUnpress(k); await sleep(gap); };
  const writeName = (addr, s, n) => { const b = [...s].map((c) => CH[c] ?? 0xAC); for (let i = 0; i < n; i++) bus.u8[bus.off(addr + i)] = i < b.length ? b[i] : 0xFF; };
  const until = async (cond, act, limit, what) => {
    for (let i = 0; i < limit; i++) { const w = where(); if (w && cond(w)) return w; await act(i); }
    const w = where(); if (w && cond(w)) return w;
    throw new QuickStartError(`Got stuck ${what}.`);
  };
  // walk one axis to a value, stepping and re-reading (a short tap may only turn the player first)
  const walk = async (axis, to, what) => until((w) => w[axis] === to, (i) => {
    const w = where(), d = axis === "x" ? (w.x < to ? "right" : "left") : (w.y < to ? "down" : "up");
    return press(d, 70, 90);
  }, 40, what);

  M.setFastForwardMultiplier(speed);
  try {
    // the game's memory is found a moment after it starts
    onStep("Starting…", 0.02);
    for (let i = 0; i < 100 && !bus; i++) { check(); bus = getBus(); if (!bus) await sleep(150); }
    if (!bus) throw new QuickStartError("Couldn't read the game's memory.");

    // 1. title screen, Oak's speech, naming: A moves things along, Start finishes a name
    onStep("Skipping the intro…", 0.1);
    await until((w) => w.map === "4.1", async (i) => { await press(i % 5 === 4 ? "start" : "a", 45, 70); if (i % 20 === 0) onStep("Skipping the intro…", Math.min(0.5, 0.1 + i / 900)); }, 900, "in the intro");
    await sleep(300);
    // your name (and the rival's) and boy/girl
    const sb2 = u32(SB2_PTR), sb1 = u32(SB1_PTR);
    if (name) writeName(sb2, name, 8);
    if (rival) writeName(sb1 + RIVAL, rival, 8);
    bus.u8[bus.off(sb2 + 8)] = girl ? 1 : 0;

    // 2. your room → downstairs
    onStep("Heading downstairs…", 0.55);
    await walk("x", 10, "in your room");
    await walk("y", 2, "in your room");
    await until((w) => w.map === "4.0", () => press("left", 70, 120), 30, "on the stairs");
    await sleep(400);

    // 3. downstairs → out the door
    onStep("Out the door…", 0.65);
    await walk("y", 8, "downstairs");
    await walk("x", 4, "downstairs");
    await until((w) => w.map === "3.0", () => press("down", 250, 150), 20, "at the door");
    await sleep(500);

    // 4. Pallet Town → north, until Oak stops you
    onStep("Off to Route 1…", 0.75);
    await walk("x", 12, "in Pallet Town");
    let still = 0, lastY = null;
    await until((w) => { if (w.y === lastY && w.y <= 1) still++; else still = 0; lastY = w.y; return still >= 3; }, () => press("up", 70, 120), 40, "on the way to Route 1");

    // 5. Oak walks you to his lab; B moves the text along (B never picks a Poké Ball)
    onStep("Professor Oak is talking…", 0.85);
    await until((w) => w.map === "4.3", () => press("b", 45, 70), 600, "on the way to the lab");
    for (let i = 0; i < 70; i++) { await press("b", 45, 70); if (i % 10 === 0) onStep("Professor Oak is talking…", 0.88 + i / 700); }
    const w = where();
    if (!w || w.map !== "4.3") throw new QuickStartError("Didn't end up in Oak's lab.");
    onStep("Pick your starter!", 1);
    return w;
  } finally {
    try { M.setFastForwardMultiplier(1); } catch {}
  }
}
