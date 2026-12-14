// World map data and Gen 3 save reading/editing for fast travel.
// Offsets, flags and Fly destinations come from the pret decompilation projects
// (pokeemerald, pokefirered, pokeruby: include/global.h, include/constants/flags.h,
// include/save_location.h, data/maps/map_groups.json, src/data/heal_locations.json).
//
// Fast travel works the way the games' own "continue somewhere else" saves work:
// SaveBlock1.continueGameWarp is set to the town's Fly spot and the CONTINUE_GAME_WARP
// bit is set in SaveBlock2.specialSaveWarpFlags. When you press Continue the game warps
// you there and clears the bit itself.

const SECTOR = 0x1000, DATA = 3968, SLOT = 14 * SECTOR;
// every section ends with a signature: 0x08012025 in Nintendo's games, 0x01121999 in Pokémon Unbound
const SIGNATURES = [0x08012025, 0x01121999];

// ---------- game families ----------
// flags: offset of the flags array in SaveBlock1. sb2: checksummed size of SaveBlock2 (section 0).
export const FAMILY = {
  FireRed: "frlg", LeafGreen: "frlg", Ruby: "rs", Sapphire: "rs", Emerald: "e",
};
const FAM = {
  frlg: { flags: 0xEE0, sb2: 0xF24 },
  rs: { flags: 0x1220, sb2: 0x890 },
  e: { flags: 0x1270, sb2: 0xF2C },
};

// ---------- towns ----------
// u, v: position on the island, -1..1 across its width and height.
// isle: the town sits on its own small island of this radius (map units).
// flag: the game's "can Fly here" flag. warp: [mapGroup, mapNum, x, y] of the Fly spot.
// Hoenn towns are the same in Ruby, Sapphire and Emerald, only the flags base differs.
const HOENN_SYS = { rs: 0x800, e: 0x860 };
const hoenn = (id, name, u, v, sysOff, warp, isle) => ({ id, name, u, v, sysOff, warp, isle });
const kanto = (id, name, u, v, flag, warp, isle) => ({ id, name, u, v, flag, warp, isle });

