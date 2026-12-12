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
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {} };
  save();
  const friend = (code) => data.friends.find((f) => f.code === code);

  // ---------- presence ----------
  let fpeer = null, starting = null, pollTimer = 0, peerState = "off";
  const conns = new Map(); // code -> open DataConnection
  const requests = new Map(); // code -> { name } (people who added you)

  function me() {
    const t = D.trainer(data.teamRegion);
    return { name: data.me.name || t?.name || "Trainer", team: data.share && t ? t.party.slice(0, 6) : null, region: t?.region || null, game: t?.game || null };
  }
  function hello() { const m = me(); return { t: "hello", name: m.name, team: m.team, region: m.region, game: m.game }; }

  async function start() {
    if (fpeer || starting) return starting;
    starting = (async () => {
      const Peer = await loadPeer().catch(() => null);
      if (!Peer) { peerState = "error"; render(); return; }
      peerState = "connecting"; render();
      const p = new Peer(idOf(data.me.code), { debug: 0, ...PEER_OPTS });
      fpeer = p;
      p.on("open", () => { peerState = "online"; render(); poll(); });
      p.on("connection", (c) => attach(c));
      p.on("disconnected", () => { peerState = "connecting"; render(); setTimeout(() => { try { p.reconnect(); } catch {} }, 3000); });
      p.on("error", (e) => {
        if (e.type === "peer-unavailable") return; // a friend is offline: normal
        if (e.type === "unavailable-id") { peerState = "dup"; render(); return; }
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
    if (!fpeer || conns.has(code)) return;
    const c = fpeer.connect(idOf(code), { reliable: true, metadata: { v: 1 } });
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
    c.on("close", () => { if (conns.get(code) === c) { conns.delete(code); render(); } });
    c.on("error", () => {});
  }
  const send = (code, m) => { const c = conns.get(code); if (c?.open) { c.send(m); return true; } return false; };
  function broadcast(m) { for (const code of conns.keys()) if (friend(code)) send(code, m); }

  // ---------- messages ----------
  function onData(code, c, m) {
    if (!m || typeof m !== "object" || typeof m.t !== "string") return;
    const f = friend(code);
    const name = String(m.name || "").slice(0, 16);
    if (m.t === "hello") {
      if (f) {
        applyHello(f, m);
        save(); render();
      } else if (!requests.has(code)) {
        requests.set(code, { name: name || "Someone", hello: m });
        render();
        popup({ title: "Friend request", text: `${name || "Someone"} (${code}) added you as a friend. Add them back?`, options: [
          ["Add friend", () => acceptRequest(code), "primary"], ["Not now", () => {}],
        ] });
      }
      return;
    }
    if (!f) return; // everything else only from friends
    if (m.t === "where" || m.t === "look" || m.t === "needlook") { if (data.together !== false) D.onTogether?.(code, f.name, m); return; }
    if (m.t === "invite") {
      const kind = m.kind === "battle" ? "battle" : "trade", region = String(m.region || ""), room = clean(m.room).slice(0, 6);
      if (room.length !== 6) return;
      vibrate();
      popup({ title: kind === "battle" ? "Battle invite!" : "Trade invite!",
        text: `${f.name} wants to ${kind === "battle" ? "BATTLE" : "TRADE"} in ${region}${m.game ? " (" + String(m.game).slice(0, 12) + ")" : ""}! Join them?`,
        options: [
          ["Yes", () => { send(code, { t: "reply", id: m.id, ok: true }); join(f, region, room, kind); }, "primary"],
          ["No", () => send(code, { t: "reply", id: m.id, ok: false })],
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
    f.name = String(m.name || "").slice(0, 16) || f.name;
    f.team = Array.isArray(m.team) ? m.team.slice(0, 6).map(safeMon).filter(Boolean) : null;
    f.region = typeof m.region === "string" ? m.region.slice(0, 12) : null;
    f.seen = Date.now();
  }
  function safeMon(x) {
    if (!x || typeof x !== "object") return null;
    const level = Math.max(1, Math.min(100, x.level | 0));
    return { name: String(x.name || "?").slice(0, 12), nick: String(x.nick || "").slice(0, 10), level, shiny: !!x.shiny, egg: !!x.egg, species: x.species | 0 };
  }
  const monLine = (m) => m.egg ? "an Egg" : `${m.nick && m.nick.toUpperCase() !== m.name.toUpperCase() ? m.nick + " the " : ""}${m.name}, Lv. ${m.level}.`;

  function acceptRequest(code) {
    const r = requests.get(code);
    requests.delete(code);
    if (!friend(code)) { const f = { code, name: r?.name || code, added: Date.now() }; if (r?.hello) applyHello(f, r.hello); data.friends.push(f); }
    save();
    const c = conns.get(code);
    if (c?.open) c.send(hello()); else dial(code);
    render();
    toast(`${r?.name || code} is now your friend`);
  }

  // ---------- invites ----------
  let pending = null;
  async function invite(code, kind, preferGame) {
    const f = friend(code);
    if (!f) return;
    if (!conns.get(code)?.open) return toast(`${f.name} isn't online right now`, 3000);
    const regs = D.linkRegions(); // [{ id, g, game, save }]
    if (!regs.length) return toast("You need a Kanto or Hoenn game with a save to link", 3500);
    const go = async (r) => {
      const id = Math.random().toString(36).slice(2, 10);
      waiting(`Opening a room for you and ${f.name}…`);
      const room = await D.hostInvite(r);
      if (!room) { closeWaiting(); return; }
      pending = { id, code, room };
      if (!send(code, { t: "invite", id, kind, region: r.id, game: r.game, room })) { D.cancelHost(); closeWaiting(); return toast(`${f.name} went offline`); }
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

  // ---------- UI: popups in the games' text-box style ----------
  let popResolve = null;
  function popup({ title, text, options, mon }) {
    const box = $("#fPop");
    box.querySelector(".wm-h").textContent = title;
    box.querySelector(".wm-say").textContent = text;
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
  function closePopup() { $("#fPop").hidden = true; }
  function waiting(text) { const w = $("#fWait"); w.hidden = false; waitingText(text); }
  function waitingText(t) { $("#fWait .wm-say").textContent = t; }
  function closeWaiting() { $("#fWait").hidden = true; }
  $("#fWaitCancel").onclick = () => {
    if (pending) send(pending.code, { t: "cancel" });
    pending = null; D.cancelHost(); closeWaiting();
  };
  function vibrate() { try { navigator.vibrate?.([30, 40, 30]); } catch {} }

  // a little pixel Poké Ball for each Pokémon (shiny ones get a star)
  function monIcon(m) {
    const c = document.createElement("canvas"); c.width = 12; c.height = 12; c.className = "fball";
    const x = c.getContext("2d"), rows = ["...kkkk...", "..kRRRRk..", ".kRRwRRRk.", ".kRRRRRRk.", "kkkkwwkkkk", ".kWWkkWWk.", ".kWWWWWWk.", "..kWWWWk..", "...kkkk..."];
    const col = { k: "#283028", R: m.egg ? "#e8d8a0" : m.shiny ? "#f8c030" : "#f05030", w: "#ffffff", W: "#f0f0f0" };
    rows.forEach((r, j) => [...r].forEach((ch, i) => { if (ch !== ".") { x.fillStyle = col[ch]; x.fillRect(i + 1, j + 1, 1, 1); } }));
    return c;
  }

  // ---------- UI: the Friends screen ----------
  function render() {
    if (!$("#friends")) return;
    const m = me(), dot = { online: "on", connecting: "wait", error: "off", off: "off", dup: "off" }[peerState];
    $("#fName").textContent = m.name.toUpperCase();
    $("#fCode").textContent = data.me.code.replace(/(....)(....)/, "$1 $2");
    $("#fState").className = "fdot " + dot;
    $("#fStateText").textContent = { online: "Online", connecting: "Connecting…", error: "Offline", off: "Offline", dup: "Open in another tab" }[peerState];
    $("#fShare").checked = !!data.share;
    // which save's team friends see
    const regs = D.teamRegions(), sel = $("#fTeamRegion");
    sel.innerHTML = regs.map((r) => `<option value="${esc(r.id)}">${esc(r.id)} · ${esc(r.game)}</option>`).join("") || `<option value="">No save yet</option>`;
    if (regs.some((r) => r.id === data.teamRegion)) sel.value = data.teamRegion;
    const team = $("#fTeam"); team.innerHTML = "";
    const t = D.trainer(data.teamRegion);
    if (!t || !t.party.length) team.innerHTML = `<li class="empty">Play a Kanto or Hoenn game and save to see your team here.</li>`;
    else for (const mon of t.party) {
      const li = document.createElement("li");
      li.append(monIcon(mon));
      li.insertAdjacentHTML("beforeend", `<span class="fmn"><b>${esc(mon.egg ? "Egg" : mon.nick || mon.name)}</b><small>${mon.egg ? "" : esc(mon.name) + " · Lv. " + mon.level}${mon.shiny ? " · ★ shiny" : ""}</small></span>`);
      const b = document.createElement("button"); b.className = "wm-opt fsm"; b.textContent = "Show";
      b.onclick = () => {
        const n = [...conns.keys()].filter((c) => friend(c)).length;
        if (!n) return toast("None of your friends are online");
        broadcast({ t: "show", mon });
        toast(`Showed ${mon.nick || mon.name} to ${n} friend${n > 1 ? "s" : ""}`);
      };
      li.append(b);
      team.append(li);
    }
    // requests
    const rq = $("#fRequests"); rq.innerHTML = "";
    for (const [code, r] of requests) {
      const li = document.createElement("li");
      li.innerHTML = `<span class="fdot on"></span><span class="fmn"><b>${esc(r.name)}</b><small>wants to be friends · ${code}</small></span>`;
      const a = document.createElement("button"); a.className = "wm-opt fsm primary"; a.textContent = "Add"; a.onclick = () => acceptRequest(code);
      const d = document.createElement("button"); d.className = "wm-opt fsm"; d.textContent = "No"; d.onclick = () => { requests.delete(code); render(); };
      li.append(a, d); rq.append(li);
    }
    $("#fRequestsBox").hidden = !requests.size;
    // friends
    const fl = $("#fList"); fl.innerHTML = "";
    if (!data.friends.length) fl.innerHTML = `<li class="empty">No friends yet. Send them your code, or add theirs above.</li>`;
    const sorted = [...data.friends].sort((a, b) => (conns.has(b.code) - conns.has(a.code)) || a.name.localeCompare(b.name));
    for (const f of sorted) {
      const on = !!conns.get(f.code)?.open;
      const li = document.createElement("li"); li.className = "ffriend" + (on ? " online" : "");
      li.innerHTML = `<div class="frow"><span class="fdot ${on ? "on" : "off"}"></span><span class="fmn"><b>${esc(f.name)}</b><small>${on ? "Online" + (f.region ? " · playing " + esc(f.region) : "") : "Offline · " + f.code}</small></span></div>`;
      if (f.team?.length) {
        const tl = document.createElement("div"); tl.className = "fteam";
        for (const mon of f.team) { const s = document.createElement("span"); s.title = monLine(mon); s.append(monIcon(mon), document.createTextNode(mon.egg ? "Egg" : `${mon.name} ${mon.level}`)); tl.append(s); }
        li.append(tl);
      }
      const row = document.createElement("div"); row.className = "fbtns";
      const mk = (label, fn, cls = "") => { const b = document.createElement("button"); b.className = "wm-opt fsm " + cls; b.textContent = label; b.onclick = fn; b.disabled = !on && label !== "Remove"; return b; };
      row.append(mk("Trade", () => invite(f.code, "trade"), "primary"), mk("Battle", () => invite(f.code, "battle"), "primary"),
        mk("Remove", () => popup({ title: "Remove friend", text: `Remove ${f.name} from your friends?`, options: [["Remove", () => { data.friends = data.friends.filter((x) => x.code !== f.code); try { conns.get(f.code)?.close(); } catch {} conns.delete(f.code); save(); render(); }, "primary"], ["Keep", () => {}]] })));
      li.append(row);
      fl.append(li);
    }
    const n = [...conns.keys()].filter((c) => friend(c)).length;
    D.badge(requests.size ? `${requests.size} request${requests.size > 1 ? "s" : ""}` : n ? `${n} online` : "");
  }

  function addByCode(raw) {
    const code = clean(raw);
    if (code.length !== 8) return toast("A friend code has 8 letters and numbers");
    if (code === data.me.code) return toast("That's your own code");
    if (friend(code)) return toast("Already your friend");
    data.friends.push({ code, name: code, added: Date.now() });
    requests.delete(code);
    save(); render();
    start().then(() => dial(code));
    toast("Friend added. They'll show up when you're both online.", 3500);
  }

  $("#fAddBtn").onclick = () => { addByCode($("#fAddCode").value); $("#fAddCode").value = ""; };
  $("#fAddCode").onkeydown = (e) => { if (e.key === "Enter") $("#fAddBtn").click(); };
  $("#fTogether").checked = data.together !== false;
  $("#fTogether").onchange = () => { data.together = $("#fTogether").checked; save(); };
  $("#fShare").onchange = () => { data.share = $("#fShare").checked; save(); broadcast(hello()); render(); };
  $("#fTeamRegion").onchange = () => { data.teamRegion = $("#fTeamRegion").value; save(); broadcast(hello()); render(); };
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
  // stay reachable while the app is open, once you have friends
  if (data.friends.length) start();
  document.addEventListener("visibilitychange", () => { if (!document.hidden && fpeer) { if (fpeer.disconnected) try { fpeer.reconnect(); } catch {} poll(); } });

  // play together (together.js): position updates go to every online friend, only while you allow it
  const net = {
    broadcast(m) { if (data.together !== false) broadcast(m); },
    send(code, m) { if (data.together !== false && friend(code)) send(code, m); },
  };
  return { open, render, net, invite, popup, start, refresh: () => { broadcast(hello()); render(); }, get code() { return data.me.code; } };
}
