// Pocket Link: a GBA player with link cable support, built on mGBA's WebAssembly core.
// Game files are chosen by the user and stay in this browser's storage (IndexedDB). Nothing is uploaded.
import mGBA from "./vendor/mgba/mgba.wrapper.js";
import * as DSS from "./ds-store.js?v=2026.12.17-10";
import * as WORLD from "./world.js?v=2026.12.17-10";
import { createWorldMap } from "./worldmap.js?v=2026.12.17-10";
import { SPECIES } from "./species.js?v=2026.12.17-10";
import { initFriends } from "./friends.js?v=2026.12.17-10";
import { initProgress } from "./progress.js?v=2026.12.17-10";
import { quickStart, quickStartGames, cleanName, QuickStartError } from "./quickstart.js?v=2026.12.17-10";
import { haptic, hapticsSupported, hapticLevel, setHapticLevel } from "./haptics.js?v=2026.12.17-10";
import { captureWasmMemory, createGbaMemory } from "./gbamem.js?v=2026.12.17-10";
import { patchShinyOdds, createShinyWatch, SHINY_ODDS } from "./shiny.js?v=2026.12.17-10";
import { createTogether } from "./together.js?v=2026.12.17-10";
import { applyPatch, patchKind, PatchError } from "./patch.js?v=2026.12.17-10";
import { is7z, extract7z, ArchiveError } from "./sevenz.js?v=2026.12.17-10";
import { readSkin, SkinView, SkinError, SYSTEM_NAMES, OWN_SYSTEMS } from "./skins.js?v=2026.12.17-10";
import { createCardTable, feltDataURL } from "./cardtable.js?v=2026.12.17-10";
import { pixelSkin, pixelKey } from "./pixelskin.js?v=2026.12.17-10";

captureWasmMemory(); // must run before the emulator starts, so the shiny alert can read the game

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const BUTTONS = ["a", "b", "select", "start", "right", "left", "up", "down", "r", "l"];
const GAMES = "/data/games/", SAVES = "/data/saves/", LINKDIR = "/data/link/";
const VERSION = "2026.12.17-10";
const PEER_PREFIX = "pocketlink-";
// Optional self-hosted PeerJS server: ?peerserver=host:port (used for testing). Default is the free PeerJS cloud.
const PEER_OPTS = (() => {
  const v = new URLSearchParams(location.search).get("peerserver");
  if (!v) return {};
  const [host, port] = v.split(":");
  return { host, port: +port || 443, path: "/", secure: location.protocol === "https:" && host !== "localhost" };
})();

// where sync keeps your progress: GitHub's API (?ghapi=host:port points it at a test server)
const GHAPI = (() => { const v = new URLSearchParams(location.search).get("ghapi"); return v ? (/^https?:/.test(v) ? v : "http://" + v) : "https://api.github.com"; })();
// the mailbox relay for friends (ntfy.sh); ?relay=host:port points it at another server (tests), ?relay=off turns it off
const RELAY = (() => {
  const v = new URLSearchParams(location.search).get("relay");
  if (v === "off") return "";
  return v ? (/^https?:/.test(v) ? v : "http://" + v) : "https://ntfy.sh";
})();
let M = null;          // the mGBA module
let mode = null;       // null | 'single' | 'turns' | 'split' | 'host' | 'guest'
let ff = 1;
let muted = false;
let session = null;    // current play session details
let gmem = null, shinyWatch = null, together = null; // the running game's memory (found once per game), the shiny alert
const shinyBoosted = new Map(); // game -> whether its loaded copy has the better shiny odds

