// Xiaotao Desktop Pet — Lightweight Electron transparent overlay shell.
// - Transparent, frameless, always-on-top desktop pet window docked at bottom-right (360x500).
// - Global shortcut CommandOrControl+Shift+P toggles between Transparent Pet Mode <-> Full Workbench Window.
// - System tray icon & context menu (always-on-top, click-through, switch mode, reset position, reload, quit).
// - Safe IPC bridge for renderer control (set-ignore-mouse-events, toggle-pet-mode, toggle-always-on-top, move-window).

const path = require('node:path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  screen,
  nativeImage
} = require('electron');

const DEFAULT_REMOTE_URL = 'https://ltt2003m-hash.github.io/xiaotao-chat/?scene=rainy-home&mode=pet';
const DEFAULT_LOCAL_URL = 'http://127.0.0.1:4173/?scene=rainy-home&mode=pet';

const PET_WINDOW_SIZE = Object.freeze({ width: 360, height: 500, margin: 24 });
const WORKBENCH_WINDOW_SIZE = Object.freeze({ width: 1200, height: 800 });

let mainWindow = null;
let tray = null;

const appState = {
  isPetMode: true,
  alwaysOnTop: true,
  ignoreMouseEvents: false
};

function resolveBaseUrl() {
  if (process.env.XIAOTAO_URL && process.env.XIAOTAO_URL.trim()) {
    return process.env.XIAOTAO_URL.trim();
  }
  const urlArg = process.argv.find((arg) => arg.startsWith('--url='));
  if (urlArg) {
    const val = urlArg.slice('--url='.length).trim();
    if (val) return val;
  }
  if (process.argv.includes('--local')) {
    return DEFAULT_LOCAL_URL;
  }
  return DEFAULT_REMOTE_URL;
}

function buildTargetUrl(baseUrl, petMode) {
  try {
    const parsed = new URL(baseUrl);
    if (!parsed.searchParams.has('scene')) {
      parsed.searchParams.set('scene', 'rainy-home');
    }
    if (petMode) {
      parsed.searchParams.set('mode', 'pet');
    } else {
      parsed.searchParams.delete('mode');
    }
    return parsed.toString();
  } catch {
    return baseUrl;
  }
}

function getBottomRightBounds(width = PET_WINDOW_SIZE.width, height = PET_WINDOW_SIZE.height) {
  const display = screen.getPrimaryDisplay();
  const area = display?.workArea || { x: 0, y: 0, width: 1440, height: 900 };
  const x = Math.round(area.x + area.width - width - PET_WINDOW_SIZE.margin);
  const y = Math.round(area.y + area.height - height - PET_WINDOW_SIZE.margin);
  return { x, y, width, height };
}

function createTrayIcon() {
  try {
    const size = 16;
    const buf = Buffer.alloc(size * size * 4);
    const cx = (size - 1) / 2;
    const cy = (size - 1) / 2;
    const radius = 6.2;

    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const idx = (y * size + x) * 4;
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= radius) {
          // Warm amber badge with soft highlight (BGRA byte order for createFromBitmap)
          const edgeAlpha = dist > radius - 1 ? Math.max(0, radius - dist) : 1;
          const highlight = dx < -1 && dy < -1 ? 26 : 0;
          const r = Math.min(255, 240 + highlight);
          const g = Math.min(255, 168 + highlight);
          const b = Math.min(255, 92 + highlight);
          const a = Math.round(edgeAlpha * 255);
          buf[idx] = b;
          buf[idx + 1] = g;
          buf[idx + 2] = r;
          buf[idx + 3] = a;
        }
      }
    }
    return nativeImage.createFromBitmap(buf, { width: size, height: size });
  } catch {
    return nativeImage.createEmpty();
  }
}

function applyMouseIgnore(enabled) {
  appState.ignoreMouseEvents = Boolean(enabled);
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (appState.ignoreMouseEvents) {
      mainWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
      mainWindow.setIgnoreMouseEvents(false);
    }
  }
  refreshTrayMenu();
  return appState.ignoreMouseEvents;
}

function applyAlwaysOnTop(enabled) {
  appState.alwaysOnTop = Boolean(enabled);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(appState.alwaysOnTop, appState.isPetMode ? 'screen-saver' : 'normal');
  }
  refreshTrayMenu();
  return appState.alwaysOnTop;
}

