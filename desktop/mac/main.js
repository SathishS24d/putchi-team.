const { app, BrowserWindow, shell, session, Menu, nativeImage, net, ipcMain } = require('electron');
const ICON_URL = 'https://tnnfzwzwpunjpjqtxpbf.supabase.co/storage/v1/object/public/web/app-icon.png';
// dock icon follows the icon the admin sets inside the app (Settings → App icon)
async function syncDockIcon(url) {
  try {
    const r = await net.fetch((url || ICON_URL) + ((url || '').includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const img = nativeImage.createFromBuffer(Buffer.from(await r.arrayBuffer()));
    if (!img.isEmpty() && app.dock) app.dock.setIcon(img);
  } catch (e) { /* offline: keep the built-in icon */ }
}
ipcMain.on('set-icon', (e, url) => { if (typeof url === 'string' && url.startsWith('https://tnnfzwzwpunjpjqtxpbf.supabase.co/')) syncDockIcon(url); });
const path = require('path');
const URL = 'https://sathishs24d.github.io/putchi-team./';
const INTERNAL = /^https:\/\/(sathishs24d\.github\.io\/putchi-team\.|[a-z0-9-]+\.supabase\.co)/i;

if (!app.requestSingleInstanceLock()) { app.quit(); }
let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 880, minWidth: 380, minHeight: 600,
    title: 'Putchi Team', backgroundColor: '#F7F3EC',
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true, preload: path.join(__dirname, 'preload.js') }
  });
  win.loadURL(URL);
  // links to other sites (Instagram profiles, files, maps…) open in the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (INTERNAL.test(url) && !/\/storage\/v1\/object\//.test(url)) return { action: 'allow' };
    shell.openExternal(url); return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!INTERNAL.test(url)) { e.preventDefault(); shell.openExternal(url); } });
  win.on('page-title-updated', e => e.preventDefault());
}
app.whenReady().then(() => {
  // allow camera / mic (calls, voice notes), notifications and location for the Putchi site only
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    const ok = INTERNAL.test(details.requestingUrl || wc.getURL());
    cb(ok && ['media', 'notifications', 'geolocation', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(perm));
  });
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => INTERNAL.test(origin || ''));
  const t = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win && win.reload() },
      { label: 'Force update (clear cache)', click: async () => { await session.defaultSession.clearCache(); win && win.reload(); } },
      { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' } ] },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(t));
  createWindow();
  syncDockIcon();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); else win.show(); });
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