// ---------- helpers ----------
function toast(msg, ms = 2200) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
function show(id) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === id));
  document.documentElement.classList.toggle("playing", ["play", "split", "guest", "dsplay"].includes(id));
  window.scrollTo(0, 0);
}
const ls = (dir) => { try { return M.FS.readdir(dir).filter((f) => f !== "." && f !== ".."); } catch { return []; } };
const exists = (p) => M.FS.analyzePath(p).exists;
const base = (name) => name.replace(/\.[^.]+$/, "");
const pretty = (name) => {
  const i = dsGames.has(name) || (M && /\.gba$/i.test(name) && exists(GAMES + name)) ? identify(name) : null;
  if (hacks[name]) return hacks[name].name;
  return i?.name ? "Pokémon " + i.name : base(name).replace(/[_]+/g, " ");
};
// DS games live in their own storage (ds-store.js); these maps mirror what's there.
let dsGames = new Map(), dsSaves = new Set();
async function loadDsIndex() {
  try { [dsGames, dsSaves] = await Promise.all([DSS.listGames(), DSS.listSaves()]); } catch (e) { console.warn("ds storage", e); }
}
const isDS = (g) => dsGames.has(g);
const hasSave = (g) => (isDS(g) ? dsSaves.has(g) : exists(SAVES + base(g) + ".sav"));
const allGames = () => [...ls(GAMES), ...dsGames.keys()];
let syncTimer = null;
function sync(now) {
  clearTimeout(syncTimer);
  const run = () => M && M.FSSync().catch((e) => console.warn(e));
  if (now) return run();
  syncTimer = setTimeout(run, 600);
}
function download(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
async function readFile(file) {
  if (file.arrayBuffer) return new Uint8Array(await file.arrayBuffer());
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(new Uint8Array(r.result)); r.onerror = () => rej(r.error || new Error("read failed")); r.readAsArrayBuffer(file); });
}
function safeName(n) { return n.replace(/[\/\\:*?"<>|]+/g, "_").trim() || "game"; }
const vibrate = (kind) => haptic(kind || "tap");

// ---------- boot ----------
async function boot() {
  const msg = $("#bootMsg");
  if (!window.crossOriginIsolated) {
    // coi-serviceworker reloads the page once to turn isolation on; if we're still not isolated, say so.
    msg.textContent = "Getting ready… if this stays, reload the page once.";
    if (!sessionStorage.getItem("coiTried")) { sessionStorage.setItem("coiTried", "1"); }
  }
  try {
    M = await mGBA({ canvas: $("#screen") });
    await M.FSInit();
    try { M.FS.mkdir(LINKDIR.slice(0, -1)); } catch {}
    M.toggleInput(false); // we drive input ourselves (keyboard + touch), so text boxes keep working
    M.addCoreCallbacks({ saveDataUpdatedCallback: () => { if (session?.game === UB && Date.now() - ubMarkedAt < 10000) setTimeout(ubMark, 50); sync(); } });
    installShaders();
    gmem = createGbaMemory(M);
    shinyWatch = createShinyWatch({ mem: gmem, onShiny: shinyAlert });
    msg.hidden = true;
    // ask the browser not to clear games/saves when space is low (Safari can otherwise evict unused sites)
    navigator.storage?.persist?.().catch(() => {});
  } catch (e) {
    console.error(e);
    msg.classList.add("err");
    msg.textContent = window.crossOriginIsolated
      ? "The emulator couldn't start on this browser: " + e.message
      : "This page needs one reload to finish setting up. Pull down to refresh, or tap here.";
    msg.onclick = () => location.reload();
    return;
  }
  await loadDsIndex();
  refreshLists();
  $("#ver").textContent = "v" + VERSION;
  friends = initFriends(friendDeps());
  progress = initProgress({
    $, toast, show, RELAY, SAVES, UB, SPECIES, DSS, dsGames, dsSaves, base, pretty, identify, allGames, isDS, exists, readFile, sync, refreshLists, ubSpeciesNames,
    M: () => M, mode: () => mode, session: () => session, transfer, GHAPI,
  });
  together = createTogether({ getBus: () => gmem?.get() || null, net: friends.net, $, onNear: showNear });
  launchOnOpen();
  window.__pl = { get wm() { return wm; }, get friends() { return friends; }, M, get mode() { return mode; }, startLocalLink, startSingle, startDS, quit, DSS, get shinyWatch() { return shinyWatch; }, get gmem() { return gmem; }, get together() { return together; } }; // handy for debugging
}

// ---------- game recognition ----------
// Reads the 4-letter game code from the cartridge header (0xAC). Only Gen 3 Pokémon get names here.
const KNOWN = {
  BPR: { name: "FireRed", region: "Kanto", color: "#ff3d3d" },
  BPG: { name: "LeafGreen", region: "Kanto", color: "#4dff6a" },
  AXV: { name: "Ruby", region: "Hoenn", color: "#ff2b6e" },
  AXP: { name: "Sapphire", region: "Hoenn", color: "#2b8cff" },
  BPE: { name: "Emerald", region: "Hoenn", color: "#1fffb0" },
};
// Nintendo DS Pokémon, by the 3-letter game code at 0x0C of the DS header.
const KNOWN_DS = {
  IPK: { name: "HeartGold", region: "Johto", color: "#e0a41c" },
  IPG: { name: "SoulSilver", region: "Johto", color: "#9aa7c4" },
  ADA: { name: "Diamond", region: "Sinnoh", color: "#5a8cff" },
  APA: { name: "Pearl", region: "Sinnoh", color: "#ff8fb0" },
  CPU: { name: "Platinum", region: "Sinnoh", color: "#a9a9b8" },
  IRB: { name: "Black", region: "Unova", color: "#444" },
  IRA: { name: "White", region: "Unova", color: "#ddd" },
  IRE: { name: "Black 2", region: "Unova", color: "#3a4a5a" },
  IRD: { name: "White 2", region: "Unova", color: "#e8d8d0" },
};
const LANG = { E: "English", P: "English (EU)", J: "Japanese", F: "French", D: "German", S: "Spanish", I: "Italian" };
const idCache = new Map();
const UB = "Pokemon Unbound.gba"; // the fan game, built on the phone from your own FireRed and its patch
// ROM hacks you added (built here from a patch, or added ready-made): { file: { name, base } }. They're
// their own games: the game they're built on (FireRed, Platinum…) doesn't give them its extras.
const hacks = (() => { try { return JSON.parse(localStorage.getItem("pl-hacks")) || {}; } catch { return {}; } })();
function saveHacks() { try { localStorage.setItem("pl-hacks", JSON.stringify(hacks)); } catch {} }
const isHack = (g) => g === UB || !!hacks[g];
function identify(g) {
  if (idCache.has(g)) return idCache.get(g);
  let info = null;
  try {
    if (hacks[g]) {
      info = { name: hacks[g].name, code: "", hack: true, ds: dsGames.has(g) || undefined };
    } else if (g === UB) {
      // its own game: no game code, so FireRed's extras (shiny odds, map) stay off
      info = { name: "Unbound", code: "", hack: true };
    } else if (dsGames.has(g)) {
      const code = dsGames.get(g).code || "", k = KNOWN_DS[code.slice(0, 3)];
      info = k ? { ...k, code, ds: true, lang: LANG[code[3]] || code[3] } : { code, ds: true };
    } else if (/\.gba$/i.test(g)) {
      const st = M.FS.open(GAMES + g, "r"), buf = new Uint8Array(0xC0);
      M.FS.read(st, buf, 0, 0xC0, 0); M.FS.close(st);
      const code = String.fromCharCode(...buf.slice(0xAC, 0xB0));
      const k = KNOWN[code.slice(0, 3)];
      if (k) info = { ...k, code, lang: LANG[code[3]] || code[3] };
      else info = { code };
    }
  } catch (e) { console.warn(e); }
  idCache.set(g, info);
  return info;
}
function renderNeed(games) {
  const have = new Set(games.map((g) => identify(g)?.name).filter(Boolean));
  const el = $("#needGames");
  el.innerHTML = "";
  const rows = [...Object.values(KNOWN).map((k) => ({ ...k, sys: "GBA · .gba file" })),
    ...Object.values(KNOWN_DS).filter((k) => ["HeartGold", "SoulSilver", "Platinum", "Black", "White"].includes(k.name)).map((k) => ({ ...k, sys: "Nintendo DS · .nds file" }))];
  for (const k of rows) {
    const d = document.createElement("div");
    d.className = "g"; d.style.setProperty("--c", k.color);
    d.innerHTML = `<span class="dot"></span><span class="mid"><b>Pokémon ${k.name}</b><small>${k.region} · ${k.sys}</small></span>` +
      (have.has(k.name) ? '<span class="chip ok">Added ✓</span>' : '<span class="chip no">Not added</span>');
    el.append(d);
  }
}

const mixedReady = new Map(); // the in-memory copy each game runs on (better shiny odds)
// The copy of a game we actually run: Gen 3 Pokémon get the better shiny odds, applied in memory to a
// copy (the player's file is never changed).
async function romPath(g) {
  const info = identify(g), v = info?.code?.slice(0, 3);
  const gen3 = ["BPR", "BPG", "AXV", "AXP", "BPE"].includes(v);
  const doShiny = gen3;
  shinyBoosted.set(g, false);
  if (!doShiny) return GAMES + g;
  const key = "shiny";
  const ready = mixedReady.get(g);
  if (ready?.key === key) { shinyBoosted.set(g, ready.boosted); return ready.path; }
  const orig = M.FS.readFile(GAMES + g);
  let rom = orig, boosted = false;
  if (doShiny) {
    const r = patchShinyOdds(rom);
    if (r.sites) { rom = r.rom; boosted = true; console.log(`Shiny odds 1 in ${SHINY_ODDS}: ${r.sites} checks changed`); }
    else toast("Couldn't change the shiny odds in this copy, it has the normal 1 in 8192", 3500);
  }
  let path = GAMES + g;
  if (rom !== orig) {
    try { M.FS.mkdir("/mixed"); } catch {}
    M.FS.writeFile("/mixed/" + g, rom);
    path = "/mixed/" + g;
  }
  mixedReady.set(g, { key, path, boosted });
  shinyBoosted.set(g, boosted);
  return path;
}
// ---------- straight into a game when the app opens ----------
// A setting (or ?play=unbound / ?play=last in the link, for the Shortcuts app) skips the home screen.
const launchPref = () => { try { return localStorage.getItem("pl-launch") || ""; } catch { return ""; } };
$("#launchSel").value = launchPref();
$("#launchSel").onchange = (e) => { try { e.target.value ? localStorage.setItem("pl-launch", e.target.value) : localStorage.removeItem("pl-launch"); } catch {} toast(e.target.value ? "Next time you open Pocket Link, it goes straight into the game" : "Pocket Link opens on the home screen", 3000); };
async function launchOnOpen() {
  const q = new URLSearchParams(location.search);
  if (q.has("friend") || q.has("move")) return; // those links open their own screens
  const want = (q.get("play") || launchPref()).toLowerCase();
  if (q.has("play")) history.replaceState(null, "", location.pathname);
  if (!want || mode) return;
  let g = null;
  if (want === "unbound") g = exists(GAMES + UB) ? UB : null;
  else if (want === "last") { try { g = localStorage.getItem("pl-last"); } catch {} if (g && !allGames().includes(g)) g = null; }
  if (!g) { if (want === "unbound") toast("Set up Pokémon Unbound first (Play Pokémon Unbound on the home screen)", 4000); return; }
  if (g === UB && !ubSeen()) return; // the first time, the Unbound notes come first
  await startGame(g);
}
$("#journeyToggle").checked = (() => { try { return JSON.parse(localStorage.getItem("pl-journey"))?.on !== false; } catch { return true; } })();
$("#journeyToggle").onchange = (e) => {
  initJourney(); journey.on = e.target.checked; saveJourney();
  toast(journey.on ? "Journey mode on: beat a region's first gym to unlock the next" : "Journey mode off: every region is open", 3500);
};
$("#journeyReset").onclick = () => {
  if (!confirm("Start your journey over? You'll pick a starting region again (your saves aren't changed).")) return;
  journey = { on: true, unlocked: [], manual: {} }; saveJourney(); $("#journeyToggle").checked = true;
  toast("Pick your starting region on the map", 3000);
};

// ---------- START -> pick a region ----------
// Each region is one choice on the map (the version picked under Games, saves & settings).
// The version used is the one you picked before, else one that already has a save, else the default.
const REGIONS = [
  { id: "Kanto", order: ["FireRed", "LeafGreen"], color: "#e8452c", blurb: "Pallet Town, the Sevii Islands, the original 151" },
  { id: "Hoenn", order: ["Emerald", "Ruby", "Sapphire"], color: "#2f8f86", blurb: "Littleroot Town, Groudon, Kyogre and Rayquaza" },
  { id: "Johto", order: ["HeartGold", "SoulSilver"], color: "#c98a12", blurb: "New Bark Town, Ho-Oh and Lugia, then Kanto too · DS" },
  { id: "Sinnoh", order: ["Platinum", "Diamond", "Pearl"], color: "#4f6fd0", blurb: "Twinleaf Town, Dialga, Palkia and Giratina · DS" },
  { id: "Unova", order: ["Black 2", "White 2", "Black", "White"], color: "#3b3f4a", blurb: "Nuvema Town, Reshiram and Zekrom · DS" },
];
function regionGames(r, games) {
  return games.filter((g) => identify(g)?.region === r.id)
    .sort((a, b) => r.order.indexOf(identify(a).name) - r.order.indexOf(identify(b).name));
}
function regionPick(r, list) {
  let want = null; try { want = localStorage.getItem("pl-ver-" + r.id); } catch {}
  if (want && list.includes(want)) return want;
  return list.find(hasSave) || list[0];
}
// ---------- journey mode: one region at a time ----------
// You pick the region your journey starts in. Every other region stays locked until you beat the first gym
// in the last region you unlocked; then you pick one more, go there, and beat its first gym for the next.
// GBA badges are read from the save. DS saves can't be read for that yet, so there you say you did it.
const JKEY = "pl-journey";
let journey = (() => { try { return JSON.parse(localStorage.getItem(JKEY)); } catch { return null; } })();
function saveJourney() { try { localStorage.setItem(JKEY, JSON.stringify(journey)); } catch {} }
function initJourney() {
  if (journey) return;
  // existing players keep the regions they've already been playing
  const started = REGIONS.filter((r) => regionGames(r, allGames()).some(hasSave)).map((r) => r.id);
  journey = { on: true, unlocked: started, manual: {} };
  saveJourney();
}
// badges in a region's game: a number, or null when the save can't tell us
function badgesIn(rid) {
  const r = REGIONS.find((x) => x.id === rid), list = r ? regionGames(r, allGames()) : [];
  if (!list.length) return null;
  const g = regionPick(r, list), id = identify(g) || {};
  if (journey?.manual?.[rid]) return 1;
  if (!hasSave(g)) return 0;
  const fam = !isDS(g) && id.code?.[3] !== "J" ? WORLD.FAMILY[id.name] : null;
  if (!fam) return null;
  try { return WORLD.readProgress(M.FS.readFile(SAVES + base(g) + ".sav"), fam)?.badges ?? null; } catch { return null; }
}
function journeyNow() {
  if (!journey?.on) return null;
  const u = journey.unlocked || [];
  if (!u.length) return { picking: true };
  const last = u[u.length - 1], b = badgesIn(last);
  return { last, ticket: (b || 0) >= 1, unknown: b === null };
}
const journeyLocked = (rid) => !!journey?.on && !(journey.unlocked || []).includes(rid) && !journeyNow()?.picking;

// ---------- the world map ----------
// One region at a time: swipe (or use the arrows) to flick to the next. Tap a town you've been to.
// Kanto and Hoenn (GBA) light up the towns your save can Fly to, and you can fast travel to them:
// the save is set to continue at that town (a copy of it is kept first). DS regions open where you saved.
let wm = null, wmCtx = {}, wmSel = null;
function regionStatus(r, games) {
  const list = regionGames(r, games);
  if (!list.length) return withJourney(r, { locked: true, lockText: "Add " + r.order.join(", ").replace(/, ([^,]*)$/, " or $1") });
  const g = regionPick(r, list), saved = hasSave(g), id = identify(g) || {};
  let info = null;
  if (!isDS(g) && saved && WORLD.FAMILY[id.name] && id.code?.[3] !== "J") {
    try { info = WORLD.saveInfo(M.FS.readFile(SAVES + base(g) + ".sav"), id.name); } catch (e) { console.warn("save read", e); }
  }
  const towns = WORLD.REGION_MAP.find((x) => x.id === r.id).towns.map((t) => t.id);
  // only towns you've been to light up (a DS save can't be read for that yet, so none are lit there)
  const active = !saved ? new Set([WORLD.START_TOWN[r.id]]) : info ? new Set(info.visited) : new Set();
  if (info?.here) active.add(info.here);
  const status = !saved ? "New game" : info ? `${info.visited.size} town${info.visited.size === 1 ? "" : "s"} visited` : "Saved game";
  const out = { g, saved, info, game: id.name, active, visited: info ? info.visited : null, here: info?.here || null, status };
  return withJourney(r, out);
}
function withJourney(r, st) {
  const j = journeyNow();
  if (!j || (journey.unlocked || []).includes(r.id)) return st;
  if (j.picking) return { ...st, journey: "pick", status: st.locked ? st.lockText : "Pick to start here" };
  return { ...st, locked: true, journey: j.ticket ? "unlock" : "wait", gameMissing: !!st.lockText && !st.g, lockText: j.ticket ? "Ready to unlock" : `Beat ${j.last}'s first gym` };
}
function renderRegions(games) {
  if (!wm) {
    wm = createWorldMap($("#worldMap"), {
      onRegion: (rid) => goRegion(rid),
      onTown: (rid, tid) => { wmSel = { rid, tid }; wm.select(rid, tid); renderCard(); },
      onBackground: () => { if (wmSel?.tid) { wmSel = { rid: wmSel.rid }; wm.select(); renderCard(); } },
      onSwipe: (d) => flick(d),
    });
  }
  wmCtx = {};
  for (const r of REGIONS) wmCtx[r.id] = regionStatus(r, games);
  wm.render(wmCtx);
  $("#startSub").textContent = Object.values(wmCtx).some((c) => !c.locked) ? "Open the world map" : "Add your games first";
  $("#mapSub").textContent = Object.values(wmCtx).some((c) => !c.locked) ? "Fast travel" : "Add games first";
  renderCard();
  // which copy each region runs on (only matters if you added more than one)
  const rv = $("#regionVersions");
  rv.innerHTML = "";
  for (const r of REGIONS) {
    const list = regionGames(r, games);
    if (list.length < 2) continue;
    const lab = document.createElement("label");
    lab.textContent = r.id + " runs on";
    const sel = document.createElement("select");
    for (const x of list) { const o = document.createElement("option"); o.value = x; o.textContent = identify(x).name + (hasSave(x) ? " (has save)" : ""); sel.append(o); }
    sel.value = regionPick(r, list);
    sel.onchange = () => { try { localStorage.setItem("pl-ver-" + r.id, sel.value); } catch {} renderRegions(allGames()); };
    lab.append(sel);
    rv.append(lab);
  }
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function renderCard() {
  const card = $("#wmCard"), sel = wmSel;
  $("#wmTitle").textContent = sel ? sel.rid : "World map";
  if (!sel) {
    const open = REGIONS.filter((r) => !wmCtx[r.id]?.locked).map((r) => r.id);
    card.innerHTML = `<b class="wm-h">Where to?</b><p class="wm-say">${open.length ? "Tap an island to look around. " + open.join(", ") + (open.length > 1 ? " are" : " is") + " ready to play." : "Add your games under “Games, saves & settings” to unlock the islands."}</p>`;
    return typeIn(card);
  }
  const r = REGIONS.find((x) => x.id === sel.rid), c = wmCtx[sel.rid], rm = WORLD.REGION_MAP.find((x) => x.id === sel.rid);
  const town = sel.tid ? rm.towns.find((t) => t.id === sel.tid) : null;
  const startTown = rm.towns.find((t) => t.id === WORLD.START_TOWN[r.id]);
  const btn = (label, fn, cls = "") => { const b = document.createElement("button"); b.className = "wm-opt " + cls; b.textContent = label; b.onclick = fn; return b; };
  const head = (t, sub) => `<b class="wm-h">${esc(t)}</b><p class="wm-say">${esc(sub)}</p>`;
  const row = document.createElement("div"); row.className = "wm-btns";
  const addText = "Add " + r.order.join(", ").replace(/, ([^,]*)$/, " or $1");
  if (c.journey === "pick") {
    card.innerHTML = head(r.id, `${r.blurb}. Pick the region your journey starts in. The others unlock one at a time: beat the first gym where you are, then choose the next.`);
    if (c.g) row.append(btn(`Start my journey in ${r.id}`, () => { journey.unlocked = [r.id]; saveJourney(); renderRegions(allGames()); goRegion(r.id); toast(`Your journey starts in ${r.id}!`, 3000); }, "primary big"));
    else card.querySelector(".wm-say").textContent += ` ${addText} under “Games, saves & settings” first.`;
    card.append(row); return typeIn(card);
  }
  if (c.journey === "unlock") {
    const j = journeyNow();
    card.innerHTML = head(r.id, `You beat the first gym in ${j.last}! You can unlock one more region. ${r.blurb}.`);
    if (c.g) row.append(btn(`Unlock ${r.id}`, () => { journey.unlocked.push(r.id); saveJourney(); renderRegions(allGames()); goRegion(r.id); toast(`${r.id} unlocked! Beat its first gym to unlock the next.`, 4000); }, "primary big"));
    else card.querySelector(".wm-say").textContent += ` ${addText} under “Games, saves & settings” to unlock it.`;
    card.append(row); return typeIn(card);
  }
  if (c.journey === "wait") {
    const j = journeyNow();
    card.innerHTML = head(r.id, `Locked. Beat the first gym in ${j.last} to unlock another region.${j.unknown ? ` ${j.last} is a DS game, and Pocket Link can't read DS badges yet: tap below once you've beaten it.` : ""}`);
    if (j.unknown) row.append(btn(`I beat ${j.last}'s first gym`, () => { journey.manual[j.last] = true; saveJourney(); renderRegions(allGames()); goRegion(r.id); }, "primary"));
    row.append(btn(`Go to ${j.last}`, () => goRegion(j.last)));
    card.append(row); return typeIn(card);
  }
  if (c.locked) {
    card.innerHTML = head(town ? town.name : r.id, `${r.blurb}. ${c.lockText} under “Games, saves & settings” to unlock it.`);
    return typeIn(card);
  }
  const ver = c.game ? ` · ${c.game}` : "";
  if (!town) {
    const here = c.here ? ` · saved near ${rm.towns.find((t) => t.id === c.here).name}` : "";
    const qs = !c.saved && quickStartGames.includes(c.game);
    card.innerHTML = head(r.id + ver, c.saved ? c.status + here + (c.info ? ". Lit towns are places you've been: tap one to fly there." : ".") : r.blurb + ". Your adventure starts in " + startTown.name + "." + (qs ? " Quick start skips the opening: you start in Oak's lab, picking your starter." : ""));
    if (qs) row.append(btn("Quick start: skip to the starter", () => runQuickStart(c.g), "primary big"));
    row.append(btn(c.saved ? "Continue in " + r.id : qs ? "Play the opening" : "Start in " + startTown.name, () => startGame(c.g), qs ? "" : "primary big"));
  } else if (!c.saved) {
    if (town.id === startTown.id) {
      card.innerHTML = head(town.name, `${r.id}${ver} · a new adventure starts here.${quickStartGames.includes(c.game) ? " Quick start skips the opening and hands over in Oak's lab, as you pick your starter." : ""}`);
      if (quickStartGames.includes(c.game)) row.append(btn("Quick start: skip to the starter", () => runQuickStart(c.g), "primary big"));
      row.append(btn(quickStartGames.includes(c.game) ? "Play the opening" : "Start a new game here", () => startGame(c.g), quickStartGames.includes(c.game) ? "" : "primary big"));
    } else {
      card.innerHTML = head(town.name, `${r.id} · every journey here starts in ${startTown.name}. Once you've been here and saved, you can fly straight back.`);
      row.append(btn("Start in " + startTown.name, () => startGame(c.g), "primary"));
    }
  } else if (!c.info) {
    card.innerHTML = head(town.name, `${r.id}${ver} · ${isDS(c.g) ? "DS games pick up where you last saved." : "This save can't be read for fast travel, so it continues where you saved."}`);
    row.append(btn("Continue in " + r.id, () => startGame(c.g), "primary big"));
  } else if (c.visited.has(town.id)) {
    const isHere = c.here === town.id;
    card.innerHTML = head(town.name, `${r.id}${ver} · ${isHere ? "you saved near here." : "you've been here. Fly in and you'll arrive outside the Pokémon Center."}`);
    if (!isHere) row.append(btn("Fly to " + town.name, () => flyTo(r.id, town), "primary big"));
    row.append(btn(isHere ? "Continue here" : "Continue where you saved", () => startGame(c.g), isHere ? "primary big" : ""));
  } else {
    card.innerHTML = head(town.name, `${r.id}${ver} · you haven't been here yet. Reach it in the game and it lights up for fast travel.`);
    row.append(btn("Continue where you saved", () => startGame(c.g)));
  }
  card.append(row);
  typeIn(card);
}
// Pokémon-style text: the message types itself out, then the choices appear.
let typeTimer = 0;
function typeIn(card) {
  cancelAnimationFrame(typeTimer);
  card.classList.remove("in"); void card.offsetWidth; card.classList.add("in");
  const p = card.querySelector(".wm-say");
  if (!p || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const full = p.textContent; let n = 0;
  p.textContent = ""; p.dataset.full = full;
  card.classList.add("typing");
  const step = () => {
    n = Math.min(full.length, n + 3);
    p.textContent = full.slice(0, n);
    if (n < full.length) typeTimer = requestAnimationFrame(step); else card.classList.remove("typing");
  };
  typeTimer = requestAnimationFrame(step);
  // tapping the box finishes the message at once
  card.onpointerdown = () => { if (card.classList.contains("typing")) { cancelAnimationFrame(typeTimer); p.textContent = full; card.classList.remove("typing"); } };
}
async function flyTo(rid, town) {
  const c = wmCtx[rid];
  if (!c?.info) return;
  try {
    await quit(true);
    const path = SAVES + base(c.g) + ".sav";
    const bytes = M.FS.readFile(path);
    const out = WORLD.travel(bytes, c.game, town.id);
    M.FS.writeFile(SAVES + base(c.g) + " (before fast travel).sav", bytes); // a copy, in case you want it back
    M.FS.writeFile(path, out);
    await sync(true);
  } catch (e) {
    console.error(e);
    return toast("Couldn't fast travel: " + e.message, 4000);
  }
  await startSingle(c.g);
  toast(`Choose CONTINUE and you'll arrive in ${town.name}`, 6000);
}
// one region at a time: arrows, dots, swipes and the arrow keys move between them
function goRegion(rid, ms) {
  wmSel = { rid };
  wm.select(); wm.zoomTo(rid, ms);
  try { localStorage.setItem("pl-map-region", rid); } catch {}
  renderCard(); renderNav();
}
function flick(d) {
  const ids = REGIONS.map((r) => r.id), i = ids.indexOf(wmSel?.rid) + d;
  if (i < 0 || i >= ids.length) return false;
  vibrate("dir");
  goRegion(ids[i]);
  return true;
}
function renderNav() {
  const dots = $("#wmDots"); dots.replaceChildren();
  for (const r of REGIONS) {
    const b = document.createElement("button");
    b.className = "wm-dot" + (r.id === wmSel?.rid ? " on" : "") + (wmCtx[r.id]?.locked ? " locked" : "");
    b.setAttribute("aria-label", r.id); b.style.setProperty("--rc", r.color);
    b.innerHTML = `<i></i><span>${r.id}</span>`;
    b.onclick = () => goRegion(r.id);
    dots.append(b);
  }
  const i = REGIONS.findIndex((r) => r.id === wmSel?.rid);
  $("#wmPrev").disabled = i <= 0; $("#wmNext").disabled = i >= REGIONS.length - 1;
}
$("#wmPrev").onclick = () => flick(-1);
$("#wmNext").onclick = () => flick(1);
addEventListener("keydown", (e) => {
  if (!$("#regions").classList.contains("active") || e.target.closest?.("input,select,textarea")) return;
  if (e.key === "ArrowLeft") flick(-1); else if (e.key === "ArrowRight") flick(1);
});
$("#wmBack").onclick = () => {
  if (wmSel?.tid) { wmSel = { rid: wmSel.rid }; wm.select(); renderCard(); }
  else show("home");
};
$("#startBtn").onclick = () => {
  if (!M) return toast("Still starting up. Try again in a moment.");
  if (!allGames().some((g) => identify(g)?.region)) {
    table.show("classics");
    return toast("Add your games first: open Classics, then GBA or DS", 3500);
  }
  initJourney();
  renderRegions(allGames());
  show("regions");
  // open on the region you played last (or looked at last, or the first you can play)
  let last = null, looked = null; try { last = localStorage.getItem("pl-last"); looked = localStorage.getItem("pl-map-region"); } catch {}
  const played = last && allGames().includes(last) ? identify(last)?.region : null;
  const j = journeyNow();
  const rid = [played, looked, j?.last].find((x) => x && wmCtx[x] && !wmCtx[x].locked) || REGIONS.find((r) => !wmCtx[r.id]?.locked)?.id || REGIONS[0].id;
  goRegion(rid, 0);
};
$$("[data-home]").forEach((b) => (b.onclick = () => show("home")));

// ---------- library ----------
// ---------- the card table (home) ----------
// Home is a green table of pixel-art cards: ROM hacks, Classics (then GBA / DS, then the games) and Friends.
const GAME_COLORS = {
  FireRed: ["#d8432c", "#b4301d"], LeafGreen: ["#4caf50", "#2e8b3a"], Ruby: ["#c62839", "#9c1a2a"], Sapphire: ["#2d5fc4", "#1f4596"],
  Emerald: ["#1fa36b", "#147a50"], HeartGold: ["#e0a526", "#b8801a"], SoulSilver: ["#a9b4c2", "#7f8a99"], Diamond: ["#6fa8dc", "#4b84b8"],
  Pearl: ["#e7a6c0", "#c47f9c"], Platinum: ["#8b96a8", "#646f82"], Black: ["#3a3f4a", "#22262e"], White: ["#dfe3e8", "#b9c0c9"],
  "Black 2": ["#2b3a55", "#1a2438"], "White 2": ["#d9e2ec", "#aebccc"],
};
const HACK_COLORS = [["#7a3fc8", "#5a2c96"], ["#c43f8e", "#962c6b"], ["#d07a1f", "#a35c12"], ["#2b9fb3", "#1d7888"], ["#5b8f2a", "#426b1c"]];
const cartImgs = {}, tintCache = new Map();
// A GBA cartridge, drawn pixel by pixel: wider than tall, cut top corners, a big label, grip ridges below
function drawGbaCart() {
  const W = 72, H = 50, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"), px = (col, a, b, w = 1, h = 1) => { x.fillStyle = col; x.fillRect(a, b, w, h); };
  const OUT = "#26262c", BODY = "#c3c6cd", HI = "#d6d9de", LO = "#9599a3", DEEP = "#7c808a";
  // the shell: outline with the top corners cut at an angle
  for (let y = 0; y < H; y++) {
    const cut = y < 4 ? 4 - y : 0, l = cut, r = W - 1 - cut;
    px(OUT, l, y, r - l + 1, 1);
    if (y > 0 && y < H - 1) px(BODY, l + 1, y, r - l - 1, 1);
  }
  px(HI, 5, 1, W - 10, 1); for (let y = 1; y < 4; y++) px(HI, 4 - y + 1, y, 1, 1), px(HI, 1, 4 + y - 1, 1, 1);
  px(HI, 1, 4, 1, H - 6); px(LO, W - 2, 4, 1, H - 6); px(LO, 2, H - 2, W - 4, 1);
  // the label: white, in a dark rim, with a small recess around it
  px(LO, 6, 4, W - 12, 33); px(OUT, 7, 5, W - 14, 31); px("#f6f6f6", 8, 6, W - 16, 29);
  // grip ridges along the bottom, and the little arrow
  for (let gx = 16; gx < W - 16; gx += 3) { px(DEEP, gx, 40, 1, 6); px(HI, gx + 1, 40, 1, 6); }
  px(DEEP, W / 2 - 3, 37, 6, 1); px(DEEP, W / 2 - 2, 38, 4, 1); px(DEEP, W / 2 - 1, 39, 2, 1);
  return c;
}
cartImgs.gba = drawGbaCart();
{ const im = new Image(); im.onload = () => { cartImgs.ds = im; if (table.level !== "home") table.refresh(); }; im.src = "art/cart-ds.png"; }
// A cartridge like the real one for its console (a GBA cartridge, or a DS game card), with the game's
// title on a label in its colours, in a tiny 3x5 pixel font.
const FONT3x5 = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", D: "110101101101110", E: "111100110100111", F: "111100110100100",
  G: "011100101101011", H: "101101111101101", I: "111010010010111", J: "001001001101010", K: "101101110101101", L: "100100100100111",
  M: "101111111101101", N: "110101101101101", O: "010101101101010", P: "110101110100100", Q: "010101101110011", R: "110101110101101",
  S: "011100010001110", T: "111010010010010", U: "101101101101111", V: "101101101101010", W: "101101111111101", X: "101101010101101",
  Y: "101101010010010", Z: "111001010100111", 0: "111101101101111", 1: "010110010010111", 2: "110001010100111", 3: "110001010001110",
  4: "101101111001001", 5: "111100110001110", 6: "011100111101111", 7: "111001010010010", 8: "111101111101111", 9: "111101111001110",
  "-": "000000111000000", "&": "010101010101011", "!": "010010010000010", "'": "010010000000000", ".": "000000000000010", ":": "000010000010000", " ": "000000000000000",
};
const BODY = { Emerald: "#2fae78", Black: "#3a3f4a", "Black 2": "#2b3550", White: "#f2f2f2", "White 2": "#e8eef5" }; // carts that weren't plain grey
function labelLines(title, maxChars) {
  const words = title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9&!'.: -]/g, "").split(/\s+/).filter(Boolean);
  const out = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && (last + " " + w).length <= maxChars) out[out.length - 1] = last + " " + w;
    else out.push(w.slice(0, maxChars));
  }
  return out.slice(0, 3);
}
// cartCanvas: the cartridge at 2x, and where its label picture is (the foil stays off the picture)
function cartArt(kind, hex, title = "", body = null) { return cartCanvas(kind, hex, title, body)?.canvas.toDataURL() || `art/cart-${kind}.png`; }
function cartCanvas(kind, hex, title = "", body = null, art = null) {
  const im = cartImgs[kind];
  if (!im) return null;
  const key = [kind, hex, title, body, art?.src || ""].join("|");
  if (tintCache.has(key)) return tintCache.get(key);
  const c = document.createElement("canvas"), w = (c.width = im.naturalWidth || im.width), h = (c.height = im.naturalHeight || im.height);
  const x = c.getContext("2d"); x.drawImage(im, 0, 0);
  const d = x.getImageData(0, 0, w, h), p = d.data, rgb = (hx) => [1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16));
  // the label: the bright area of the plain cartridge
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
    const i = (y * w + xx) * 4;
    if (p[i + 3] && (p[i] + p[i + 1] + p[i + 2]) / 765 > 0.86) { x0 = Math.min(x0, xx); y0 = Math.min(y0, y); x1 = Math.max(x1, xx); y1 = Math.max(y1, y); }
  }
  if (body) { // a coloured shell, keeping the shading
    const b = rgb(body);
    for (let i = 0; i < p.length; i += 4) {
      if (!p[i + 3]) continue;
      const y = Math.floor(i / 4 / w), xx = (i / 4) % w;
      if (xx >= x0 && xx <= x1 && y >= y0 && y <= y1) continue;
      const L = (p[i] + p[i + 1] + p[i + 2]) / 765, k = Math.min(1.35, L * 1.45);
      p[i] = b[0] * k; p[i + 1] = b[1] * k; p[i + 2] = b[2] * k;
    }
  }
  x.putImageData(d, 0, 0);
  // the label is drawn at twice the cartridge's resolution, so its title can be read on a small card
  const c2 = document.createElement("canvas"); c2.width = w * 2; c2.height = h * 2;
  const x2 = c2.getContext("2d"); x2.imageSmoothingEnabled = false; x2.drawImage(c, 0, 0, w * 2, h * 2);
  let artRect = { x: 0, y: 0, w: 0, h: 0 };
  if (x1 > x0 + 8 && y1 > y0 + 8) {
    const x = x2, [a, b2] = [hex, shade(hex, -0.3)];
    const lx = (x0 + 1) * 2, ly = (y0 + 1) * 2, lw = (x1 - x0 - 1) * 2, lh = (y1 - y0 - 1) * 2;
    // the title band at the bottom of the label: the biggest text that fits (3 or 2 label pixels per font pixel)
    let px = 3, lines = labelLines(title, Math.floor((lw - 4) / 12));
    if (lines.length > 1 || lines.some((t) => t.length * 12 - 3 > lw - 4)) { px = 2; lines = labelLines(title, Math.floor((lw - 4) / 8)).slice(0, 2); }
    const lineH = 6 * px, band = lines.length * lineH + 6;
    // the picture above it: the game's own (DS icon, your picture) or a sunburst in its colours
    artRect = { x: lx, y: ly, w: lw, h: Math.max(8, lh - band) };
    x.fillStyle = b2; x.fillRect(lx, ly, lw, lh);
    const { x: ax, y: ay, w: aw, h: ah } = artRect, cx = ax + aw / 2, cy = ay + ah / 2;
    for (let yy = ay; yy < ay + ah; yy += 2) for (let xx = ax; xx < ax + aw; xx += 2) {
      x.fillStyle = Math.floor((Math.atan2(yy - cy, xx - cx) + Math.PI) / (Math.PI / 6)) % 2 ? a : shade(a, 0.18);
      x.fillRect(xx, yy, 2, 2);
    }
    if (art) {
      x.save(); x.beginPath(); x.rect(ax, ay, aw, ah); x.clip();
      const iw = art.naturalWidth || art.width, ih = art.naturalHeight || art.height;
      // a small icon goes in whole at a whole-number size; a picture fills the space
      const sc = art.dataset?.fit === "contain" ? Math.max(1, Math.floor(Math.min(aw / iw, ah / ih))) : Math.max(aw / iw, ah / ih);
      x.drawImage(art, Math.round(cx - (iw * sc) / 2), Math.round(cy - (ih * sc) / 2), Math.round(iw * sc), Math.round(ih * sc));
      x.restore();
    } else {
      x.fillStyle = "rgba(255,255,255,.55)";
      for (const [u, v] of [[0.15, 0.2], [0.82, 0.3], [0.7, 0.12], [0.25, 0.7]]) x.fillRect(ax + Math.floor(u * aw), ay + Math.floor(v * ah), 2, 2);
    }
    x.fillStyle = "#1b1209"; x.fillRect(lx, ay + ah, lw, 2);
    x.fillStyle = "rgba(255,255,255,.25)"; x.fillRect(lx, ly, lw, 2);
    const top = ay + ah + 4;
    lines.forEach((t, li) => {
      const tw = t.length * 4 * px - px, sx = lx + Math.floor((lw - tw) / 2), sy = top + li * lineH;
      for (let ci = 0; ci < t.length; ci++) {
        const g = FONT3x5[t[ci]] || FONT3x5[" "];
        for (let r = 0; r < 5; r++) for (let q = 0; q < 3; q++) if (g[r * 3 + q] === "1") {
          const gx = sx + (ci * 4 + q) * px, gy = sy + r * px;
          x.fillStyle = "#1b1209"; x.fillRect(gx + 1, gy + 2, px, px);
          x.fillStyle = "#fff8e0"; x.fillRect(gx, gy, px, px);
        }
      }
    });
  }
  const out = { canvas: c2, art: artRect, kind }; tintCache.set(key, out); return out;
}
// the picture on a game's label: yours if you picked one, else a DS game's own icon (read from your file)
const labelArt = new Map();
function artFor(g) {
  if (labelArt.has(g)) return labelArt.get(g);
  labelArt.set(g, null);
  (async () => {
    let url = null, fit = "cover";
    try { url = localStorage.getItem("pl-art-" + g); } catch {}
    if (!url && g === UB) url = "art/unbound.jpg";
    if (!url && isDS(g)) { url = await dsIcon(g).catch(() => null); fit = "contain"; }
    if (!url) return;
    const im = new Image(); im.dataset.fit = fit;
    im.onload = () => { labelArt.set(g, im); table.refresh(); };
    im.src = url;
  })();
  return null;
}
// A DS game's own 32x32 icon: in the banner its header points to (4-bit tiles and a 16-colour palette)
async function dsIcon(g) {
  const key = "pl-icon-" + g;
  try { const u = localStorage.getItem(key); if (u) return u; } catch {}
  const blob = await DSS.getGameBlob(g);
  if (!blob) return null;
  const off = new DataView(await blob.slice(0x68, 0x6c).arrayBuffer()).getUint32(0, true);
  if (!off || off + 0x240 > blob.size) return null;
  const b = new Uint8Array(await blob.slice(off, off + 0x240).arrayBuffer());
  const pal = [];
  for (let i = 0; i < 16; i++) { const v = b[0x220 + i * 2] | (b[0x221 + i * 2] << 8); pal.push([(v & 31) * 255 / 31, ((v >> 5) & 31) * 255 / 31, ((v >> 10) & 31) * 255 / 31]); }
  const c = document.createElement("canvas"); c.width = c.height = 32;
  const x = c.getContext("2d"), d = x.createImageData(32, 32);
  for (let t = 0; t < 16; t++) for (let y = 0; y < 8; y++) for (let xx = 0; xx < 8; xx++) {
    const byte = b[0x20 + t * 32 + y * 4 + (xx >> 1)], n = xx & 1 ? byte >> 4 : byte & 15;
    if (!n) continue;
    const px = ((Math.floor(t / 4) * 8 + y) * 32 + (t % 4) * 8 + xx) * 4;
    d.data.set([...pal[n], 255], px);
  }
  x.putImageData(d, 0, 0);
  const url = c.toDataURL();
  try { localStorage.setItem(key, url); } catch {}
  return url;
}
function shade(hex, f) {
  const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).map((n) => Math.round(f < 0 ? n * (1 + f) : n + (255 - n) * f));
  return "#" + v.map((n) => n.toString(16).padStart(2, "0")).join("");
}
// what a game's card says: whose save it is, and how far along
function gameStats(g) {
  if (isDS(g)) return { lines: [hasSave(g) ? "Has a save" : "New game", "Nintendo DS"] };
  if (!hasSave(g)) return { lines: ["New game", "Tap to start"] };
  try {
    const bytes = M.FS.readFile(SAVES + base(g) + ".sav");
    const fam = g === UB ? "frlg" : hacks[g] ? null : WORLD.FAMILY[identify(g)?.name];
    const p = fam ? WORLD.readProgress(bytes, fam, g === UB) : null;
    if (!p) return { lines: ["Has a save", "GBA"] };
    const time = `${p.hours}h ${String(p.minutes).padStart(2, "0")}m`;
    if (g === UB) return { lines: [p.name || "Trainer", time] };
    return { lines: [p.name || "Trainer", p.champion ? "Champion! " + time : `${p.badges} badge${p.badges === 1 ? "" : "s"} · ${time}`], champion: p.champion };
  } catch { return { lines: ["Has a save", "GBA"] }; }
}
const sortGames = (list) => { const order = REGIONS.flatMap((r) => r.order); return list.sort((a, b) => order.indexOf(identify(a)?.name) - order.indexOf(identify(b)?.name) || pretty(a).localeCompare(pretty(b))); };
function gameCard(g) {
  const id = identify(g), nm = hacks[g] ? hacks[g].name : g === UB ? "Unbound" : id?.name || pretty(g), ds = isDS(g);
  const col = GAME_COLORS[id?.name] && !isHack(g) ? GAME_COLORS[id.name] : isHack(g) ? HACK_COLORS[Math.floor((nm.charCodeAt(0) || 0) % HACK_COLORS.length)] : ["#5a6b7d", "#435263"];
  const st = gameStats(g);
  return {
    key: "g-" + g, title: nm, lines: st.lines, win: col, foil: st.champion ? "rainbow" : "soft",
    cart: cartCanvas(ds ? "ds" : "gba", col[0], nm, isHack(g) ? null : BODY[id?.name] || null, artFor(g)),
    art: g === UB ? "art/unbound.jpg" : cartArt(ds ? "ds" : "gba", col[0], nm), artFit: g === UB,
    tap: () => (g === UB ? $("#ubBtn").click() : startGame(g)), hold: () => gameMenu(g),
  };
}
const addCard = (key, title, lines, tap) => ({ key, title, lines, ghost: true, win: ["#2c5e3a", "#24502f"], tap });
const plural = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
function tableLevel(key) {
  const games = M ? allGames() : [];
  const hackList = games.filter(isHack), classics = games.filter((g) => !isHack(g));
  const gba = classics.filter((g) => !isDS(g)), ds = classics.filter(isDS);
  const fb = $("#friendsBadge");
  if (key === "home") return { title: "Your table", hint: "", cards: [
    { key: "hacks", title: "ROM hacks", lines: [plural(hackList.length, "game"), "GBA & DS"], art: "art/card-hacks.png", win: ["#5b2a9c", "#43206f"], foil: "rainbow", tap: () => table.show("hacks") },
    { key: "classics", title: "Classics", lines: [plural(classics.length, "game"), "The originals"], art: "art/card-classics.png", win: ["#3a7bd5", "#2a5fb0"], tap: () => table.show("classics") },
    { key: "friends", title: "Friends", lines: ["Trade, battle", "and show off"], art: "art/card-friends.png", win: ["#2f9e8f", "#227a6e"], badge: fb.hidden ? "" : fb.textContent, tap: () => $("#friendsBtn").click() },
  ] };
  if (key === "classics") return { title: "Classics", back: "home", cards: [
    { key: "c-gba", title: "GBA", lines: [plural(gba.length, "game"), "Game Boy Advance"], art: "art/card-gba.png", win: ["#6b4bc4", "#5238a0"], tap: () => table.show("gba") },
    { key: "c-ds", title: "DS", lines: [plural(ds.length, "game"), "Nintendo DS"], art: "art/card-ds.png", win: ["#7d8796", "#5f6877"], tap: () => table.show("ds") },
  ] };
  if (key === "gba" || key === "ds") {
    const list = sortGames(key === "gba" ? gba : ds);
    return { title: key === "gba" ? "Game Boy Advance" : "Nintendo DS", back: "classics", hint: list.length ? "Tap to play. Press and hold for its options." : "Add your own games: they stay on this phone.",
      cards: [...list.map(gameCard), addCard("add-" + key, "Add game", ["Your own", "game file"], () => $("#addGameBtn").click())] };
  }
  if (key === "hacks") {
    const ubCard = exists(GAMES + UB) ? gameCard(UB) : { key: "g-ub", title: "Unbound", lines: ["Set up once", "with FireRed"], art: "art/unbound.jpg", artFit: true, win: ["#5b2a9c", "#43206f"], foil: "soft",
      cart: cartCanvas("gba", "#5b2a9c", "Unbound", null, artFor(UB)), tap: () => $("#ubBtn").click() };
    return { title: "ROM hacks", back: "home", hint: "Fan-made games, built on this phone from your own game and the hack's patch. Press and hold a card for its options.",
      cards: [ubCard, ...sortGames(hackList.filter((g) => g !== UB)).map(gameCard), ...RECOMMENDED.filter((r) => !recAdded(r.id)).map(recCard), addCard("add-hack", "Add a hack", ["GBA or DS:", "patch + game"], () => openHackAdd())] };
  }
  return null;
}
const table = createCardTable($("#table"), { levels: tableLevel, active: () => !mode && $("#home").classList.contains("active"), haptic });
document.documentElement.style.setProperty("--felt", `url(${feltDataURL()})`);
table.show("home");
// draw the pixel controller while you're on the home screen, so it's ready when a game starts
(window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => { if (ctrlStyle === "pixel") pixelSkin(...playArea()).catch((e) => console.warn("controller", e)); }, { timeout: 4000 });
$("#mapBtn").onclick = () => $("#startBtn").onclick();
// Settings: games, saves, skins and options, one tab at a time
function openSettings(tab = "games") {
  show("settings");
  $$("#settings .stabs button").forEach((b) => b.classList.toggle("on", b.dataset.stab === tab));
  $$("#settings .stab").forEach((d) => (d.hidden = d.dataset.stab !== tab));
}
$("#setBtn").onclick = () => openSettings();
$$("#settings .stabs button").forEach((b) => (b.onclick = () => { haptic("tap"); openSettings(b.dataset.stab); }));
$("#linkBtn").onclick = () => {
  if (!friends) return toast("Still starting up. Try again in a moment.");
  friends.popup({ title: "Link cable", text: "Trade and battle, like plugging in a real link cable. FireRed and LeafGreen link from the Cable Club (2F of any Pokémon Center), and so do Ruby, Sapphire and Emerald.",
    options: [["On this device", () => $("#linkLocalBtn").click(), "primary"], ["Online with a friend", () => $("#linkOnlineBtn").click()], ["Not now", () => {}]] });
};