export const REGION_MAP = [
  {
    id: "Sinnoh", color: "#4f6fd0", cx: 700, cy: 255, rx: 210, ry: 165, seed: 11, ds: true,
    towns: [
      ["twinleaf", "Twinleaf", -0.55, 0.62], ["sandgem", "Sandgem", -0.42, 0.42], ["jubilife", "Jubilife", -0.52, 0.12],
      ["oreburgh", "Oreburgh", -0.2, 0.1], ["floaroma", "Floaroma", -0.55, -0.22], ["eterna", "Eterna", -0.25, -0.38],
      ["hearthome", "Hearthome", 0.12, 0.08], ["solaceon", "Solaceon", 0.3, -0.12], ["veilstone", "Veilstone", 0.58, -0.25],
      ["pastoria", "Pastoria", 0.35, 0.45], ["celestic", "Celestic", 0.08, -0.45], ["canalave", "Canalave", -0.82, 0.05],
      ["snowpoint", "Snowpoint", -0.05, -0.78], ["sunyshore", "Sunyshore", 0.72, 0.4],
    ],
  },
  {
    id: "Johto", color: "#c98a12", cx: 255, cy: 610, rx: 195, ry: 150, seed: 7, ds: true,
    towns: [
      ["newbark", "New Bark", 0.72, 0.18], ["cherrygrove", "Cherrygrove", 0.42, 0.35], ["violet", "Violet", 0.3, -0.25],
      ["azalea", "Azalea", 0.05, 0.6], ["goldenrod", "Goldenrod", -0.15, 0.25], ["ecruteak", "Ecruteak", -0.18, -0.35],
      ["olivine", "Olivine", -0.6, -0.05], ["cianwood", "Cianwood", -0.92, 0.38, 26], ["mahogany", "Mahogany", 0.35, -0.6],
      ["blackthorn", "Blackthorn", 0.7, -0.5],
    ],
  },
  {
    id: "Kanto", color: "#e8452c", cx: 640, cy: 650, rx: 175, ry: 165, seed: 3,
    towns: [
      kanto("pallet", "Pallet Town", -0.42, 0.62, 0x890, [3, 0, 6, 8]),
      kanto("viridian", "Viridian City", -0.45, 0.22, 0x891, [3, 1, 26, 27]),
      kanto("pewter", "Pewter City", -0.48, -0.5, 0x892, [3, 2, 17, 26]),
      kanto("cerulean", "Cerulean City", 0.32, -0.5, 0x893, [3, 3, 22, 20]),
      kanto("lavender", "Lavender Town", 0.75, -0.08, 0x894, [3, 4, 6, 6]),
      kanto("vermilion", "Vermilion City", 0.32, 0.38, 0x895, [3, 5, 15, 7]),
      kanto("celadon", "Celadon City", -0.15, -0.05, 0x896, [3, 6, 48, 12]),
      kanto("fuchsia", "Fuchsia City", 0.02, 0.7, 0x897, [3, 7, 25, 32]),
      kanto("cinnabar", "Cinnabar Island", -0.5, 1.12, 0x898, [3, 8, 14, 12], 22),
      kanto("indigo", "Indigo Plateau", -0.84, -0.25, 0x899, [3, 9, 11, 7]),
      kanto("saffron", "Saffron City", 0.32, -0.05, 0x89A, [3, 10, 24, 39]),
      kanto("route4", "Route 4", -0.08, -0.68, 0x8A2, [3, 22, 12, 6]),
      kanto("route10", "Route 10", 0.75, -0.52, 0x8A3, [3, 28, 13, 21]),
      // the Sevii Islands, out to sea to the south-east
      kanto("one", "One Island", 0.5, 1.12, 0x89B, [3, 12, 14, 6], 20),
      kanto("two", "Two Island", 0.92, 1.0, 0x89C, [3, 13, 21, 8], 16),
      kanto("three", "Three Island", 0.98, 1.4, 0x89D, [3, 14, 14, 28], 17),
      kanto("four", "Four Island", 0.15, 1.42, 0x89E, [3, 15, 18, 21], 18),
      kanto("five", "Five Island", 0.6, 1.66, 0x89F, [3, 16, 18, 7], 18),
      kanto("six", "Six Island", 1.3, 1.62, 0x8A1, [3, 18, 11, 12], 18),
      kanto("seven", "Seven Island", 1.38, 1.2, 0x8A0, [3, 17, 12, 4], 15),
    ],
  },
  {
    id: "Hoenn", color: "#2f8f86", cx: 250, cy: 1030, rx: 205, ry: 160, seed: 5,
    towns: [
      hoenn("littleroot", "Littleroot Town", -0.3, 0.72, 0x0F, null),
      hoenn("oldale", "Oldale Town", -0.3, 0.38, 0x10, [0, 10, 6, 17]),
      hoenn("petalburg", "Petalburg City", -0.7, 0.38, 0x16, [0, 0, 20, 17]),
      hoenn("rustboro", "Rustboro City", -0.75, -0.2, 0x19, [0, 3, 16, 39]),
      hoenn("dewford", "Dewford Town", -0.72, 1.15, 0x11, [0, 11, 2, 11], 20),
      hoenn("slateport", "Slateport City", 0.14, 0.68, 0x17, [0, 1, 19, 20]),
      hoenn("mauville", "Mauville City", 0.12, 0.15, 0x18, [0, 2, 22, 6]),
      hoenn("verdanturf", "Verdanturf Town", -0.32, 0.02, 0x14, [0, 14, 16, 4]),
      hoenn("fallarbor", "Fallarbor Town", -0.45, -0.68, 0x13, [0, 13, 14, 8]),
      hoenn("lavaridge", "Lavaridge Town", -0.08, -0.38, 0x12, [0, 12, 9, 7]),
      hoenn("fortree", "Fortree City", 0.32, -0.68, 0x1A, [0, 4, 5, 7]),
      hoenn("lilycove", "Lilycove City", 0.72, -0.45, 0x1B, [0, 5, 24, 15]),
      hoenn("mossdeep", "Mossdeep City", 1.25, -0.3, 0x1C, [0, 6, 28, 17], 22),
      hoenn("sootopolis", "Sootopolis City", 1.08, 0.3, 0x1D, [0, 7, 43, 32], 22),
      hoenn("pacifidlog", "Pacifidlog Town", 0.62, 1.08, 0x15, [0, 15, 8, 16], 15),
      hoenn("evergrande", "Ever Grande City", 1.33, 0.75, 0x1E, [0, 8, 27, 49], 22),
    ],
  },
  {
    id: "Unova", color: "#3b3f4a", cx: 770, cy: 1135, rx: 180, ry: 170, seed: 19, ds: true,
    towns: [
      ["nuvema", "Nuvema", 0.55, 0.62], ["accumula", "Accumula", 0.55, 0.3], ["striaton", "Striaton", 0.4, 0.05],
      ["nacrene", "Nacrene", 0.12, 0.1], ["castelia", "Castelia", 0.12, 0.55], ["nimbasa", "Nimbasa", 0.05, -0.18],
      ["driftveil", "Driftveil", -0.45, -0.1], ["mistralton", "Mistralton", -0.55, -0.45], ["icirrus", "Icirrus", -0.25, -0.72],
      ["opelucid", "Opelucid", 0.45, -0.58],
    ],
  },
];
// DS towns are plain [id, name, u, v, isle?] lists; give them the same shape as the others.
for (const r of REGION_MAP) {
  r.towns = r.towns.map((t) => (Array.isArray(t) ? { id: t[0], name: t[1], u: t[2], v: t[3], isle: t[4] } : t));
}
export const START_TOWN = { Kanto: "pallet", Hoenn: "littleroot", Johto: "newbark", Sinnoh: "twinleaf", Unova: "nuvema" };

