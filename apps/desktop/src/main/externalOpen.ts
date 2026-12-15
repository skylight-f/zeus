import { parseThirdPartyTaskUrl } from '@astra/shared';

export interface ExternalOpenResult {
  opened: boolean;
  url?: string;
  error?: 'external_url_not_allowed' | 'external_url_open_failed';
}

/** Main 进程只接受无凭据的 HTTPS URL；所有其他 scheme 和畸形输入一律拒绝。 */
export function normalizeExternalHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** 在 Main 进程完成第二次 URL 校验后才调用 Electron shell.openExternal。 */
export async function openExternalHttpsUrl(input: { url: unknown; openExternal: (url: string) => Promise<void> }): Promise<ExternalOpenResult> {
  const url = normalizeExternalHttpsUrl(input.url);
  if (!url) return { opened: false, error: 'external_url_not_allowed' };
  try {
    await input.openExternal(url);
    return { opened: true, url };
  } catch {
    return { opened: false, error: 'external_url_open_failed' };
  }
}

/**
 * 用系统默认浏览器打开已识别的第三方任务原单。
 *
 * 与 openExternalHttpsUrl 的 HTTPS 收紧策略不同：禅道等自托管实例允许 http，
 * 这里复用与内置窗口完全相同的链接校验，保证打开范围不比原有行为更宽。
 */
export async function openThirdPartyTaskExternally(input: { url: unknown; openExternal: (url: string) => Promise<void> }): Promise<ExternalOpenResult> {
  const url = typeof input.url === 'string' ? (parseThirdPartyTaskUrl(input.url)?.url ?? null) : null;
  if (!url) return { opened: false, error: 'external_url_not_allowed' };
  try {
    await input.openExternal(url);
    return { opened: true, url };
  } catch {
    return { opened: false, error: 'external_url_open_failed' };
  }
}
