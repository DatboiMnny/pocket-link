import { compareTeams, typeName } from "./compare.js?v=2026.12.14-3";
// Friends: friend codes, who's online, shared teams, and trade/battle invites.
// There's no server of our own. While the app is open it listens on a PeerJS id made from
// your friend code, and talks to friends directly over WebRTC data channels.
// Accepting an invite opens a normal online link room (app.js), so trades and battles
// happen in the game's own Cable Club.

const KEY = "pl-friends";
const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const POLL_MS = 25000;

export function initFriends(D) {
  const { $, toast, show, loadPeer, PEER_PREFIX, PEER_OPTS } = D;
  const idOf = (code) => PEER_PREFIX + "f-" + code;
  const codeOf = (peerId) => (peerId || "").startsWith(PEER_PREFIX + "f-") ? peerId.slice((PEER_PREFIX + "f-").length) : null;
  const clean = (c) => (c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  // ---------- stored data ----------
  let data;
  try { data = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { data = {}; }
  data.me ||= { code: Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => A[n % A.length]).join("") };
  data.friends ||= [];
  data.share ??= true;
  data.activity ??= true; // friends see what you're playing and how far you are
  data.requests ||= {};   // people who added you, kept until you answer
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {} };
  save();
  const friend = (code) => data.friends.find((f) => f.code === code);

  // ---------- presence ----------
  let fpeer = null, starting = null, pollTimer = 0, peerState = "off", dupTries = 0, retries = 0, relayOkAt = 0;
  const conns = new Map(); // code -> open DataConnection
  const requests = new Map(Object.entries(data.requests)); // code -> { name, hello } (people who added you)
  const saveRequests = () => { data.requests = Object.fromEntries(requests); save(); };

  function me() {
    const t = D.trainer(data.teamRegion);
    return { name: data.me.name || t?.name || "Trainer", team: data.share && t ? t.party.slice(0, 6) : null, region: t?.region || null, game: t?.game || null };
  }
  function hello() {
    const m = me(), h = { t: "hello", name: m.name, team: m.team, region: m.region, game: m.game };
    if (data.activity) {
      h.playing = D.activity?.() || null;
      if (h.playing) h.playing = { title: h.playing.title, link: h.playing.link, for: Date.now() - h.playing.since };
      try { h.progress = D.progress?.() || []; } catch { h.progress = []; }
      if (!data.share) for (const g of h.progress) g.party = [];
    }
    return h;
  }

  async function start() {
    if (fpeer || starting) return starting;
    starting = (async () => {
      const Peer = await loadPeer().catch(() => null);
      if (!Peer) { peerState = "error"; render(); return; }
      peerState = "connecting"; render();
      const p = new Peer(idOf(data.me.code), { debug: 0, ...PEER_OPTS });
      fpeer = p;
      p.on("open", () => { peerState = "online"; dupTries = 0; retries = 0; render(); poll(); });
      p.on("connection", (c) => attach(c));
      // try again, waiting longer each time (3 s, 6 s, 12 s … up to a minute) so no internet doesn't mean constant retries
      p.on("disconnected", () => { peerState = "connecting"; render(); const wait = Math.min(60000, 3000 * 2 ** Math.min(5, retries++)); setTimeout(() => { if (!p.destroyed) try { p.reconnect(); } catch {} }, wait); });
      p.on("error", (e) => {
        if (e.type === "peer-unavailable") return; // a friend is offline: normal
        if (e.type === "unavailable-id") {
          // our code is still taken: another open copy of the app, or the last visit not timed out yet
          peerState = "dup"; render();
          try { p.destroy(); } catch {}
          if (fpeer === p) fpeer = null;
          if (++dupTries <= 12) setTimeout(start, 10000);
          return;
        }
        console.warn("friends", e.type, e.message);
        if (e.type === "network" || e.type === "server-error" || e.type === "socket-error") { peerState = "connecting"; render(); }
      });
      clearInterval(pollTimer);
      pollTimer = setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
    })();
    await starting; starting = null;
  }
  function poll() {
    if (!fpeer || fpeer.disconnected || peerState !== "online") return;
    for (const f of data.friends) if (!conns.has(f.code)) dial(f.code);
  }
  function dial(code) {
    if (!fpeer || fpeer.destroyed || fpeer.disconnected || conns.has(code)) return;
    let c = null;
    try { c = fpeer.connect(idOf(code), { reliable: true, metadata: { v: 1 } }); } catch {}
    if (!c) return;
    c._out = true;
    attach(c);
    setTimeout(() => { if (!c.open) try { c.close(); } catch {} }, 9000);
  }
  function attach(c) {
    const code = codeOf(c.peer);
    if (!code || code === data.me.code) { try { c.close(); } catch {} return; }
    c.on("open", () => {
      // if we both dialled at once, keep the link started by the smaller code (both sides agree)
      const old = conns.get(code);
      if (old && old !== c && old.open) {
        if (!!c._out !== data.me.code < code) { try { c.close(); } catch {} return; }
        try { old.close(); } catch {}
      }
      conns.set(code, c);
      c.send(hello());
      render();
    });
    c.on("data", (m) => onData(code, c, m));
    c.on("close", () => {
      if (conns.get(code) !== c) return;
      conns.delete(code);
      const f = friend(code);
      if (f) { f.seen = Date.now(); f.playing = null; for (const g of f.progress || []) g.now = false; save(); }
      render();
    });
    c.on("error", () => {});
  }
  function ago(t, running) {
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    const s = m < 1 ? (running ? "just started" : "just now") : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} day${m >= 2880 ? "s" : ""}`;
    return running || m < 1 ? s : s + " ago";
  }
  const send = (code, m) => { const c = conns.get(code); if (c?.open) { c.send(m); return true; } return false; };
  // online: a direct link is open, or their status came through the mailbox relay in the last few minutes
  const RELAY_FRESH = 6 * 60000;
  const isOn = (f) => !!conns.get(f.code)?.open || (!!f.relayAt && !f.relayBye && Date.now() - f.relayAt < RELAY_FRESH);
  // a message for one friend: straight over the direct link if there is one, otherwise through their mailbox
  function tell(code, m) { return send(code, m) || relayTell(code, m); }
  function tellAll(m) { let n = 0; for (const f of data.friends) if (isOn(f) && tell(f.code, m)) n++; return n; }
  function broadcast(m) { for (const code of conns.keys()) if (friend(code)) send(code, m); }

  // ---------- messages ----------
  const heard = new Map(); // code -> last time we heard from them
  function onData(code, c, m) {
    if (!m || typeof m !== "object" || typeof m.t !== "string") return;
    heard.set(code, Date.now());
    if (m.t === "ping") return;
    if (m.t === "bye") { try { c.close(); } catch {} if (conns.get(code) === c) c.emit?.("close"); return; }
    const f = friend(code);
    const name = String(m.name || "").slice(0, 16);
    if (m.t === "hello") {
      if (f) {
        applyHello(f, m);
        save(); render();
      } else if (requests.has(code)) {
        requests.get(code).hello = m; requests.get(code).name = name || requests.get(code).name;
      } else if (!requests.has(code)) {
        requests.set(code, { name: name || "Someone", hello: m });
        saveRequests(); render(); vibrate();
        friendRequestPopup(code, name);
      }
      return;
    }
    if (!f) return; // everything else only from friends
    if (m.t === "ut") { onUbTrade(f, m); return; }
    if (m.t === "where" || m.t === "look" || m.t === "needlook") { if (data.together !== false) D.onTogether?.(code, f.name, m); return; }
    if (m.t === "invite") {
      const kind = m.kind === "battle" ? "battle" : "trade", region = String(m.region || ""), room = clean(m.room).slice(0, 6);
      if (room.length !== 6) return;
      vibrate();
      popup({ title: kind === "battle" ? "Battle invite!" : "Trade invite!",
        text: `${f.name} wants to ${kind === "battle" ? "BATTLE" : "TRADE"} in ${region}${m.game ? " (" + String(m.game).slice(0, 12) + ")" : ""}! Join them?`,
        options: [
          ["Yes", () => { tell(code, { t: "reply", id: m.id, ok: true }); join(f, region, room, kind); }, "primary"],
          ["No", () => tell(code, { t: "reply", id: m.id, ok: false })],
        ] });
    } else if (m.t === "reply" && pending && m.id === pending.id) {
      if (!m.ok) { D.cancelHost(); closeWaiting(); toast(`${f.name} can't play right now`, 3000); pending = null; }
      else waitingText(`${f.name} said yes! Connecting…`);
    } else if (m.t === "cancel") {
      closePopup(); toast(`${f.name} cancelled the invite`);
    } else if (m.t === "show") {
      const mon = safeMon(m.mon);
      if (!mon) return;
      popup({ title: `${f.name} shows you…`, mon, text: `${monLine(mon)}${mon.shiny ? " It's shiny!" : ""}`, options: [
        ["Ask to trade", () => invite(f.code, "trade"), "primary"], ["Cool!", () => {}],
      ] });
    }
  }
  function applyHello(f, m) {
    const was = f.playing?.title || "";
    f.name = String(m.name || "").slice(0, 16) || f.name;
    // what they're playing, and their progress (only if they share it)
    const pl = m.playing && typeof m.playing === "object" ? m.playing : null;
    f.playing = pl ? { title: String(pl.title || "a game").slice(0, 40), link: !!pl.link, since: Date.now() - Math.max(0, Math.min(864e5, +pl.for || 0)) } : null;
    if ("progress" in m) f.progress = Array.isArray(m.progress) ? m.progress.slice(0, 12).map(safeProgress).filter(Boolean) : null;
    else { f.progress = null; f.playing = null; }
    if (f.playing && f.playing.title !== was && !D.inGame?.() && f.seen) toast(`${f.name} is playing ${f.playing.title}`, 3000);
    f.team = Array.isArray(m.team) ? m.team.slice(0, 6).map(safeMon).filter(Boolean) : null;
    f.region = typeof m.region === "string" ? m.region.slice(0, 12) : null;
    f.seen = Date.now();
  }
  function safeMon(x) {
    if (!x || typeof x !== "object") return null;
    const level = Math.max(1, Math.min(100, x.level | 0));
    const m = { name: String(x.name || "?").slice(0, 14), nick: String(x.nick || "").slice(0, 10), level, shiny: !!x.shiny, egg: !!x.egg, species: x.species | 0 };
    const nums = (a, n, max) => Array.isArray(a) && a.length === n && a.every((v) => Number.isFinite(+v)) ? a.map((v) => Math.max(0, Math.min(max, Math.floor(+v)))) : null;
    const st = nums(x.st, 6, 999), ty = nums(x.ty, 2, 31);
    if (st) m.st = st;
    if (ty) m.ty = ty;
    if (Array.isArray(x.mv)) m.mv = x.mv.slice(0, 4).map((v) => nums(v, 2, 255)).filter(Boolean);
    return m;
  }
  function safeProgress(x) {
    if (!x || typeof x !== "object") return null;
    const n = (v, max) => (Number.isFinite(+v) ? Math.max(0, Math.min(max, Math.floor(+v))) : null);
    const p = { game: String(x.game || "?").slice(0, 30), name: String(x.name || "").slice(0, 8), hours: n(x.hours, 9999), minutes: n(x.minutes, 59), mixed: !!x.mixed, fan: !!x.fan, now: !!x.now,
      party: Array.isArray(x.party) ? x.party.slice(0, 6).map(safeMon).filter(Boolean) : [] };
    if (!x.fan) { p.badges = n(x.badges, 8); p.caught = n(x.caught, 386); p.seen = n(x.seen, 386); p.champion = !!x.champion; }
    return p;
  }
  const monLine = (m) => m.egg ? "an Egg" : `${m.nick && m.nick.toUpperCase() !== m.name.toUpperCase() ? m.nick + " the " : ""}${m.name}, Lv. ${m.level}.`;

  function friendRequestPopup(code, name) {
    popup({ title: "Friend request", text: `${name || "Someone"} (${code}) added you as a friend. Add them back?`, options: [
      ["Add friend", () => acceptRequest(code), "primary"], ["Not now", () => {}],
    ] });
  }
  function acceptRequest(code) {
    const r = requests.get(code);
    requests.delete(code); saveRequests();
    if (!friend(code)) { const f = { code, name: r?.name || code, added: Date.now() }; if (r?.hello) applyHello(f, r.hello); data.friends.push(f); }
    save();
    const c = conns.get(code);
    if (c?.open) c.send(hello()); else dial(code);
    relayTell(code, { t: "acc", name: me().name });
    relayStatus(true);
    render();
    toast(`${r?.name || code} is now your friend`);
  }

  // ---------- invites ----------
  let pending = null;
  async function invite(code, kind, preferGame) {
    const f = friend(code);
    if (!f) return;
    if (!isOn(f)) return toast(`${f.name} isn't online right now`, 3000);
    const regs = D.linkRegions(); // [{ id, g, game, save }]
    if (!regs.length) return toast("You need a Kanto or Hoenn game with a save to link", 3500);
    const go = async (r) => {
      const id = Math.random().toString(36).slice(2, 10);
      waiting(`Opening a room for you and ${f.name}…`);
      const room = await D.hostInvite(r);
      if (!room) { closeWaiting(); return; }
      pending = { id, code, room };
      if (!tell(code, { t: "invite", id, kind, region: r.id, game: r.game, room })) { D.cancelHost(); closeWaiting(); return toast(`${f.name} went offline`); }
      waitingText(`Invite sent! Waiting for ${f.name}…`);
    };
    const pick = preferGame && regs.find((r) => r.g === preferGame);
    if (pick) return go(pick);
    if (regs.length === 1) return go(regs[0]);
    popup({ title: kind === "battle" ? "Battle where?" : "Trade where?", text: "Pick the game you'll play. Your friend joins on the same game.",
      options: regs.map((r) => [`${r.id} · ${r.game}`, () => go(r), "primary"]).concat([["Cancel", () => {}]]) });
  }
  function join(f, region, room, kind) {
    waiting(`Joining ${f.name}…`);
    D.joinInvite(region, room);
  }
  // link progress from app.js
  D.onLinkStatus((t) => {
    if (!$("#fWait") || $("#fWait").hidden) return;
    if (t === "started") {
      closeWaiting(); pending = null;
      toast("Linked! Go to the 2nd floor of any Pokémon Center and talk to the Cable Club attendant.", 7000);
    } else waitingText(t);
  });

  // ---------- Unbound trades ----------
  // 1. you offer one of your Pokémon  2. your friend picks one of theirs  3. you say yes
  // 4. your save gets theirs, then theirs gets yours. If their side fails, yours is put back from the backup.
  let ut = null; // the trade in progress: { id, code, role: "from"|"to", mine, theirs, backup }
  const monText = (m) => m.egg ? "an Egg" : `${m.nick && m.nick.toUpperCase() !== String(m.name).toUpperCase() ? m.nick + " the " : ""}${m.name} (Lv. ${m.level})`;
  function pickMon(title, text, list, onPick, noLabel = "Cancel", onNo = () => {}) {
    const box = el("div", "fpick");
    for (const m of list) {
      const b = el("button", "fpmon big" + (m.shiny ? " shiny" : ""));
      b.append(monIcon(m), el("span", "", m.egg ? "Egg" : m.nick && m.nick.toUpperCase() !== String(m.name).toUpperCase() ? `${m.nick} (${m.name})` : m.name), el("i", "", m.egg ? "" : "Lv" + m.level));
      b.onclick = () => { closePopup(); onPick(m); };
      box.append(b);
    }
    popup({ title, text, body: box, options: [[noLabel, onNo]] });
  }
  function ubOffer(f) {
    const why = D.ubTrade.blocked();
    if (why) return toast(why, 4000);
    if (ut) return toast("You're already in the middle of a trade", 3000);
    let party; try { party = D.ubTrade.party(); } catch (e) { return toast("Couldn't read your Unbound save", 4000); }
    if (!party.length) return toast("Your Unbound party is empty", 3000);
    pickMon(`Trade with ${f.name}`, "Pick the Pokémon you'll offer. Then they pick one of theirs.", party, (m) => {
      if (D.ubTrade.blocked()) return toast(D.ubTrade.blocked(), 4000);
      const id = Math.random().toString(36).slice(2, 10);
      ut = { id, code: f.code, role: "from", mine: m, at: Date.now() };
      tell(f.code, { t: "ut", s: "offer", id, mon: strip(m), raw: m.raw });
      waiting(`Offered ${monText(m)}. Waiting for ${f.name} to pick one of theirs…`);
      $("#fWait .wm-h").textContent = "Unbound trade";
    });
  }
  const strip = (m) => { const { raw, slot, pid, ...rest } = m; return rest; };
  function onUbTrade(f, m) {
    const id = String(m.id || "").slice(0, 12);
    if (m.s === "offer") {
      if (ut) return tell(f.code, { t: "ut", s: "busy", id });
      const theirs = D.ubTrade.monInfo(m.raw);
      if (!theirs) return;
      vibrate();
      const why = D.ubTrade.blocked();
      if (why) { popup({ title: "Unbound trade", text: `${f.name} wants to trade ${monText(theirs)}, but: ${why}`, options: [["OK", () => tell(f.code, { t: "ut", s: "no", id, why })]] }); return; }
      let party; try { party = D.ubTrade.party(); } catch { party = []; }
      ut = { id, code: f.code, role: "to", theirs, theirsRaw: m.raw, at: Date.now() };
      pickMon(`${f.name} offers ${monText(theirs)}`, "Pick one of yours to trade for it.", party, (mine) => {
        if (!ut || ut.id !== id) return;
        if (D.ubTrade.blocked()) { toast(D.ubTrade.blocked(), 4000); tell(f.code, { t: "ut", s: "no", id }); ut = null; return; }
        ut.mine = mine;
        tell(f.code, { t: "ut", s: "counter", id, mon: strip(mine), raw: mine.raw });
        waiting(`You offered ${monText(mine)}. Waiting for ${f.name} to say yes…`);
        $("#fWait .wm-h").textContent = "Unbound trade";
      }, "No thanks", () => { tell(f.code, { t: "ut", s: "no", id }); ut = null; });
      return;
    }
    if (!ut || ut.id !== id || ut.code !== f.code) return;
    if (m.s === "no" || m.s === "busy") {
      closeWaiting(); closePopup();
      toast(m.s === "busy" ? `${f.name} is busy with another trade` : `${f.name} said no${m.why ? ": " + String(m.why).slice(0, 80) : ""}`, 4000);
      ut = null; return;
    }
    if (m.s === "counter" && ut.role === "from") {
      const theirs = D.ubTrade.monInfo(m.raw);
      if (!theirs) return;
      closeWaiting();
      ut.theirsRaw = m.raw; ut.theirs = theirs;
      popup({ title: "Trade?", mon: theirs, text: `${f.name} offers ${monText(theirs)} for your ${monText(ut.mine)}. Trade?`, options: [
        ["Trade!", () => {
          if (!ut || ut.id !== id) return;
          try { ut.backup = D.ubTrade.apply(ut.mine.slot, ut.mine.pid, ut.theirsRaw); }
          catch (e) { toast("Couldn't trade: " + (e?.message || e), 5000); tell(f.code, { t: "ut", s: "no", id, why: "the trade couldn't be saved on their side" }); ut = null; return; }
          tell(f.code, { t: "ut", s: "ok", id });
          waiting(`Sending ${monText(ut.mine)} to ${f.name}…`); $("#fWait .wm-h").textContent = "Unbound trade";
          // if their side never answers, keep the trade but say so
          const myId = id;
          setTimeout(() => { if (ut?.id === myId) { closeWaiting(); toast(`${f.name} didn't confirm. You have ${ut.theirs.name}; check with them that they got yours.`, 6000); ut = null; } }, 120000);
        }, "primary"],
        ["No", () => { tell(f.code, { t: "ut", s: "no", id }); ut = null; }],
      ] });
      return;
    }
    if (m.s === "ok" && ut.role === "to") {
      closeWaiting();
      try { D.ubTrade.apply(ut.mine.slot, ut.mine.pid, ut.theirsRaw); }
      catch (e) { tell(f.code, { t: "ut", s: "fail", id }); toast("The trade couldn't be saved: " + (e?.message || e), 6000); ut = null; return; }
      tell(f.code, { t: "ut", s: "done", id });
      haptic("ok");
      popup({ title: "Traded!", mon: ut.theirs, text: `You sent ${monText(ut.mine)} and got ${monText(ut.theirs)}. It's in your party next time you load Unbound.`, options: [["Great!", () => {}]] });
      ut = null; return;
    }
    if (m.s === "done" && ut.role === "from") {
      closeWaiting(); haptic("ok");
      popup({ title: "Traded!", mon: ut.theirs, text: `You sent ${monText(ut.mine)} and got ${monText(ut.theirs)}. It's in your party next time you load Unbound.`, options: [["Great!", () => {}]] });
      ut = null; return;
    }
    if (m.s === "fail" && ut.role === "from") {
      closeWaiting();
      const back = ut.backup && D.ubTrade.undo(ut.backup);
      toast(back ? `${f.name}'s side couldn't be saved, so the trade was undone. You still have ${ut.mine.name}.` : `${f.name}'s side couldn't be saved.`, 6000);
      ut = null;
    }
  }
  const haptic = (k) => D.haptic?.(k);

  // ---------- compare teams ----------
  function compareWith(f) {
    const mineGames = (() => { try { return (D.progress?.() || []).filter((g) => g.party?.some((m) => m.st)); } catch { return []; } })();
    const theirGames = (f.progress || []).filter((g) => g.party?.some((m) => m.st));
    if (!mineGames.length) return toast("Play a Pokémon GBA game and save, so your team can be compared", 4000);
    if (!theirGames.length) return toast(`${f.name} hasn't shared a team yet`, 3000);
    // same game if you both have it (Unbound with Unbound), else what you're each playing
    const pick = (list) => list.find((g) => g.now) || list[0];
    let mi = mineGames.indexOf(mineGames.find((g) => theirGames.some((t) => t.game === g.game)) || pick(mineGames));
    let ti = theirGames.indexOf(theirGames.find((t) => t.game === mineGames[mi].game) || pick(theirGames));
    const box = el("div", "fcmp");
    const draw = () => {
      const a = mineGames[mi], b = theirGames[ti];
      const res = compareTeams(a.party, b.party, { split: !!a.fan, splitTheirs: !!b.fan });
      box.replaceChildren();
      if (mineGames.length > 1 || theirGames.length > 1) {
        const sel = (list, i, on) => { const s = el("select"); list.forEach((g, k) => { const o = el("option", "", g.game); o.value = k; s.append(o); }); s.value = i; s.onchange = () => on(+s.value); return s; };
        const row = el("div", "fcmpsel");
        row.append(sel(mineGames, mi, (v) => { mi = v; draw(); }), el("span", "", "vs"), sel(theirGames, ti, (v) => { ti = v; draw(); }));
        box.append(row);
      }
      if (!res) { box.append(el("p", "fnote", "Not enough to compare yet.")); return; }
      const pct = Math.round(res.share * 100);
      const verdict = pct >= 60 ? "Your team looks stronger" : pct <= 40 ? `${f.name}'s team looks stronger` : "Pretty even";
      box.append(el("b", "fverdict", verdict));
      const bar = el("div", "fbar"); const fill = el("i"); fill.style.width = pct + "%"; bar.append(fill, el("span", "", `You ${pct}% · ${100 - pct}% ${f.name}`)); box.append(bar);
      box.append(el("p", "fnote", `Every one-on-one: your team wins ${fmt(res.wins)} of ${res.games}.`));
      const side = (title, rows) => {
        const c = el("div", "fside"); c.append(el("b", "", title));
        for (const r of rows) {
          const line = el("div", "fcrow");
          line.append(monIcon(r.m), el("span", "", r.m.name), el("i", "", "Lv" + r.m.level));
          const ty = (r.m.ty || []).filter((t, k, a) => a.indexOf(t) === k).map(typeName).filter(Boolean).join("/");
          if (ty) line.title = ty;
          const w = el("em", r.wins / r.of >= 0.6 ? "good" : r.wins / r.of <= 0.4 ? "bad" : "", `beats ${fmt(r.wins)}/${r.of}`);
          line.append(w); c.append(line);
        }
        return c;
      };
      const cols = el("div", "fcols");
      cols.append(side("You", res.mine), side(f.name, res.theirs));
      box.append(cols);
      // the standouts
      const top = [...res.mine].sort((x, y) => y.wins - x.wins)[0], danger = [...res.theirs].sort((x, y) => y.wins - x.wins)[0];
      const tips = [];
      if (top && top.wins / top.of >= 0.5) tips.push(`Your best: ${top.m.name}`);
      if (danger && danger.wins / danger.of >= 0.5) tips.push(`Watch out for their ${danger.m.name}`);
      if (tips.length) box.append(el("p", "fnote", tips.join(" · ")));
      box.append(el("p", "fnote", "An estimate from levels, stats, types and moves (no abilities, items or switching)."));
    };
    draw();
    popup({ title: `You vs ${f.name}`, body: box, options: [["Close", () => {}]] });
  }
  const fmt = (n) => Number.isInteger(n) ? String(n) : n.toFixed(1);

  // ---------- UI: popups in the games' text-box style ----------
  let popResolve = null;
  function popup({ title, text, options, mon, body }) {
    const box = $("#fPop");
    box.querySelector(".wm-h").textContent = title;
    box.querySelector(".wm-say").textContent = text || "";
    box.querySelector(".wm-say").hidden = !text;
    box.querySelector(".fpbody").replaceChildren(...(body ? [body] : []));
    const ic = box.querySelector(".fmon");
    ic.hidden = !mon; if (mon) ic.replaceChildren(monIcon(mon));
    const row = box.querySelector(".wm-btns"); row.innerHTML = "";
    for (const [label, fn, cls] of options) {
      const b = document.createElement("button"); b.className = "wm-opt " + (cls || ""); b.textContent = label;
      b.onclick = () => { closePopup(); fn(); };
      row.append(b);
    }
    box.hidden = false; box.classList.remove("in"); void box.offsetWidth; box.classList.add("in");
  }
  function closePopup() { $("#fPop").hidden = true; $("#fPop .fpbody").replaceChildren(); }
  function waiting(text) { const w = $("#fWait"); w.hidden = false; waitingText(text); }
  function waitingText(t) { $("#fWait .wm-say").textContent = t; }
  function closeWaiting() { $("#fWait").hidden = true; }
  $("#fWaitCancel").onclick = () => {
    if (ut) { tell(ut.code, { t: "ut", s: "no", id: ut.id }); ut = null; closeWaiting(); return; }
    if (pending) tell(pending.code, { t: "cancel" });
    pending = null; D.cancelHost(); closeWaiting();
  };
  const vibrate = () => D.haptic?.("alert");

  // a little pixel Poké Ball for each Pokémon (shiny ones get a star)
  function monIcon(m) {
    const c = document.createElement("canvas"); c.width = 12; c.height = 12; c.className = "fball";
    const x = c.getContext("2d"), rows = ["...kkkk...", "..kRRRRk..", ".kRRwRRRk.", ".kRRRRRRk.", "kkkkwwkkkk", ".kWWkkWWk.", ".kWWWWWWk.", "..kWWWWk..", "...kkkk..."];
    const col = { k: "#283028", R: m.egg ? "#e8d8a0" : m.shiny ? "#f8c030" : "#f05030", w: "#ffffff", W: "#f0f0f0" };
    rows.forEach((r, j) => [...r].forEach((ch, i) => { if (ch !== ".") { x.fillStyle = col[ch]; x.fillRect(i + 1, j + 1, 1, 1); } }));
    return c;
  }

  // ---------- UI: the Friends screen ----------
  const openCards = new Set(); // friends whose card is opened up
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function badgeDots(n) {
    const bd = el("span", "fbadges"); bd.setAttribute("aria-label", n + " of 8 badges");
    for (let i = 0; i < 8; i++) bd.append(el("i", i < n ? "got" : ""));
    return bd;
  }
  // one game: its name, badges, stats line, and the party
  function gameBlock(g, onMon) {
    const box = el("div", "fgame" + (g.now ? " now" : ""));
    const head = el("div", "fghead");
    const t = el("b", "", g.game);
    if (g.now) t.append(el("em", "", "NOW"));
    head.append(t);
    if (!g.fan && g.badges != null) head.append(badgeDots(g.badges));
    box.append(head);
    const bits = [];
    if (g.name) bits.push(g.name);
    if (!g.fan && g.caught != null) bits.push(`${g.caught} caught`);
    bits.push(`${g.hours}h ${String(g.minutes).padStart(2, "0")}m`);
    if (g.champion) bits.push("★ Champion");
    if (g.mixed) bits.push("Mixed regions");
    box.append(el("small", "", bits.join(" · ")));
    if (g.party?.length) {
      const pt = el("div", "fparty");
      for (const mon of g.party) {
        const m = el(onMon ? "button" : "span", "fpmon" + (mon.shiny ? " shiny" : ""));
        m.title = monLine(mon);
        m.append(monIcon(mon), el("span", "", mon.egg ? "Egg" : mon.name), el("i", "", mon.egg ? "" : "Lv" + mon.level));
        if (onMon) m.onclick = () => onMon(mon);
        pt.append(m);
      }
      box.append(pt);
    }
    return box;
  }
  function showMon(mon) {
    if (!data.friends.some(isOn)) return toast("None of your friends are online");
    const n = tellAll({ t: "show", mon });
    toast(`Showed ${mon.nick || mon.name} to ${n} friend${n > 1 ? "s" : ""}`);
  }
  function render() {
    if (!$("#friends")) return;
    const m = me(), viaRelay = peerState !== "online" && Date.now() - relayOkAt < 60000; // the mailbox works even when direct links don't
    const dot = viaRelay ? "on" : { online: "on", connecting: "wait", error: "off", off: "off", dup: "wait" }[peerState];
    $("#fName").textContent = m.name.toUpperCase();
    $("#fCode").textContent = data.me.code.replace(/(....)(....)/, "$1 $2");
    $("#fState").className = "fdot " + dot;
    $("#fStateText").textContent = viaRelay ? "Online" : { online: "Online", connecting: "Connecting…", error: "Offline", off: "Offline", dup: "Reconnecting…" }[peerState];
    $("#fShare").checked = !!data.share;
    $("#fActivity").checked = !!data.activity;
    // requests
    const rq = $("#fRequests"); rq.replaceChildren();
    for (const [code, r] of requests) {
      const li = el("li");
      li.innerHTML = `<span class="fmn"><b>${esc(r.name)}</b><small>wants to be friends · ${code}</small></span>`;
      const a = el("button", "wm-opt fsm primary", "Add"); a.onclick = () => acceptRequest(code);
      const d = el("button", "wm-opt fsm", "No"); d.onclick = () => { requests.delete(code); (data.declined ||= {})[code] = Date.now(); saveRequests(); render(); };
      li.append(a, d); rq.append(li);
    }
    $("#fRequestsBox").hidden = !requests.size;
    // friends: online first, then by name; tap a card to open it
    const fl = $("#fList"); fl.replaceChildren();
    const n = data.friends.filter(isOn).length;
    $("#fCount").textContent = data.friends.length ? `${n} of ${data.friends.length} online` : "";
    if (!data.friends.length) fl.innerHTML = `<li class="empty">No friends yet. Share your code, or add theirs above.</li>`;
    const sorted = [...data.friends].sort((a, b) => (isOn(b) - isOn(a)) || (!!b.playing - !!a.playing) || a.name.localeCompare(b.name));
    for (const f of sorted) {
      const on = isOn(f), open = openCards.has(f.code);
      const li = el("li", "fcard" + (on ? " online" : "") + (open ? " open" : ""));
      const status = on
        ? (f.playing ? `${f.playing.link ? "Linked · " : "Playing "}${f.playing.title} · ${ago(f.playing.since, true)}` : "Online")
        : f.seen ? `Offline · seen ${ago(f.seen)}` : `Waiting for them to open Pocket Link`;
      const head = el("button", "fhead");
      head.setAttribute("aria-expanded", open ? "true" : "false");
      head.append(el("span", "fdot " + (on ? (f.playing ? "on play" : "on") : "off")));
      const nm = el("span", "fmn"); nm.append(el("b", "", f.name), el("small", "", status)); head.append(nm);
      // a peek at their party in the game they're playing (or their first game)
      const games = (f.progress || []).slice().sort((a, b) => b.now - a.now);
      const peek = games[0]?.party?.length ? games[0].party : f.team || [];
      if (peek.length && !open) { const pk = el("span", "fpeek"); for (const mon of peek.slice(0, 6)) pk.append(monIcon(mon)); head.append(pk); }
      head.append(el("span", "fchev", "›"));
      head.onclick = () => { open ? openCards.delete(f.code) : openCards.add(f.code); render(); };
      li.append(head);
      if (open) {
        const body = el("div", "fbody");
        if (games.length) for (const g of games) body.append(gameBlock(g));
        else if (f.team?.length) body.append(gameBlock({ game: f.region || "Team", hours: 0, minutes: 0, party: f.team, fan: true, name: "" }));
        else if (on && f.progress === null) body.append(el("p", "fnote", `${f.name} keeps their games private.`));
        else if (!on) body.append(el("p", "fnote", f.seen ? `You'll see ${f.name}'s games when they're online.` : `Code ${f.code}. They'll show up once you both have Pocket Link open.`));
        else body.append(el("p", "fnote", `${f.name} has no saves yet.`));
        const row = el("div", "fbtns");
        const mk = (label, fn, cls = "") => { const b = el("button", "wm-opt fsm " + cls, label); b.onclick = fn; return b; };
        const tr = mk("Trade", () => invite(f.code, "trade"), "primary"), bt = mk("Battle", () => invite(f.code, "battle"), "primary");
        tr.disabled = bt.disabled = !on;
        tr.title = bt.title = "Link cable trade or battle (FireRed, LeafGreen, Ruby, Sapphire, Emerald)";
        const row2 = el("div", "fbtns");
        if (games.some((g) => g.party?.some((m) => m.st))) row2.append(mk("Compare teams", () => compareWith(f)));
        if (games.some((g) => g.fan && /Unbound/.test(g.game))) { const u = mk("Unbound trade", () => ubOffer(f), "primary"); u.disabled = !on; row2.append(u); }
        if (row2.children.length) body.append(row2);
        row.append(tr, bt, mk("Remove", () => popup({ title: "Remove friend", text: `Remove ${f.name} from your friends?`, options: [["Remove", () => { data.friends = data.friends.filter((x) => x.code !== f.code); openCards.delete(f.code); try { conns.get(f.code)?.close(); } catch {} conns.delete(f.code); save(); render(); }, "primary"], ["Keep", () => {}]] }), "fremove"));
        body.append(row);
        li.append(body);
      }
      fl.append(li);
    }
    // what friends see of you
    if ($("#fMe").open) {
      const mine = $("#fMine"); mine.replaceChildren();
      let prog = [];
      try { prog = D.progress?.() || []; } catch {}
      if (!data.activity) mine.append(el("p", "fnote", "Hidden: friends don't see your games (see Privacy)."));
      else if (!prog.length) mine.append(el("p", "fnote", "Play a Pokémon GBA game and save, and your progress shows here."));
      for (const g of prog) { if (!data.share) g.party = []; mine.append(gameBlock(g, showMon)); }
    }
    D.badge(requests.size ? `${requests.size} request${requests.size > 1 ? "s" : ""}` : n ? `${n} online` : "");
  }
  $("#fMe").addEventListener("toggle", () => render());

  function addByCode(raw) {
    const code = clean(raw);
    if (code.length !== 8) return toast("A friend code has 8 letters and numbers");
    if (code === data.me.code) return toast("That's your own code");
    if (friend(code)) return toast("Already your friend");
    data.friends.push({ code, name: code, added: Date.now() });
    requests.delete(code);
    save(); render();
    start().then(() => dial(code));
    relayTell(code, { t: "req", name: me().name });
    friend(code).reqAt = Date.now(); save();
    relayStatus(true);
    setTimeout(relayPoll, 1500);
    toast("Friend request sent. They'll see it next time they open Pocket Link.", 4000);
  }

  $("#fAddBtn").onclick = () => { addByCode($("#fAddCode").value); $("#fAddCode").value = ""; };
  $("#fAddCode").onkeydown = (e) => { if (e.key === "Enter") $("#fAddBtn").click(); };
  $("#fTogether").checked = data.together !== false;
  $("#fTogether").onchange = () => { data.together = $("#fTogether").checked; save(); };
  $("#fActivity").checked = !!data.activity;
  $("#fActivity").onchange = () => { data.activity = $("#fActivity").checked; save(); broadcast(hello()); };
  $("#fShare").onchange = () => { data.share = $("#fShare").checked; save(); broadcast(hello()); render(); };
  $("#fRename").onclick = () => {
    const n = prompt("Your name for friends (leave empty to use your trainer's name):", data.me.name || "");
    if (n === null) return;
    data.me.name = n.trim().slice(0, 12) || undefined; save(); broadcast(hello()); render();
  };
  const link = () => location.origin + location.pathname + "?friend=" + data.me.code;
  $("#fCopy").onclick = async () => {
    const text = `Add me on Pocket Link! My friend code is ${data.me.code}: ${link()}`;
    try {
      if (navigator.share) await navigator.share({ title: "Pocket Link", text });
      else { await navigator.clipboard.writeText(text); toast("Copied your friend link"); }
    } catch (e) { if (e?.name !== "AbortError") toast("Your code is " + data.me.code); }
  };

  // open from a shared link: ?friend=CODE
  const q = new URLSearchParams(location.search).get("friend");
  if (q) {
    history.replaceState(null, "", location.pathname);
    setTimeout(() => { open(); if (clean(q) !== data.me.code && !friend(clean(q))) popup({ title: "Add friend?", text: `Add ${clean(q)} as a friend?`, options: [["Add friend", () => addByCode(q), "primary"], ["Not now", () => {}]] }); }, 300);
  }
  function open() { show("friends"); render(); start(); }
  // stay reachable whenever the app is open, so someone who adds your code can reach you
  // (even before you have any friends)
  start();
  // tell friends when what you're playing or your progress changes
  let lastSent = "";
  setInterval(() => {
    // a heartbeat, so a friend whose phone went away shows as offline within about half a minute
    for (const [code, c] of conns) {
      if (Date.now() - (heard.get(code) || Date.now()) > 35000) { try { c.close(); } catch {} if (conns.get(code) === c) c.emit?.("close"); continue; }
      if (!heard.has(code)) heard.set(code, Date.now());
      try { c.send({ t: "ping" }); } catch {}
    }
    if (document.hidden) return;
    relayStatus();
    if (!conns.size) { if ($("#friends")?.classList.contains("active")) render(); return; }
    const h = hello(), k = JSON.stringify([h.playing?.title, h.playing?.link, h.progress, h.name, data.activity]);
    if (k !== lastSent) { lastSent = k; broadcast(h); }
    if ($("#friends")?.classList.contains("active")) render(); // keeps "12 min" fresh
  }, 10000);
  addEventListener("pagehide", () => { for (const c of conns.values()) { try { c.send({ t: "bye" }); } catch {} } relayBye(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { relayBye(); return; }
    relayStatus(true); relayPoll();
    if (fpeer) { if (fpeer.disconnected) try { fpeer.reconnect(); } catch {} poll(); }
  });

  // ---------- mailbox relay ----------
  // Phone-to-phone links often can't be made on mobile data, and both phones had to be open at once.
  // So friend requests, names, what you're playing, progress, party, and invites also go through a
  // public message relay (ntfy.sh, plain HTTPS). Each friend code has a mailbox (requests and invites
  // for you) and a status board (what friends see of you); their names are hashes of the code.
  // The relay keeps messages for 12 hours, so a request waits until the other person opens the app.
  const RELAY = D.RELAY;
  const topicCache = new Map();
  async function topic(kind, code) {
    const k = kind + code;
    if (!topicCache.has(k)) {
      const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("pocketlink/" + kind + "/" + code)));
      topicCache.set(k, "pl" + kind[0] + [...h.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join(""));
    }
    return topicCache.get(k);
  }
  async function relayPost(t, m) {
    if (!RELAY) return false;
    // the relay takes up to 4 KB as a message. If it's too long, trim in steps: moves of games you're not
    // playing, then all moves, then parties of games you're not playing, then all parties, then progress.
    const mk = (prog) => JSON.stringify({ ...m, ...(prog ? { progress: prog } : {}), from: data.me.code, v: 2 });
    let body = mk();
    if (body.length > 3800 && m.progress) {
      const steps = [
        (g) => g.now ? g : { ...g, party: g.party.map(({ mv, ...x }) => x) },
        (g) => ({ ...g, party: g.party.map(({ mv, ...x }) => x) }),
        (g) => g.now ? { ...g, party: g.party.map(({ mv, ...x }) => x) } : { ...g, party: [] },
        (g) => ({ ...g, party: [] }),
      ];
      for (const st of steps) { body = mk(m.progress.map((g) => st({ ...g, party: g.party || [] }))); if (body.length <= 3800) break; }
    }
    if (body.length > 3800) body = JSON.stringify({ ...m, progress: [], team: null, from: data.me.code, v: 2 });
    try { const r = await fetch(RELAY + "/" + (await topic(...t)), { method: "POST", body, keepalive: body.length < 60000 }); return r.ok; } catch { return false; }
  }
  function relayTell(code, m) { if (!RELAY) return false; relayPost(["mailbox", code], m); return true; }
  // what friends see of you, on your status board: when it changes, and every few minutes so you stay "online"
  let relayLast = "", relayLastAt = 0, relayOff = false;
  function relayStatus(force) {
    if (!RELAY || !data.friends.length) return;
    const h = hello(), m = { t: "st", name: h.name, team: h.team, region: h.region, game: h.game };
    if ("playing" in h) { m.playing = h.playing; m.progress = h.progress; }
    const k = JSON.stringify([m.name, m.playing?.title, m.playing?.link, m.progress, m.team]);
    const now = Date.now();
    if (!force && !relayOff && k === relayLast && now - relayLastAt < 4 * 60000) return;
    if (!force && k !== relayLast && now - relayLastAt < 15000 && !relayOff) return; // at most every 15 s
    relayLast = k; relayLastAt = now; relayOff = false;
    relayPost(["status", data.me.code], m);
  }
  function relayBye() {
    if (!RELAY || !data.friends.length || relayOff) return;
    relayOff = true;
    relayPost(["status", data.me.code], { t: "st", bye: true, name: me().name });
  }
  // read your mailbox and your friends' status boards
  let relaySince = 0, relayBusy = false;
  const relaySeen = new Set();
  async function relayPoll() {
    if (!RELAY || relayBusy || document.hidden) return;
    relayBusy = true;
    try {
      const mine = await topic("mailbox", data.me.code);
      const boards = new Map();
      for (const f of data.friends) boards.set(await topic("status", f.code), f.code);
      const topics = [mine, ...boards.keys()].join(",");
      const r = await fetch(`${RELAY}/${topics}/json?poll=1&since=${relaySince ? relaySince - 5 : "12h"}`, { cache: "no-store" });
      if (!r.ok) return;
      if (Date.now() - relayOkAt > 60000) setTimeout(render, 0);
      relayOkAt = Date.now();
      const lines = (await r.text()).split("\n").filter(Boolean);
      let changed = false;
      for (const line of lines) {
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.event !== "message" || !ev.id || relaySeen.has(ev.id)) continue;
        relaySeen.add(ev.id);
        relaySince = Math.max(relaySince, ev.time | 0);
        let m; try { m = JSON.parse(ev.message); } catch { continue; }
        if (!m || typeof m !== "object" || typeof m.t !== "string") continue;
        const from = clean(m.from);
        if (from.length !== 8 || from === data.me.code) continue;
        const at = (ev.time | 0) * 1000;
        if (ev.topic === mine) changed = onMailbox(from, m, at) || changed;
        else if (boards.get(ev.topic) === from) changed = onStatus(from, m, at) || changed;
      }
      if (changed) { save(); render(); }
    } catch (e) { console.warn("relay", e); } finally { relayBusy = false; }
  }
  function onMailbox(code, m, at) {
    const f = friend(code), name = String(m.name || "").slice(0, 16);
    // a message from a friend means they're online right now
    if (f && Date.now() - at < RELAY_FRESH && at >= (f.relayAt || 0)) { f.relayAt = at; f.relayBye = false; }
    if (m.t === "req") {
      if (f) { // they added us back (or both added each other): just friends now
        if (name) f.name = name;
        if (!f.ackd) { f.ackd = true; relayTell(code, { t: "acc", name: me().name }); }
        return true;
      }
      if (requests.has(code) || (data.declined?.[code] || 0) > at) return false;
      requests.set(code, { name: name || "Someone", at });
      saveRequests(); vibrate();
      friendRequestPopup(code, name);
      return true;
    }
    if (m.t === "acc") { if (f) { if (name) f.name = name; f.ackd = true; return true; } return false; }
    if (!f) return false;
    // invites and their answers are only good for a couple of minutes
    if ((m.t === "invite" || m.t === "reply" || m.t === "cancel") && Date.now() - at > 120000) return false;
    if (m.t === "ut" && Date.now() - at > 600000) return false; // trade messages are good for 10 minutes
    if (["invite", "reply", "cancel", "show", "ut"].includes(m.t)) onData(code, null, m);
    return false;
  }
  function onStatus(code, m, at) {
    const f = friend(code);
    if (!f || m.t !== "st" || at < (f.relayAt || 0)) return false;
    if (m.bye) {
      f.relayBye = true; f.relayAt = at; f.seen = at;
      if (!conns.get(code)?.open) { f.playing = null; for (const g of f.progress || []) g.now = false; }
      return true;
    }
    f.relayBye = false; f.relayAt = at;
    if (!conns.get(code)?.open) {
      if (m.playing) m.playing = { ...m.playing, for: (+m.playing.for || 0) + Math.max(0, Date.now() - at) };
      applyHello(f, m);
    } else if (m.name) f.name = String(m.name).slice(0, 16);
    f.ackd = true;
    return true;
  }
  // a request still waiting from last time: ask again once when the app opens
  if (requests.size) setTimeout(() => { const [code, r] = [...requests][0] || []; if (code && requests.has(code) && $("#fPop").hidden) friendRequestPopup(code, r.name); }, 2500);
  if (RELAY) {
    setTimeout(() => {
      relayStatus(true); relayPoll();
      // friends we've never actually reached: send the request again (every few hours), through the mailbox
      let any = false;
      for (const f of data.friends) if (!f.ackd && !f.seen && Date.now() - (f.reqAt || 0) > 3 * 3600000) { f.reqAt = Date.now(); relayTell(f.code, { t: "req", name: me().name }); any = true; }
      if (any) save();
    }, 1200);
    setInterval(relayPoll, 10000);
  }

  // play together (together.js): position updates go to every online friend, only while you allow it
  const net = {
    broadcast(m) { if (data.together !== false) broadcast(m); },
    send(code, m) { if (data.together !== false && friend(code)) send(code, m); },
  };
  return { open, render, net, invite, popup, start, refresh: () => { broadcast(hello()); render(); }, get code() { return data.me.code; } };
}