// ---------- add a ROM hack ----------
// Recommended hacks: a card each until you've added it. Pocket Link doesn't download anything: the card
// says which game the hack needs and where its creators share the patch.
const RECOMMENDED = [
  { id: "boundless-black-2", name: "Boundless Black 2", sys: "DS", base: "Black 2", codes: ["IRE"], color: "#2b3550",
    about: "A fan-made Nintendo DS hack of Pokémon Black 2.",
    needs: "your own Pokémon Black 2 (Nintendo DS), backed up from your cartridge. Its creators say which exact copy the patch needs: if yours is different, Pocket Link says so instead of making a broken game.",
    where: "Get the patch from the hack's own page or Discord. Don't use “pre-patched” game downloads. Black 2 is a big game (512 MB), so building it takes a few minutes: keep the screen on." },
  { id: "radical-red", name: "Radical Red", sys: "GBA", base: "FireRed", codes: ["BPRE"], color: "#c0392b",
    about: "A tougher take on FireRed, with Pokémon and moves from later games.",
    needs: "your own Pokémon FireRed (US, version 1.0), backed up from your cartridge.",
    where: "Get the .ups patch from the hack's official PokéCommunity thread.", url: "https://www.pokecommunity.com/threads/437688/" },
];
const recAdded = (id) => Object.values(hacks).some((h) => h.rec === id);
function recCard(r) {
  return { key: "rec-" + r.id, title: r.name, lines: ["Recommended", `Needs ${r.base}`], win: [r.color, shade(r.color, -0.3)], foil: "soft", rec: true,
    cart: cartCanvas(r.sys === "DS" ? "ds" : "gba", r.color, r.name, r.sys === "DS" ? BODY["Black 2"] : null),
    art: cartArt(r.sys === "DS" ? "ds" : "gba", r.color, r.name), tap: () => openHackAdd(r) };
}
const hk = { patch: null, patchName: "", file: null, fileName: "", busy: false, rec: null };
function openHackAdd(rec) {
  hk.rec = rec?.id ? rec : null;
  show("hackadd");
  const box = $("#hkRec");
  box.hidden = !hk.rec;
  if (hk.rec) {
    box.replaceChildren();
    const h = document.createElement("h2"); h.textContent = rec.name;
    const mk = (label, text) => { const p = document.createElement("p"); p.className = "hint"; const b = document.createElement("b"); b.textContent = label; p.append(b, " " + text); return p; };
    box.append(h, mk("What it is:", rec.about), mk("You need:", rec.needs), mk("The patch:", rec.where));
    if (rec.url) { const a = document.createElement("a"); a.href = rec.url; a.target = "_blank"; a.rel = "noopener"; a.className = "btn"; a.textContent = "Open the official page"; const row = document.createElement("div"); row.className = "row"; row.append(a); box.append(row); }
    $("#hkName").value = rec.name;
    $("#hkReadyName").value = rec.name;
  }
  const sel = $("#hkBase");
  sel.innerHTML = '<option value="">Pick the game it patches…</option>';
  const fits = (g) => hk.rec && hk.rec.codes.some((c) => (identify(g)?.code || "").startsWith(c));
  const list = sortGames(allGames().filter((x) => !isHack(x))).sort((a, b) => fits(b) - fits(a));
  for (const g of list) { const o = document.createElement("option"); o.value = g; o.textContent = pretty(g) + (isDS(g) ? " (DS)" : ""); sel.append(o); }
  const best = list.find(fits);
  if (best) sel.value = best;
  hkRender();
}
function hkRender() {
  $("#hkPatchInfo").textContent = hk.patch ? "✓ " + hk.patchName : "";
  $("#hkBaseInfo").textContent = hk.file ? "✓ " + hk.fileName : "";
  $("#hkBase").disabled = !!hk.file;
  $("#hkBuild").disabled = hk.busy || !hk.patch || !(hk.file || $("#hkBase").value) || !$("#hkName").value.trim();
}
$("#hkBase").onchange = $("#hkName").oninput = hkRender;
$("#hkPatchBtn").onclick = () => $("#hkPatchInput").click();
$("#hkPatchInput").onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    let bytes;
    try { bytes = await gbaFromFile(f, (n) => /\.(ups|bps|ips|xdelta|vcdiff)$/i.test(n)); }
    catch { e.target.value = ""; return toast("Couldn't find a patch file in that. Unzip it and pick the patch inside.", 5000); }
    e.target.value = "";
    if (!patchKind(bytes)) return toast("That isn't a patch Pocket Link can read (.ups, .bps, .ips or .xdelta).", 4500);
    hk.patch = bytes; hk.patchName = f.name;
    if (!$("#hkName").value.trim()) $("#hkName").value = base(f.name).replace(/[_]+/g, " ").replace(/\s*\((patch|ups|bps|ips|xdelta)\)\s*/ig, " ").trim().slice(0, 32);
    hkRender();
  } catch (err) { console.error(err); e.target.value = ""; toast("Couldn't open that file: " + (err?.message || err), 5000); }
};
$("#hkBaseBtn").onclick = () => $("#hkBaseInput").click();
$("#hkBaseInput").onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    const bytes = await gbaFromFile(f, (n) => /\.(gba|nds)$/i.test(n));
    e.target.value = "";
    const kind = sniff(bytes) || (/\.nds$/i.test(f.name) ? "nds" : null);
    if (kind !== "gba" && kind !== "nds") return toast("That isn't a GBA or DS game file.", 4000);
    hk.file = new Blob([bytes]); hk.fileName = f.name;
    hkRender();
  } catch (err) { console.error(err); e.target.value = ""; toast(err instanceof ArchiveError ? err.message : "Couldn't open that file: " + (err?.message || err), 5000); }
};
// a file name for the new game that isn't taken yet
function hackFile(name, ext) {
  const b = safeName(name).replace(/\.+$/, "") || "ROM hack";
  let f = b + ext, i = 2;
  while (allGames().includes(f) || f === UB) f = `${b} (${i++})${ext}`;
  return f;
}
async function storeHack(name, blob, from, rec) {
  const head = new Uint8Array(await blob.slice(0, 0x400).arrayBuffer());
  const ds = DSS.looksLikeDS(head), gba = !ds && sniff(head) === "gba";
  if (!ds && !gba) throw new PatchError("The result isn't a GBA or DS game. Check the patch is for the game you picked.");
  const file = hackFile(name, ds ? ".nds" : ".gba");
  hacks[file] = { name, base: from || "", ...(rec ? { rec } : {}) }; saveHacks();
  idCache.delete(file); mixedReady.delete(file);
  if (ds) { const meta = await DSS.putGameBlob(file, blob); dsGames.set(file, meta); }
  else { M.FS.writeFile(GAMES + file, new Uint8Array(await blob.arrayBuffer())); await sync(true); }
  refreshLists();
  return file;
}
$("#hkBuild").onclick = async () => {
  if (hk.busy) return;
  const name = $("#hkName").value.trim().slice(0, 32), g = $("#hkBase").value;
  hk.busy = true; hkRender();
  const say = (t) => ($("#hkStatus").textContent = t);
  let lock = null, sink;
  try { lock = await navigator.wakeLock?.request("screen"); } catch {}
  try {
    say("Building… 0%");
    const src = hk.file || (isDS(g) ? await DSS.getGameBlob(g) : new Blob([M.FS.readFile(GAMES + g)]));
    if (!src) throw new Error("couldn't find that game on this phone");
    const dsSrc = DSS.looksLikeDS(new Uint8Array(await src.slice(0, 0x400).arrayBuffer()));
    sink = dsSrc ? DSS.partSink("hack") : undefined; // a DS game is built in pieces on storage, not in memory
    if (sink) await sink.clear();
    const res = await applyPatch(hk.patch, src, (f) => say(`Building… ${Math.floor(f * 100)}%`), sink);
    if (res.sourceOk === false) throw new PatchError("That isn't the exact game this patch was made for (its checksum is different), so the hack would be broken. Check the hack's page for which game and version it needs.");
    if (res.mismatches) throw new PatchError("The result doesn't match what the patch expects. The patch file may be damaged: download it again from the hack's page.");
    say("Saving it on this phone…");
    const file = await storeHack(name, res.blob, hk.file ? hk.fileName : pretty(g), hk.rec?.id);
    hk.patch = hk.file = null; hk.rec = null; hk.patchName = hk.fileName = ""; $("#hkName").value = "";
    say("");
    toast(`Done! ${name} is on your table.`, 4000);
    show("home"); table.show("hacks");
    if (isDS(file)) warnIfDamaged(file, `Done! ${name} is on your table.`);
  } catch (e) {
    console.error(e);
    say(e instanceof PatchError ? e.message : "Couldn't build it: " + (e?.message || e));
  } finally { sink?.clear().catch(() => {}); lock?.release().catch(() => {}); hk.busy = false; hkRender(); }
};
// a hack that's already patched: added like any game, then kept with the ROM hacks
let addAsHack = null;
$("#hkReadyBtn").onclick = () => { addAsHack = { name: $("#hkReadyName").value.trim().slice(0, 32), rec: hk.rec?.id }; $("#romInput").click(); };
function markHack(file) {
  if (!addAsHack) return;
  const name = addAsHack.name || base(file).replace(/[_]+/g, " ").slice(0, 32), rec = addAsHack.rec;
  addAsHack = null; hk.rec = null; $("#hkReadyName").value = "";
  hacks[file] = { name, base: "", ...(rec ? { rec } : {}) }; saveHacks(); idCache.delete(file); mixedReady.delete(file);
  show("home"); table.show("hacks");
}