// ---------- save parsing ----------
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const put16 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >> 8) & 255; };

function checksum(b, off, size) {
  let s = 0;
  for (let i = 0; i < size; i += 4) s = (s + u32(b, off + i)) >>> 0;
  return ((s >>> 16) + (s & 0xFFFF)) & 0xFFFF;
}

// Finds the newest complete save slot. Returns { sec: id -> byte offset of that section } or null.
export function readSave(bytes) {
  if (!bytes || bytes.length < 2 * SLOT) return null;
  let best = null;
  for (let s = 0; s < 2; s++) {
    const sec = {}; let idx = -1, ok = true;
    for (let i = 0; i < 14; i++) {
      const o = s * SLOT + i * SECTOR;
      if (!SIGNATURES.includes(u32(bytes, o + 0xFF8))) { ok = false; break; }
      const id = u16(bytes, o + 0xFF4);
      if (id > 13 || sec[id] !== undefined) { ok = false; break; }
      sec[id] = o;
      idx = u32(bytes, o + 0xFFC);
    }
    if (!ok) continue;
    if (!best || ((idx - best.idx) | 0) > 0) best = { sec, idx };
  }
  return best;
}
// SaveBlock1 is split over sections 1-4, 3968 bytes each.
function sb1(save, off) { return save.sec[1 + Math.floor(off / DATA)] + (off % DATA); }

function getFlag(bytes, save, fam, flag) {
  const o = sb1(save, FAM[fam].flags + (flag >> 3));
  return (bytes[o] >> (flag & 7)) & 1;
}

// Which towns this save can Fly to, where the player last was, and their gender.
export function saveInfo(bytes, gameName) {
  const fam = FAMILY[gameName], save = readSave(bytes);
  if (!fam || !save) return null;
  const region = fam === "frlg" ? "Kanto" : "Hoenn";
  const towns = REGION_MAP.find((r) => r.id === region).towns;
  const visited = new Set();
  for (const t of towns) {
    const flag = region === "Hoenn" ? HOENN_SYS[fam] + t.sysOff : t.flag;
    if (getFlag(bytes, save, fam, flag)) visited.add(t.id);
  }
  const at = (o) => [bytes[sb1(save, o)], bytes[sb1(save, o + 1)]];
  const match = ([g, n]) => towns.find((t) => warpOf(t, 0) && warpOf(t, 0)[0] === g && warpOf(t, 0)[1] === n)?.id
    // Littleroot's Fly spot is outside your house
    || (region === "Hoenn" && g === 0 && n === 9 ? "littleroot" : null);
  // where you saved; if that's indoors or on a route, the town you last healed in
  const here = match(at(0x04)) || match(at(0x1C));
  return { region, visited, here, gender: bytes[save.sec[0] + 8] };
}

function warpOf(t, gender) {
  if (t.id === "littleroot") return [0, 9, gender ? 14 : 5, 9];
  return t.warp;
}

// Returns a new copy of the save that continues at town t, or throws.
export function travel(bytes, gameName, townId) {
  const fam = FAMILY[gameName], save = readSave(bytes);
  if (!fam || !save) throw new Error("This save couldn't be read");
  const region = fam === "frlg" ? "Kanto" : "Hoenn";
  const t = REGION_MAP.find((r) => r.id === region).towns.find((x) => x.id === townId);
  if (!t) throw new Error("Unknown town");
  const out = bytes.slice();
  const s0 = save.sec[0], s1 = save.sec[1];
  const w = warpOf(t, out[s0 + 8]);
  // the checksum size we will use must reproduce the checksums the game wrote
  const sizes = [[s0, FAM[fam].sb2], [s1, DATA]];
  for (const [o, n] of sizes) {
    if (checksum(out, o, n) !== u16(out, o + 0xFF6)) throw new Error("This save's checksums don't match; leaving it alone");
  }
  // SaveBlock1.continueGameWarp (0x0C): mapGroup, mapNum, warpId (-1 = use x/y), pad, x, y
  out[s1 + 0x0C] = w[0]; out[s1 + 0x0D] = w[1]; out[s1 + 0x0E] = 0xFF; out[s1 + 0x0F] = 0;
  put16(out, s1 + 0x10, w[2]); put16(out, s1 + 0x12, w[3]);
  // SaveBlock2.specialSaveWarpFlags (0x09): CONTINUE_GAME_WARP. Ruby/Sapphire use a plain 0/1 byte.
  if (fam === "rs") out[s0 + 9] = 1; else out[s0 + 9] |= 1;
  for (const [o, n] of sizes) put16(out, o + 0xFF6, checksum(out, o, n));
  return out;
}

