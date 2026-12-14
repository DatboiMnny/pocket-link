// Nintendo DS games, saves and save states, kept in their own IndexedDB database.
// DS games are large (HeartGold is 128 MB), so they are stored as Blobs and never held in the
// GBA emulator's in-memory file system.
const DB = "pocketlink-ds", VER = 2;
let dbp = null;
function db() {
  dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains("games")) d.createObjectStore("games");   // name -> { name, code, title, size, blob }
      if (!d.objectStoreNames.contains("saves")) d.createObjectStore("saves");   // game name -> Uint8Array
      if (!d.objectStoreNames.contains("states")) d.createObjectStore("states"); // "game name#slot" -> Uint8Array
      if (!d.objectStoreNames.contains("parts")) d.createObjectStore("parts");   // pieces of a game being built on the phone
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out;
    const r = fn(s);
    if (r) r.onsuccess = () => (out = r.result);
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error("storage aborted (the phone may be out of space)"));
  });
}

// Reads the DS cartridge header: 12-char title at 0x00, 4-char game code at 0x0C.
export function readHeader(bytes) {
  const s = (a, b) => String.fromCharCode(...bytes.subarray(a, b)).replace(/\0+$/, "").trim();
  return { title: s(0, 12), code: s(0x0c, 0x10) };
}
// Every DS cartridge header has the Nintendo logo checksum 0xCF56 at 0x15C.
export const looksLikeDS = (b) => b.length > 0x200 && b[0x15c] === 0x56 && b[0x15d] === 0xcf;

export async function listGames() {
  const out = new Map();
  await tx("games", "readonly", (s) => {
    const r = s.openCursor();
    r.onsuccess = () => { const c = r.result; if (!c) return; const { blob, ...meta } = c.value; out.set(c.key, meta); c.continue(); };
  });
  return out;
}
export const putGame = (name, bytes) => {
  const h = readHeader(bytes);
  const rec = { name, ...h, size: bytes.length, blob: new Blob([bytes], { type: "application/octet-stream" }) };
  return tx("games", "readwrite", (s) => s.put(rec, name)).then(() => ({ name, ...h, size: bytes.length }));
};
// stores a game built on the phone (e.g. a patched ROM hack) straight from a Blob
export async function putGameBlob(name, blob) {
  const h = readHeader(new Uint8Array(await blob.slice(0, 0x200).arrayBuffer()));
  const rec = { name, ...h, size: blob.size, blob };
  await tx("games", "readwrite", (s) => s.put(rec, name));
  return { name, ...h, size: blob.size };
}
export const getGameBlob = (name) => tx("games", "readonly", (s) => s.get(name)).then((r) => r?.blob || null);
export const deleteGame = (name) => tx("games", "readwrite", (s) => s.delete(name));

export const listSaves = () => tx("saves", "readonly", (s) => s.getAllKeys()).then((k) => new Set(k));
export const getSave = (name) => tx("saves", "readonly", (s) => s.get(name)).then((r) => (r ? new Uint8Array(r) : null));
export const putSave = (name, bytes) => tx("saves", "readwrite", (s) => s.put(new Uint8Array(bytes), name));
export const deleteSave = (name) => tx("saves", "readwrite", (s) => s.delete(name));

export const getState = (name, slot) => tx("states", "readonly", (s) => s.get(name + "#" + slot)).then((r) => (r ? new Uint8Array(r) : null));
export const putState = (name, slot, bytes) => tx("states", "readwrite", (s) => s.put(new Uint8Array(bytes), name + "#" + slot));
export const listStates = () => tx("states", "readonly", (s) => s.getAllKeys()); // "game.nds#slot"

// Where a game being built on the phone goes, piece by piece, so it never has to sit in memory whole.
// Pieces stored in IndexedDB come back as Blobs kept on disk, and one Blob of them all is cheap.
export function partSink(prefix = "build") {
  const stored = []; // the pieces as read back from storage: Blobs kept on disk, not in memory
  const key = (i) => prefix + ":" + String(i).padStart(7, "0");
  return {
    async write(blob) {
      const k = key(stored.length);
      await tx("parts", "readwrite", (s) => s.put(blob, k));
      const back = await tx("parts", "readonly", (s) => s.get(k));
      if (!back || back.size !== blob.size) throw new Error("couldn't store a piece of the game (the phone may be out of space)");
      stored.push(back);
    },
    async blob() { return new Blob(stored, { type: "application/octet-stream" }); },
    async clear() { stored.length = 0; await tx("parts", "readwrite", (s) => s.delete(IDBKeyRange.bound(prefix + ":", prefix + ":\uffff"))); },
  };
}

// Checks a DS game file against what its own header says, without needing to know the game:
// the header checksum, that the code and file table fit in the file, that every file in the
// game's file table is inside it, and the icon's checksum. Returns a list of problems (empty = fine).
export async function checkDS(blob) {
  const crc16 = (b) => { let c = 0xffff; for (let i = 0; i < b.length; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1; } return c; };
  const h = new Uint8Array(await blob.slice(0, 0x1000).arrayBuffer());
  if (!looksLikeDS(h)) return ["it isn't a DS game file"];
  const v = new DataView(h.buffer), u32 = (o) => v.getUint32(o, true), size = blob.size, MB = (n) => Math.round(n / 1048576);
  const out = [];
  if (crc16(h.subarray(0, 0x15e)) !== v.getUint16(0x15e, true)) out.push("its header is damaged");
  const used = u32(0x80);
  if (used > size) out.push(`it's cut short: ${MB(size)} MB, but the game needs at least ${MB(used)} MB`);
  for (const [name, off, len] of [["main code", 0x20, 0x2c], ["second code", 0x30, 0x3c], ["file names", 0x40, 0x44], ["file table", 0x48, 0x4c]])
    if (u32(off) + u32(len) > size) out.push(`its ${name} is missing (past the end of the file)`);
  const fatOff = u32(0x48), fatLen = u32(0x4c);
  if (fatOff + fatLen <= size && fatLen < (8 << 20)) {
    const fat = new DataView(await blob.slice(fatOff, fatOff + fatLen).arrayBuffer());
    let bad = 0;
    for (let i = 0; i + 8 <= fatLen; i += 8) { const a = fat.getUint32(i, true), b = fat.getUint32(i + 4, true); if (b < a || b > size) bad++; }
    if (bad) out.push(`${bad} of its ${fatLen / 8} game files are missing or out of place`);
  }
  const ban = u32(0x68);
  if (ban && ban + 0x840 <= size) {
    const b = new Uint8Array(await blob.slice(ban, ban + 0x840).arrayBuffer());
    if (crc16(b.subarray(0x20, 0x840)) !== (b[2] | (b[3] << 8))) out.push("its icon and title data are damaged");
  }
  return out;
}