function refreshLists() {
  try { ubRender(); } catch {}
  try { renderSkins(); } catch {}
  if (!M) return;
  const gba = ls(GAMES).sort(), games = allGames().sort();
  const gl = $("#gameList");
  gl.innerHTML = "";
  if (!games.length) gl.innerHTML = '<li class="empty">No games yet. Tap “Add game”.</li>';
  const order = REGIONS.flatMap((r) => r.order);
  const groups = [["ROM hacks", []], ...REGIONS.map((r) => [r.id, []]), ["Other games", []]];
  for (const g of games) {
    if (isHack(g)) { groups[0][1].push(g); continue; }
    const i = REGIONS.findIndex((r) => r.id === identify(g)?.region);
    groups[i < 0 ? groups.length - 1 : i + 1][1].push(g);
  }
  for (const [title, list] of groups) {
    if (!list.length) continue;
    list.sort((a, b) => order.indexOf(identify(a)?.name) - order.indexOf(identify(b)?.name));
    const h = document.createElement("li"); h.className = "group"; h.textContent = title; gl.append(h);
    for (const g of list) {
      const li = document.createElement("li");
      li.innerHTML = `<span class="name"><b></b><small></small></span><button class="btn small primary">Play</button><button class="btn small" title="More" aria-label="More">⋯</button>`;
      const info = identify(g);
      li.querySelector(".name b").textContent = info?.name ? "Pokémon " + info.name : pretty(g);
      li.querySelector(".name small").textContent = (isDS(g) ? "Nintendo DS · " : "") + (hasSave(g) ? "Has a save file on this phone" : "No save yet: starts a new game");
      li.children[1].onclick = () => startGame(g);
      li.children[2].onclick = () => gameMenu(g);
      gl.append(li);
    }
  }
  renderRegions(games);
  table.refresh();
  // the setup guide folds away once there's a game to play
  $("#needBox").open = false;
  const saves = ls(SAVES).filter((s) => /\.(sav|srm)$/i.test(s)).sort();
  const sl = $("#saveList");
  sl.innerHTML = "";
  if (!saves.length) sl.innerHTML = '<li class="empty">Saves appear here after you save in a game.</li>';
  if (dsSaves.size && !saves.length) sl.innerHTML = "";
  for (const g of [...dsSaves].sort()) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="name"></span><button class="btn small">Export</button><button class="btn small danger">Delete</button>`;
    li.querySelector(".name").textContent = base(g) + ".sav (DS)";
    li.children[1].onclick = async () => { const b = await DSS.getSave(g); if (b) download(b, base(g) + ".sav"); };
    li.children[2].onclick = async () => {
      if (!confirm(`Delete the DS save for “${pretty(g)}”? Export it first if you might want it back.`)) return;
      await DSS.deleteSave(g); dsSaves.delete(g); refreshLists();
    };
    sl.append(li);
  }
  for (const s of saves) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="name"></span><button class="btn small">Export</button><button class="btn small danger">Delete</button>`;
    li.querySelector(".name").textContent = s;
    li.children[1].onclick = () => download(M.FS.readFile(SAVES + s), s);
    li.children[2].onclick = () => {
      if (!confirm(`Delete the save “${s}”? Export it first if you might want it back.`)) return;
      M.FS.unlink(SAVES + s); sync(true); refreshLists();
    };
    sl.append(li);
  }
  fillGameSelects(gba, saves);
  renderNeed(games);
}

function fillGameSelects(games, saves) {
  const opt = (v, t) => { const o = document.createElement("option"); o.value = v; o.textContent = t; return o; };
  for (const id of ["#l1Game", "#l2Game", "#h1Game", "#h2Game"]) {
    const sel = $(id), prev = sel.value;
    sel.innerHTML = "";
    games.forEach((g) => sel.append(opt(g, pretty(g))));
    if (games.includes(prev)) sel.value = prev;
  }
  // Player 2 defaults to the second game if there is one (e.g. FireRed + LeafGreen)
  if (games.length > 1 && $("#l2Game").value === $("#l1Game").value) $("#l2Game").selectedIndex = 1;
  if (games.length > 1 && $("#h2Game").value === $("#h1Game").value) $("#h2Game").selectedIndex = 1;
  for (const id of ["#l1Save", "#l2Save", "#h1Save"]) fillSaveSelect($(id), saves, id);
  const js = $("#joinSave"), prev = js.value;
  js.innerHTML = "";
  js.append(opt("", "Start a fresh save"));
  saves.forEach((s) => js.append(opt(s, s)));
  if (saves.includes(prev)) js.value = prev; else if (saves.length) js.selectedIndex = 1;
}

function fillSaveSelect(sel, saves, id) {
  const gameSel = { "#l1Save": "#l1Game", "#l2Save": "#l2Game", "#h1Save": "#h1Game" }[id];
  const game = $(gameSel).value;
  const prev = sel.value;
  sel.innerHTML = "";
  const add = (v, t) => { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.append(o); };
  const main = game ? base(game) + ".sav" : "";
  if (main) add(main, `${main}${saves.includes(main) ? "" : " (new)"}`);
  const p2 = game ? base(game) + " (P2).sav" : "";
  if (p2 && id === "#l2Save") add(p2, `${p2}${saves.includes(p2) ? "" : " (new)"}`);
  saves.filter((s) => s !== main && s !== p2).forEach((s) => add(s, s));
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  else if (id === "#l2Save" && $("#l1Game").value === game) sel.value = p2; // same game twice: P2 gets its own save
}
["#l1Game", "#l2Game", "#h1Game"].forEach((id) => $(id).addEventListener("change", () => {
  const saves = ls(SAVES);
  fillSaveSelect($(id.replace("Game", "Save")), saves, id.replace("Game", "Save"));
  if (id === "#l1Game") fillSaveSelect($("#l2Save"), saves, "#l2Save");
}));

// Pull the game out of a .zip (stored or deflate) using the browser's own decompressor.
async function unzipGame(bytes, want = (n) => /\.(gba|gbc|gb|nds)$/i.test(n)) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip");
  let p = dv.getUint32(eocd + 16, true);
  const count = dv.getUint16(eocd + 10, true);
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (!want(name) || name.startsWith("__MACOSX")) continue;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + csize);
    if (method === 0) return { name: name.split("/").pop(), bytes: new Uint8Array(data) };
    if (method !== 8 || typeof DecompressionStream === "undefined") throw new Error("unsupported zip");
    const out = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
    return { name: name.split("/").pop(), bytes: new Uint8Array(out) };
  }
  throw new Error("no game in zip");
}

// Unpacks a .7z without holding it in memory. A DS game goes straight into storage, in pieces;
// anything else (a GBA game, a patch) comes back as bytes.
const isGameName = (n) => /\.(gba|gbc|gb|nds)$/i.test(n);
async function open7z(file, want, onProgress) {
  const sink = DSS.partSink("x7");
  await sink.clear();
  try {
    let last = -1;
    const r = await extract7z(file, want, sink, (f) => { const pc = Math.floor(f * 100); if (pc !== last) { last = pc; onProgress?.(pc); } });
    const blob = await sink.blob();
    const head = new Uint8Array(await blob.slice(0, 0x400).arrayBuffer());
    if (DSS.looksLikeDS(head)) {
      let name = safeName(r.name);
      if (!/\.nds$/i.test(name)) name = base(name) + ".nds";
      const meta = await DSS.putGameBlob(name, blob);
      dsGames.set(name, meta); idCache.delete(name);
      refreshLists();
      return { name, ds: true };
    }
    return { name: r.name, bytes: new Uint8Array(await blob.arrayBuffer()) };
  } finally {
    sink.clear().catch(() => {});
  }
}
// a DS game whose file doesn't match its own header freezes (usually on a white screen): say so now
async function warnIfDamaged(name, okMsg) {
  const blob = await DSS.getGameBlob(name).catch(() => null);
  const problems = blob ? await DSS.checkDS(blob).catch(() => []) : [];
  if (!problems.length) return toast(okMsg, 3000);
  toast(`Added ${pretty(name)}, but the file is damaged: ${problems.join("; ")}. It will probably freeze on a white screen. Use a clean copy from your own cartridge.`, 9000);
}
const head8 = async (f) => new Uint8Array(await f.slice(0, 8).arrayBuffer());
const is7zFile = async (f) => is7z(await head8(f).catch(() => new Uint8Array(0)));

$("#addGameBtn").onclick = () => { addAsHack = null; $("#romInput").click(); };
$("#romInput").addEventListener("cancel", () => (addAsHack = null));
// What kind of file is this, judged by its bytes (some phone pickers drop or change the file name).
function sniff(bytes) {
  if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "zip";
  if (DSS.looksLikeDS(bytes)) return "nds";
  if (bytes.length > 0xc0 && bytes[0xb2] === 0x96) return "gba"; // fixed value in every GBA cartridge header
  if (bytes.length > 0x150 && bytes[0x104] === 0xce && bytes[0x105] === 0xed) return "gb"; // Game Boy logo start
  return null;
}
$("#romInput").onchange = async (e) => {
  const input = e.target, f = input.files && input.files[0];
  if (!f) { addAsHack = null; return; }
  if (!M) { input.value = ""; return toast("Still starting up. Try again in a moment.", 3000); }
  toast("Adding game…", 20000);
  try {
    let bytes, name = f.name || "game";
    if (is7z(await head8(f))) {
      // unpack before clearing the picker: on some iPhones clearing it first loses the file
      let lock = null;
      try { lock = await navigator.wakeLock?.request("screen"); } catch {}
      toast("Unpacking the .7z… 0%", 600000);
      const r = await open7z(f, isGameName, (pc) => toast(`Unpacking the .7z… ${pc}%. Keep this screen open.`, 600000)).finally(() => lock?.release().catch(() => {}));
      input.value = "";
      if (r.ds) { markHack(r.name); return warnIfDamaged(r.name, "Added " + pretty(r.name)); }
      ({ name, bytes } = r);
    } else {
      // read before clearing the picker: on some iPhones clearing it first loses the file
      bytes = await readFile(f);
      input.value = "";
    }
    let kind = sniff(bytes) || (/\.gba$/i.test(name) ? "gba" : /\.gbc?$/i.test(name) ? "gb" : /\.nds$/i.test(name) ? "nds" : null);
    if (kind === "zip") {
      ({ name, bytes } = await unzipGame(bytes));
      kind = sniff(bytes) || "gba";
    }
    if (!kind) return toast("That doesn't look like a GBA or DS game file (.gba, .nds, or a .zip or .7z with one inside).", 4000);
    name = safeName(name.split("/").pop());
    if (kind === "nds") {
      if (!/\.nds$/i.test(name)) name = base(name) + ".nds";
      toast("Saving the DS game on this phone…", 60000);
      const meta = await DSS.putGame(name, bytes);
      bytes = null;
      dsGames.set(name, meta); idCache.delete(name);
      markHack(name);
      if (await progress?.adopt(name).catch(() => false)) dsSaves.add(name);
      refreshLists();
      return warnIfDamaged(name, "Added " + pretty(name));
    }
    if (!/\.(gba|gbc|gb)$/i.test(name)) name = base(name) + (kind === "gb" ? ".gb" : ".gba");
    idCache.delete(name); mixedReady.delete(name);
    M.FS.writeFile(GAMES + name, bytes);
    markHack(name);
    await sync(true);
    const adopted = await progress?.adopt(name).catch(() => false);
    refreshLists();
    toast("Added " + pretty(name) + (adopted ? ", with the save from your other device" : ""), 3000);
  } catch (err) {
    console.error(err);
    input.value = "";
    toast(err instanceof ArchiveError ? err.message : err && /zip/.test(err.message) ? "Couldn't open that zip. Try unzipping it first and adding the .gba." : "Couldn't add that file: " + (err?.message || err), 5000);
  }
};
$("#importSaveBtn").onclick = () => $("#saveInput").click();
$("#saveInput").onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  if (!M) { e.target.value = ""; return toast("Still starting up. Try again in a moment.", 3000); }
  const saveBytes = await readFile(f).catch((err) => { toast("Couldn't read that file: " + err.message, 4000); return null; });
  e.target.value = "";
  if (!saveBytes) return;
  let name = safeName(f.name).replace(/\.(srm|dsv)$/i, ".sav");
  if (!/\.sav$/i.test(name)) name += ".sav";
  // attach the save to a game so it loads automatically
  const put = async (g) => {
    if (g && isDS(g)) { await DSS.putSave(g, saveBytes); dsSaves.add(g); refreshLists(); return toast("Imported a save for " + pretty(g)); }
    if (g) name = base(g) + ".sav";
    if (exists(SAVES + name)) M.FS.writeFile(SAVES + name + ".bak", M.FS.readFile(SAVES + name));
    M.FS.writeFile(SAVES + name, saveBytes);
    await sync(true); refreshLists(); toast("Imported a save for " + (g ? pretty(g) : name));
  };
  const games = sortGames(allGames());
  if (!games.length) return put(null);
  choose("Which game is this save for?", `“${f.name}”. The save that's there now is kept as a backup.`,
    [...games.map((g) => [pretty(g) + (isDS(g) ? " (DS)" : ""), () => put(g)]), ["Keep it as " + name, () => put(null)]]);
};
// a pixel pop-up with choices (falls back to the browser's own boxes before Friends has started)
function choose(title, text, options) {
  if (friends?.popup) return friends.popup({ title, text, options });
  const pick = prompt(title + "\n" + options.map((o, i) => `${i + 1}. ${o[0]}`).join("\n"), "");
  options[parseInt(pick, 10) - 1]?.[1]();
}
function sure(title, text, yes, fn) { choose(title, text, [[yes, fn, "danger"], ["Cancel", () => {}]]); }
// your own picture for a game's label: made small and pixelated, so it sits right on the cartridge
let artTarget = null;
$("#artInput").onchange = async (e) => {
  const f = e.target.files?.[0], g = artTarget;
  e.target.value = ""; artTarget = null;
  if (!f || !g) return;
  try {
    const bmp = await createImageBitmap(f);
    const c = document.createElement("canvas"); c.width = 56; c.height = 40;
    const x = c.getContext("2d"), sc = Math.max(56 / bmp.width, 40 / bmp.height);
    x.drawImage(bmp, (56 - bmp.width * sc) / 2, (40 - bmp.height * sc) / 2, bmp.width * sc, bmp.height * sc);
    localStorage.setItem("pl-art-" + g, c.toDataURL());
    labelArt.delete(g); refreshLists();
    toast("New label for " + pretty(g), 2500);
  } catch (err) { console.error(err); toast("Couldn't use that picture: " + (err?.message || err), 4000); }
};
// a game's options: from its card (press and hold) or the ⋯ in Settings
async function gameMenu(g) {
  const name = pretty(g), st = gameStats(g);
  const exportSave = async () => {
    const b = isDS(g) ? await DSS.getSave(g) : exists(SAVES + base(g) + ".sav") ? M.FS.readFile(SAVES + base(g) + ".sav") : null;
    if (!b) return toast("No save for this game yet");
    download(b, base(g) + ".sav");
    toast("Saved " + base(g) + ".sav. To carry on in Delta: hold the game there, Import Save File.", 5000);
  };
  const remove = () => sure(`Remove ${name}?`, "The game file goes from this phone. Your save stays, so adding the game again carries on where you were.", "Remove", async () => {
    if (isDS(g)) { await DSS.deleteGame(g); dsGames.delete(g); }
    else { M.FS.unlink(GAMES + g); if (g === UB) ubNames = undefined; mixedReady.delete(g); try { M.FS.unlink("/mixed/" + g); } catch {} sync(true); }
    delete hacks[g]; saveHacks(); idCache.delete(g); refreshLists();
    toast("Removed " + name);
  });
  let custom = false; try { custom = !!localStorage.getItem("pl-art-" + g); } catch {}
  choose(name, st.lines.filter(Boolean).join(" · "), [
    ["Play", () => (g === UB ? $("#ubBtn").click() : startGame(g)), "primary"],
    ["Change label picture", () => { artTarget = g; $("#artInput").click(); }],
    ...(custom ? [["Use the plain label", () => { try { localStorage.removeItem("pl-art-" + g); } catch {} labelArt.delete(g); refreshLists(); }]] : []),
    ["Export save", exportSave],
    ["Remove from this phone", remove],
    ["Cancel", () => {}],
  ]);
}

