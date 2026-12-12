// Shiny help for the Gen 3 Pokémon games (Ruby, Sapphire, Emerald, FireRed, LeafGreen).
//
// 1. Better shiny odds, the same in every game: the games call a Pokémon shiny when
//      trainer ID ^ secret ID ^ high half of personality ^ low half of personality < 8
//    (1 in 8192). We raise the 8 to 66 (about 1 in 1000) in the copy of the game that runs, in memory only,
//    by finding every place the compiled game makes that comparison.
// 2. Shiny alert: during play we watch the opposing Pokémon in battle and call out a shiny the moment
//    it appears, with a count of encounters since the last one.

export const SHINY_LIMIT = 66;   // 1 in 993, about 1 in 1000 (the games use 8: 1 in 8192)
export const SHINY_ODDS = Math.round(65536 / SHINY_LIMIT); // 993

// Finds the shiny comparisons in the game's code (Thumb instructions) and raises them.
// A comparison looks like: a few EORs and LSR #16s (the XOR of the halves), then CMP rN, #7
// (or #8), then a conditional branch. Returns { rom, sites } — sites 0 means unchanged.
export function patchShinyOdds(bytes) {
  const rom = new Uint8Array(bytes);
  const hw = (i) => rom[i] | (rom[i + 1] << 8);
  const sites = [];
  for (let i = 40; i + 4 <= rom.length; i += 2) {
    const imm = rom[i];
    if ((imm !== 7 && imm !== 8) || (rom[i + 1] & 0xF8) !== 0x28) continue;   // CMP rN, #7 / #8
    const next = rom[i + 3];
    if (next < 0xD0 || next > 0xDD) continue;                                  // then a conditional branch
    let eor = 0, lsr16 = 0;
    for (let j = i - 2; j >= i - 40; j -= 2) {
      const h = hw(j);
      if ((h & 0xFFC0) === 0x4040) eor++;          // EOR rD, rS
      else if ((h & 0xFFC0) === 0x0C00) lsr16++;   // LSR rD, rS, #16
    }
    if (eor >= 3 && lsr16 >= 2) sites.push(i);
  }
  if (sites.length < 1 || sites.length > 16) return { rom: bytes, sites: 0 };
  for (const i of sites) rom[i] = rom[i] === 7 ? SHINY_LIMIT - 1 : SHINY_LIMIT;
  return { rom, sites: sites.length };
}

export const shinyValue = (pid, otid) => ((otid & 0xFFFF) ^ (otid >>> 16) ^ (pid & 0xFFFF) ^ (pid >>> 16)) & 0xFFFF;

// where each game keeps the opposing side's party (pret symbols, English releases)
const ENEMY_PARTY = { e: 0x02024744, frlg: 0x0202402C, rs: 0x030045C0 };
const ORDER = ["GAEM", "GAME", "GEAM", "GEMA", "GMAE", "GMEA", "AGEM", "AGME", "AEGM", "AEMG", "AMGE", "AMEG",
  "EGAM", "EGMA", "EAGM", "EAMG", "EMGA", "EMAG", "MGAE", "MGEA", "MAGE", "MAEG", "MEGA", "MEAG"];

// Watches battles. mem.get() gives the GBA memory reader (or null while it's still being found).
export function createShinyWatch({ mem, onShiny, onEncounter }) {
  let kind = null, key = "", timer = 0, lastPid = null, limit = 8;
  const store = () => { try { return JSON.parse(localStorage.getItem("pl-shiny") || "{}"); } catch { return {}; } };
  const save = (s) => { try { localStorage.setItem("pl-shiny", JSON.stringify(s)); } catch {} };

  function readMon(bus, a) {
    const pid = bus.u32(a) >>> 0, otid = bus.u32(a + 4) >>> 0;
    if (!pid && !otid) return null;
    const k = (pid ^ otid) >>> 0, g = ORDER[pid % 24].indexOf("G");
    const species = ((bus.u32(a + 32 + g * 12) ^ k) >>> 0) & 0xFFFF;
    if (!species || species > 411) return null;
    return { pid, otid, species, level: bus.b8(a + 84), shiny: shinyValue(pid, otid) < limit };
  }
  function tick() {
    const bus = mem.get();
    if (!bus || !kind) return;
    bus.refresh();
    const mon = readMon(bus, ENEMY_PARTY[kind]);
    if (!mon) return;
    if (lastPid === null) { lastPid = mon.pid; return; }   // whatever was there before we started
    if (mon.pid === lastPid) return;
    lastPid = mon.pid;
    const s = store(), c = (s[key] ||= { since: 0, total: 0, found: 0 });
    c.since++; c.total++;
    if (mon.shiny) { const n = c.since; c.found++; c.since = 0; save(s); onShiny?.(mon, n); }
    else { save(s); onEncounter?.(mon, c); }
  }
  return {
    // kind: "e" | "frlg" | "rs" | null; game: a name to keep counts under; boosted: odds doubled?
    start(k, game, boosted) {
      clearInterval(timer);
      kind = ENEMY_PARTY[k] ? k : null; key = game; lastPid = null; limit = boosted ? SHINY_LIMIT : 8;
      if (kind) timer = setInterval(tick, 400);
    },
    stop() { clearInterval(timer); kind = null; },
    counts(game) { return store()[game] || { since: 0, total: 0, found: 0 }; },
  };
}