// Test helper: is this a Gen 3 save at all?
export const isGen3Save = (bytes) => !!readSave(bytes);

// ---------- trainer and party (for the Friends tab) ----------
// Gen 3 text encoding (Western versions), enough for names and nicknames.
const CHARS = (() => {
  const m = { 0x00: " ", 0xAB: "!", 0xAC: "?", 0xAD: ".", 0xAE: "-", 0xB0: "…", 0xB1: "“", 0xB2: "”", 0xB3: "‘", 0xB4: "’", 0xB5: "♂", 0xB6: "♀", 0xB8: ",", 0xBA: "/" };
  for (let i = 0; i < 10; i++) m[0xA1 + i] = String(i);
  for (let i = 0; i < 26; i++) { m[0xBB + i] = String.fromCharCode(65 + i); m[0xD5 + i] = String.fromCharCode(97 + i); }
  return m;
})();
export function decodeText(b, o, n) {
  let s = "";
  for (let i = 0; i < n; i++) { const c = b[o + i]; if (c === 0xFF) break; s += CHARS[c] ?? ""; }
  return s.trim();
}
// order of the four encrypted substructures (Growth, Attacks, EVs, Misc) by personality % 24
const ORDER = ["GAEM", "GAME", "GEAM", "GEMA", "GMAE", "GMEA", "AGEM", "AGME", "AEGM", "AEMG", "AMGE", "AMEG",
  "EGAM", "EGMA", "EAGM", "EAMG", "EMGA", "EMAG", "MGAE", "MGEA", "MAGE", "MAEG", "MEGA", "MEAG"];
// Reads one 100-byte party Pokémon. Returns { species, level, nick, egg, shiny } or null.
function readMon(b, o, SPECIES, maxSpecies = 411) {
  const pid = u32(b, o), otid = u32(b, o + 4);
  if (!pid && !otid) return null;
  // the 48 data bytes must add up to the stored checksum (after decrypting), or it isn't a real Pokémon
  { const k = (pid ^ otid) >>> 0; let sum = 0;
    for (let i = 0; i < 48; i += 4) { const w = (u32(b, o + 32 + i) ^ k) >>> 0; sum = (sum + (w & 0xFFFF) + (w >>> 16)) & 0xFFFF; }
    if (sum !== u16(b, o + 28)) return null; }
  const key = (pid ^ otid) >>> 0, gi = ORDER[pid % 24].indexOf("G"), mi = ORDER[pid % 24].indexOf("M");
  const word = (sub, off) => (u32(b, o + 32 + sub * 12 + off) ^ key) >>> 0;
  const species = word(gi, 0) & 0xFFFF;
  const egg = !!(b[o + 19] & 4) || !!((word(mi, 4) >>> 30) & 1);
  // shiny: trainer ID ^ secret ID ^ personality halves < 8
  const shiny = (((otid & 0xFFFF) ^ (otid >>> 16) ^ (pid & 0xFFFF) ^ (pid >>> 16)) & 0xFFFF) < 8;
  if (!species || species > maxSpecies) return null;
  const name = typeof SPECIES === "function" ? SPECIES(species) : SPECIES[species];
  const ai = ORDER[pid % 24].indexOf("A"), w0 = word(ai, 0), w1 = word(ai, 4);
  const moves = [w0 & 0xFFFF, w0 >>> 16, w1 & 0xFFFF, w1 >>> 16].filter(Boolean);
  // party Pokémon also carry their battle stats (bytes 86-99)
  const stats = { hp: u16(b, o + 88), atk: u16(b, o + 90), def: u16(b, o + 92), spe: u16(b, o + 94), spa: u16(b, o + 96), spd: u16(b, o + 98) };
  return { species, name: egg ? "Egg" : name || "Pokémon #" + species, level: b[o + 84], nick: egg ? "Egg" : decodeText(b, o + 8, 10), egg, shiny, pid, stats, moves };
}
// The trainer on this save: { name, gender, id, party: [...] }
export function readTrainer(bytes, gameName, SPECIES) {
  const fam = FAMILY[gameName], save = readSave(bytes);
  if (!fam || !save) return null;
  const s0 = save.sec[0], partyOff = fam === "frlg" ? 0x34 : 0x234;
  const at = (off) => sb1(save, off);
  const count = Math.min(6, bytes[at(partyOff)]);
  const party = [];
  // a Pokémon (100 bytes) can straddle two sections, so copy it out first
  for (let i = 0; i < count; i++) {
    const buf = new Uint8Array(100);
    for (let j = 0; j < 100; j++) buf[j] = bytes[at(partyOff + 4 + i * 100 + j)];
    const m = readMon(buf, 0, SPECIES);
    if (m) party.push(m);
  }
  return { name: decodeText(bytes, s0, 7), gender: bytes[s0 + 8] ? "f" : "m", id: u16(bytes, s0 + 10), party };
}