function createMainWindow(petMode = true) {
  const prevWindow = mainWindow;
  appState.isPetMode = Boolean(petMode);

  const bounds = appState.isPetMode
    ? getBottomRightBounds(PET_WINDOW_SIZE.width, PET_WINDOW_SIZE.height)
    : {
        width: WORKBENCH_WINDOW_SIZE.width,
        height: WORKBENCH_WINDOW_SIZE.height
      };

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: appState.isPetMode ? bounds.x : undefined,
    y: appState.isPetMode ? bounds.y : undefined,
    center: !appState.isPetMode,
    transparent: appState.isPetMode,
    frame: !appState.isPetMode,
    alwaysOnTop: appState.isPetMode ? appState.alwaysOnTop : false,
    hasShadow: !appState.isPetMode,
    resizable: !appState.isPetMode,
    backgroundColor: appState.isPetMode ? '#00000000' : '#14171f',
    title: '小涛 · 3D 具身陪伴',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });

  if (appState.isPetMode) {
    win.setAlwaysOnTop(appState.alwaysOnTop, 'screen-saver');
    if (appState.ignoreMouseEvents) {
      win.setIgnoreMouseEvents(true, { forward: true });
    }
  } else {
    appState.ignoreMouseEvents = false;
    win.setIgnoreMouseEvents(false);
  }

  const targetUrl = buildTargetUrl(resolveBaseUrl(), appState.isPetMode);
  win.loadURL(targetUrl);

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  mainWindow = win;

  if (prevWindow && !prevWindow.isDestroyed()) {
    prevWindow.close();
  }

  refreshTrayMenu();
  return win;
}

function togglePetMode() {
  const nextPetMode = !appState.isPetMode;
  createMainWindow(nextPetMode);
  return appState.isPetMode;
}

function resetPetPosition() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!appState.isPetMode) {
    mainWindow.center();
    return;
  }
  const { x, y } = getBottomRightBounds(PET_WINDOW_SIZE.width, PET_WINDOW_SIZE.height);
  mainWindow.setPosition(x, y, true);
}

function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    {
      label: appState.isPetMode ? '切换到完整工作台窗口 (Ctrl+Shift+P)' : '切换到透明桌宠模式 (Ctrl+Shift+P)',
      click: () => togglePetMode()
    },
    { type: 'separator' },
    {
      label: '窗口置顶',
      type: 'checkbox',
      checked: appState.alwaysOnTop,
      enabled: appState.isPetMode,
      click: (item) => applyAlwaysOnTop(item.checked)
    },
    {
      label: '鼠标穿透（防误触）',
      type: 'checkbox',
      checked: appState.ignoreMouseEvents,
      enabled: appState.isPetMode,
      click: (item) => applyMouseIgnore(item.checked)
    },
    {
      label: '重置位置到右下角',
      click: () => resetPetPosition()
    },
    {
      label: '重新加载页面',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        }
      }
    },
    { type: 'separator' },
    {
      label: '退出小涛桌宠',
      click: () => app.quit()
    }
  ]);
  tray.setContextMenu(menu);
}

function setupTray() {
  if (tray) return;
  tray = new Tray(createTrayIcon());
  tray.setToolTip('小涛 · 3D 桌面透明桌宠 (Ctrl+Shift+P 切换模式)');
  tray.on('double-click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow(appState.isPetMode);
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  refreshTrayMenu();
}

function setupIpc() {
  ipcMain.handle('set-ignore-mouse-events', (_event, ignore, options = { forward: true }) => {
    if (!appState.isPetMode) return false;
    appState.ignoreMouseEvents = Boolean(ignore);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (appState.ignoreMouseEvents) {
        mainWindow.setIgnoreMouseEvents(true, options && typeof options === 'object' ? options : { forward: true });
      } else {
        mainWindow.setIgnoreMouseEvents(false);
      }
    }
    refreshTrayMenu();
    return appState.ignoreMouseEvents;
  });

  ipcMain.handle('toggle-pet-mode', () => {
    return togglePetMode();
  });

  ipcMain.handle('toggle-always-on-top', (_event, flag) => {
    const next = typeof flag === 'boolean' ? flag : !appState.alwaysOnTop;
    return applyAlwaysOnTop(next);
  });

  ipcMain.on('move-window', (_event, payload = {}) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (typeof payload.x === 'number' && typeof payload.y === 'number') {
      mainWindow.setPosition(Math.round(payload.x), Math.round(payload.y));
      return;
    }
    if (typeof payload.dx === 'number' && typeof payload.dy === 'number') {
      const [curX, curY] = mainWindow.getPosition();
      mainWindow.setPosition(Math.round(curX + payload.dx), Math.round(curY + payload.dy));
    }
  });
}

function setupShortcuts() {
  globalShortcut.register('CommandOrControl+Shift+P', () => {
    togglePetMode();
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    setupIpc();
    setupTray();
    setupShortcuts();
    createMainWindow(true);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow(appState.isPetMode);
      }
    });
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
