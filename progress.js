// Your progress: bring a save over from another emulator (Delta and others), and move everything
// (saves, save states, skins, settings) to another device with a code. No account, no sign-up.
//
// Moving: this device packs everything into one file, compresses it, and encrypts it with a key made
// from a 12-letter code. The encrypted file goes to the public relay (ntfy.sh) as an attachment, under
// a topic name also made from the code. The other device types the code, finds the file, and unpacks it.
// The relay only ever sees encrypted bytes, and deletes them after a few hours. Game files never move.
import * as WORLD from "./world.js?v=2026.12.14-6";

const A32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
const STATES = "/data/states/", SKINS = "/data/skins/";
const LIMIT = 14.5 * 1024 * 1024; // the relay keeps files up to 15 MB
const PENDING = "pl-pending-saves"; // saves that arrived before their game did: { gameId: [names] }

export function initProgress(D) {
  const { $, toast, M } = D;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const fmtMB = (n) => (n / 1048576).toFixed(n < 1048576 ? 2 : 1) + " MB";

  // ---------- which game a save goes with ----------
  // an id for a game that's the same on every device, whatever its file is called
  function gameId(g) {
    if (g === D.UB) return "UB";
    const i = D.identify(g);
    return i?.code ? (D.isDS(g) ? "DS:" : "GBA:") + i.code : null;
  }
  const famOf = (g) => g === D.UB ? "frlg" : WORLD.FAMILY[D.identify(g)?.name] || null;
  // the save in plain words: whose it is, how long they've played, who's in the party
  function describe(bytes, fam, unbound) {
    if (!fam) return null;
    const names = unbound ? D.ubSpeciesNames() : null;
    const p = WORLD.readProgress(bytes, fam, unbound), party = WORLD.readSaveParty(bytes, fam, names ? names.name : D.SPECIES, names ? names.max : 411) || [];
    if (!p) return null;
    const bits = [p.name || "?", `${p.hours}h ${String(p.minutes).padStart(2, "0")}m played`];
    if (!unbound && p.badges != null) bits.push(`${p.badges} badge${p.badges === 1 ? "" : "s"}`);
    return { text: bits.join(" · "), party: party.map((m) => (m.egg ? "Egg" : m.name) + (m.egg ? "" : " Lv" + m.level)).join(", "), hours: p.hours * 60 + p.minutes };
  }
  const saveOf = (g) => D.SAVES + D.base(g) + ".sav";

  // ---------- bring a save from Delta (or any other emulator) ----------
  let picked = null; // { bytes, name, info }
  $("#deltaPick").onclick = () => $("#deltaInput").click();
  $("#deltaInput").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    let bytes;
    try { bytes = await D.readFile(f); } catch (err) { e.target.value = ""; return toast("Couldn't read that file: " + err.message, 4000); }
    e.target.value = "";
    if (bytes.length < 512) return toast("That file is too small to be a save", 4000);
    picked = { bytes, name: f.name || "save.sav", info: WORLD.identifySave(bytes) };
    renderDelta();
  };
  function renderDelta() {
    const box = $("#deltaResult");
    box.replaceChildren();
    box.hidden = !picked;
    if (!picked) return;
    const { info, bytes } = picked;
    // the games on this phone this save could belong to
    const games = D.allGames();
    let fit = games;
    if (info?.unbound) fit = games.filter((g) => g === D.UB);
    else if (info?.maybe?.length) fit = games.filter((g) => g !== D.UB && info.maybe.includes(famOf(g)));
    else if (bytes.length >= 262144 && !info) fit = games.filter(D.isDS).concat(games.filter((g) => !D.isDS(g)));
    const what = info?.unbound ? "Pokémon Unbound" : info?.fam === "frlg" ? "Pokémon FireRed or LeafGreen" : info?.fam === "e" ? "Pokémon Emerald" : info?.fam === "rs" ? "Pokémon Ruby or Sapphire" : info?.maybe?.length ? "Pokémon Ruby, Sapphire or Emerald" : null;
    box.append(el("b", "", what ? `A save from ${what}` : `A save file (${fmtMB(bytes.length)})`));
    const fam = info?.unbound ? "frlg" : info?.fam || info?.maybe?.[0];
    const d = fam ? describe(bytes, fam, !!info?.unbound) : null;
    if (d) { box.append(el("p", "hint", d.text)); if (d.party) box.append(el("p", "hint", "Party: " + d.party)); }
    if (!games.length) { box.append(el("p", "hint", "Add the game first (under Games, saves & settings), then choose the save again.")); return; }
    if (!fit.length) {
      box.append(el("p", "hint", `You don't have ${what || "that game"} on this phone yet. Add it first, then choose the save again.`));
      return;
    }
    const sel = el("select", "dsel");
    for (const g of fit) { const o = el("option", "", D.pretty(g) + (D.isDS(g) ? " (DS)" : "")); o.value = g; sel.append(o); }
    const row = el("label", "drow", "Use it for ");
    row.append(sel);
    box.append(row);
    const now = el("p", "hint dnow");
    const showNow = async () => {
      const g = sel.value;
      now.textContent = "";
      if (D.isDS(g)) { if (D.dsSaves.has(g)) now.textContent = "This replaces the save you have for it here (a backup is kept)."; return; }
      if (!D.exists(saveOf(g))) { now.textContent = "There's no save for it here yet."; return; }
      const mine = describe(D.M().FS.readFile(saveOf(g)), famOf(g), g === D.UB);
      now.textContent = mine ? `Your save here: ${mine.text}. It'll be replaced (a backup is kept).` : "This replaces the save you have for it here (a backup is kept).";
      if (mine && d && mine.hours > d.hours) now.textContent += " Careful: the one here has more play time.";
    };
    sel.onchange = showNow; showNow();
    box.append(now);
    const go = el("button", "btn primary", "Use this save");
    go.onclick = async () => {
      const g = sel.value;
      if (D.mode() && D.session()?.game === g) return toast("Quit the game first (save in it if you want, then Quit)", 4000);
      try {
        if (D.isDS(g)) {
          const old = await D.DSS.getSave(g);
          if (old) await D.DSS.putSave(g + " (before import)", old);
          await D.DSS.putSave(g, bytes); D.dsSaves.add(g);
        } else {
          backupSave(g, "before import");
          D.M().FS.writeFile(saveOf(g), bytes);
          await D.sync(true);
        }
        picked = null; renderDelta(); D.refreshLists();
        toast(`Done! Your save is now in ${D.pretty(g)}. Tap Start to play.`, 5000);
      } catch (err) { console.error(err); toast("Couldn't use that save: " + (err?.message || err), 5000); }
    };
    box.append(go);
  }
  function backupSave(g, why) {
    const s = saveOf(g);
    if (!D.exists(s)) return;
    try { D.M().FS.mkdir(D.SAVES + "backup"); } catch {}
    D.M().FS.writeFile(`${D.SAVES}backup/${D.base(g)} (${why} ${new Date().toISOString().slice(0, 16).replace(":", "-")}).sav`, D.M().FS.readFile(s));
  }

  // ---------- move to another device ----------
  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => A32[n % 32]).join("");
  const cleanCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  const showCode = (c) => c.replace(/(....)(....)(....)/, "$1-$2-$3");
  async function derive(code) {
    const h = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
    const t = await h("pocketlink/move/topic/" + code), k = await h("pocketlink/move/key/" + code);
    const topic = "plv" + [...t.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const key = await crypto.subtle.importKey("raw", k, "AES-GCM", false, ["encrypt", "decrypt"]);
    return { topic, key };
  }
  const gz = async (u8, dir) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(dir === "in" ? new CompressionStream("gzip") : new DecompressionStream("gzip"))).arrayBuffer());

  // everything to move: [{ kind, name, bytes, id }]
  async function collect() {
    const M = D.M(), files = [];
    const ls = (dir) => { try { return M.FS.readdir(dir).filter((f) => f !== "." && f !== ".." && !M.FS.isDir(M.FS.stat(dir + f).mode)); } catch { return []; } };
    const byBase = new Map(D.allGames().filter((g) => !D.isDS(g)).map((g) => [D.base(g), g]));
    for (const f of ls(D.SAVES)) { const g = byBase.get(D.base(f)); files.push({ kind: "save", name: f, bytes: M.FS.readFile(D.SAVES + f), id: g ? gameId(g) : null }); }
    for (const f of ls(STATES)) { if (/\.ss9$/.test(f)) continue; const g = byBase.get(f.replace(/\.ss\d+$/, "")); files.push({ kind: "state", name: f, bytes: M.FS.readFile(STATES + f), id: g ? gameId(g) : null }); }
    for (const f of ls(SKINS)) files.push({ kind: "skin", name: f, bytes: M.FS.readFile(SKINS + f) });
    for (const g of await D.DSS.listSaves()) { const b = await D.DSS.getSave(g); if (b) files.push({ kind: "dssave", name: g, bytes: b, id: D.dsGames.has(g) ? gameId(g) : null }); }
    for (const k of await D.DSS.listStates()) { const [g, slot] = String(k).split("#"); const b = await D.DSS.getState(g, slot); if (b) files.push({ kind: "dsstate", name: k, bytes: b, id: D.dsGames.has(g) ? gameId(g) : null }); }
    const settings = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("pl-")) settings[k] = localStorage.getItem(k); }
    return { files, settings };
  }
  function pack({ files, settings }) {
    const head = new TextEncoder().encode(JSON.stringify({ v: 1, at: Date.now(), settings, files: files.map(({ kind, name, id, bytes }) => ({ kind, name, id, size: bytes.length })) }));
    const total = 4 + head.length + files.reduce((n, f) => n + f.bytes.length, 0), out = new Uint8Array(total);
    new DataView(out.buffer).setUint32(0, head.length, true);
    out.set(head, 4);
    let o = 4 + head.length;
    for (const f of files) { out.set(f.bytes, o); o += f.bytes.length; }
    return out;
  }
  function unpack(u8) {
    const n = new DataView(u8.buffer, u8.byteOffset).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(u8.subarray(4, 4 + n)));
    let o = 4 + n;
    const files = head.files.map((f) => { const b = u8.slice(o, o + f.size); o += f.size; return { ...f, bytes: b }; });
    return { ...head, files };
  }

  $("#moveSend").onclick = async () => {
    if (!D.RELAY) return toast("Moving needs the internet relay, which is turned off", 4000);
    if (D.mode()) return toast("Quit your game first, so its latest save goes along", 4000);
    const btn = $("#moveSend"), out = $("#moveOut");
    btn.disabled = true; out.hidden = false; out.replaceChildren(el("p", "hint", "Packing up your progress…"));
    try {
      await D.sync(true);
      let { files, settings } = await collect();
      if (!files.some((f) => f.kind === "save" || f.kind === "dssave")) throw new Error("There are no saves on this device yet.");
      // too big for the relay? leave out save states, then skins
      let left = [];
      const size = () => files.reduce((n, f) => n + f.bytes.length, 0);
      let blob = await gz(pack({ files, settings }), "in");
      for (const drop of [["dsstate"], ["state"], ["skin"]]) {
        if (blob.length + 64 <= LIMIT) break;
        const gone = files.filter((f) => drop.includes(f.kind));
        if (!gone.length) continue;
        left.push(...new Set(gone.map((f) => ({ dsstate: "DS save states", state: "save states", skin: "skins" })[f.kind])));
        files = files.filter((f) => !drop.includes(f.kind));
        blob = await gz(pack({ files, settings }), "in");
      }
      if (blob.length + 64 > LIMIT) throw new Error(`Your saves are too big to move at once (${fmtMB(blob.length)}).`);
      const code = newCode(), { topic, key } = await derive(code);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const enc = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, blob));
      const body = new Uint8Array(12 + enc.length); body.set(iv); body.set(enc, 12);
      out.replaceChildren(el("p", "hint", `Sending (${fmtMB(body.length)})…`));
      const r = await fetch(`${D.RELAY}/${topic}?filename=pocketlink-move.bin`, { method: "PUT", body });
      if (!r.ok) throw new Error(r.status === 413 ? "That's too big for the relay." : r.status === 429 ? "The relay is busy. Try again in a minute." : "The relay said no (" + r.status + ").");
      // the code
      const link = location.origin + location.pathname + "?move=" + code;
      out.replaceChildren();
      out.append(el("p", "hint", "On your other device, open Pocket Link → Your progress → Get from another device, and type:"));
      out.append(el("b", "movecode", showCode(code)));
      const nSaves = files.filter((f) => f.kind === "save" || f.kind === "dssave").length, nStates = files.filter((f) => /state/.test(f.kind)).length, nSkins = files.filter((f) => f.kind === "skin" && f.name !== "index.json").length;
      out.append(el("p", "hint", `${nSaves} save${nSaves === 1 ? "" : "s"}${nStates ? `, ${nStates} save state${nStates === 1 ? "" : "s"}` : ""}${nSkins ? `, ${nSkins} skin${nSkins === 1 ? "" : "s"}` : ""} and your settings and friends. The code works for 3 hours.${left.length ? " Left out (too big): " + left.join(", ") + "." : ""}`));
      const share = el("button", "btn", "Send the link to my other device");
      share.onclick = async () => {
        try { if (navigator.share) await navigator.share({ title: "Pocket Link progress", text: "Open this on your other device to bring your Pocket Link progress over:", url: link }); else { await navigator.clipboard.writeText(link); toast("Link copied"); } } catch {}
      };
      out.append(share);
    } catch (err) {
      console.warn(err);
      out.replaceChildren(el("p", "hint", "Couldn't send: " + (err?.message || err)));
    } finally { btn.disabled = false; }
  };

  $("#moveCode").oninput = () => { const v = cleanCode($("#moveCode").value); if (v.length === 12) $("#moveGet").focus(); };
  $("#moveGet").onclick = () => getMoved(cleanCode($("#moveCode").value));
  async function getMoved(code) {
    if (code.length !== 12) return toast("The code has 12 letters and numbers", 3000);
    if (!D.RELAY) return toast("Moving needs the internet relay, which is turned off", 4000);
    if (D.mode()) return toast("Quit your game first", 3000);
    const out = $("#moveIn");
    out.hidden = false; out.replaceChildren(el("p", "hint", "Looking for your progress…"));
    try {
      const { topic, key } = await derive(code);
      const r = await fetch(`${D.RELAY}/${topic}/json?poll=1&since=12h`, { cache: "no-store" });
      if (!r.ok) throw new Error("The relay didn't answer (" + r.status + ").");
      const msgs = (await r.text()).split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((m) => m?.attachment?.url);
      const m = msgs[msgs.length - 1];
      if (!m) throw new Error("Nothing found for that code. Check it, or send again from your other device (codes last 3 hours).");
      out.replaceChildren(el("p", "hint", `Downloading (${fmtMB(m.attachment.size || 0)})…`));
      const f = await fetch(m.attachment.url, { cache: "no-store" });
      if (!f.ok) throw new Error(f.status === 404 ? "That code has expired. Send again from your other device." : "Couldn't download it (" + f.status + ").");
      const body = new Uint8Array(await f.arrayBuffer());
      let plain;
      try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: body.subarray(0, 12) }, key, body.subarray(12))); }
      catch { throw new Error("That didn't unlock with this code."); }
      const pkg = unpack(await gz(plain, "out"));
      showIncoming(pkg);
    } catch (err) {
      console.warn(err);
      out.replaceChildren(el("p", "hint", "Couldn't get it: " + (err?.message || err)));
    }
  }
  function showIncoming(pkg) {
    const out = $("#moveIn");
    out.replaceChildren();
    const saves = pkg.files.filter((f) => f.kind === "save" || f.kind === "dssave");
    out.append(el("b", "", `From your other device (${new Date(pkg.at).toLocaleString()}):`));
    const ul = el("ul", "list small");
    for (const s of saves) {
      const local = s.id && D.allGames().find((g) => gameId(g) === s.id);
      const li = el("li"); li.append(el("span", "", D.base(s.name) + (s.kind === "dssave" ? " (DS)" : "")), el("small", "", local ? "→ " + D.pretty(local) : "game not on this device yet"));
      ul.append(li);
    }
    out.append(ul);
    const nStates = pkg.files.filter((f) => /state/.test(f.kind)).length, nSkins = pkg.files.filter((f) => f.kind === "skin" && f.name !== "index.json").length;
    out.append(el("p", "hint", `${nStates ? nStates + " save states, " : ""}${nSkins ? nSkins + " skins, " : ""}settings and friends. Saves you already have here are backed up first. Games that aren't on this device yet get their save as soon as you add them.`));
    const go = el("button", "btn primary", "Bring it all over");
    go.onclick = () => applyMoved(pkg).catch((err) => { console.error(err); toast("Something went wrong: " + (err?.message || err), 6000); });
    out.append(go);
  }
  async function applyMoved(pkg) {
    const M = D.M();
    const mk = (d) => { try { M.FS.mkdir(d.replace(/\/$/, "")); } catch {} };
    mk(D.SAVES); mk(STATES); mk(SKINS);
    const pending = readPending();
    const localFor = (id) => id && D.allGames().find((g) => gameId(g) === id);
    for (const f of pkg.files) {
      const g = localFor(f.id);
      if (f.kind === "save") {
        const name = g ? D.base(g) + ".sav" : f.name;
        if (g) backupSave(g, "before move"); else if (D.exists(D.SAVES + name)) M.FS.writeFile(`${D.SAVES}backup/${name}`, M.FS.readFile(D.SAVES + name));
        M.FS.writeFile(D.SAVES + name, f.bytes);
        if (!g && f.id) (pending[f.id] ||= []).push(name);
      } else if (f.kind === "state") {
        const slot = f.name.match(/\.ss\d+$/)?.[0] || ".ss1";
        M.FS.writeFile(STATES + (g ? D.base(g) + slot : f.name), f.bytes);
        if (!g && f.id) (pending[f.id] ||= []).push(f.name);
      } else if (f.kind === "skin") M.FS.writeFile(SKINS + f.name, f.bytes);
      else if (f.kind === "dssave") {
        const name = g || f.name;
        const old = await D.DSS.getSave(name); if (old) await D.DSS.putSave(name + " (before move)", old);
        await D.DSS.putSave(name, f.bytes);
        if (!g && f.id) (pending[f.id] ||= []).push(f.name);
      } else if (f.kind === "dsstate") {
        const [n, slot] = f.name.split("#");
        await D.DSS.putState(g || n, slot, f.bytes);
      }
    }
    for (const [k, v] of Object.entries(pkg.settings || {})) { try { localStorage.setItem(k, v); } catch {} }
    writePending(pending);
    await D.sync(true);
    toast("All done! Reloading…", 3000);
    setTimeout(() => location.reload(), 1200);
  }
  const readPending = () => { try { return JSON.parse(localStorage.getItem(PENDING)) || {}; } catch { return {}; } };
  const writePending = (p) => { try { Object.keys(p).length ? localStorage.setItem(PENDING, JSON.stringify(p)) : localStorage.removeItem(PENDING); } catch {} };
  // a game was just added: give it the save (and states) that came over for it
  async function adopt(g) {
    const p = readPending(), id = gameId(g), names = id && p[id];
    if (!names?.length) return false;
    const M = D.M();
    for (const n of names) {
      if (D.isDS(g)) { const b = await D.DSS.getSave(n); if (b && n !== g) { await D.DSS.putSave(g, b); await D.DSS.deleteSave(n); D.dsSaves.add(g); } continue; }
      if (/\.sav$/.test(n) && D.exists(D.SAVES + n) && n !== D.base(g) + ".sav") { backupSave(g, "before move"); M.FS.writeFile(saveOf(g), M.FS.readFile(D.SAVES + n)); M.FS.unlink(D.SAVES + n); }
      const st = n.match(/\.ss\d+$/);
      if (st && D.exists(STATES + n) && n !== D.base(g) + st[0]) { M.FS.writeFile(STATES + D.base(g) + st[0], M.FS.readFile(STATES + n)); M.FS.unlink(STATES + n); }
    }
    delete p[id]; writePending(p);
    await D.sync(true);
    return true;
  }

  // ---------- bring your team along: move a Pokémon between your GBA games ----------
  let tfWhere = "party", tfPick = null;
  function renderTransfer() {
    const T = D.transfer, games = T.games(), from = $("#tfFrom"), to = $("#tfTo"), list = $("#tfList");
    const keep = (sel) => sel.value;
    const prevFrom = keep(from), prevTo = keep(to);
    from.replaceChildren(); to.replaceChildren();
    for (const { g, name } of games) { const o = el("option", "", name); o.value = g; from.append(o); to.append(o.cloneNode(true)); }
    if (games.length < 2) {
      list.replaceChildren(el("p", "hint", "Add at least two of FireRed, LeafGreen, Ruby, Sapphire and Emerald, each with a save, to move Pokémon between them."));
      $("#tfMove").disabled = true; return;
    }
    if (games.some((x) => x.g === prevFrom)) from.value = prevFrom;
    to.value = games.some((x) => x.g === prevTo && prevTo !== from.value) ? prevTo : games.find((x) => x.g !== from.value).g;
    for (const b of $("#tfTabs").children) b.classList.toggle("on", b.dataset.w === tfWhere);
    list.replaceChildren();
    let mons = [];
    try { mons = T.pokemon(from.value).filter((m) => m.where === tfWhere); } catch (e) { console.warn(e); }
    if (!mons.length) list.append(el("p", "hint", tfWhere === "party" ? "No Pokémon in this team." : "No Pokémon in this PC."));
    let lastBox = -1;
    for (const m of mons) {
      if (m.where === "pc" && m.box !== lastBox) { lastBox = m.box; list.append(el("b", "fboxname", "Box " + (m.box + 1))); }
      const b = el("button", "fpmon big" + (m.shiny ? " shiny" : "") + (tfPick?.pid === m.pid && tfPick.where === m.where ? " picked" : ""));
      b.append(el("span", "", m.egg ? "Egg" : m.nick && m.nick.toUpperCase() !== String(m.name).toUpperCase() ? `${m.nick} (${m.name})` : m.name), el("i", "", m.egg ? "" : "Lv" + m.level));
      b.onclick = () => { tfPick = { ...m, from: from.value }; renderTransfer(); };
      list.append(b);
    }
    if (tfPick && (tfPick.from !== from.value || !mons.some((m) => m.pid === tfPick.pid))) tfPick = null;
    $("#tfMove").disabled = !tfPick || from.value === to.value;
    $("#tfNote").textContent = tfPick ? `${tfPick.name} (Lv. ${tfPick.level}) goes from ${D.pretty(from.value)} to ${D.pretty(to.value)}'s PC.` : "";
  }
  $("#tfFrom").onchange = () => { tfPick = null; renderTransfer(); };
  $("#tfTo").onchange = () => renderTransfer();
  for (const b of $("#tfTabs").children) b.onclick = () => { tfWhere = b.dataset.w; renderTransfer(); };
  $("#tfMove").onclick = () => {
    if (!tfPick) return;
    const to = $("#tfTo").value;
    try {
      const placed = D.transfer.move(tfPick.from, tfPick, to);
      toast(`${tfPick.name} moved to ${placed}`, 4000);
      tfPick = null; renderTransfer();
    } catch (e) { toast("Couldn't move it: " + (e?.message || e), 5000); }
  };

  // opened from a link: ?move=CODE
  const q = new URLSearchParams(location.search).get("move");
  if (q) {
    history.replaceState(null, "", location.pathname);
    setTimeout(() => { D.show("progress"); $("#moveCode").value = showCode(cleanCode(q)); }, 300);
  }
  return { adopt, open: () => { D.show("progress"); renderDelta(); try { renderTransfer(); } catch (e) { console.warn(e); } } };
}