// ---------- progress (for friends) ----------
// From pret: SaveBlock2 holds play time (0x0E) and the Pokédex (0x18: owned flags at +0x10, seen at +0x44,
// one bit per national number). Badges and "beat the game" are system flags in SaveBlock1.
const BADGE_FLAG = { frlg: 0x820, rs: 0x807, e: 0x867 };
const CLEAR_FLAG = { frlg: 0x82C, rs: 0x804, e: 0x864 };
function countBits(b, o, n) { let c = 0; for (let i = 0; i < n; i++) if ((b[o + (i >> 3)] >> (i & 7)) & 1) c++; return c; }
// fam: "frlg" | "rs" | "e". basic: only name and play time (a fan game that may move the rest).
export function readProgress(bytes, fam, basic) {
  const save = readSave(bytes);
  if (!save || !FAM[fam]) return null;
  const s0 = save.sec[0];
  const out = {
    name: decodeText(bytes, s0, 7),
    hours: u16(bytes, s0 + 0x0E), minutes: Math.min(59, bytes[s0 + 0x10]),
  };
  if (basic) return out;
  let badges = 0;
  for (let i = 0; i < 8; i++) badges += getFlag(bytes, save, fam, BADGE_FLAG[fam] + i);
  out.badges = badges;
  out.caught = countBits(bytes, s0 + 0x18 + 0x10, 386);
  out.seen = countBits(bytes, s0 + 0x18 + 0x44, 386);
  out.champion = !!getFlag(bytes, save, fam, CLEAR_FLAG[fam]);
  return out;
}
export { FAM as FAMILY_INFO };

// ---------- parties (for friends) ----------
// Party in the save: count at SaveBlock1 + 0x34 (FRLG) / 0x234 (RSE), then six 100-byte Pokémon.
export function readSaveParty(bytes, fam, names, maxSpecies) {
  const save = readSave(bytes);
  if (!save || !FAM[fam]) return null;
  const partyOff = fam === "frlg" ? 0x34 : 0x234, at = (off) => sb1(save, off);
  const count = Math.min(6, bytes[at(partyOff)]), out = [], buf = new Uint8Array(100);
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 100; j++) buf[j] = bytes[at(partyOff + 4 + i * 100 + j)];
    const m = readMon(buf, 0, names, maxSpecies);
    if (m) out.push(m);
  }
  return out;
}
// The party in the running game's memory (pret symbols gPlayerParty, English releases), so friends
// see it as it is right now, not as of the last save. read8(addr) reads one byte of GBA memory.
export const LIVE_PARTY = { frlg: 0x02024284, e: 0x020244EC, rs: 0x03004360 };
export function readLiveParty(read8, fam, names, maxSpecies) {
  const base = LIVE_PARTY[fam];
  if (!base) return null;
  const out = [], buf = new Uint8Array(100);
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 100; j++) buf[j] = read8(base + i * 100 + j);
    const m = readMon(buf, 0, names, maxSpecies);
    if (!m) break;
    out.push(m);
  }
  return out;
}
// A FireRed-based fan game keeps its own list of Pokémon names in its ROM; the pointer to it sits at 0x144.
// Returns a lookup (species -> name) or null if the table doesn't look right.
export function romSpeciesNames(rom) {
  if (!rom || rom.length < 0x200) return null;
  const ptr = u32(rom, 0x144) - 0x08000000;
  if (ptr < 0 || ptr + 12 * 11 > rom.length) return null;
  const at = (i) => decodeText(rom, ptr + i * 11, 11);
  if (at(1).toUpperCase() !== "BULBASAUR") return null;
  // the table ends where the entries stop looking like names (every Pokémon name is 3+ letters, starting with a capital)
  const limit = Math.min(3000, Math.floor((rom.length - ptr) / 11) - 1);
  let max = 411;
  while (max < limit && /^[A-Z][^]{2,}$/.test(at(max + 1))) max++;
  const pretty = (n) => n.toLowerCase().replace(/(^|[\s-])\S/g, (c) => c.toUpperCase());
  return { name: (i) => (i > 0 && i <= max ? pretty(at(i)) || null : null), max };
}

