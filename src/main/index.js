const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const path = require('path');

let mainWindow = null;
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // Fix for GPU Cache and Access Denied errors
  app.commandLine.appendSwitch('disable-gpu-cache');
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
  app.commandLine.appendSwitch('disable-http-cache');
  // V8 Memory limits and GC optimization to prevent RAM ballooning up to 4GB
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512 --expose-gc');
  app.commandLine.appendSwitch('renderer-process-limit', '2');
}

// The window is frameless: the macOS-style traffic lights in the page drive these.
// Alt+F4, Win+arrow snapping and double-clicking the title area still work natively.
ipcMain.on('window:minimize', (event) => BrowserWindow.fromWebContents(event.sender)?.minimize());
ipcMain.on('window:close', (event) => BrowserWindow.fromWebContents(event.sender)?.close());
ipcMain.on('window:toggleMaximize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1100, minHeight: 700,
    title: 'KADAL Inventory',
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
      // No DevTools in the installed app (also blocks the default Ctrl+Shift+I menu shortcut)
      devTools: !app.isPackaged,
    },
    show: false, backgroundColor: '#0b1836', autoHideMenuBar: true,
    icon: path.join(__dirname, '../../assets/logo.png'),
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());

  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5175');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  // Periodic memory cleanup and working set trimming
  const trimMemory = () => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.session.clearCache().catch(() => {});
        if (global.gc) {
          global.gc();
        }
      }
    } catch (e) {}
  };

  mainWindow.on('minimize', trimMemory);
  mainWindow.on('blur', trimMemory);
  const memInterval = setInterval(trimMemory, 3 * 60 * 1000);

  mainWindow.on('closed', () => {
    clearInterval(memInterval);
    mainWindow = null;
  });

  // Keyboard shortcuts for refreshing and devtools
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F5' && input.type === 'keyDown') {
      mainWindow.reload();
      event.preventDefault();
    } else if (input.key === 'F12' && input.type === 'keyDown' && !app.isPackaged) {
      // Developer tools only in development builds: in the installed app they would let any
      // user script the window and bypass the screens' checks.
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
}

app.whenReady().then(async () => {
  try {
    const { initDatabase } = require('./database/connection');
    await initDatabase();
    
    const { registerIpcHandlers } = require('./ipc-handlers');
    registerIpcHandlers();
    
    createWindow();

    // Start Cloud Real-time Sync
    try {
      const CloudSyncService = require('./services/cloud-sync-service');
      CloudSyncService.init(mainWindow);
    } catch (e) {
      console.error('[CloudSync] Failed to initialize:', e.message);
    }

    // Initialize Professional Auto-Updater
    try {
      const UpdateService = require('./services/update-service');
      UpdateService.checkOnStartup(mainWindow);
    } catch (e) {
      console.error('[Update] Auto-update initialization failed:', e.message);
    }
  } catch (err) {
    dialog.showErrorBox('KADAL Startup Error', `Failed to start:\n\n${err.message}`);
    app.quit();
  }
});

process.on('uncaughtException', (err) => {
  dialog.showErrorBox('KADAL Error', `Unexpected error:\n\n${err.message}`);
});

app.on('window-all-closed', () => {
  try {
    const { closeDatabase } = require('./database/connection');
    closeDatabase();
    
    // Stop Cloud Sync
    const CloudSyncService = require('./services/cloud-sync-service');
    CloudSyncService.destroy();
  } catch (e) {}
  app.quit();
});
app.on('activate', () => { if (mainWindow === null) createWindow(); });
