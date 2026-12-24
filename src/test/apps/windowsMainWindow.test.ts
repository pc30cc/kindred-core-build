/**
 * The older Windows app's one window: closing it with "keep running in the
 * tray" off ends the app; with it on, the window is hidden and the tray (or a
 * second launch) shows it again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWindowsApp } from './windowsElectron';

async function startApp(settings: Record<string, unknown>) {
  const userData = mkdtempSync(join(tmpdir(), 'webyar-main-'));
  writeFileSync(join(userData, 'settings.json'), JSON.stringify(settings));
  const windows: FakeWindow[] = [];
  let ready = false;

  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    requestSingleInstanceLock: () => true,
    setAppUserModelId: vi.fn(),
    setName: vi.fn(),
    getVersion: () => '1.1.1',
    getLocale: () => 'en-US',
    getPath: () => userData,
    getAppPath: () => userData,
    setLoginItemSettings: vi.fn(),
    isReady: () => ready,
    whenReady: async () => { ready = true; },
    quit: vi.fn(() => { app.emit('before-quit'); }),
  });

  class FakeWindow extends EventEmitter {
    destroyed = false;
    visible = false;
    webContents = Object.assign(new EventEmitter(), { send: vi.fn(), setWindowOpenHandler: vi.fn(), getURL: () => '' });
    static getAllWindows = () => windows.filter((w) => !w.destroyed);
    constructor() { super(); windows.push(this); }
    // What Electron does: any call on a window that is gone throws.
    private alive() { if (this.destroyed) throw new TypeError('Object has been destroyed'); }
    isDestroyed() { return this.destroyed; }
    isMinimized() { this.alive(); return false; }
    isMaximized() { this.alive(); return false; }
    isFocused() { this.alive(); return this.visible; }
    restore() { this.alive(); }
    show() { this.alive(); this.visible = true; }
    hide() { this.alive(); this.visible = false; }
    focus() { this.alive(); }
    maximize() { this.alive(); }
    flashFrame() { this.alive(); }
    loadFile() { this.alive(); return Promise.resolve(); }
    loadURL() { this.alive(); return Promise.resolve(); }
    /** The person presses X. */
    close() {
      let kept = false;
      this.emit('close', { preventDefault: () => { kept = true; } });
      if (kept) return;
      this.destroyed = true;
      this.emit('closed');
      if (FakeWindow.getAllWindows().length === 0) app.emit('window-all-closed');
    }
  }

  const trays: EventEmitter[] = [];
  class FakeTray extends EventEmitter {
    constructor() { super(); trays.push(this); }
    setToolTip() { /* nothing to show */ }
    setContextMenu() { /* nothing to show */ }
  }
  const image = { resize: () => image, isEmpty: () => false };

  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network'); }));
  loadWindowsApp({ main: 'main/index.ts' }, {
    electron: {
      app,
      BrowserWindow: FakeWindow,
      Tray: FakeTray,
      Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: (t: unknown) => t },
      nativeImage: { createEmpty: () => image, createFromPath: () => image, createFromDataURL: () => image },
      Notification: Object.assign(class {}, { isSupported: () => false }),
      screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ workAreaSize: { width: 1600, height: 900 }, workArea: { x: 0, y: 0, width: 1600, height: 900 } }) },
      session: { defaultSession: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() } },
      shell: { openExternal: vi.fn() },
      dialog: {},
      ipcMain: { handle: vi.fn() },
      safeStorage: { isEncryptionAvailable: () => false },
    },
    'electron-updater': { autoUpdater: Object.assign(new EventEmitter(), { checkForUpdates: vi.fn(async () => null), setFeedURL: vi.fn() }) },
  }, 'node');
  await Promise.resolve();
  await Promise.resolve();
  return { app, windows, tray: trays[0] };
}

describe('Windows (Electron): closing the window', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ends the app when it does not keep running in the tray', async () => {
    const { app, windows } = await startApp({ closeToTray: false });
    windows[0].close();
    expect(app.quit).toHaveBeenCalledTimes(1);
  });

  it('hides the window when it does, and a click on the tray shows it again', async () => {
    const { app, windows, tray } = await startApp({ closeToTray: true });
    windows[0].close();
    expect(app.quit).not.toHaveBeenCalled();
    expect(windows[0].visible).toBe(false);
    tray.emit('click');
    expect(windows).toHaveLength(1);
    expect(windows[0].visible).toBe(true);
  });

  it('leaves a second launch that arrives while it is ending alone', async () => {
    const { app, windows } = await startApp({ closeToTray: false });
    windows[0].close();
    expect(() => app.emit('second-instance')).not.toThrow();
    expect(windows).toHaveLength(1);
  });
});
