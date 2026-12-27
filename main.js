const path = require('path');
const crypto = require('crypto');
const { app, BrowserWindow, shell, Menu } = require('electron');

// Store passwords and app data in user's writable AppData folder
process.env.TERMINATOR_DATA_DIR = path.join(app.getPath('userData'), 'data');
const authToken = crypto.randomBytes(32).toString('hex');
process.env.TERMINATOR_AUTH_TOKEN = authToken;

const { startServer } = require('./server');
const ssh = require('./sshManager');

let mainWindow = null;

async function createWindow() {
  const port = await startServer(0);

  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    title: 'Terminator Panel',
    backgroundColor: '#121316',
    icon: path.join(__dirname, 'public', 'favicon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}/#token=${authToken}`);

  // Open external site links (http/https on 192.168.1.25 etc.) in system default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  try {
    ssh.disconnect();
  } catch (_) {}
  app.quit();
});
