import { BrowserWindow, ipcMain, Menu, nativeTheme, type BrowserWindowConstructorOptions } from 'electron';

/** Windows 主窗口标题栏高度与 VS Code 保持一致。 */
export const WINDOWS_TITLEBAR_HEIGHT = 35;

export type WindowTitleBarMenuItem = {
  /** 对应应用菜单里的原始下标，弹出菜单时按该下标定位。 */
  index: number;
  label: string;
  kind: 'app' | 'menu';
  enabled: boolean;
};

/** 只有 Windows 主窗口使用自定义标题栏和原生按钮覆盖层。 */
export function usesWindowsTitleBar(): boolean {
  return process.platform === 'win32';
}

/** 原生窗口按钮颜色跟随 Astra 当前明暗外观。 */
function windowsTitleBarSymbolColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#f4f4f5' : '#27272a';
}

/** 主窗口隐藏系统标题栏，右侧最小化、最大化和关闭按钮由原生覆盖层绘制。 */
export function windowsMainWindowChrome(): Pick<BrowserWindowConstructorOptions, 'titleBarStyle' | 'titleBarOverlay'> {
  if (!usesWindowsTitleBar()) return {};
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: windowsTitleBarSymbolColor(),
      height: WINDOWS_TITLEBAR_HEIGHT,
    },
  };
}

/** 已启用自定义标题栏的主窗口集合，用于同步菜单模型和外观。 */
const titleBarWindows = new Set<BrowserWindow>();

/** 隐藏系统菜单栏，改由渲染层的自定义标题栏承载菜单入口。 */
export function trackWindowsMainWindowTitleBar(window: BrowserWindow): void {
  if (!usesWindowsTitleBar()) return;
  titleBarWindows.add(window);
  window.once('closed', () => titleBarWindows.delete(window));
  window.setMenuBarVisibility(false);
}

/** 主题切换时同步原生窗口按钮颜色，透明底色继续显示标题栏自身表面。 */
function refreshWindowsTitleBarAppearance(): void {
  if (!usesWindowsTitleBar()) return;
  for (const window of titleBarWindows) {
    if (window.isDestroyed()) continue;
    window.setTitleBarOverlay({
      color: '#00000000',
      symbolColor: windowsTitleBarSymbolColor(),
      height: WINDOWS_TITLEBAR_HEIGHT,
    });
  }
}

/** 将当前应用菜单投影为标题栏菜单项；菜单行为仍由 Electron 原生菜单执行。 */
export function buildWindowTitleBarMenuModel(): WindowTitleBarMenuItem[] {
  const menu = Menu.getApplicationMenu();
  if (!menu) return [];
  const visibleItems = menu.items.map((item, index) => ({ item, index })).filter(({ item }) => item.visible !== false);
  const hasMultipleItems = visibleItems.length > 1;
  return visibleItems.map(({ item, index }, visibleIndex) => ({
    index,
    label: item.label,
    kind: hasMultipleItems && visibleIndex === 0 ? 'app' : 'menu',
    enabled: item.enabled !== false && Boolean(item.submenu),
  }));
}

/** 设置或语言变化后重建菜单，立即通知已打开的主窗口更新标题栏。 */
export function broadcastWindowTitleBarMenuModel(): void {
  if (!usesWindowsTitleBar()) return;
  const model = buildWindowTitleBarMenuModel();
  for (const window of titleBarWindows) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('astra:window-titlebar:menu-model-changed', model);
  }
}

/** 注册标题栏菜单 IPC；只有受信主窗口可以读取模型和弹出原生菜单。 */
export function registerWindowTitleBarIpc(isTrustedWindow: (window: BrowserWindow) => boolean): void {
  nativeTheme.on('updated', refreshWindowsTitleBarAppearance);
  ipcMain.handle('astra:window-titlebar:get-menu-model', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!usesWindowsTitleBar() || !window || window.isDestroyed() || !isTrustedWindow(window) || event.senderFrame !== event.sender.mainFrame) return [];
    return buildWindowTitleBarMenuModel();
  });
  ipcMain.handle('astra:window-titlebar:show-menu', (event, request: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!usesWindowsTitleBar() || !window || window.isDestroyed() || !isTrustedWindow(window) || event.senderFrame !== event.sender.mainFrame) return false;
    if (!request || typeof request !== 'object' || Array.isArray(request)) return false;
    const { index, x, y } = request as { index?: unknown; x?: unknown; y?: unknown };
    if (typeof index !== 'number' || !Number.isInteger(index) || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    const item = Menu.getApplicationMenu()?.items[index];
    if (!item?.submenu || item.enabled === false) return false;
    item.submenu.popup({ window, x: Math.round(x), y: Math.round(y) });
    return true;
  });
}
