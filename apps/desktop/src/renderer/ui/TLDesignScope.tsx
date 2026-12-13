import { ConfigProvider, theme } from '@skylight-f/tl-design';
import { AccentColorContext, accentPalette } from './accentColor.js';
import { useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { AppShellSettings } from '../features/settings/settingsContracts.js';

const darkPreference = '(prefers-color-scheme: dark)';

function subscribeToSystemAppearance(update: () => void): () => void {
  const media = window.matchMedia(darkPreference);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}

/** 组件库在页面内沿用 Astra 的外观设置。 */
export function TLDesignScope({ appearance, children, controlHeight = 34 }: { appearance: AppShellSettings['appearance']; children: ReactNode; controlHeight?: number }) {
  const accent = accentPalette[useContext(AccentColorContext)];
  const systemDark = useSyncExternalStore(
    subscribeToSystemAppearance,
    () => window.matchMedia(darkPreference).matches,
    () => false,
  );
  const dark = appearance === 'system' ? systemDark : appearance === 'dark';
  return (
    <ConfigProvider
      prefixCls="tl"
      button={{ autoInsertSpace: false }}
      theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { colorPrimary: dark ? accent.highlight : accent.action, controlHeight, borderRadius: 8, fontFamily: 'inherit' } }}
    >
      {children}
    </ConfigProvider>
  );
}
