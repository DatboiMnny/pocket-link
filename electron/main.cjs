// Pocket Link desktop app (Electron). It shows the built site (dist/) from an app:// address and sends the
// two headers that make the page cross-origin isolated, so the emulator can use threads (SharedArrayBuffer).
// Links to other sites open in the normal browser.
const { app, BrowserWindow, Menu, net, protocol, shell } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const DIST = path.join(__dirname, "..", "dist");
const ORIGIN = "app://pocketlink";
const ISOLATION = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin" };
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".cjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".woff2": "font/woff2", ".data": "application/octet-stream", ".mem": "application/octet-stream", ".zip": "application/zip",
};

// app:// behaves like https://: a secure context with fetch, workers and streams
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

async function serve(request) {
  const url = new URL(request.url);
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.normalize(path.join(DIST, rel));
  if (!file.startsWith(DIST + path.sep)) return new Response("Not found", { status: 404 });
  try {
    const res = await net.fetch(pathToFileURL(file).toString());
    if (!res.ok) return new Response("Not found", { status: 404, headers: ISOLATION });
    const headers = new Headers(res.headers);
    headers.set("Content-Type", TYPES[path.extname(file).toLowerCase()] || headers.get("Content-Type") || "application/octet-stream");
    for (const [k, v] of Object.entries(ISOLATION)) headers.set(k, v);
    headers.set("Cache-Control", "no-cache");
    return new Response(res.body, { status: 200, headers });
  } catch {
    return new Response("Not found", { status: 404, headers: ISOLATION });
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100, height: 800, minWidth: 360, minHeight: 560,
    backgroundColor: "#e8dfcc", title: "Pocket Link", autoHideMenuBar: true,
    icon: path.join(DIST, "icon-512.png"),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.loadURL(ORIGIN + "/index.html");
  // other sites open in the normal browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (!url.startsWith(ORIGIN)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(ORIGIN)) { e.preventDefault(); shell.openExternal(url); } });
  return win;
}

app.whenReady().then(() => {
  protocol.handle("app", serve);
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
