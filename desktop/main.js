// Duely for Mac: the Duely web app (bundled in ./web) in a desktop window.
// - Served from http://localhost:51735 so Google sign-in and the Duely API accept it.
// - Menu-bar icon with Quick add and "Open at login"; closing the window keeps Duely running so
//   class and due reminders still arrive as macOS notifications.
const path = require('path');
const { app, BrowserWindow, Menu, Tray, nativeImage, shell, session, dialog } = require('electron');
const { startServer, APP_HEADER } = require('./server');

const PORT = 51735;
const ORIGIN = `http://localhost:${PORT}`;
// Google blocks sign-in inside apps, so its sign-in pages open in the user's browser instead.
const GOOGLE_SIGN_IN_HOSTS = new Set(['accounts.google.com']);

let win = null;
let tray = null;
let quitting = false;

// Google refuses sign-in inside apps that announce an embedded browser; drop the Electron token.
app.userAgentFallback = app.userAgentFallback
  .replace(/ Electron\/\S+/, '')
  .replace(/ duely-desktop\/\S+/, '');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => show());
  app.whenReady().then(start);
}

function allowedInApp(url) {
  try {
    return new URL(url).origin === ORIGIN;
  } catch {
    return false;
  }
}

function isGoogleSignIn(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && GOOGLE_SIGN_IN_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

// Google sent the browser back with the sign-in result: finish signing in inside the app window,
// which still holds the sign-in's one-time state.
function finishOAuth(search) {
  const params = new URLSearchParams(search);
  const keep = new URLSearchParams();
  for (const k of ['code', 'state', 'error', 'scope'])
    if (params.has(k)) keep.set(k, params.get(k));
  show(`/oauth-callback?${keep.toString()}`);
}

async function start() {
  try {
    await startServer(path.join(__dirname, 'web'), PORT, { onOAuthCallback: finishOAuth });
  } catch (e) {
    dialog.showErrorBox(
      'Duely can’t start',
      `Port ${PORT} is in use by another program. Close it and open Duely again.\n\n${e.message}`,
    );
    app.quit();
    return;
  }

  // Mark the app's own requests so the local server can tell them from the browser's.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`${ORIGIN}/*`] },
    (details, cb) => {
      details.requestHeaders[APP_HEADER] = '1';
      cb({ requestHeaders: details.requestHeaders });
    },
  );

  // Reminders use web notifications, which macOS shows as Duely's own.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
    cb(permission === 'notifications' || permission === 'clipboard-sanitized-write'),
  );

  createWindow();
  createTray();

  app.on('activate', () => show());
  app.on('before-quit', () => {
    quitting = true;
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'Duely',
    backgroundColor: '#FFFFFF',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(ORIGIN);

  // Only Duely opens inside the app. Google sign-in and every other link open in the browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (!allowedInApp(url)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
      if (isGoogleSignIn(url)) signInStarted();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Closing the window hides it; Duely keeps running in the menu bar for reminders.
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
}

// While the user signs in in the browser, the window says so, in case they come back early.
function signInStarted() {
  win?.webContents
    .executeJavaScript(`window.dispatchEvent(new CustomEvent('duely:signin-in-browser'))`)
    .catch(() => {});
}

function show(route) {
  if (!win) createWindow();
  if (route) win.loadURL(`${ORIGIN}${route}`);
  win.show();
  win.focus();
  app.focus({ steal: true });
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('Duely');
  const refresh = () => {
    const openAtLogin = app.getLoginItemSettings().openAtLogin;
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Duely', click: () => show() },
        { label: 'Quick add', click: () => show('/quick-add') },
        { label: 'Today', click: () => show('/today') },
        { type: 'separator' },
        {
          label: 'Open at login',
          type: 'checkbox',
          checked: openAtLogin,
          click: (item) => {
            app.setLoginItemSettings({ openAtLogin: item.checked, openAsHidden: true });
            refresh();
          },
        },
        { type: 'separator' },
        { label: 'Quit Duely', role: 'quit' },
      ]),
    );
  };
  refresh();
}