// ---------- input ----------
// Each linked GBA keeps its own button state, so to press a button on a given player
// we briefly make that player active, press, and switch back. All of it happens inside
// one JS task, before the next drawn frame.
let activePlayer = 1;
function setActive(p) { activePlayer = p; M.linkLocalSetActivePlayer(p); }
const DS_INDEX = { b: 0, y: 1, select: 2, start: 3, up: 4, down: 5, left: 6, right: 7, a: 8, x: 9, l: 10, r: 11 };
function press(btn, down, player) {
  if (mode === "ds") { try { dsFrame()?.DS?.press(DS_INDEX[btn], down); } catch {} return; }
  if (!btn || btn === "x" || btn === "y") return;
  if (!M) return;
  if (mode === "guest") return guestSend({ t: "k", b: btn, d: down ? 1 : 0 });
  const linked = mode === "turns" || mode === "split" || mode === "host";
  if (linked && player && player !== activePlayer) {
    const cur = activePlayer;
    M.linkLocalSetActivePlayer(player);
    down ? M.buttonPress(btn) : M.buttonUnpress(btn);
    M.linkLocalSetActivePlayer(cur);
  } else {
    down ? M.buttonPress(btn) : M.buttonUnpress(btn);
  }
}
function releaseAll(player) { BUTTONS.forEach((b) => press(b, false, player)); }

let audioKicked = false;
function kickAudio() {
  if (mode === "ds") { try { dsFrame()?.DS?.resumeAudio(); } catch {} return; }
  if (!M || !mode || mode === "guest") return;
  if (!audioKicked) { audioKicked = true; try { M.resumeAudio(); } catch {} }
  resumeCtx();
}
// iOS only lets audio start (or restart after the app was in the background) from a tap, so retry on every tap.
function resumeCtx() { const ctx = M?.SDL2?.audioContext; if (ctx && ctx.state !== "running" && !muted) ctx.resume().catch(() => {}); }
for (const ev of ["pointerup", "touchend", "click", "keydown"]) addEventListener(ev, () => { if (mode && mode !== "guest") resumeCtx(); }, true);

// Build an on-screen gamepad. `player` is which linked GBA it drives (or null for the active one).
function buildPad(el, player, ds) {
  el.innerHTML = `
    <div class="abwell"></div><div class="grille"><i></i><i></i><i></i><i></i><i></i><i></i></div>
    ${ds ? '<div class="b X" data-b="x">X</div><div class="b Y" data-b="y">Y</div>' : ""}
    <div class="dpad"><i class="h"></i><i class="v"></i><em class="u"></em><em class="d"></em><em class="l"></em><em class="r"></em><b class="knob"></b></div>
    <div class="b L" data-b="l">L</div><div class="b R" data-b="r">R</div>
    <div class="b B" data-b="b">B</div><div class="b A" data-b="a">A</div>
    <div class="b SEL" data-b="select" data-label="SELECT"></div><div class="b STA" data-b="start" data-label="START"></div>`;
  const held = new Map(); // pointerId -> button
  for (const b of el.querySelectorAll(".b")) {
    const name = b.dataset.b;
    const down = (e) => { e.preventDefault(); kickAudio(); b.setPointerCapture?.(e.pointerId); held.set(e.pointerId, name); b.classList.add("down"); press(name, true, player); vibrate(); };
    const up = (e) => { if (held.get(e.pointerId) !== name) return; held.delete(e.pointerId); if (![...held.values()].includes(name)) { b.classList.remove("down"); press(name, false, player); } };
    b.addEventListener("pointerdown", down);
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
  }
  // D-pad: one pad, direction from the touch angle, slides between directions, allows diagonals
  const dp = el.querySelector(".dpad");
  const ems = { up: dp.querySelector(".u"), down: dp.querySelector(".d"), left: dp.querySelector(".l"), right: dp.querySelector(".r") };
  let cur = new Set(), pid = null;
  const setDirs = (next) => {
    for (const d of cur) if (!next.has(d)) { press(d, false, player); ems[d].classList.remove("on"); }
    for (const d of next) if (!cur.has(d)) { press(d, true, player); ems[d].classList.add("on"); }
    if (next.size && [...next].some((d) => !cur.has(d))) vibrate(cur.size ? "dir" : "tap");
    cur = next;
  };
  const dirsAt = (e) => {
    const r = dp.getBoundingClientRect();
    // the pad may be rotated 180° (face-to-face seat); flip the reading to match
    let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    if (el.closest(".seat.p2") && getComputedStyle(el.closest(".seat")).transform !== "none") { dx = -dx; dy = -dy; }
    const s = new Set();
    if (Math.hypot(dx, dy) < r.width * 0.12) return s;
    const a = (Math.atan2(dy, dx) * 180) / Math.PI; // -180..180, 0 = right, 90 = down
    if (a > -67.5 && a < 67.5) s.add("right");
    if (a > 112.5 || a < -112.5) s.add("left");
    if (a > 22.5 && a < 157.5) s.add("down");
    if (a < -22.5 && a > -157.5) s.add("up");
    return s;
  };
  // the joystick knob (full-screen controls) follows your thumb
  const knob = (e) => {
    if (!e) { dp.style.setProperty("--kx", "0px"); dp.style.setProperty("--ky", "0px"); return; }
    const r = dp.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const max = r.width * 0.28, d = Math.hypot(dx, dy) || 1, k = Math.min(1, max / d);
    dp.style.setProperty("--kx", dx * k + "px"); dp.style.setProperty("--ky", dy * k + "px");
  };
  dp.addEventListener("pointerdown", (e) => { e.preventDefault(); kickAudio(); pid = e.pointerId; dp.setPointerCapture?.(pid); setDirs(dirsAt(e)); knob(e); });
  dp.addEventListener("pointermove", (e) => { if (e.pointerId === pid) { setDirs(dirsAt(e)); knob(e); } });
  const end = (e) => { if (e.pointerId === pid) { pid = null; setDirs(new Set()); knob(null); } };
  dp.addEventListener("pointerup", end);
  dp.addEventListener("pointercancel", end);
  el.addEventListener("contextmenu", (e) => e.preventDefault());
}
buildPad($("#mainPad"), null);
buildPad($("#pad1"), 1);
buildPad($("#pad2"), 2);
buildPad($("#guestPad"), null);
buildPad($("#dsPad"), null, true);

const KEYMAP = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", KeyX: "a", KeyZ: "b", KeyA: "l", KeyS: "r", Enter: "start", Backspace: "select", ShiftRight: "select", KeyD: "x", KeyC: "y" };
const KEYMAP_P2 = { KeyI: "up", KeyK: "down", KeyJ: "left", KeyL: "right", KeyM: "a", KeyN: "b", KeyU: "l", KeyO: "r", KeyP: "start", BracketLeft: "select" };
function onKey(e, down) {
  if (!mode || e.target.matches("input,select,textarea") || !$("#sheet").hidden) return;
  let btn = KEYMAP[e.code], player = mode === "split" || mode === "host" ? 1 : null;
  if (!btn && mode === "split") { btn = KEYMAP_P2[e.code]; player = 2; }
  if (!btn) return;
  e.preventDefault();
  if (e.repeat) return;
  kickAudio();
  press(btn, down, player);
}
addEventListener("keydown", (e) => onKey(e, true));
addEventListener("keyup", (e) => onKey(e, false));

// ---------- two-screen capture ----------
// The core draws one linked GBA at a time onto #screen. For two screens we alternate the
// active player every frame and copy each frame to that player's own canvas.
let dual = null;
function startDual(targets, pattern) {
  stopDual();
  const gl = $("#screen");
  const ctxs = { 1: targets[1]?.getContext("2d"), 2: targets[2]?.getContext("2d") };
  for (const c of Object.values(ctxs)) if (c) c.imageSmoothingEnabled = false;
  let i = 0, shown = activePlayer;
  dual = { raf: 0, frames: { 1: 0, 2: 0 } };
  const tick = () => {
    if (!dual) return;
    // The canvas now holds the frame drawn for the player we set last time.
    const c = ctxs[shown];
    // on-screen copies follow the core's render size, so screen effects keep their detail
    if (c && c.canvas.dataset.follow && (c.canvas.width !== gl.width || c.canvas.height !== gl.height)) {
      c.canvas.width = gl.width; c.canvas.height = gl.height; c.imageSmoothingEnabled = false;
    }
    if (c) { c.drawImage(gl, 0, 0, c.canvas.width, c.canvas.height); dual.frames[shown]++; }
    shown = pattern[i++ % pattern.length];
    setActive(shown);
    dual.raf = requestAnimationFrame(tick);
  };
  dual.raf = requestAnimationFrame(tick);
}
function stopDual() { if (dual) { cancelAnimationFrame(dual.raf); dual = null; } }

// The WebGL canvas must keep its last frame so we can copy it at any time.
(function preserveDrawingBuffer() {
  const c = $("#screen");
  const orig = c.getContext.bind(c);
  c.getContext = (type, attrs = {}) => orig(type, { ...attrs, preserveDrawingBuffer: true });
})();

// ---------- sessions ----------
function attachMainScreen() { $("#mainBezel").append($("#screen")); }
function detachMainScreen() { $("#app").append($("#screen")); }

async function startSingle(g) {
  const resume = g === UB ? await ubAskStart() : null;
  await quit(true);
  attachMainScreen();
  const rp = await romPath(g);
  setClock(g === UB);
  if (!M.loadGame(rp, SAVES + base(g) + ".sav")) { toast("Couldn't start that game"); detachMainScreen(); return; }
  mode = "single"; session = { title: identify(g)?.region || pretty(g) };
  try { localStorage.setItem("pl-last", g); } catch {}
  audioKicked = false; kickAudio();
  M.setVolume(muted ? 0 : 1);
  setFF(1);
  $("#playTitle").textContent = session.title;
  $("#turnSwitch").hidden = true;
  show("play");
  applyShader();
  startAutosync();
  gmem?.reset();
  const code = identify(g)?.code || "";
  // the alert reads where the English releases keep the opposing Pokémon
  const watchKind = { BPEE: "e", BPRE: "frlg", BPGE: "frlg", AXVE: "rs", AXPE: "rs" }[code];
  shinyWatch?.start(watchKind, base(g), shinyBoosted.get(g));
  session.game = g;
  together?.start(watchKind); // friends in the same game see each other
  applySkin();
  if (g === UB) {
    if (resume === "state") setTimeout(() => { if (session?.game === UB && !M.loadState(UB_SLOT)) toast("Couldn't open where you left off, so it starts from your in-game save", 4000); }, 300);
    clearInterval(ubAutoTimer); ubAutoTimer = setInterval(() => ubAutoSave(), UB_EVERY);
  }
}

// ---------- Unbound: one "where you left off" save, like Delta's auto save ----------
// One save state, overwritten every couple of minutes, when the app goes to the background and when you
// close the game. Opening Unbound asks: where you left off, or your last in-game save.
const UB_SLOT = 8, UB_EVERY = 2 * 60 * 1000;
let ubAutoTimer = 0;
const ubStatePath = () => "/data/states/" + base(UB) + ".ss" + UB_SLOT;
const mtimeOf = (p) => { try { return +M.FS.stat(p).mtime || 0; } catch { return 0; } };
function ubAutoSave(why) {
  if (mode !== "single" || session?.game !== UB) return false;
  try { if (!M.saveState(UB_SLOT)) return false; } catch { return false; }
  ubMark();
  ubMarkedAt = Date.now();
  if (why !== "quit") sync(true);
  return true;
}
// remember which in-game save went with it, so a later trade, gift or import is noticed exactly
let ubMarkedAt = 0;
function ubMark() { try { localStorage.setItem("pl-ub-leftoff", JSON.stringify({ at: mtimeOf(ubStatePath()), save: ubSaveHash() })); } catch {} }
function ubSaveHash() {
  let h = 0x811c9dc5;
  try { for (const x of M.FS.readFile(SAVES + base(UB) + ".sav")) h = Math.imul(h ^ x, 16777619); } catch { return 0; }
  return h >>> 0;
}
// Is "where you left off" still newer than the in-game save? A trade, a gift, a Delta import or a save
// from another device changes the save file afterwards: then the save file wins.
function ubLeftOff() {
  const st = mtimeOf(ubStatePath());
  if (!st) return null;
  let mine = null; try { mine = JSON.parse(localStorage.getItem("pl-ub-leftoff")); } catch {}
  if (mine && mine.at === st) return { at: st, stale: mine.save !== ubSaveHash() }; // saved on this device
  const sv = mtimeOf(SAVES + base(UB) + ".sav"); // it came from another device: go by the times
  return { at: st, stale: !!sv && sv > st + 15000 };
}
const agoText = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " days ago"; };
function ubAskStart() {
  const lo = ubLeftOff();
  if (!lo) return Promise.resolve("save");
  if (lo.stale) { toast("Your save changed since you last played (a trade, a gift or another device), so Unbound starts from it.", 5000); return Promise.resolve("save"); }
  if (!friends?.popup) return Promise.resolve("state");
  return new Promise((res) => friends.popup({ title: "Pokémon Unbound", text: "Where do you want to start?",
    options: [[`Where I left off (${agoText(lo.at)})`, () => res("state"), "primary"], ["My last in-game save", () => res("save")]] }));
}

// ---------- play together ----------
// Friends on the same map as you: their name, with Battle and Trade buttons.
let nearShown = new Set();
function showNear(list) {
  const bar = $("#nearBar");
  bar.replaceChildren();
  for (const f of list) {
    const row = document.createElement("div"); row.className = "near";
    const b = document.createElement("b"); b.textContent = f.name;
    const mk = (label, kind, cls) => { const x = document.createElement("button"); x.textContent = label; if (cls) x.className = cls; x.onclick = () => askLink(f, kind); return x; };
    row.append(b, mk("Battle", "battle"), mk("Trade", "trade", "alt"));
    bar.append(row);
    if (!nearShown.has(f.code)) toast(`${f.name} is here with you!`, 3000);
  }
  nearShown = new Set(list.map((f) => f.code));
  bar.hidden = !list.length;
}
function askLink(f, kind) {
  const g = session?.game;
  friends.popup({ title: kind === "battle" ? `Battle ${f.name}?` : `Trade with ${f.name}?`,
    text: "This opens a link cable between you, starting from your last save, so SAVE in the game first. Then both go to the 2nd floor of a Pokémon Center.",
    options: [[kind === "battle" ? "Battle!" : "Trade!", () => friends.invite(f.code, kind, g), "primary"], ["Not yet", () => {}]] });
}

// ---------- shinies ----------
function shinyAlert(mon, encounters) {
  const name = SPECIES[mon.species] || "Pokémon";
  toast(`✨ A shiny ${name} appeared! ✨  (${encounters} encounter${encounters === 1 ? "" : "s"} since the last one)`, 7000);
  $("#toast").classList.add("shiny");
  clearTimeout(shinyAlert._t); shinyAlert._t = setTimeout(() => $("#toast").classList.remove("shiny"), 7000);
  const bz = $("#mainBezel");
  bz.classList.remove("shinyflash"); void bz.offsetWidth; bz.classList.add("shinyflash");
  haptic("alert");
}


async function startLocalLink({ p1Game, p1Save, p2Game, p2Save, layout }) {
  if (p1Save === p2Save && p1Game === p2Game) { toast("Pick a different save for each player"); return false; }
  if (p1Save === p2Save) { toast("Each player needs a different save file"); return false; }
  await quit(true);
  attachMainScreen();
  const ok = M.linkLocalStartSession({
    player1: { romPath: await romPath(p1Game), savePath: SAVES + p1Save },
    player2: { romPath: await romPath(p2Game), savePath: p2Save.startsWith("/") ? p2Save : SAVES + p2Save },
  });
  if (!ok) { toast("Couldn't connect the link cable"); detachMainScreen(); return false; }
  activePlayer = 1;
  audioKicked = false; kickAudio();
  M.setVolume(muted ? 0 : 1);
  setFF(1);
  session = { title: `${pretty(p1Game)} ⇄ ${pretty(p2Game)}` };
  applyShader();
  if (layout === "split") {
    mode = "split";
    detachMainScreen();
    startDual({ 1: $("#cv1"), 2: $("#cv2") }, [1, 2]);
    show("split");
  } else {
    mode = "turns";
    $("#playTitle").textContent = session.title;
    $("#turnSwitch").hidden = false;
    setTurn(1);
    show("play");
  }
  startAutosync();
  return true;
}
function setTurn(p) {
  releaseAll(activePlayer);
  setActive(p);
  $$("#turnSwitch button").forEach((b) => b.classList.toggle("on", +b.dataset.p === p));
}
$$("#turnSwitch button").forEach((b) => (b.onclick = () => setTurn(+b.dataset.p)));

let autosync = 0;
function startAutosync() { clearInterval(autosync); autosync = setInterval(() => sync(), 15000); }

async function quit(silent) {
  if (mode === "ds") await dsQuit();
  stopDual();
  clearInterval(autosync);
  const wasUb = ubAutoSave("quit"); clearInterval(ubAutoTimer);
  if (M && mode && mode !== "guest" && mode !== "ds") {
    try { M.linkLocalGetStatus().running ? M.linkLocalStopSession() : M.quitGame(); } catch (e) { console.warn(e); }
    await sync(true);
  }
  if (wasUb) ubMark(); // the game writes its save file as it closes
  mode = null; session = null;
  dropSkin();
  shinyWatch?.stop(); together?.stop(); gmem?.reset();
  detachMainScreen();
  $("#sheet").hidden = true;
  if (!silent) { show("home"); refreshLists(); }
  if (updateReady && !silent) checkUpdate();
  progress?.sync("quit"); // the latest save goes to your other devices
}

