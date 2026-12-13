import { normalizeAppAccentColor, type AppAccentColor } from '@astra/shared';
import { createContext } from 'react';

/** 色块和滑轨保留原色，白字按钮用较深的底色，深色界面另用高亮文字。 */
export const accentPalette = {
  stellar: { zh: '星际蓝', en: 'Stellar blue', swatch: '#2563eb', action: '#2563eb', hover: '#1d4ed8', highlight: '#60a5fa' },
  sky: { zh: '天空蓝', en: 'Sky blue', swatch: '#0084ff', action: '#006fda', hover: '#005db8', highlight: '#71c4ff' },
  pine: { zh: '青松绿', en: 'Pine green', swatch: '#0d9488', action: '#0b7d73', hover: '#09685f', highlight: '#5eead4' },
  indigo: { zh: '靛蓝', en: 'Indigo', swatch: '#4f46e5', action: '#4f46e5', hover: '#4338ca', highlight: '#a5b4fc' },
  graphite: { zh: '石墨黑', en: 'Graphite', swatch: '#25262b', action: '#25262b', hover: '#111217', highlight: '#d1d5db' },
} satisfies Record<AppAccentColor, Record<'zh' | 'en' | 'swatch' | 'action' | 'hover' | 'highlight', string>>;

export const AccentColorContext = createContext<AppAccentColor>('stellar');

/** 同时覆盖工作台和挂在 body 上的弹层。 */
export function applyAccentColor(color: AppAccentColor) {
  const root = document.documentElement;
  const palette = accentPalette[color];
  root.dataset.astraAccent = color;
  root.style.setProperty('--astra-brand-primary', palette.action);
  root.style.setProperty('--astra-brand-highlight', palette.highlight);
  root.style.setProperty('--astra-brand-action-hover', palette.hover);
  root.style.setProperty('--astra-brand-swatch', palette.swatch);
}

/** 设置服务负责持久化，已打开的同源窗口只同步完成保存的颜色。 */
let channel: BroadcastChannel | undefined;

export function publishAccentColor(color: AppAccentColor) {
  channel?.postMessage(color);
}

export function subscribeAccentColor(update: (color: AppAccentColor) => void) {
  const subscription = new BroadcastChannel('astra-accent-color');
  channel = subscription;
  subscription.onmessage = (event) => update(normalizeAppAccentColor(event.data));
  return () => {
    subscription.close();
    if (channel === subscription) channel = undefined;
  };
}

export function initializeWindowAccent(color: AppAccentColor | undefined) {
  applyAccentColor(normalizeAppAccentColor(color));
  window.addEventListener('pagehide', subscribeAccentColor(applyAccentColor), { once: true });
}
