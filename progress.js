// Your progress: bring a save over from another emulator (Delta and others), and move everything
// (saves, save states, skins, settings) to another device with a code. No account, no sign-up.
//
// Moving: this device packs everything into one file, compresses it, and encrypts it with a key made
// from a 12-letter code. The encrypted file goes to the public relay (ntfy.sh) as an attachment, under
// a topic name also made from the code. The other device types the code, finds the file, and unpacks it.
// The relay only ever sees encrypted bytes, and deletes them after a few hours. Game files never move.
import * as WORLD from "./world.js?v=2026.12.17-1";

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
    e.target.value = "";
    if (!f) return toast("No file was picked. Tap Choose save file and tap the save once.", 4000);
    toast("Reading " + (f.name || "the save") + "…", 1500);
    try {
      const bytes = await D.readFile(f);
      if (!bytes.length) return toast("That file is empty. If it's in iCloud Drive, open the Files app first so it downloads, then try again.", 6000);
      if (bytes.length < 512) return toast(`That file is too small to be a save (${bytes.length} bytes)`, 4000);
      picked = { bytes, name: f.name || "save.sav", info: WORLD.identifySave(bytes) };
      renderDelta();
      $("#deltaResult").scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (err) {
      console.error(err);
      picked = null;
      toast("Couldn't read that save: " + (err?.message || err), 6000);
    }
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
    let d = null; try { d = fam ? describe(bytes, fam, !!info?.unbound) : null; } catch (e) { console.warn("describe", e); }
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
      let mine = null; try { mine = describe(D.M().FS.readFile(saveOf(g)), famOf(g), g === D.UB); } catch {}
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

  // ---------- sync between your devices (your GitHub account as storage) ----------
  // Everything lives in one private gist on your GitHub account, each file encrypted (AES-GCM) with a key that
  // only your devices have: GitHub sees scrambled text. Each device remembers what it last synced (a hash per
  // file); a sync pulls what changed elsewhere, pushes what changed here, and asks when both changed.
  // Game files never sync. A save goes to whichever file holds that game on each device (by cartridge ID).
  const SYNC = "pl-sync", GH = D.GHAPI || "https://api.github.com", GIST_DESC = "Pocket Link sync (encrypted)";
  const SYNC_KEYS = ["pl-friends", "pl-journey", "pl-mix", "pl-shiny"];
  let sc = (() => { try { return JSON.parse(localStorage.getItem(SYNC)) || null; } catch { return null; } })();
  const saveSc = () => { try { sc ? localStorage.setItem(SYNC, JSON.stringify(sc)) : localStorage.removeItem(SYNC); } catch {} };
  const b64e = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const b64d = (t) => { const s = atob(t); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
  const sha = async (u8) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", u8)));
  let cryptoKey = null;
  const getKey = async () => cryptoKey || (cryptoKey = await crypto.subtle.importKey("raw", b64d(sc.key), "AES-GCM", false, ["encrypt", "decrypt"]));
  async function seal(u8) { const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await getKey(), await gz(u8, "in"))); const o = new Uint8Array(12 + ct.length); o.set(iv); o.set(ct, 12); return b64e(o); }
  async function open_(text) { const b = b64d(text.trim()); return gz(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12) }, await getKey(), b.subarray(12))), "out"); }
  const fileName = async (path) => "d-" + (await sha(new TextEncoder().encode(sc.key + "|" + path))).slice(0, 24) + ".txt";
  async function gh(method, url, body, token = sc?.token) {
    const r = await fetch(GH + url, { method, cache: "no-store", headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) throw new Error("GitHub didn't accept the token (it may have expired or been deleted).");
    if (r.status === 403 || r.status === 404) { const t = await r.text(); throw new Error(r.status === 404 && /gists\/\w/.test(url) ? "The sync gist is gone from GitHub." : "GitHub said no (" + r.status + "): " + t.slice(0, 120)); }
    if (!r.ok) throw new Error("GitHub had a problem (" + r.status + "). Try again in a moment.");
    return r.status === 204 ? null : r.json();
  }
  const deviceName = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? "iPhone" : /iPad|Macintosh.*Mobile/.test(u) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(u)) ? "iPad" : /Android/.test(u) ? "Android" : /Mac/.test(u) ? "Mac" : /Windows/.test(u) ? "Windows PC" : "Computer"; };
  // what's here: path -> { bytes, kind, name, id }
  async function localItems() {
    const { files } = await collect(), out = new Map(), M = D.M();
    const mtime = (f) => { try { return +M.FS.stat((f.kind === "state" ? STATES : f.kind === "skin" ? SKINS : D.SAVES) + f.name).mtime; } catch { return 0; } };
    for (const f of files) {
      if (f.kind === "skin" && f.name === "index.json") { out.set("skin:index.json", f); continue; }
      if ((f.kind === "save" || f.kind === "state") && !f.id && (/\(|\.bak$/.test(f.name))) continue; // backups stay on each device
      const slot = f.kind === "state" ? f.name.match(/\.ss\d+$/)?.[0] || "" : f.kind === "dsstate" ? "#" + f.name.split("#")[1] : "";
      const key = f.kind + ":" + (f.id ? f.id + slot : "file:" + f.name);
      if (f.bytes.length > 6 * 1024 * 1024) continue; // too big for a gist file (big skins stay on each device)
      out.set(key, { ...f, mtime: /^(state|skin|save)$/.test(f.kind) ? mtime(f) : 0 });
    }
    const settings = {};
    for (const k of SYNC_KEYS) { const v = localStorage.getItem(k); if (v != null) settings[k] = v; }
    out.set("settings", { kind: "settings", name: "settings", bytes: new TextEncoder().encode(JSON.stringify(settings)) });
    return out;
  }
  // put something that came from another device where it belongs here
  async function writeLocal(path, meta, bytes) {
    const M = D.M(), games = D.allGames(), byId = (id) => id && games.find((g) => gameId(g) === id);
    const pending = readPending();
    if (meta.kind === "settings") {
      const st = JSON.parse(new TextDecoder().decode(bytes));
      for (const [k, v] of Object.entries(st)) if (SYNC_KEYS.includes(k)) localStorage.setItem(k, v);
      return;
    }
    const g = byId(meta.id);
    if (meta.kind === "save") {
      const name = g ? D.base(g) + ".sav" : meta.name;
      if (g) backupSave(g, "before sync");
      M.FS.writeFile(D.SAVES + name, bytes);
      if (!g && meta.id) (pending[meta.id] ||= []).includes(name) || pending[meta.id].push(name);
    } else if (meta.kind === "state") {
      try { M.FS.mkdir(STATES.slice(0, -1)); } catch {}
      const slot = meta.name.match(/\.ss\d+$/)?.[0] || ".ss1";
      M.FS.writeFile(STATES + (g ? D.base(g) + slot : meta.name), bytes);
    } else if (meta.kind === "skin") { try { M.FS.mkdir(SKINS.slice(0, -1)); } catch {} M.FS.writeFile(SKINS + meta.name, bytes); }
    else if (meta.kind === "dssave") { const n = g || meta.name; await D.DSS.putSave(n, bytes); if (g) D.dsSaves.add(g); else if (meta.id) (pending[meta.id] ||= []).push(meta.name); }
    else if (meta.kind === "dsstate") { const [n, slot] = meta.name.split("#"); await D.DSS.putState(g || n, slot, bytes); }
    writePending(pending);
  }
  // two devices' settings, combined: everyone in either friends list, the furthest journey, the highest shiny counts
  function mergeSettings(a, b) {
    const out = { ...b, ...a }, J = (x) => { try { return JSON.parse(x); } catch { return null; } };
    const fa = J(a["pl-friends"]), fb = J(b["pl-friends"]);
    if (fa && fb && fa.me?.code === fb.me?.code) {
      const byCode = new Map();
      for (const f of [...(fb.friends || []), ...(fa.friends || [])]) { const o = byCode.get(f.code); byCode.set(f.code, !o ? f : (f.seen || 0) >= (o.seen || 0) ? { ...o, ...f } : { ...f, ...o }); }
      out["pl-friends"] = JSON.stringify({ ...fb, ...fa, friends: [...byCode.values()], requests: { ...(fb.requests || {}), ...(fa.requests || {}) } });
    }
    const ja = J(a["pl-journey"]), jb = J(b["pl-journey"]);
    if (ja && jb) out["pl-journey"] = JSON.stringify((jb.unlocked || []).length > (ja.unlocked || []).length ? { ...jb, manual: { ...ja.manual, ...jb.manual } } : { ...ja, manual: { ...jb.manual, ...ja.manual } });
    const sa = J(a["pl-shiny"]), sb = J(b["pl-shiny"]);
    if (sa && sb) {
      const m = { ...sb };
      for (const [k, v] of Object.entries(sa)) m[k] = !m[k] ? v : (v.total || 0) >= (m[k].total || 0) ? v : m[k];
      out["pl-shiny"] = JSON.stringify(m);
    }
    return out;
  }
  const playingPath = (path, meta) => { const s = D.session(); return !!D.mode() && !!s?.game && !!meta?.id && meta.id === gameId(s.game) && /^(save|dssave):/.test(path); };
  let syncing = null, lastSyncAt = 0;
  // the whole sync: pull what's newer elsewhere, push what's newer here
  async function syncNow(why = "") {
    if (!sc) return;
    if (syncing) return syncing;
    syncing = (async () => {
      setSyncStatus("Syncing…");
      let gist;
      try { gist = await gh("GET", "/gists/" + sc.gist); }
      catch (e) { if (/gone/.test(e.message)) { gist = await gh("POST", "/gists", { description: GIST_DESC, public: false, files: { "pocketlink.txt": { content: await seal(new TextEncoder().encode("{}")) } } }); sc.gist = gist.id; sc.last = {}; saveSc(); } else throw e; }
      const content = async (f) => f ? (f.truncated ? await (await fetch(f.raw_url, { cache: "no-store" })).text() : f.content) : null;
      let manifest = { files: {} };
      const mf = gist.files?.["pocketlink.txt"];
      if (mf) { try { manifest = JSON.parse(new TextDecoder().decode(await open_(await content(mf)))); manifest.files ||= {}; } catch { throw new Error("Couldn't unlock the synced data. Pair this device again with a code from a device that's already syncing."); } }
      const here = await localItems(), last = sc.last || {}, now = Date.now();
      const hashes = new Map(); for (const [p, f] of here) hashes.set(p, await sha(f.bytes));
      const push = [], pull = [], ask = [], merge = [];
      for (const p of new Set([...here.keys(), ...Object.keys(manifest.files)])) {
        const L = hashes.get(p), R = manifest.files[p]?.h, S = last[p];
        if (L && L === R) { last[p] = L; continue; }
        if (!R) { push.push(p); continue; }                 // only here
        if (!L) { pull.push(p); continue; }                 // only elsewhere
        if (L === S) { pull.push(p); continue; }            // changed elsewhere only
        if (R === S) { push.push(p); continue; }            // changed here only
        if (p === "settings") { merge.push(p); continue; }   // both changed: combined
        if (/^(skin|state|dsstate):/.test(p)) { (manifest.files[p].at > (here.get(p).mtime || 0) ? pull : push).push(p); continue; } // the newer one
        ask.push(p);                                        // a game save changed on both: you choose
      }
      // both devices played the same game since the last sync: you choose
      for (const p of ask) {
        const m = manifest.files[p], when = new Date(m.at).toLocaleString(), from = manifest.devices?.[m.dev] || "your other device";
        const label = m.id ? (D.allGames().find((g) => gameId(g) === m.id) ? D.pretty(D.allGames().find((g) => gameId(g) === m.id)) : m.name) : m.name;
        (confirm(`${label} was played on this device and on ${from} since the last sync.\n\nOK: use the one from ${from} (${when})\nCancel: keep this device's\n\nThe other one is kept as a backup.`) ? pull : push).push(p);
      }
      // pull
      let pulled = 0, waiting = 0;
      for (const p of pull) {
        const m = manifest.files[p];
        if (playingPath(p, m)) { waiting++; continue; } // not under a running game: next time
        const bytes = await open_(await content(gist.files[m.n]));
        await writeLocal(p, m, bytes);
        last[p] = m.h; pulled++;
      }
      // settings changed on both: combine them, keep that here, and send it
      for (const p of merge) {
        const remote = JSON.parse(new TextDecoder().decode(await open_(await content(gist.files[manifest.files[p].n]))));
        const local = JSON.parse(new TextDecoder().decode(here.get(p).bytes));
        const merged = mergeSettings(local, remote);
        for (const [k, v] of Object.entries(merged)) localStorage.setItem(k, v);
        here.get(p).bytes = new TextEncoder().encode(JSON.stringify(merged));
        hashes.set(p, await sha(here.get(p).bytes));
        push.push(p);
      }
      // push (one update for everything)
      const files = {};
      manifest.devices = { ...(manifest.devices || {}), [sc.device]: deviceName() };
      for (const p of push) {
        const f = here.get(p); if (!f) continue;
        const n = await fileName(p);
        files[n] = { content: await seal(f.bytes) };
        manifest.files[p] = { n, h: hashes.get(p), at: now, dev: sc.device, kind: f.kind, name: f.name, id: f.id || null };
        last[p] = hashes.get(p);
      }
      if (push.length || !mf) {
        files["pocketlink.txt"] = { content: await seal(new TextEncoder().encode(JSON.stringify(manifest))) };
        await gh("PATCH", "/gists/" + sc.gist, { files });
      }
      sc.last = last; sc.lastAt = now; saveSc();
      lastSyncAt = Date.now();
      if (pulled) { await D.sync(true); D.refreshLists(); }
      setSyncStatus(`Synced ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}${pulled ? ` · ${pulled} update${pulled === 1 ? "" : "s"} from your other device` : ""}${push.length ? ` · sent ${push.length}` : ""}${waiting ? " · the save for the game you're playing comes in when you quit" : ""}`);
      if (pulled && why === "open") D.toast(`Synced: ${pulled} update${pulled === 1 ? "" : "s"} from your other device`, 3500);
      return { pulled, pushed: push.length };
    })();
    try { return await syncing; }
    catch (e) { console.warn("sync", e); setSyncStatus("Couldn't sync: " + (e?.message || e)); if (why === "now") D.toast("Couldn't sync: " + (e?.message || e), 5000); return null; }
    finally { syncing = null; }
  }
  function setSyncStatus(t) { if (sc) { sc.status = t; saveSc(); } const el = $("#syncStatus"); if (el) el.textContent = t; }
  function renderSync() {
    $("#syncOff").hidden = !!sc; $("#syncOnBox").hidden = !sc;
    if (sc) $("#syncStatus").textContent = (sc.status || "Not synced yet") + ` · this device: ${deviceName()}`;
  }
  // turning it on with a token: a new sync, or (if one exists already) ask for a pairing code
  $("#syncOn").onclick = async () => {
    const token = $("#syncToken").value.trim();
    if (!/^(gh[pousr]_|github_pat_)\w{20,}/.test(token)) return toast("That doesn't look like a GitHub token (it starts with ghp_ or github_pat_)", 4000);
    $("#syncOn").disabled = true;
    try {
      await gh("GET", "/user", null, token);
      const list = await gh("GET", "/gists?per_page=100", null, token);
      if ((list || []).some((g) => g.description === GIST_DESC)) {
        toast("Sync is already on for this GitHub account. On a device that syncs, tap \"Add another device\" and type its code below.", 7000);
        return;
      }
      const key = b64e(crypto.getRandomValues(new Uint8Array(32)));
      sc = { token, key, gist: null, device: newCode().slice(0, 8), last: {} }; cryptoKey = null;
      const g = await gh("POST", "/gists", { description: GIST_DESC, public: false, files: { "pocketlink.txt": { content: await seal(new TextEncoder().encode(JSON.stringify({ files: {} }))) } } });
      sc.gist = g.id; saveSc();
      $("#syncToken").value = "";
      renderSync();
      await syncNow("now");
      toast("Sync is on. Add your other devices with \"Add another device\".", 4500);
    } catch (e) { sc = null; saveSc(); toast("Couldn't turn on sync: " + (e?.message || e), 6000); }
    finally { $("#syncOn").disabled = false; renderSync(); }
  };
  // pairing: the token and key go to the other device through the relay, encrypted with a one-time code
  $("#syncAdd").onclick = async () => {
    if (!sc || !D.RELAY) return;
    const code = newCode(), { topic, key } = await derive(code + "/pair"), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify({ token: sc.token, key: sc.key, gist: sc.gist }))));
    const body = new Uint8Array(12 + ct.length); body.set(iv); body.set(ct, 12);
    const out = $("#syncPairOut"); out.hidden = false;
    try {
      const r = await fetch(`${D.RELAY}/${topic}`, { method: "POST", body: b64e(body) });
      if (!r.ok) throw new Error("the relay said no (" + r.status + ")");
      out.replaceChildren(el("p", "hint", "On your other device: Your progress → Sync between your devices → type this code under \"Already syncing on another device?\""), el("b", "movecode", showCode(code)), el("p", "hint", "It works for an hour."));
    } catch (e) { out.replaceChildren(el("p", "hint", "Couldn't make a code: " + (e?.message || e))); }
  };
  $("#syncJoin").onclick = async () => {
    const code = cleanCode($("#syncPair").value);
    if (code.length !== 12) return toast("The code has 12 letters and numbers", 3000);
    try {
      const { topic, key } = await derive(code + "/pair");
      const r = await fetch(`${D.RELAY}/${topic}/json?poll=1&since=1h`, { cache: "no-store" });
      const ev = (await r.text()).split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((m) => m?.message).pop();
      if (!ev) throw new Error("Nothing found for that code. Make a new one on your other device.");
      const b = b64d(ev.message);
      let got; try { got = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12) }, key, b.subarray(12)))); } catch { throw new Error("That code didn't unlock it."); }
      sc = { token: got.token, key: got.key, gist: got.gist, device: newCode().slice(0, 8), last: {} }; cryptoKey = null; saveSc();
      $("#syncPair").value = "";
      renderSync();
      const res = await syncNow("now");
      toast(res ? `This device is syncing now${res.pulled ? `: ${res.pulled} update${res.pulled === 1 ? "" : "s"} came in` : ""}.` : "Paired, but the first sync didn't finish. Tap Sync now.", 5000);
    } catch (e) { toast("Couldn't pair: " + (e?.message || e), 5000); }
  };
  $("#syncNow").onclick = () => syncNow("now");
  $("#syncOffBtn").onclick = () => {
    if (!confirm("Turn off sync on this device? Your saves stay here, and the other devices keep syncing.")) return;
    sc = null; cryptoKey = null; saveSc(); renderSync();
  };
  // when: opening the app, coming back to it, leaving it, quitting a game, and every few minutes
  let lastAuto = 0;
  function autoSync(why) {
    if (!sc) return;
    if (why !== "quit" && why !== "hide" && Date.now() - lastAuto < 30000) return;
    lastAuto = Date.now();
    syncNow(why);
  }
  document.addEventListener("visibilitychange", () => autoSync(document.hidden ? "hide" : "open"));
  setInterval(() => { if (!document.hidden) autoSync("tick"); }, 4 * 60000);
  // right away when the app opens, so the newest save is here before you start a game
  let firstDone = !sc;
  const firstSync = sc ? (lastAuto = Date.now(), syncNow("open").finally(() => { firstDone = true; })) : null;
  // saved in the game? send it within a few seconds, so it's already up even if the app is closed after
  // (compared with what was last synced for this game, so any save since then goes up)
  setInterval(async () => {
    const s = D.session();
    if (!sc || !D.mode() || !s?.game || D.isDS(s.game) || syncing || document.hidden) return;
    const id = gameId(s.game);
    if (!id) return;
    let bytes; try { bytes = D.M().FS.readFile(D.SAVES + D.base(s.game) + ".sav"); } catch { return; }
    if ((await sha(bytes)) !== (sc.last || {})["save:" + id]) { await D.sync(true); syncNow("save"); }
  }, 15000);
  renderSync();

  // opened from a link: ?move=CODE
  const q = new URLSearchParams(location.search).get("move");
  if (q) {
    history.replaceState(null, "", location.pathname);
    setTimeout(() => { D.show("progress"); $("#moveCode").value = showCode(cleanCode(q)); }, 300);
  }
  // before a game starts: wait (a few seconds at most) for the sync that runs when the app opens
  async function ready(ms = 6000) {
    const pending = !firstDone ? firstSync : syncing;
    if (!sc || !pending) return;
    D.toast("Getting your latest save…", 2000);
    await Promise.race([pending, new Promise((r) => setTimeout(r, ms))]);
  }
  return { adopt, sync: autoSync, ready, open: () => { D.show("progress"); renderDelta(); renderSync(); try { renderTransfer(); } catch (e) { console.warn(e); } } };
}