// ---------- Pokémon Unbound (fan game for the GBA) ----------
// Pocket Link doesn't include it: the player adds their own FireRed and Unbound's official patch
// (.ups), and the game is built here (it takes a moment) and kept like any other GBA game.
const ub = { src: null, srcName: "", patch: null, patchName: "", busy: false };
const ubSeen = () => { try { return localStorage.getItem("pl-ub-warned") === "1"; } catch { return false; } };
$("#ubBtn").onclick = () => {
  if (!M) return toast("Still starting up. Try again in a moment.", 3000);
  if (!ubSeen()) { $("#ubWarn").hidden = false; return; }
  ubGo();
};
$("#ubWarnOk").onclick = () => { $("#ubWarn").hidden = true; try { localStorage.setItem("pl-ub-warned", "1"); } catch {} ubGo(); };
function ubGo() {
  if (exists(GAMES + UB)) return startSingle(UB);
  show("ub"); ubRender();
}
// FireRed's header: game code at 0xAC, version at 0xBC (Unbound needs the US release, version 1.0)
const gbaHead = (b) => ({ code: String.fromCharCode(...b.subarray(0xAC, 0xB0)), ver: b[0xBC] });
const fireReds = () => allGames().filter((g) => g !== UB && /\.gba$/i.test(g) && identify(g)?.code === "BPRE");
function ubRender() {
  $("#ubSub").textContent = M && exists(GAMES + UB) ? "Continue your adventure" : "Fan-made FireRed with a new region. Set up once with your own game";
  if (!$("#ub")) return;
  $("#ubUseHave").hidden = !fireReds().length || !!ub.src;
  $("#ubSrcInfo").textContent = ub.src ? "✓ " + ub.srcName : "Pokémon FireRed, US version 1.0 (.gba, or a .zip/.7z with it inside), backed up from a cartridge you own.";
  $("#ubPatchInfo").textContent = ub.patch ? "✓ " + ub.patchName : "Unbound's official patch: the .ups file, or the .zip it comes in.";
  $("#ubBuild").disabled = !ub.src || !ub.patch || ub.busy;
}
// any picked file (.gba, .zip or .7z) as the bytes of the game inside it
async function gbaFromFile(f, want = (n) => /\.gba$/i.test(n)) {
  if (await is7zFile(f)) {
    const parts = [];
    await extract7z(f, want, { write: async (b) => parts.push(b), blob: async () => new Blob(parts) });
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  let bytes = await readFile(f);
  if (sniff(bytes) === "zip") ({ bytes } = await unzipGame(bytes, want));
  return bytes;
}
function ubSetSource(bytes, name) {
  if (sniff(bytes) !== "gba") return toast("That isn't a GBA game file (.gba, .zip or .7z).", 4000);
  const { code, ver } = gbaHead(bytes);
  if (code === "BPGE") return toast("That's LeafGreen. Unbound needs Pokémon FireRed.", 4500);
  if (!code.startsWith("BPR")) return toast("That isn't Pokémon FireRed.", 4000);
  if (code !== "BPRE") return toast("That FireRed isn't the US version. Unbound needs the US FireRed, version 1.0.", 5000);
  if (ver !== 0) return toast(`That's FireRed version 1.${ver}. Unbound needs version 1.0, the first US release.`, 5500);
  ub.src = bytes; ub.srcName = name + " (US 1.0)";
  ubRender();
}
$("#ubUseHave").onclick = () => {
  const list = fireReds();
  const g = list.find((x) => { try { const st = M.FS.open(GAMES + x, "r"), b = new Uint8Array(0xC0); M.FS.read(st, b, 0, 0xC0, 0); M.FS.close(st); return b[0xBC] === 0; } catch { return false; } }) || list[0];
  if (g) ubSetSource(M.FS.readFile(GAMES + g), pretty(g));
};
const ubPicker = (fn) => async (e) => {
  const f = e.target.files?.[0];
  if (!f || ub.busy) return;
  try { await fn(f); } catch (err) { console.error(err); toast(err instanceof ArchiveError ? err.message : "Couldn't open that file: " + (err?.message || err), 5000); }
  finally { e.target.value = ""; }
};
$("#ubPickSrc").onclick = () => $("#ubSrcInput").click();
$("#ubSrcInput").onchange = ubPicker(async (f) => ubSetSource(await gbaFromFile(f), f.name));
$("#ubPickPatch").onclick = () => $("#ubPatchInput").click();
$("#ubPatchInput").onchange = ubPicker(async (f) => {
  let bytes;
  try { bytes = await gbaFromFile(f, (n) => /\.(ups|bps|ips|xdelta)$/i.test(n)); }
  catch { return toast("Couldn't find a patch file in that. Unzip it and pick the .ups inside.", 5000); }
  if (!patchKind(bytes)) return toast("That isn't a patch file Pocket Link can read (.ups, .bps, .ips or .xdelta).", 4500);
  ub.patch = bytes; ub.patchName = f.name;
  ubRender();
});
async function ubStore(bytes, say) {
  say("Saving it on this phone…");
  M.FS.writeFile(GAMES + UB, bytes);
  idCache.delete(UB); mixedReady.delete(UB); ubNames = undefined;
  await sync(true);
  refreshLists();
  say("Done! Pokémon Unbound is ready.");
  ub.src = ub.patch = null; ub.srcName = ub.patchName = "";
  ub.busy = false; ubRender();
  startSingle(UB);
}
$("#ubBuild").onclick = async () => {
  if (ub.busy) return;
  ub.busy = true; ubRender();
  const say = (t) => ($("#ubStatus").textContent = t);
  try {
    say("Building… 0%");
    const res = await applyPatch(ub.patch, new Blob([ub.src]), (f) => say(`Building… ${Math.floor(f * 100)}%`));
    if (res.sourceOk === false) throw new PatchError("This FireRed isn't the exact clean copy the patch needs (its checksum is different), so the game would be broken. Use a clean US FireRed, version 1.0, backed up from your own cartridge.");
    if (res.mismatches) throw new PatchError("The result doesn't match what the patch expects. The patch file may be damaged: download it again from Unbound's official release.");
    const out = new Uint8Array(await res.blob.arrayBuffer());
    if (sniff(out) !== "gba") throw new PatchError("The result isn't a GBA game. Check you picked Unbound's patch.");
    await ubStore(out, say);
  } catch (e) {
    console.error(e);
    say(e instanceof PatchError ? e.message : "Couldn't build the game: " + (e?.message || e));
  } finally {
    ub.busy = false; ubRender();
  }
};
// Unbound the player already patched (for example on a computer)
$("#ubPickBuilt").onclick = () => $("#ubBuiltInput").click();
$("#ubBuiltInput").onchange = ubPicker(async (f) => {
  const bytes = await gbaFromFile(f);
  if (sniff(bytes) !== "gba") return toast("That isn't a GBA game file (.gba, .zip or .7z).", 4000);
  ub.busy = true; ubRender();
  try { await ubStore(bytes, (t) => ($("#ubStatus").textContent = t)); } finally { ub.busy = false; ubRender(); }
});
// Unbound uses the cartridge clock (day and night, daily events). FireRed carts have none, and Unbound
// keeps FireRed's game code, so mGBA is told to add one, only while Unbound is the game being loaded.
const MGBA_CFG = "/home/web_user/.config/mgba/config.ini";
function setClock(on) {
  try {
    if (on) {
      for (const d of ["/home", "/home/web_user", "/home/web_user/.config", "/home/web_user/.config/mgba"]) { try { M.FS.mkdir(d); } catch {} }
      M.FS.writeFile(MGBA_CFG, "[override.BPRE]\nhardware=1\n");
    } else if (exists(MGBA_CFG)) M.FS.unlink(MGBA_CFG);
  } catch (e) { console.warn("clock", e); }
}

// ---------- Nintendo DS (EmulatorJS + DeSmuME in ds.html) ----------
// The DS runs in its own frame so its memory is freed when you quit, and it can't clash with mGBA.
// Quick start (FireRed / LeafGreen): plays the opening at high speed and hands over in Oak's lab
async function runQuickStart(g) {
  if (hasSave(g)) return startGame(g);
  let suggested = ""; try { suggested = JSON.parse(localStorage.getItem("pl-friends"))?.me?.name || ""; } catch {}
  const asked = prompt("Your trainer's name? (up to 7 letters)", cleanName(suggested) || "RED");
  if (asked === null) return;
  const name = cleanName(asked) || "RED";
  const girl = confirm(`${name}: play as a girl? (OK = girl, Cancel = boy)`);
  await startGame(g);
  if (mode !== "single" || session?.game !== g) return;
  const ov = $("#qsOverlay"); let stop = false;
  ov.hidden = false; $("#qsStop").onclick = () => { stop = true; };
  const step = (t, f) => { $("#qsText").textContent = t; $("#qsBar").style.width = Math.round(f * 100) + "%"; };
  try {
    await quickStart({ M, getBus: () => gmem?.get() || null, name, rival: identify(g)?.name === "LeafGreen" ? "BLUE" : "GREEN", girl, onStep: step, cancelled: () => stop || mode !== "single" });
    vibrate("ok");
    toast("You're in Oak's lab. Walk up to the table and pick your starter!", 6000);
  } catch (e) {
    if (e instanceof QuickStartError && e.message === "Stopped") toast("Stopped. You can carry on from here.", 3000);
    else { console.warn(e); toast("Quick start couldn't finish (" + (e?.message || e) + "). You can carry on from here.", 6000); }
  } finally { ov.hidden = true; setFF(1); }
}
async function startGame(g) {
  await progress?.ready?.(); // the newest save from your other devices comes in first
  const rid = identify(g)?.region;
  if (rid && journeyLocked(rid)) { toast(`${rid} is locked in Journey mode. Beat the first gym in ${journeyNow()?.last} to unlock another region.`, 5000); return; }
  if (rid && journeyNow()?.picking) { journey.unlocked = [rid]; saveJourney(); toast(`Your journey starts in ${rid}!`, 3000); }
  return isDS(g) ? startDS(g) : startSingle(g);
}
const dsFrame = () => $("#dsFrame")?.contentWindow || null;
let dsUrl = null, dsSaveWrite = Promise.resolve();
async function startDS(g) {
  await quit(true);
  toast("Loading the DS…", 4000);
  const [blob, save] = await Promise.all([DSS.getGameBlob(g), DSS.getSave(g).catch(() => null)]);
  if (!blob) return toast("Couldn't find that game on this phone");
  const problems = await DSS.checkDS(blob).catch(() => []);
  if (problems.length) alert(`This game file is damaged: ${problems.join("; ")}.\n\nIt will probably freeze on a white screen. Use a clean copy backed up from your own cartridge.`);
  dsUrl = URL.createObjectURL(blob);
  window.__plDs = {
    gameUrl: dsUrl, gameName: g, save, muted,
    onSave: (bytes) => {
      dsSaves.add(g);
      dsSaveWrite = dsSaveWrite.then(() => DSS.putSave(g, bytes)).catch((e) => { console.warn(e); toast("Couldn't store the save: " + (e?.message || e), 4000); });
    },
    onStarted: () => { $("#toast").hidden = true; if (ff > 1) setFF(ff); if (dsSkinLayout) dsFrame()?.DS?.setLayout(dsSkinLayout); },
    onError: (m) => console.warn("DS:", m),
    onKey: (e, down) => onKey(e, down),
  };
  const f = document.createElement("iframe");
  f.id = "dsFrame"; f.title = "Nintendo DS screens"; f.src = "ds.html?v=" + VERSION;
  f.setAttribute("allow", "autoplay; fullscreen; gamepad");
  $("#dsScreens").replaceChildren(f);
  mode = "ds"; session = { title: identify(g)?.region || pretty(g), game: g };
  try { localStorage.setItem("pl-last", g); } catch {}
  ff = 1; setFF(1);
  $("#dsTitle").textContent = session.title;
  show("dsplay");
  fitDS();
  applySkin();
}
async function dsQuit() {
  try { dsFrame()?.DS?.flushSave(); } catch {}
  await dsSaveWrite;
  $("#dsScreens").replaceChildren(); // unloading the frame frees the emulator's memory
  if (dsUrl) { URL.revokeObjectURL(dsUrl); dsUrl = null; }
  delete window.__plDs;
}
// The two screens stacked are 256x384 (2:3); size the frame to the largest 2:3 box that fits.
function fitDS() {
  const box = $("#dsScreens"), wrap = box?.parentElement;
  if (!wrap || mode !== "ds") return;
  if ($("#dsplay").classList.contains("skin")) { box.style.width = box.style.height = ""; return; } // the skin places it
  const cs = getComputedStyle(wrap);
  const w = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const h = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const bw = Math.max(80, Math.floor(Math.min(w, h * 2 / 3))), bh = Math.floor(bw * 3 / 2);
  box.style.width = bw + "px"; box.style.height = bh + "px";
}
addEventListener("resize", () => requestAnimationFrame(fitDS));
addEventListener("orientationchange", () => setTimeout(fitDS, 200));

// ---------- screen effects (mGBA's built-in shaders) ----------
const SHADERS = [
  ["", "None (sharp pixels)"],
  ["hd2d", "HD-2D diorama (smooth, bloom, depth blur)"],
  ["gba-color", "Real GBA colours"],
  ["agb001", "Original GBA screen"],
  ["ags001", "Backlit SP screen"],
  ["lcd", "LCD grid"],
  ["scanlines", "Scanlines"],
  ["tv-mode", "Retro TV"],
  ["vignette", "Vignette"],
  ["xbr-lv2", "Smooth HD (xBR)"],
  ["omniscale", "Smooth pixel art (OmniScale)"],
  ["hq2x", "HQ2x"],
  ["mmpx", "MMPX"],
  ["soften", "Soft"],
  ["motion_blur", "Motion blur"],
];
// Our own shaders live in shaders/<name>/ and are copied into the emulator's file system.
// HD-2D reuses mGBA's OmniScale as its first pass.
async function installShaders() {
  try {
    const dir = "/shaders/hd2d.shader";
    try { M.FS.mkdir(dir); } catch {}
    for (const f of ["manifest.ini", "hd2d.fs"]) {
      const r = await fetch("shaders/hd2d/" + f + "?v=" + VERSION);
      if (!r.ok) throw new Error(f + " " + r.status);
      M.FS.writeFile(dir + "/" + f, await r.text());
    }
    M.FS.writeFile(dir + "/omniscale.fs", M.FS.readFile("/shaders/omniscale.shader/omniscale.fs"));
    if (shader === "hd2d") applyShader(); // a game may have started while we were fetching
  } catch (e) { console.warn("shader install", e); }
}
let shader = (() => { try { return localStorage.getItem("pl-shader") || ""; } catch { return ""; } })();
// Shaders need room to draw (grids, scanlines, smoothing), so with one on the core renders
// at about 3x GBA resolution in device pixels; with none it stays at native size.
function shaderScale() { return shader ? Math.max(1, Math.min(4, Math.ceil(3 / (window.devicePixelRatio || 1)))) : 1; }
function applyShader() {
  if (!M || !mode || mode === "guest") return;
  try {
    M.setCoreSettings({ highResolutionScale: shaderScale() });
    if (shader) M.loadShader("/shaders/" + shader + ".shader"); else M.unloadShader();
  } catch (e) { console.warn("shader", e); }
}
{
  const sel = $("#shaderSel");
  for (const [v, t] of SHADERS) { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.append(o); }
  sel.value = shader;
  sel.onchange = () => { shader = sel.value; try { localStorage.setItem("pl-shader", shader); } catch {} applyShader(); };
}

function setFF(x) {
  ff = x;
  if (mode === "ds") { try { dsFrame()?.DS?.setFF(x); } catch {} }
  else if (M && mode && mode !== "guest") M.setFastForwardMultiplier(x);
  $("#ffBtn").textContent = $("#dsFfBtn").textContent = x + "×";
}
$("#ffBtn").onclick = $("#dsFfBtn").onclick = () => setFF(ff === 1 ? 2 : ff === 2 ? 4 : 1);

// ---------- Delta skins (.deltaskin) ----------
// Skins are kept in the emulator's saved storage (/data/skins), with a small index of their names.
// Which one is on is remembered per system (GBA, Game Boy Color, DS).
const SKINS = "/data/skins/", SKIN_INDEX = SKINS + "index.json";
const skinCache = new Map();
let skinView = null, dsSkinLayout = "", skinGen = 0;
// the size of the play area (the screen less the notch and home bar)
function playArea() { const d = document.createElement("div"); d.style.cssText = "position:fixed;visibility:hidden;left:env(safe-area-inset-left);right:env(safe-area-inset-right);top:env(safe-area-inset-top);bottom:env(safe-area-inset-bottom)"; document.body.append(d); const r = [d.clientWidth, d.clientHeight]; d.remove(); return r; }
const gameSystem = () => (mode === "ds" ? "ds" : mode === "single" && session?.game ? (/\.gbc?$/i.test(session.game) ? "gbc" : "gba") : null);
const skinPref = (sys) => { try { return (sys && localStorage.getItem("pl-skin-" + sys)) || ""; } catch { return ""; } };
const setSkinPref = (sys, f) => { if (!sys) return; try { f ? localStorage.setItem("pl-skin-" + sys, f) : localStorage.removeItem("pl-skin-" + sys); } catch {} };
function skinIndex() { try { return JSON.parse(new TextDecoder().decode(M.FS.readFile(SKIN_INDEX))); } catch { return {}; } }
function saveSkinIndex(ix) { try { M.FS.mkdir(SKINS.slice(0, -1)); } catch {} M.FS.writeFile(SKIN_INDEX, JSON.stringify(ix)); }
async function loadSkin(file) {
  if (!skinCache.has(file)) skinCache.set(file, await readSkin(M.FS.readFile(SKINS + file)));
  return skinCache.get(file);
}
async function addSkinFile(f) {
  const bytes = await readFile(f);
  const sk = await readSkin(bytes);
  const file = safeName(sk.id).replace(/\s+/g, "_").slice(0, 80) + ".deltaskin";
  try { M.FS.mkdir(SKINS.slice(0, -1)); } catch {}
  M.FS.writeFile(SKINS + file, bytes);
  const ix = skinIndex(); ix[file] = { name: sk.name, system: sk.system }; saveSkinIndex(ix);
  skinCache.set(file, sk);
  await sync(true);
  return { file, sk };
}
function removeSkin(file) {
  try { M.FS.unlink(SKINS + file); } catch {}
  const ix = skinIndex(); delete ix[file]; saveSkinIndex(ix);
  skinCache.delete(file);
  for (const sys of OWN_SYSTEMS) if (skinPref(sys) === file) setSkinPref(sys, "");
  sync(true); renderSkins();
}
function dropSkin() {
  skinView?.destroy(); skinView = null; dsSkinLayout = "";
  for (const v of [$("#play"), $("#dsplay")]) v.classList.remove("skin", "nomenu", "pixelskin");
  for (const w of $$(".screenwrap, .dswrap")) w.style.cssText = "";
}
// puts the chosen skin on (or takes it off) for the game that's running
async function applySkin() {
  const sys = gameSystem(), file = skinPref(sys);
  dropSkin();
  // no skin picked: GBA games get Pocket Link's own pixel controller (unless you chose another style)
  const own = !file && sys && sys !== "ds" && ctrlStyle === "pixel";
  if (!file && !own) { if (mode === "ds") fitDS(); else applyCtrl(); return; }
  let sk;
  const view = mode === "ds" ? $("#dsplay") : $("#play");
  if (mode !== "ds") { cancelAnimationFrame(bgRaf); bgRaf = 0; view.classList.remove("full", "zoom"); }
  view.classList.add("skin");
  view.classList.toggle("pixelskin", own); // (sets where the controller goes, so measure after it)
  const layer = view.querySelector(".skinlayer");
  // Pocket Link's own controller is drawn for the play area's exact shape
  try { sk = file ? await loadSkin(file) : await pixelSkin(layer.clientWidth || playArea()[0], layer.clientHeight || playArea()[1]); }
  catch (e) {
    console.warn(e);
    dropSkin();
    if (file) setSkinPref(sys, "");
    toast("Couldn't load " + (file ? "that skin" : "the controller") + ": " + (e?.message || e), 4000);
    if (!file) { ctrlStyle = "classic"; applyCtrl(); }
    return;
  }
  if (gameSystem() !== sys) return; // the game changed meanwhile
  view.classList.toggle("pixelskin", !!sk.builtIn);
  const my = ++skinGen;
  skinView = new SkinView({
    skin: sk, layer, vibrate, kick: kickAudio, system: sys, safeTop: safeTop(), screenPad: sk.builtIn ? 14 : 0,
    fill: !!sk.builtIn, near: sk.builtIn ? 36 : 0,
    // turned or resized into a different shape: draw the controller again for it
    onResize: sk.builtIn ? (w, h) => { if (pixelKey(w, h) !== sk.key) setTimeout(() => { if (my === skinGen) applySkin(); }, 0); } : null,
    onInput: skinInput,
    onScreen: (rects) => {
      const wrap = view.querySelector(mode === "ds" ? ".dswrap" : ".screenwrap");
      const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
      const r = { x, y, w: Math.max(...rects.map((q) => q.x + q.w)) - x, h: Math.max(...rects.map((q) => q.y + q.h)) - y };
      r.x += layer.offsetLeft; r.y += layer.offsetTop; // (the layer can sit inside the notch and home bar)
      wrap.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
      if (mode === "ds") {
        // two screens side by side (landscape skins) or stacked
        const side = rects.length > 1 && Math.abs(rects[0].y - rects[1].y) < rects[0].h / 2;
        dsSkinLayout = side ? "left/right" : "top/bottom";
        try { dsFrame()?.DS?.setLayout(dsSkinLayout); } catch {}
      }
    },
  });
  try { skinView.layout(); }
  catch (e) { toast(e.message, 4000); dropSkin(); if (mode === "ds") fitDS(); return; }
  view.classList.toggle("nomenu", !(skinView.items || []).some((i) => i.buttons.includes("menu")));
}
const SKIN_BUTTONS = new Set(["a", "b", "l", "r", "start", "select", "up", "down", "left", "right", "x", "y"]);
function skinInput(n, down) {
  if (SKIN_BUTTONS.has(n)) return press(n, down);
  if (n === "fastForward") return setFF(down ? 4 : 1); // held
  if (!down) return;
  if (n === "menu") openSheet();
  else if (n === "toggleFastForward") setFF(ff === 1 ? 2 : ff === 2 ? 4 : 1);
  else if (n === "quickSave" || n === "quickLoad") quickState(n === "quickSave");
}
async function quickState(save) {
  try {
    if (mode === "ds") {
      if (save) { const b = dsFrame()?.DS?.saveState(); if (!b) throw 0; await DSS.putState(session.game, 1, b); }
      else { const b = await DSS.getState(session.game, 1); if (!b) return toast("Slot 1 is empty"); dsFrame()?.DS?.loadState(b); }
    } else if (session?.game === UB) { // Unbound keeps one save: where you left off
      if (save) { if (!ubAutoSave()) throw 0; } else if (!M.loadState(UB_SLOT)) return toast("Nothing saved yet");
      return toast(save ? "Saved where you are" : "Back to where you left off");
    } else if (save) { if (!M.saveState(1)) throw 0; sync(true); }
    else if (!M.loadState(1)) return toast("Slot 1 is empty");
    toast(save ? "Saved to slot 1" : "Loaded slot 1");
  } catch { toast(save ? "Couldn't save state" : "Couldn't load state"); }
}
// the Controls choice in the menu: built-in styles, then this system's skins
function fillCtrlSel() {
  const sys = gameSystem(), sel = $("#ctrlSel");
  sel.replaceChildren();
  const add = (v, t) => { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.append(o); };
  if (sys === "ds") add("classic", "Classic DS");
  else { add("pixel", "Pocket Link (pixel)"); add("classic", "Classic handheld"); add("full", "Full screen (see-through buttons)"); }
  const ix = skinIndex();
  // skins for this console, then skins made for other consoles (their buttons drive the same-named buttons here)
  for (const [file, m] of Object.entries(ix)) if (m.system === sys) add("skin:" + file, "Skin: " + m.name);
  for (const [file, m] of Object.entries(ix)) if (!OWN_SYSTEMS.has(m.system)) add("skin:" + file, `Skin: ${m.name} (${SYSTEM_NAMES[m.system] || m.system} layout)`);
  add("add", "Add a Delta skin (.deltaskin)…");
  const pref = skinPref(sys);
  sel.value = pref && ix[pref] ? "skin:" + pref : sys === "ds" ? "classic" : ctrlStyle;
}
$("#skinInput").onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    const { file, sk } = await addSkinFile(f);
    const sys = gameSystem(), own = OWN_SYSTEMS.has(sk.system);
    // a skin for another console goes on the game you're playing (or GBA games, from the home screen)
    // (from the home screen it doesn't replace a GBA skin you already picked)
    const target = own ? sk.system : sys || "gba";
    const take = own || sys || !skinPref("gba");
    if (take) setSkinPref(target, file);
    if (take && sys === target) { await applySkin(); toast(`Skin “${sk.name}” is on`, 3000); }
    else toast(own ? `Added “${sk.name}”. It's for ${SYSTEM_NAMES[sk.system]} games, and will be on when you play one.`
      : `Added “${sk.name}”, a ${SYSTEM_NAMES[sk.system] || sk.system} layout that fits any game. ${take ? "It's on for GBA games; " : ""}Pick it in a game's Menu, under Controls.`, 6000);
  } catch (err) {
    if (!(err instanceof SkinError)) console.error(err);
    toast(err instanceof SkinError ? err.message : "Couldn't add that skin: " + (err?.message || err), 6000);
  } finally {
    e.target.value = "";
    if (!$("#sheet").hidden) fillCtrlSel();
    renderSkins();
  }
};
$("#addSkinBtn").onclick = () => $("#skinInput").click();
function renderSkins() {
  const ul = $("#skinList");
  if (!ul || !M) return;
  ul.replaceChildren();
  const ix = Object.entries(skinIndex());
  if (!ix.length) { const li = document.createElement("li"); li.className = "empty"; li.textContent = "No skins yet."; ul.append(li); return; }
  for (const [file, m] of ix) {
    const li = document.createElement("li");
    const on = [...OWN_SYSTEMS].some((sy) => skinPref(sy) === file);
    li.innerHTML = `<span><b></b><small></small></span>`;
    li.querySelector("b").textContent = m.name;
    li.querySelector("small").textContent = (SYSTEM_NAMES[m.system] || m.system) + (OWN_SYSTEMS.has(m.system) ? "" : " layout, fits any game") + (on ? " · on" : "");
    const btn = document.createElement("button"); btn.className = "btn small"; btn.textContent = "Remove";
    btn.onclick = () => { if (confirm(`Remove the skin “${m.name}”?`)) removeSkin(file); };
    li.append(btn); ul.append(li);
  }
}
addEventListener("resize", () => requestAnimationFrame(() => { try { skinView?.layout(); } catch {} }));
addEventListener("orientationchange", () => setTimeout(() => { try { skinView?.layout(); } catch {} }, 250));

