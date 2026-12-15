import { useEffect, useState } from 'react';
import { isWindowsPlatform } from '../platform.js';
import './windowsTitleBar.css';

type WindowTitleBarMenuItem = {
  index: number;
  label: string;
  kind: 'app' | 'menu';
  enabled: boolean;
};

/** 应用标识使用透明底星形图标，与 VS Code 标题栏左侧图标保持同一视觉重量。 */
const titleBarAppIconUrl = new URL('../../../assets/startup-mark.png', import.meta.url).href;

/** 只有 Electron 桌面宿主在 Windows 上使用自定义标题栏。 */
export function hasDesktopWindowsTitleBar(): boolean {
  return typeof window !== 'undefined' && isWindowsPlatform() && window.astra?.desktopWindowChrome === true && typeof window.astra.getWindowTitleBarMenuModel === 'function';
}

/** Windows 标题栏菜单：左侧应用图标和文字菜单，右侧窗口按钮由原生覆盖层绘制。 */
export function WindowsTitleBar(props: { appearance: 'light' | 'dark' | 'system'; language: 'zh-CN' | 'en-US' }) {
  const [items, setItems] = useState<WindowTitleBarMenuItem[]>([]);
  const bridge = window.astra;

  useEffect(() => {
    if (!bridge?.getWindowTitleBarMenuModel) return;
    let active = true;
    void bridge
      .getWindowTitleBarMenuModel()
      .then((model) => {
        if (active && Array.isArray(model)) setItems(model);
      })
      .catch(() => undefined);
    /** 语言或设置变化会重建原生菜单，标题栏同步新的标签。 */
    const unsubscribe = bridge.onWindowTitleBarMenuModelChanged?.((model) => {
      if (Array.isArray(model)) setItems(model);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  if (!bridge?.showWindowTitleBarMenu) return null;

  function openMenu(index: number, button: HTMLButtonElement): void {
    const rect = button.getBoundingClientRect();
    void bridge?.showWindowTitleBarMenu?.({ index, x: Math.round(rect.left), y: Math.round(rect.bottom) }).catch(() => undefined);
  }

  return (
    <header className={`astra-windows-titlebar theme-${props.appearance}`} data-astra-windows-titlebar="true">
      <nav className="astra-windows-titlebar-menus" aria-label={props.language === 'zh-CN' ? '应用程序菜单' : 'Application menu'}>
        {items.map((item) =>
          item.kind === 'app' ? (
            <button key={item.index} type="button" className="astra-windows-titlebar-app" aria-label={item.label} title={item.label} disabled={!item.enabled} onClick={(event) => openMenu(item.index, event.currentTarget)}>
              <img src={titleBarAppIconUrl} alt="" draggable={false} />
            </button>
          ) : (
            <button key={item.index} type="button" className="astra-windows-titlebar-menu" disabled={!item.enabled} onClick={(event) => openMenu(item.index, event.currentTarget)}>
              {item.label}
            </button>
          ),
        )}
      </nav>
    </header>
  );
}
