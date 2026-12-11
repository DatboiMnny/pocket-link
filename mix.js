// Mixed regions: each Kanto game (FireRed/LeafGreen) gets both versions' wild Pokémon, each Hoenn game
// (Ruby/Sapphire/Emerald) gets all three versions'
// by rewriting the wild encounter tables in the player's own copy, in memory only.
// Table data comes from the public pret/pokefirered decompilation (see mix/region-mix.json).

const hexToBytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));

// Returns { rom: patched copy, tables: how many tables were changed, missing: patterns never found }
export function applyMix(romBytes, entries) {
  const rom = new Uint8Array(romBytes); // copy
  const pats = entries.map(([find, ...reps]) => ({ find: hexToBytes(find), reps: reps.map(hexToBytes), hits: [] }));
  const byFirst = new Map();
  const first32 = (u, i) => (u[i] | (u[i + 1] << 8) | (u[i + 2] << 16) | (u[i + 3] << 24)) >>> 0;
  for (const p of pats) {
    const k = first32(p.find, 0);
    if (!byFirst.has(k)) byFirst.set(k, []);
    byFirst.get(k).push(p);
  }
  const matchAt = (p, i) => { const f = p.find; if (i + f.length > rom.length) return false; for (let j = 4; j < f.length; j++) if (rom[i + j] !== f[j]) return false; return true; };
  const scan = (step) => {
    for (let i = 0; i + 4 <= romBytes.length; i += step) {
      const list = byFirst.get(first32(romBytes, i));
      if (!list) continue;
      for (const p of list) if (matchAt(p, i)) p.hits.push(i);
    }
  };
  scan(4); // wild tables are word aligned
  if (pats.some((p) => !p.hits.length)) { pats.forEach((p) => (p.hits = [])); scan(2); }
  let tables = 0, n = 0;
  // matches of the same table (e.g. identical cave floors) rotate through the mixes,
  // so a Pokémon that only fills one slot still turns up from both versions somewhere.
  for (const p of pats) for (const i of p.hits) { rom.set(p.reps[n++ % p.reps.length], i); tables++; }
  return { rom, tables, missing: pats.filter((p) => !p.hits.length).length, patterns: pats.length };
}
