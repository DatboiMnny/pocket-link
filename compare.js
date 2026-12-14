// Team comparison: plays out every one-on-one matchup between two parties and counts who'd win.
// Each Pokémon brings its real stats (from the save), its types, and its moves' power and type
// (from the game file). It's an estimate: no abilities, items, status moves or switching.

// type ids as the games number them (Fairy is 23 in Unbound); the chart is the modern one
const T = { normal: 0, fighting: 1, flying: 2, poison: 3, ground: 4, rock: 5, bug: 6, ghost: 7, steel: 8, fire: 10, water: 11, grass: 12, electric: 13, psychic: 14, ice: 15, dragon: 16, dark: 17, fairy: 23 };
const CHART = {
  normal: { rock: 0.5, ghost: 0, steel: 0.5 },
  fighting: { normal: 2, flying: 0.5, poison: 0.5, rock: 2, bug: 0.5, ghost: 0, steel: 2, psychic: 0.5, ice: 2, dark: 2, fairy: 0.5 },
  flying: { fighting: 2, rock: 0.5, bug: 2, steel: 0.5, grass: 2, electric: 0.5 },
  poison: { poison: 0.5, ground: 0.5, rock: 0.5, ghost: 0.5, steel: 0, grass: 2, fairy: 2 },
  ground: { flying: 0, poison: 2, rock: 2, bug: 0.5, steel: 2, fire: 2, grass: 0.5, electric: 2 },
  rock: { fighting: 0.5, flying: 2, ground: 0.5, bug: 2, steel: 0.5, fire: 2, ice: 2 },
  bug: { fighting: 0.5, flying: 0.5, poison: 0.5, ghost: 0.5, steel: 0.5, fire: 0.5, grass: 2, psychic: 2, dark: 2, fairy: 0.5 },
  ghost: { normal: 0, ghost: 2, psychic: 2, dark: 0.5 },
  steel: { rock: 2, steel: 0.5, fire: 0.5, water: 0.5, electric: 0.5, ice: 2, fairy: 2 },
  fire: { rock: 0.5, bug: 2, steel: 2, fire: 0.5, water: 0.5, grass: 2, ice: 2, dragon: 0.5 },
  water: { ground: 2, rock: 2, fire: 2, water: 0.5, grass: 0.5, dragon: 0.5 },
  grass: { flying: 0.5, poison: 0.5, ground: 2, rock: 2, bug: 0.5, steel: 0.5, fire: 0.5, water: 2, grass: 0.5, dragon: 0.5 },
  electric: { flying: 2, ground: 0, water: 2, grass: 0.5, electric: 0.5, dragon: 0.5 },
  psychic: { fighting: 2, poison: 2, steel: 0.5, psychic: 0.5, dark: 0 },
  ice: { flying: 2, ground: 2, steel: 0.5, fire: 0.5, water: 0.5, grass: 2, ice: 0.5, dragon: 2 },
  dragon: { steel: 0.5, dragon: 2, fairy: 0 },
  dark: { fighting: 0.5, ghost: 2, psychic: 2, dark: 0.5, fairy: 0.5 },
  fairy: { fighting: 2, poison: 0.5, steel: 0.5, fire: 0.5, dragon: 2, dark: 2 },
};
const NAME = Object.fromEntries(Object.entries(T).map(([k, v]) => [v, k]));
export const typeName = (id) => NAME[id] ? NAME[id][0].toUpperCase() + NAME[id].slice(1) : "";
export function effectiveness(moveType, defTypes) {
  const a = NAME[moveType];
  if (!a) return 1;
  let m = 1;
  for (const d of new Set(defTypes || [])) { const x = CHART[a][NAME[d]]; if (x != null) m *= x; }
  return m;
}
// physical or special: in the original games it goes by the move's type
const PHYSICAL = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8]);

// a Pokémon ready to compare, or null (Eggs, or no stats)
function fighter(m, splitByMove) {
  if (!m || m.egg || !Array.isArray(m.st) || !m.st[0]) return null;
  const [hp, atk, def, spe, spa, spd] = m.st;
  const types = Array.isArray(m.ty) ? m.ty : [];
  let moves = (Array.isArray(m.mv) ? m.mv : []).filter((x) => x && x[0] > 1); // damaging moves
  // moves unknown: assume one decent move of its own type
  if (!moves.length) moves = [[60, types[0] ?? 0]];
  return { m, hp, atk, def, spe, spa, spd, types, moves, level: m.level || 1, splitByMove };
}
function damage(a, b, [power, type]) {
  const stab = a.types.includes(type) ? 1.5 : 1;
  const eff = effectiveness(type, b.types);
  if (!eff) return 0;
  const base = (A, D) => Math.floor(Math.floor(Math.floor((2 * a.level) / 5 + 2) * power * A / Math.max(1, D)) / 50) + 2;
  // fan games with the modern physical/special split: we don't know which each move is, so take the better
  const raw = a.splitByMove ? Math.max(base(a.atk, b.def), base(a.spa, b.spd)) : PHYSICAL.has(type) ? base(a.atk, b.def) : base(a.spa, b.spd);
  return raw * stab * eff * 0.925; // 0.925: the average damage roll
}
function bestHit(a, b) {
  let best = 0, move = null;
  for (const mv of a.moves) { const d = damage(a, b, mv); if (d > best) { best = d; move = mv; } }
  return { dmg: best, move };
}
// one on one: 1 if a wins, 0 if b wins, 0.5 for a toss-up
export function duel(a, b) {
  const ha = bestHit(a, b), hb = bestHit(b, a);
  const ta = ha.dmg > 0 ? Math.ceil(b.hp / ha.dmg) : Infinity;   // turns a needs to knock b out
  const tb = hb.dmg > 0 ? Math.ceil(a.hp / hb.dmg) : Infinity;
  if (ta === Infinity && tb === Infinity) return 0.5;
  if (ta < tb) return 1;
  if (tb < ta) return 0;
  return a.spe > b.spe ? 1 : b.spe > a.spe ? 0 : 0.5;            // same number of hits: the faster one wins
}
// mine and theirs: arrays of party Pokémon (with st/ty/mv). split: use the better of physical/special
export function compareTeams(mine, theirs, { split = false, splitTheirs = split } = {}) {
  const A = mine.map((m) => fighter(m, split)).filter(Boolean), B = theirs.map((m) => fighter(m, splitTheirs)).filter(Boolean);
  if (!A.length || !B.length) return null;
  const rows = A.map((a) => ({ m: a.m, wins: 0, of: B.length })), cols = B.map((b) => ({ m: b.m, wins: 0, of: A.length }));
  let total = 0;
  A.forEach((a, i) => B.forEach((b, j) => {
    const r = duel(a, b);
    rows[i].wins += r; cols[j].wins += 1 - r; total += r;
  }));
  const share = total / (A.length * B.length);
  return { share, wins: total, games: A.length * B.length, mine: rows, theirs: cols,
    estimated: [...A, ...B].some((f) => !Array.isArray(f.m.mv) || !f.m.mv.length || !Array.isArray(f.m.ty)) };
}