// ---------- trading (writing a party Pokémon into a save) ----------
const PARTY_OFF = { frlg: 0x34, rs: 0x234, e: 0x234 };
// the raw 100 bytes of each party Pokémon in the save
export function readPartyRaw(bytes, fam) {
  const save = readSave(bytes);
  if (!save || !FAM[fam]) return null;
  const at = (off) => sb1(save, PARTY_OFF[fam] + off);
  const count = Math.min(6, bytes[at(0)]), out = [];
  for (let i = 0; i < count; i++) { const m = new Uint8Array(100); for (let j = 0; j < 100; j++) m[j] = bytes[at(4 + i * 100 + j)]; out.push(m); }
  return out;
}
export const monFromRaw = (raw, names, maxSpecies) => readMon(raw, 0, names, maxSpecies);
export class SaveEditError extends Error {}
// Puts one Pokémon (100 bytes) into party slot `index` of the newest save, and fixes that section's checksum.
// Changes `bytes` in place. Throws SaveEditError if anything doesn't look like it should.
export function writePartyMon(bytes, fam, index, mon) {
  const save = readSave(bytes);
  if (!save || !FAM[fam]) throw new SaveEditError("That save couldn't be read.");
  if (!(mon instanceof Uint8Array) || mon.length !== 100 || !readMon(mon, 0, () => "x", 0xFFFF)) throw new SaveEditError("That Pokémon's data isn't valid.");
  const count = bytes[sb1(save, PARTY_OFF[fam])];
  if (index < 0 || index >= count) throw new SaveEditError("That party slot is empty.");
  const start = PARTY_OFF[fam] + 4 + index * 100;
  // which sections the 100 bytes land in, and how far into each
  const touched = new Map();
  for (let j = 0; j < 100; j++) {
    const off = start + j, sec = 1 + Math.floor(off / DATA), o = sb1(save, off);
    touched.set(sec, Math.max(touched.get(sec) || 0, (off % DATA) + 1));
  }
  // each section's checksum covers its first N bytes. N differs between games (and fan games), so find
  // the N that matches the stored checksum now: the smallest one that still covers what we change.
  const sizes = new Map();
  for (const [sec, end] of touched) {
    const o = save.sec[sec], stored = u16(bytes, o + 0xFF6);
    let sum = 0, n = 0;
    // up to 0xFF0: Nintendo's games use 3968 bytes of each sector, Unbound uses all 4080
    for (let k = 0; k < 0xFF0; k += 4) {
      sum = (sum + u32(bytes, o + k)) >>> 0;
      if (k + 4 >= end && (((sum >>> 16) + (sum & 0xFFFF)) & 0xFFFF) === stored) { n = k + 4; break; }
    }
    if (!n) throw new SaveEditError("This save's layout isn't one Pocket Link knows, so it won't change it.");
    sizes.set(sec, n);
  }
  for (let j = 0; j < 100; j++) bytes[sb1(save, start + j)] = mon[j];
  for (const [sec, n] of sizes) { const o = save.sec[sec]; put16(bytes, o + 0xFF6, checksum(bytes, o, n)); }
  // read it back
  const back = new Uint8Array(100); for (let j = 0; j < 100; j++) back[j] = bytes[sb1(save, start + j)];
  if (back.some((v, j) => v !== mon[j]) || !readSave(bytes)) throw new SaveEditError("Writing the save didn't work.");
  return bytes;
}