// ---------- menu sheet ----------
// ---------- control style: classic handheld, or full screen with see-through buttons ----------
let ctrlStyle = (() => { try { return localStorage.getItem("pl-ctrl") || "pixel"; } catch { return "pixel"; } })();
// how far down the notch / status bar reaches, in CSS pixels
function safeTop() {
  const d = document.createElement("div");
  d.style.cssText = "position:fixed;top:0;left:0;width:1px;height:env(safe-area-inset-top);visibility:hidden";
  document.body.append(d); const h = d.offsetHeight; d.remove(); return h;
}
let zoomed = (() => { try { return localStorage.getItem("pl-zoom") === "1"; } catch { return false; } })();
let bgRaf = 0, bgTick = 0;
function applyCtrl() {
  const full = ctrlStyle === "full", play = $("#play");
  play.classList.toggle("full", full);
  play.classList.toggle("zoom", full && zoomed);
  $("#zoomBtn").hidden = !full;
  $("#zoomBtn").textContent = zoomed ? "Fit" : "Zoom";
  $("#ctrlSel").value = ctrlStyle;
  cancelAnimationFrame(bgRaf); bgRaf = 0;
  if (full) {
    // a blurred copy of the game fills the rest of the screen behind the buttons
    const bg = $("#fullBg"), x = bg.getContext("2d");
    const loop = () => {
      bgRaf = requestAnimationFrame(loop);
      if (++bgTick % 4 || !play.classList.contains("active") || !$("#mainBezel").contains($("#screen"))) return;
      try { x.drawImage($("#screen"), 0, 0, bg.width, bg.height); } catch {}
    };
    bgRaf = requestAnimationFrame(loop);
  }
}
$("#ctrlSel").onchange = async () => {
  const v = $("#ctrlSel").value, sys = gameSystem();
  if (v === "add") { fillCtrlSel(); $("#skinInput").click(); return; }
  if (v.startsWith("skin:")) setSkinPref(sys, v.slice(5));
  else {
    if (sys) setSkinPref(sys, "");
    if (sys !== "ds") { ctrlStyle = v; try { localStorage.setItem("pl-ctrl", ctrlStyle); } catch {} }
  }
  applyCtrl();
  await applySkin();
};
$("#zoomBtn").onclick = () => { zoomed = !zoomed; try { localStorage.setItem("pl-zoom", zoomed ? "1" : "0"); } catch {} applyCtrl(); };
applyCtrl();

function openSheet() {
  const linked = mode !== "single" && mode !== "ds";
  $("#stateBlock").hidden = linked;
  $("#shaderRow").hidden = mode === "ds";
  $("#ctrlRow").hidden = mode !== "single" && mode !== "ds";
  fillCtrlSel();
  $("#hapticRow").hidden = !hapticsSupported();
  $("#hapticSel").value = hapticLevel();
  const sc = mode === "single" && session?.game && shinyWatch?.counts(base(session.game));
  $("#shinyHunt").hidden = !sc || !sc.total;
  if (sc) $("#shinyHunt").textContent = `Shiny hunt: ${sc.since} encounter${sc.since === 1 ? "" : "s"} since the last shiny, ${sc.found} found so far (odds ${shinyBoosted.get(session.game) ? "about 1 in 1000" : "1 in 8192"})`;
  $("#sheetTitle").textContent = session?.title || "Menu";
  $("#muteBtn").textContent = muted ? "Sound off" : "Sound on";
  $("#sheetHint").textContent = linked
    ? "Each player's in-game save is kept on this device. Save in each game before you disconnect."
    : "Your in-game save is kept on this device automatically. Use the game's own Save before quitting.";
  const slots = $("#slots"); slots.innerHTML = "";
  if (mode === "single" && session?.game === UB) {
    $("#sheetHint").textContent = "Unbound keeps one save of where you left off. It saves by itself every 2 minutes and when you close the game; Save now overwrites it. Your in-game save is kept too, and you choose between them when you open Unbound.";
    const lo = ubLeftOff(), d = document.createElement("div"); d.className = "slot one";
    d.innerHTML = `<span>Where you left off<small class="hint">${lo ? agoText(lo.at) : "not saved yet"}</small></span><button class="btn">Save now</button><button class="btn">Load</button>`;
    d.children[1].onclick = () => { if (ubAutoSave()) { toast("Saved where you are"); d.querySelector("small").textContent = "just now"; } else toast("Couldn't save"); };
    d.children[2].onclick = () => { if (M.loadState(UB_SLOT)) { $("#sheet").hidden = true; toast("Back to where you left off"); } else toast("Nothing saved yet"); };
    slots.append(d);
    $("#sheet").hidden = false;
    return;
  }
  for (let s = 1; s <= 4; s++) {
    const d = document.createElement("div"); d.className = "slot";
    d.innerHTML = `Slot ${s}<button class="btn">Save</button><button class="btn">Load</button>`;
    if (mode === "ds") {
      d.children[0].onclick = async () => {
        try { const b = dsFrame()?.DS?.saveState(); if (!b) throw 0; await DSS.putState(session.game, s, b); toast(`Saved to slot ${s}`); } catch { toast("Couldn't save state"); }
      };
      d.children[1].onclick = async () => {
        const b = await DSS.getState(session.game, s).catch(() => null);
        if (!b) return toast(`Slot ${s} is empty`);
        dsFrame()?.DS?.loadState(b); $("#sheet").hidden = true; toast(`Loaded slot ${s}`);
      };
    } else {
    d.children[0].onclick = () => { if (M.saveState(s)) { sync(true); toast(`Saved to slot ${s}`); } else toast("Couldn't save state"); };
    d.children[1].onclick = () => { if (M.loadState(s)) { $("#sheet").hidden = true; toast(`Loaded slot ${s}`); } else toast(`Slot ${s} is empty`); };
    }
    slots.append(d);
  }
  $("#sheet").hidden = false;
}
$("#menuBtn").onclick = $("#dsMenuBtn").onclick = openSheet;
$("#splitMenuBtn").onclick = openSheet;
$("#sheetClose").onclick = $("#sheetX").onclick = () => ($("#sheet").hidden = true);
$("#sheet").addEventListener("click", (e) => { if (e.target.id === "sheet") $("#sheet").hidden = true; });
$("#hapticSel").onchange = () => { setHapticLevel($("#hapticSel").value); haptic("tap"); };
$("#muteBtn").onclick = () => { muted = !muted; if (mode === "ds") { try { dsFrame()?.DS?.setMuted(muted); } catch {} } else M.setVolume(muted ? 0 : 1); $("#muteBtn").textContent = muted ? "Sound off" : "Sound on"; };
$("#exportSaveBtn").onclick = async () => {
  if (mode === "ds") {
    try { dsFrame()?.DS?.flushSave(); } catch {}
    await dsSaveWrite;
    const b = await DSS.getSave(session.game);
    return b ? download(b, base(session.game) + ".sav") : toast("No in-game save yet");
  }
  await sync(true);
  const name = M.saveName;
  if (name && exists(name)) download(M.FS.readFile(name), name.split("/").pop());
  else toast("No in-game save yet");
};
$("#quitBtn").onclick = async () => {
  if (mode === "host") { await hostEnd(); return; }
  await quit();
};

// ---------- local link setup ----------
$("#linkLocalBtn").onclick = () => {
  if (!ls(GAMES).length) return toast("Add a game first");
  refreshLists(); show("linkSetup");
};
let linkLayout = "turns";
$$("#linkLayout button").forEach((b) => (b.onclick = () => { linkLayout = b.dataset.v; $$("#linkLayout button").forEach((x) => x.classList.toggle("on", x === b)); }));
$("#linkStartBtn").onclick = () => startLocalLink({
  p1Game: $("#l1Game").value, p1Save: $("#l1Save").value,
  p2Game: $("#l2Game").value, p2Save: $("#l2Save").value, layout: linkLayout,
});
$$("[data-back]").forEach((b) => (b.onclick = () => { netClose(); show("home"); }));

// ---------- friends (friends.js) ----------
let friends = null, progress = null;
// Kanto/Hoenn games that have a save: these can trade and battle over the link cable
function gbaRegionsWithSave() {
  const games = allGames(), out = [];
  for (const r of REGIONS) {
    const list = regionGames(r, games).filter((g) => !isDS(g));
    const g = list.length ? (list.includes(regionPick(r, list)) ? regionPick(r, list) : list[0]) : null;
    if (g && hasSave(g)) out.push({ id: r.id, g, game: identify(g)?.name || pretty(g), save: base(g) + ".sav" });
  }
  let last = null; try { last = localStorage.getItem("pl-last"); } catch {}
  return out.sort((a, b) => (b.g === last) - (a.g === last));
}
function friendDeps() {
  return {
    $, toast, show, loadPeer, PEER_PREFIX, PEER_OPTS, RELAY,
    teamRegions: () => gbaRegionsWithSave().filter((r) => WORLD.FAMILY[r.game]),
    linkRegions: gbaRegionsWithSave,
    trainer(regionId) {
      const regs = gbaRegionsWithSave().filter((r) => WORLD.FAMILY[r.game]);
      const r = regs.find((x) => x.id === regionId) || regs[0];
      if (!r) return null;
      try {
        const t = WORLD.readTrainer(M.FS.readFile(SAVES + r.save), r.game, SPECIES);
        return t && { ...t, region: r.id, game: r.game };
      } catch (e) { console.warn("trainer", e); return null; }
    },
    async hostInvite(r) {
      if (mode) await quit(true);
      const code = makeCode();
      return (await openRoom(code, { p1Game: r.g, p1Save: r.save, p2Game: r.g })) ? code : null;
    },
    async joinInvite(regionId, room) {
      if (mode) await quit(true);
      const r = REGIONS.find((x) => x.id === regionId);
      const list = r ? regionGames(r, allGames()).filter((g) => !isDS(g)) : [];
      const g = list.find(hasSave);
      joinRoom(room, g ? base(g) + ".sav" : "");
    },
    cancelHost() { netClose(); hostState = null; },
    onLinkStatus(fn) { linkStatusHook = fn; },
    onTogether: (code, name, m) => together?.onMessage(code, name, m),
    ubTrade,
    badge(t) { $("#friendsBadge").textContent = t; $("#friendsBadge").hidden = !t; if (table.level === "home") table.refresh(); },
    haptic,
    inGame: () => !!mode,
    // what you're playing right now (friends see it)
    activity() {
      if (!mode) { actKey = ""; return null; }
      const title = mode === "guest" ? "a linked game" : session?.game ? pretty(session.game) : String(session?.title || "a game").replace(/^Online: /, "");
      const link = mode !== "single" && mode !== "ds", k = mode + "|" + title;
      if (k !== actKey) { actKey = k; actSince = Date.now(); }
      return { title, link, since: actSince };
    },
    // how far you are in each game that has a save (friends see it)
    progress() {
      const out = [];
      for (const g of allGames()) {
        if (isDS(g) || !hasSave(g)) continue;
        const id = identify(g);
        if (!id) continue;
        const ub = g === UB, fam = ub ? "frlg" : WORLD.FAMILY[id.name];
        if (!fam || id.code?.[3] === "J") continue;
        let p = null, party = null;
        const names = ub ? ubSpeciesNames() : null, lookup = names ? names.name : SPECIES, max = names ? names.max : 411;
        const now = mode === "single" && session?.game === g;
        try {
          const sav = M.FS.readFile(SAVES + base(g) + ".sav");
          p = WORLD.readProgress(sav, fam, ub);
          party = WORLD.readSaveParty(sav, fam, lookup, max);
        } catch (e) { console.warn("progress", e); }
        // the game you're playing: its party right now, from the game's memory
        if (now) {
          try {
            const bus = gmem?.get();
            if (bus) { bus.refresh(); const live = WORLD.readLiveParty((a) => bus.b8(a), fam, lookup, max); if (live?.length) party = live; }
          } catch (e) { console.warn("live party", e); }
        }
        if (p) out.push({ game: pretty(g), ...p, fan: ub, now, party: (party || []).map((m) => battleInfo(g, m)) });
      }
      return out;
    },
  };
}
let actKey = "", actSince = 0;
// Unbound has its own (much longer) list of Pokémon; read the names from the game file once
let ubNames;
function ubSpeciesNames() {
  if (ubNames !== undefined) return ubNames;
  try { ubNames = WORLD.romSpeciesNames(M.FS.readFile(GAMES + UB)); } catch { ubNames = null; }
  return ubNames;
}
// Types and move power/type for comparing teams, read once from each game file and kept small.
const gameTables = new Map();
function tablesFor(g) {
  if (gameTables.has(g)) return gameTables.get(g);
  let t = null;
  try {
    const rom = M.FS.readFile(GAMES + g), gd = WORLD.romGameData(rom);
    if (gd) {
      const NS = 1400, NM = 1000, types = new Uint8Array(NS * 2), moves = new Uint8Array(NM * 2), growth = new Uint8Array(NS);
      for (let i = 0; i < NS; i++) { const ty = gd.types(i); if (ty) { types[i * 2] = ty[0]; types[i * 2 + 1] = ty[1]; } growth[i] = gd.growth(i); }
      if (gd.move) for (let i = 0; i < NM; i++) { const mv = gd.move(i); if (mv) { moves[i * 2] = mv.power; moves[i * 2 + 1] = mv.type; } }
      t = { types, moves, growth, NS, NM, hasMoves: !!gd.move };
    }
  } catch (e) { console.warn("tables", e); }
  gameTables.set(g, t);
  return t;
}
// what friends get for each party Pokémon: name, level, and what a team comparison needs
function battleInfo(g, m) {
  const out = { species: m.species, name: m.name, nick: m.nick, level: m.level, egg: m.egg, shiny: m.shiny };
  if (m.stats?.hp) out.st = [m.stats.hp, m.stats.atk, m.stats.def, m.stats.spe, m.stats.spa, m.stats.spd];
  const t = tablesFor(g);
  if (t && m.species < t.NS) out.ty = [t.types[m.species * 2], t.types[m.species * 2 + 1]];
  if (t?.hasMoves && m.moves?.length) out.mv = m.moves.filter((id) => id < t.NM).map((id) => [t.moves[id * 2], t.moves[id * 2 + 1]]);
  return out;
}