// ---------- game data from the cartridge (for comparing teams) ----------
// Pokémon types come from the base stats table (28 bytes each: HP, Atk, Def, Spe, SpA, SpD, type 1, type 2, ...),
// move power and type from the moves table (12 bytes each: effect, power, type, ...). FireRed, LeafGreen and
// FireRed-based fan games point to them from 0x1BC and 0x1CC; Ruby/Sapphire/Emerald use fixed addresses.
// Each is checked (Bulbasaur 45/49/49/45/65/65 Grass/Poison, Tackle) before it's trusted.
export function romGameData(rom) {
  if (!rom || rom.length < 0x400000) return null;
  const okStats = (p) => p > 0 && p + 30 * 28 < rom.length && [45, 49, 49, 45, 65, 65, 12, 3].every((v, i) => rom[p + 28 + i] === v);
  const okMoves = (p) => p > 0 && p + 40 * 12 < rom.length && rom[p + 33 * 12 + 2] === 0 && (rom[p + 33 * 12 + 1] === 35 || rom[p + 33 * 12 + 1] === 40) && rom[p + 33 * 12 + 4] === 35;
  const ptr = (o) => u32(rom, o) - 0x08000000;
  const code = String.fromCharCode(rom[0xAC], rom[0xAD], rom[0xAE]);
  const known = { BPE: [0x3203CC, 0x31C898], AXV: [0x1FEC18, 0x1FB12C], AXP: [0x1FEBA8, 0x1FB0BC] }[code] || [];
  const stats = [ptr(0x1BC), known[0]].find(okStats), moves = [ptr(0x1CC), known[1]].find(okMoves);
  if (stats == null) return null;
  return {
    types: (sp) => { const o = stats + sp * 28; return o + 8 <= rom.length ? [rom[o + 6], rom[o + 7]] : null; },
    growth: (sp) => { const o = stats + sp * 28 + 19; return o < rom.length ? rom[o] : 0; },
    move: moves == null ? null : (id) => { const o = moves + id * 12; return o + 12 <= rom.length ? { power: rom[o + 1], type: rom[o + 2] } : null; },
  };
}

// ---------- which game is this save from? ----------
// Unbound has its own signature. Otherwise the length of section 0's checksum tells the games apart
// (SaveBlock2 is 0xF24 bytes in FireRed/LeafGreen, 0xF2C in Emerald, 0x890 in Ruby/Sapphire).
export function identifySave(bytes) {
  const save = readSave(bytes);
  if (!save) return null;
  const s0 = save.sec[0];
  if (u32(bytes, s0 + 0xFF8) === 0x01121999) return { fam: "frlg", unbound: true };
  const stored = u16(bytes, s0 + 0xFF6);
  let fams = [["frlg", 0xF24], ["e", 0xF2C], ["rs", 0x890]].filter(([, size]) => checksum(bytes, s0, size) === stored).map(([f]) => f);
  // more than one fits (the end of SaveBlock2 can be all zeros): go by where real party Pokémon are
  if (fams.length > 1) {
    const valid = (f) => (readSaveParty(bytes, f, () => "x", 0xFFFF) || []).length;
    const best = Math.max(...fams.map(valid));
    if (best > 0) fams = fams.filter((f) => valid(f) === best);
  }
  return { fam: fams.length === 1 ? fams[0] : null, maybe: fams, unbound: false };
}

// ---------- PC boxes ----------
// The PC (PokemonStorage) fills sections 5-13: the current box (4 bytes), then 14 boxes x 30 Pokémon of
// 80 bytes each (a party Pokémon without its battle stats). Nintendo's games put 3968 bytes in each
// section; Unbound uses 4080 (checked on the real game: box 1 slot 1 lands at section 5 + 4, unchanged).
export const BOXES = 14, BOX_SLOTS = 30;
const storageSize = (unbound) => (unbound ? 0xFF0 : DATA);
function boxAt(save, unbound, off) { const ds = storageSize(unbound); return save.sec[5 + Math.floor(off / ds)] + (off % ds); }
// every Pokémon in the PC: [{ box, slot, raw (80 bytes) }]
export function readBoxesRaw(bytes, unbound) {
  const save = readSave(bytes);
  if (!save) return null;
  const out = [];
  for (let i = 0; i < BOXES * BOX_SLOTS; i++) {
    const off = 4 + i * 80, raw = new Uint8Array(80);
    for (let j = 0; j < 80; j++) raw[j] = bytes[boxAt(save, unbound, off + j)];
    if (!u32(raw, 0) && !u32(raw, 4)) continue;
    out.push({ box: Math.floor(i / BOX_SLOTS), slot: i % BOX_SLOTS, raw });
  }
  return out;
}
// the first empty spot in the PC, or null
export function freeBoxSlot(bytes, unbound) {
  const save = readSave(bytes);
  if (!save) return null;
  for (let i = 0; i < BOXES * BOX_SLOTS; i++) {
    const o = 4 + i * 80;
    let empty = true;
    for (let j = 0; j < 8 && empty; j++) if (bytes[boxAt(save, unbound, o + j)]) empty = false;
    if (empty) return { box: Math.floor(i / BOX_SLOTS), slot: i % BOX_SLOTS };
  }
  return null;
}
// write `count` bytes at storage offsets (or zeros), then fix the checksums of the sections touched
function writeSpan(bytes, save, map, start, data, len) {
  const touched = new Map();
  for (let j = 0; j < len; j++) {
    const o = map(start + j), sec = Math.floor((o % (14 * SECTOR)) / SECTOR) , base = o - (o % SECTOR);
    touched.set(base, Math.max(touched.get(base) || 0, (o - base) + 1));
  }
  const sizes = new Map();
  for (const [o, end] of touched) {
    const stored = u16(bytes, o + 0xFF6);
    let sum = 0, n = 0;
    for (let k = 0; k < 0xFF0; k += 4) {
      sum = (sum + u32(bytes, o + k)) >>> 0;
      if (k + 4 >= end && (((sum >>> 16) + (sum & 0xFFFF)) & 0xFFFF) === stored) { n = k + 4; break; }
    }
    if (!n) throw new SaveEditError("This save's layout isn't one Pocket Link knows, so it won't change it.");
    sizes.set(o, n);
  }
  for (let j = 0; j < len; j++) bytes[map(start + j)] = data ? data[j] : 0;
  for (const [o, n] of sizes) put16(bytes, o + 0xFF6, checksum(bytes, o, n));
}
// put an 80-byte Pokémon (or nothing, to empty it) into a PC slot
export function writeBoxMon(bytes, unbound, box, slot, raw) {
  const save = readSave(bytes);
  if (!save) throw new SaveEditError("That save couldn't be read.");
  if (raw && (raw.length < 80 || !readMon(Uint8Array.from({ length: 100 }, (_, i) => (i < 80 ? raw[i] : 0)), 0, () => "x", 0xFFFF))) throw new SaveEditError("That Pokémon's data isn't valid.");
  const start = 4 + (box * BOX_SLOTS + slot) * 80;
  writeSpan(bytes, save, (off) => boxAt(save, unbound, off), start, raw ? raw.subarray(0, 80) : null, 80);
  if (!readSave(bytes)) throw new SaveEditError("Writing the save didn't work.");
  return bytes;
}
// take a Pokémon out of the party (the rest move up, like the game does)
export function removePartyMon(bytes, fam, index) {
  const save = readSave(bytes);
  if (!save) throw new SaveEditError("That save couldn't be read.");
  const at = (off) => sb1(save, PARTY_OFF[fam] + off);
  const count = bytes[at(0)];
  if (index < 0 || index >= count) throw new SaveEditError("That party slot is empty.");
  const party = [];
  for (let i = 0; i < count; i++) { const m = new Uint8Array(100); for (let j = 0; j < 100; j++) m[j] = bytes[at(4 + i * 100 + j)]; party.push(m); }
  party.splice(index, 1);
  const flat = new Uint8Array(4 + 600);
  flat[0] = count - 1;
  for (let j = 1; j < 4; j++) flat[j] = bytes[at(j)];
  party.forEach((m, i) => flat.set(m, 4 + i * 100));
  writeSpan(bytes, save, (off) => sb1(save, PARTY_OFF[fam] + off), 0, flat, 604);
  return bytes;
}
// A Pokémon in the PC has no level byte: work it out from its experience and its growth rate (0-5).
export function levelFromExp(exp, growth) {
  const f = [
    (n) => n ** 3,
    (n) => n <= 50 ? Math.floor(n ** 3 * (100 - n) / 50) : n <= 68 ? Math.floor(n ** 3 * (150 - n) / 100) : n <= 98 ? Math.floor(n ** 3 * Math.floor((1911 - 10 * n) / 3) / 500) : Math.floor(n ** 3 * (160 - n) / 100),
    (n) => n <= 15 ? Math.floor(n ** 3 * (Math.floor((n + 1) / 3) + 24) / 50) : n <= 36 ? Math.floor(n ** 3 * (n + 14) / 50) : Math.floor(n ** 3 * (Math.floor(n / 2) + 32) / 50),
    (n) => Math.floor(1.2 * n ** 3 - 15 * n ** 2 + 100 * n - 140),
    (n) => Math.floor(4 * n ** 3 / 5),
    (n) => Math.floor(5 * n ** 3 / 4),
  ][growth] || ((n) => n ** 3);
  let lv = 1;
  while (lv < 100 && f(lv + 1) <= exp) lv++;
  return lv;
}
// species and experience of a stored Pokémon (80 or 100 bytes)
export function speciesExp(raw) {
  const pid = u32(raw, 0), otid = u32(raw, 4), key = (pid ^ otid) >>> 0, gi = ORDER[pid % 24].indexOf("G");
  const w = (k) => (u32(raw, 32 + gi * 12 + k) ^ key) >>> 0;
  return { species: w(0) & 0xFFFF, exp: w(4) };
}