// ---------- Unbound trades ----------
// Unbound has no link cable trading, so Pocket Link swaps the two Pokémon in the two saves.
// Each side checks its own save, keeps a backup, and can put the backup back if the other side fails.
const UB_SAV = SAVES + base(UB) + ".sav", UB_BACKUPS = SAVES + "backup/";
const UB_BOXES = 13; // boxes 1-13 sit where the original games keep them (checked on the real game); 14-25 are elsewhere
const famOfGame = (g) => (g === UB ? "frlg" : WORLD.FAMILY[identify(g)?.name] || null);
const boxesOf = (g) => (g === UB ? UB_BOXES : WORLD.BOXES);
// every Pokémon in a GBA game's save: the team, then the PC. Each: { where: "party"|"pc", slot, box, pid, raw (base64) ... }
function pokemonIn(g) {
  const ub = g === UB, fam = famOfGame(g);
  if (!fam) return [];
  const names = ub ? ubSpeciesNames() : null, look = names ? names.name : SPECIES, max = names ? names.max : 411;
  const sav = M.FS.readFile(SAVES + base(g) + ".sav"), t = tablesFor(g), out = [];
  (WORLD.readPartyRaw(sav, fam) || []).forEach((r, slot) => {
    const m = WORLD.monFromRaw(r, look, max);
    if (m) out.push({ ...battleInfo(g, m), where: "party", slot, pid: m.pid, raw: b64(r) });
  });
  for (const { box, slot, raw } of WORLD.readBoxesRaw(sav, ub) || []) {
    if (box >= boxesOf(g)) continue;
    const pad = new Uint8Array(100); pad.set(raw);
    const m = WORLD.monFromRaw(pad, look, max);
    if (!m) continue;
    const { species, exp } = WORLD.speciesExp(raw);
    m.level = WORLD.levelFromExp(exp, t && species < t.NS ? t.growth[species] : 0);
    const info = battleInfo(g, m); delete info.st; // no battle stats in the PC
    out.push({ ...info, where: "pc", box, slot, pid: m.pid, raw: b64(raw) });
  }
  return out;
}
// Moving Pokémon between your own GBA games (FireRed, LeafGreen, Ruby, Sapphire, Emerald): they all keep
// Pokémon the same way, so one goes from a team or PC into the other game's PC. Unbound numbers its
// Pokémon differently, so it isn't part of this.
const transfer = {
  games() {
    return allGames().filter((g) => !isDS(g) && g !== UB && hasSave(g) && WORLD.FAMILY[identify(g)?.name] && identify(g)?.code?.[3] !== "J")
      .map((g) => ({ g, name: pretty(g) }));
  },
  pokemon: (g) => pokemonIn(g),
  blocked(...games) {
    if (mode && games.includes(session?.game)) return "Save in the game and quit to the home screen first.";
    if (mode) return "Quit your game first.";
    return "";
  },
  move(from, mon, to) {
    const why = this.blocked(from, to);
    if (why) throw new WORLD.SaveEditError(why);
    if (from === to) throw new WORLD.SaveEditError("Pick a different game to move it to.");
    const src = new Uint8Array(M.FS.readFile(SAVES + base(from) + ".sav")), dst = new Uint8Array(M.FS.readFile(SAVES + base(to) + ".sav"));
    const here = pokemonIn(from).find((m) => m.where === mon.where && m.slot === mon.slot && (mon.where === "party" || m.box === mon.box));
    if (!here || here.pid !== mon.pid) throw new WORLD.SaveEditError("That Pokémon isn't where it was anymore.");
    if (mon.where === "party" && !pokemonIn(from).some((m) => m.where === "party" && !m.egg && m.pid !== mon.pid)) throw new WORLD.SaveEditError("That's the last Pokémon in that team that can battle. Pick another, or one from the PC.");
    const free = WORLD.freeBoxSlot(dst, false);
    if (!free) throw new WORLD.SaveEditError(`${pretty(to)}'s PC is full.`);
    // backups of both saves first
    try { M.FS.mkdir(SAVES + "backup"); } catch {}
    const stamp = new Date().toISOString().slice(0, 16).replace(":", "-");
    M.FS.writeFile(`${SAVES}backup/${base(from)} (before moving ${stamp}).sav`, src);
    M.FS.writeFile(`${SAVES}backup/${base(to)} (before moving ${stamp}).sav`, dst);
    const raw = unb64(mon.raw);
    WORLD.writeBoxMon(dst, false, free.box, free.slot, raw.subarray(0, 80));
    if (mon.where === "party") WORLD.removePartyMon(src, famOfGame(from), mon.slot);
    else WORLD.writeBoxMon(src, false, mon.box, mon.slot, null);
    M.FS.writeFile(SAVES + base(to) + ".sav", dst);
    M.FS.writeFile(SAVES + base(from) + ".sav", src);
    sync(true);
    return `${pretty(to)}'s PC (Box ${free.box + 1})`;
  },
};
const ubTrade = {
  // why trading can't happen right now (or "" if it can)
  blocked() {
    if (!exists(GAMES + UB) || !exists(UB_SAV)) return "You need Pokémon Unbound with a save on this phone.";
    if (mode === "single" && session?.game === UB) return "Save in Unbound and quit to the home screen first.";
    if (mode) return "Quit your game first.";
    return "";
  },
  // your Pokémon: the team, then PC boxes 1-13. Each: { where: "party"|"pc", slot, box, pid, raw (base64) ... }
  pokemon() { return pokemonIn(UB); },
  // can the team give this one away? (the game needs at least one Pokémon that isn't an Egg)
  canGive(mon, getting) {
    if (mon.where !== "party" || (getting && getting.length === 100)) return "";
    const team = this.pokemon().filter((m) => m.where === "party");
    return team.filter((m) => !m.egg && m.pid !== mon.pid).length ? "" : "That's the last Pokémon in your team that can battle. Pick another, or one from your PC.";
  },
  // One trade or gift on this side. give: the Pokémon leaving (or null); get: base64 of the one arriving (or null).
  // Where the new one goes: into the same team spot (team for team), the same PC spot (if you gave from the PC),
  // or the first free PC spot. Returns { backup, placed }.
  apply(give, getRaw) {
    const why = this.blocked();
    if (why) throw new WORLD.SaveEditError(why);
    let sav = new Uint8Array(M.FS.readFile(UB_SAV));
    const get = getRaw ? unb64(getRaw) : null;
    if (getRaw && !get) throw new WORLD.SaveEditError("That Pokémon's data isn't valid.");
    const pad = (r) => { const u = new Uint8Array(100); u.set(r.subarray(0, Math.min(100, r.length))); return u; };
    if (get && !WORLD.monFromRaw(pad(get), () => "x", 0xFFFF)) throw new WORLD.SaveEditError("That Pokémon's data isn't valid.");
    // the one leaving must still be where it was
    if (give) {
      const here = this.pokemon().find((m) => m.where === give.where && m.slot === give.slot && (give.where === "party" || m.box === give.box));
      if (!here || here.pid !== give.pid) throw new WORLD.SaveEditError("That Pokémon isn't where it was anymore (did you move it in the game?).");
      const no = this.canGive(here, get);
      if (no) throw new WORLD.SaveEditError(no);
    }
    const free = () => { const f = WORLD.freeBoxSlot(sav, true); if (!f || f.box >= UB_BOXES) throw new WORLD.SaveEditError("Your PC boxes 1-13 are full. Make some room in the game first."); return f; };
    try { M.FS.mkdir(UB_BACKUPS.slice(0, -1)); } catch {}
    const backup = UB_BACKUPS + "before-trade-" + Date.now() + ".sav";
    M.FS.writeFile(backup, sav);
    try { const old = M.FS.readdir(UB_BACKUPS).filter((f) => f.endsWith(".sav")).sort(); for (const f of old.slice(0, -5)) M.FS.unlink(UB_BACKUPS + f); } catch {}
    let placed = "";
    if (give?.where === "party" && get?.length === 100) { WORLD.writePartyMon(sav, "frlg", give.slot, get); placed = "your team"; }
    else if (give?.where === "pc") {
      if (get) { WORLD.writeBoxMon(sav, true, give.box, give.slot, get); placed = `your PC (Box ${give.box + 1})`; }
      else WORLD.writeBoxMon(sav, true, give.box, give.slot, null);
    } else {
      if (get) { const f = free(); WORLD.writeBoxMon(sav, true, f.box, f.slot, get); placed = `your PC (Box ${f.box + 1})`; }
      if (give?.where === "party") WORLD.removePartyMon(sav, "frlg", give.slot);
    }
    M.FS.writeFile(UB_SAV, sav);
    sync(true);
    return { backup, placed };
  },
  undo(backup) {
    try { M.FS.writeFile(UB_SAV, M.FS.readFile(backup)); sync(true); return true; } catch { return false; }
  },
  // what a friend sent (base64, 80 or 100 bytes), ready to show
  monInfo(raw) {
    const names = ubSpeciesNames(), r = unb64(raw);
    if (!r) return null;
    const pad = new Uint8Array(100); pad.set(r.subarray(0, Math.min(100, r.length)));
    const m = WORLD.monFromRaw(pad, names ? names.name : SPECIES, names ? names.max : 411);
    if (!m) return null;
    if (r.length === 80) { const t = tablesFor(UB), { species, exp } = WORLD.speciesExp(r); m.level = WORLD.levelFromExp(exp, t && species < t.NS ? t.growth[species] : 0); }
    const info = battleInfo(UB, m);
    if (r.length === 80) delete info.st;
    return info;
  },
};
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => { try { const t = atob(String(s || "")); const u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u.length === 100 || u.length === 80 ? u : null; } catch { return null; } };
$("#progressBtn").onclick = () => { if (!progress) return toast("Still starting up. Try again in a moment."); progress.open(); };
$("#friendsBtn").onclick = () => { if (!friends) return toast("Still starting up. Try again in a moment."); friends.open(); };

// ---------- online link (PeerJS / WebRTC) ----------
// The host's phone runs both linked GBAs. The friend's screen is streamed to them as video,
// and their button presses come back over a data channel. Only the host needs the game file.
let peer = null, conn = null, call = null, peerLib = null;
async function loadPeer() {
  if (peerLib) return peerLib;
  await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "vendor/peerjs.min.js"; s.onload = res; s.onerror = rej; document.head.append(s); });
  return (peerLib = window.Peer);
}
function netClose() {
  try { call?.close(); } catch {} try { conn?.close(); } catch {} try { peer?.destroy(); } catch {}
  peer = conn = call = null;
}
function makeCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => A[n % A.length]).join("");
}

$("#linkOnlineBtn").onclick = () => { refreshLists(); show("online"); };
$$("#onlineTabs button").forEach((b) => (b.onclick = () => {
  $$("#onlineTabs button").forEach((x) => x.classList.toggle("on", x === b));
  $("#hostPane").hidden = b.dataset.v !== "host";
  $("#joinPane").hidden = b.dataset.v !== "join";
}));

// ----- host -----
let hostState = null;
$("#hostCreateBtn").onclick = async () => {
  if (!ls(GAMES).length) return toast("Add a game first");
  await openRoom(makeCode());
};
// Opens an online room with this code. Friends invites call this too, with hostState.auto set.
let linkStatusHook = null; // the Friends tab listens to link progress through this
function hostSay(t) { $("#hostStatus").textContent = t; linkStatusHook?.(t); }
async function openRoom(code, auto = null) {
  netClose();
  const Peer = await loadPeer().catch(() => null);
  if (!Peer) { toast("Couldn't load the online link library"); return false; }
  hostState = { code, guestSave: null, guestSaveName: null, started: false, auto };
  $("#hostRoom").hidden = false;
  $("#hostCode").textContent = code;
  hostSay("Opening room…");
  $("#hostStartBtn").disabled = true;
  peer = new Peer(PEER_PREFIX + code, { debug: 1, ...PEER_OPTS });
  peer.on("open", () => hostSay("Waiting for your friend…"));
  peer.on("error", (e) => hostSay("Connection problem: " + (e.type || e.message)));
  peer.on("connection", (c) => {
    if (conn && conn.open) { c.on("open", () => { c.send({ t: "status", text: "Room is full" }); setTimeout(() => c.close(), 300); }); return; }
    conn = c;
    c.on("data", hostOnData);
    c.on("open", () => { hostSay("Friend connected."); $("#hostStartBtn").disabled = false; c.send({ t: "status", text: "Connected. Waiting for the host to start…" }); });
    c.on("close", () => { if (mode === "host") { toast("Your friend left"); releaseAll(2); } else hostSay("Your friend left. Waiting…"); $("#hostStartBtn").disabled = true; });
  });
  return true;
}
function hostOnData(m) {
  if (!m || typeof m !== "object") return;
  if (m.t === "k" && mode === "host" && BUTTONS.includes(m.b)) press(m.b, !!m.d, 2);
  else if (m.t === "hello") {
    if (m.save && m.save.bytes) {
      hostState.guestSave = new Uint8Array(m.save.bytes);
      hostState.guestSaveName = m.save.name;
      hostSay(`Friend connected with their save (${m.save.name}).`);
    } else hostSay("Friend connected (fresh save).");
    // invited from the Friends tab: start as soon as they're in
    if (hostState.auto && !hostState.started) { hostState.started = true; const a = hostState.auto; startHostSession(a.p1Game, a.p1Save, a.p2Game); }
  } else if (m.t === "getSave") hostSendSave();
}
async function hostSendSave() {
  if (!conn?.open) return;
  await sync(true);
  const p = LINKDIR + "guest.sav";
  if (exists(p)) conn.send({ t: "save", name: hostState?.guestSaveName || (hostState?.p2Game ? base(hostState.p2Game) + ".sav" : "linked.sav"), bytes: M.FS.readFile(p) });
  else conn.send({ t: "status", text: "No save yet. Save in the game first." });
}
$("#hostStartBtn").onclick = () => {
  if (!conn?.open) return;
  startHostSession($("#h1Game").value, $("#h1Save").value, $("#h2Game").value);
};
async function startHostSession(p1Game, p1Save, p2Game) {
  const gp = LINKDIR + "guest.sav";
  try { M.FS.unlink(gp); } catch {}
  if (hostState.guestSave) M.FS.writeFile(gp, hostState.guestSave);
  await quit(true);
  attachMainScreen();
  const ok = M.linkLocalStartSession({
    player1: { romPath: await romPath(p1Game), savePath: SAVES + p1Save },
    player2: { romPath: await romPath(p2Game), savePath: gp },
  });
  if (!ok) { detachMainScreen(); return toast("Couldn't start the link"); }
  mode = "host"; activePlayer = 1;
  audioKicked = false; kickAudio();
  M.setVolume(muted ? 0 : 1); setFF(1);
  session = { title: `Online: ${pretty(p1Game)} ⇄ ${pretty(p2Game)}` };
  applyShader();
  // Show only the host's screen; P2's frames go to a hidden canvas that is streamed.
  const view = document.createElement("canvas"); view.width = 240; view.height = 160; view.id = "hostView"; view.dataset.follow = "1";
  const p2c = document.createElement("canvas"); p2c.width = 480; p2c.height = 320; // 2x so video compression stays crisp
  hostState.p2Game = p2Game;
  detachMainScreen();
  $("#mainBezel").append(view);
  startDual({ 1: view, 2: p2c }, [1, 2]);
  hostState.stream = p2c.captureStream(30);
  call = peer.call(conn.peer, hostState.stream);
  conn.send({ t: "started", title: pretty(p2Game) });
  $("#playTitle").textContent = "Online link · friend connected";
  $("#turnSwitch").hidden = true;
  show("play");
  startAutosync();
  linkStatusHook?.("started");
}
async function hostEnd() {
  await sync(true);
  await hostSendSave().catch(() => {});
  try { conn?.send({ t: "ended" }); } catch {}
  $("#hostView")?.remove();
  setTimeout(netClose, 800);
  await quit();
}

// ----- guest -----
let guestState = null;
function guestSend(m) { if (conn?.open) conn.send(m); }
$("#joinBtn").onclick = () => {
  const code = $("#joinCode").value.trim().toUpperCase();
  if (code.length !== 6) return toast("Enter the 6-character code");
  joinRoom(code, $("#joinSave").value);
};
function joinSay(t) { $("#joinStatus").textContent = t; linkStatusHook?.(t); }
async function joinRoom(code, saveName) {
  netClose();
  const Peer = await loadPeer().catch(() => null);
  if (!Peer) return toast("Couldn't load the online link library");
  guestState = { saveName: saveName || null };
  joinSay("Connecting…");
  peer = new Peer(undefined, { debug: 1, ...PEER_OPTS });
  peer.on("error", (e) => { joinSay(e.type === "peer-unavailable" ? "No room with that code." : "Connection problem: " + (e.type || e.message)); $("#guestStatus").textContent = "Connection problem"; });
  peer.on("open", () => {
    conn = peer.connect(PEER_PREFIX + code, { reliable: true });
    conn.on("open", () => {
      joinSay("Connected. Waiting for the host to start…");
      const save = saveName && exists(SAVES + saveName) ? { name: saveName, bytes: M.FS.readFile(SAVES + saveName) } : null;
      conn.send({ t: "hello", save });
    });
    conn.on("data", guestOnData);
    conn.on("close", () => { $("#guestStatus").textContent = "Host disconnected"; joinSay("Disconnected."); });
  });
  peer.on("call", (c) => {
    call = c;
    c.answer();
    c.on("stream", (s) => { const v = $("#guestVideo"); v.srcObject = s; v.play().catch(() => {}); });
  });
}
function guestOnData(m) {
  if (!m || typeof m !== "object") return;
  if (m.t === "status") { joinSay(m.text); $("#guestStatus").textContent = m.text; }
  else if (m.t === "started") { linkStatusHook?.("started"); mode = "guest"; $("#guestStatus").textContent = "Playing " + (m.title || "") + " (Player 2)"; show("guest"); }
  else if (m.t === "save" && m.bytes) {
    const name = guestState?.saveName || safeName(m.name || "linked.sav");
    const p = SAVES + name;
    if (exists(p)) M.FS.writeFile(p + ".bak", M.FS.readFile(p));
    M.FS.writeFile(p, new Uint8Array(m.bytes));
    sync(true); refreshLists();
    toast("Saved to your phone as " + name, 3500);
  } else if (m.t === "ended") { $("#guestStatus").textContent = "Host ended the session"; toast("Host ended the session. Your save was sent back.", 3500); }
}
$("#guestSaveBtn").onclick = () => { guestSend({ t: "getSave" }); toast("Asking the host for your save…"); };
$("#guestLeaveBtn").onclick = () => {
  if (!confirm("Leave the session? Tap “Save to my phone” first if you want to keep your progress.")) return;
  BUTTONS.forEach((b) => guestSend({ t: "k", b, d: 0 }));
  netClose(); mode = null; $("#guestVideo").srcObject = null; show("home"); refreshLists();
};

// ---------- welcome (shown once) ----------
function showWelcome() { $("#welcome").hidden = false; }
$("#welcomeOk").onclick = () => { $("#welcome").hidden = true; try { localStorage.setItem("pl-welcome-seen", "1"); } catch {} };
$("#helpBtn").onclick = showWelcome;
try { if (!localStorage.getItem("pl-welcome-seen")) showWelcome(); } catch { showWelcome(); }

// ---------- lifecycle ----------
document.addEventListener("visibilitychange", () => {
  if (document.hidden && mode === "ds") { try { dsFrame()?.DS?.flushSave(); } catch {} }
  else if (document.hidden && M && mode && mode !== "guest") { if (!ubAutoSave()) sync(true); }
});
addEventListener("pagehide", () => { if (M && mode && mode !== "guest") sync(true); });

// ---------- updates ----------
// Phones (above all home-screen apps on iPhone) can hold on to an old copy of the page. Look for a newer
// version when the app opens or comes back, and load it, but never in the middle of a game.
let updateReady = false;
async function checkUpdate() {
  if (location.protocol === "file:") return;
  try {
    const html = await (await fetch("./?u=" + Date.now(), { cache: "no-store" })).text();
    const v = html.match(/app\.js\?v=([\w.-]+)/)?.[1];
    if (!v || v === VERSION) return;
    updateReady = true;
    if (!mode) applyUpdate(v);
  } catch {}
}
function applyUpdate(v) {
  try { if (sessionStorage.getItem("pl-updated-to") === v) return; sessionStorage.setItem("pl-updated-to", v); } catch {}
  location.reload();
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && !mode) checkUpdate(); });
setTimeout(checkUpdate, 4000);
boot();
