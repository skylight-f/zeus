/** 豆包网页扫码登录：在服务端完成官方二维码获取、轮询与 Cookie 收集，界面只展示二维码和状态。 */
import { normalizeDoubaoCookie } from './doubaoCheckin.js';

export type DoubaoWebLoginStatus = 'pending' | 'scanned' | 'confirmed' | 'expired' | 'refused' | 'failed';

export interface DoubaoWebLoginSnapshot {
  status: DoubaoWebLoginStatus;
  qrImageDataUrl?: string;
  expiresAt?: number;
  message?: string;
}

export interface DoubaoWebLoginPollResult extends DoubaoWebLoginSnapshot {
  cookie?: string;
}

export interface DoubaoWebLoginResponse extends DoubaoWebLoginSnapshot {
  snapshot?: import('./doubaoCheckin.js').DoubaoCheckinSnapshot;
}

const webBase = 'https://www.doubao.com';
const webAid = '497858';
const webNext = `${webBase}/chat/`;
const webUserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDoubaoUrl(value: string): boolean {
  const parsed = URL.parse(value);
  return Boolean(parsed && parsed.protocol === 'https:' && (parsed.hostname === 'doubao.com' || parsed.hostname.endsWith('.doubao.com')));
}

/** 单次网页扫码登录会话；Cookie 和一次性 token 只保留在服务端内存。 */
export class DoubaoWebLoginSession {
  private readonly jar = new Map<string, string>();
  private csrfToken = '';
  private loginToken = '';
  private qrImageDataUrl = '';
  private expiresAt = 0;
  private state: DoubaoWebLoginStatus = 'pending';
  private message: string | undefined;
  private confirmedCookie: string | undefined;

  async start(): Promise<DoubaoWebLoginSnapshot> {
    try {
      await this.request(`${webBase}/`, { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }).catch(() => undefined);
      const csrfResponse = await this.request(`${webBase}/passport/safe/csrf_token/?aid=${webAid}`, { referer: webNext });
      if (!csrfResponse.ok) throw new Error(`豆包网页登录服务返回 HTTP ${csrfResponse.status}。`);
      const csrfPayload = await csrfResponse.json().catch(() => null);
      const csrfData = isRecord(csrfPayload) && isRecord(csrfPayload.data) ? csrfPayload.data : null;
      const csrf = csrfData && typeof csrfData.passport_csrf_token === 'string' ? csrfData.passport_csrf_token : (this.jar.get('passport_csrf_token') ?? '');
      if (csrf) {
        this.csrfToken = csrf;
        this.jar.set('passport_csrf_token', csrf);
      }

      const qrResponse = await this.request(`${webBase}/passport/web/get_qrcode/?next=${encodeURIComponent(webNext)}&aid=${webAid}`, { referer: webNext });
      if (!qrResponse.ok) throw new Error(`豆包网页登录服务返回 HTTP ${qrResponse.status}。`);
      const payload = await qrResponse.json().catch(() => null);
      const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
      const token = data && typeof data.token === 'string' ? data.token : '';
      const qrcode = data && typeof data.qrcode === 'string' ? data.qrcode : '';
      if (!data || (data.error_code !== undefined && Number(data.error_code) !== 0) || !token || !qrcode) {
        const description = data && typeof data.description === 'string' && data.description ? data.description : '';
        throw new Error(description || '暂时无法获取豆包网页登录二维码，请重试。');
      }
      this.loginToken = token;
      this.qrImageDataUrl = qrcode.startsWith('data:') ? qrcode : `data:image/png;base64,${qrcode}`;
      const expireValue = Number(data.expire_time);
      this.expiresAt = Number.isFinite(expireValue) && expireValue > 0 ? (expireValue > 1e12 ? expireValue : expireValue * 1000) : Date.now() + 60_000;
      this.state = 'pending';
      this.message = undefined;
      return this.snapshot();
    } catch (cause) {
      this.state = 'failed';
      this.message = cause instanceof Error && cause.message ? cause.message : '无法连接豆包网页登录服务，请检查网络后重试。';
      throw new Error(this.message);
    }
  }

  getSnapshot(): DoubaoWebLoginSnapshot {
    return this.snapshot();
  }

  async poll(): Promise<DoubaoWebLoginPollResult> {
    if (this.state === 'confirmed' && this.confirmedCookie) return { status: 'confirmed', cookie: this.confirmedCookie };
    if (this.state === 'expired' || this.state === 'refused' || this.state === 'failed') return this.snapshot();
    if (!this.loginToken) {
      this.state = 'failed';
      this.message = '豆包网页登录尚未开始，请重试。';
      return this.snapshot();
    }
    if (Date.now() >= this.expiresAt) {
      this.state = 'expired';
      this.message = '二维码已过期，请重新获取。';
      return this.snapshot();
    }
    try {
      const response = await this.request(`${webBase}/passport/web/check_qrconnect/?next=${encodeURIComponent(webNext)}&aid=${webAid}&token=${encodeURIComponent(this.loginToken)}`, { referer: webNext });
      const payload = await response.json().catch(() => null);
      const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
      const errorCode = data && data.error_code !== undefined ? Number(data.error_code) : 0;
      if (!response.ok || !data || (Number.isFinite(errorCode) && errorCode !== 0)) {
        const description = data && typeof data.description === 'string' && data.description ? data.description : '';
        this.state = 'failed';
        this.message = description || `豆包网页登录接口返回异常（HTTP ${response.status}）。`;
        return this.snapshot();
      }
      const status = typeof data.status === 'string' ? data.status : '';
      if (status === 'scanned') {
        this.state = 'scanned';
        return this.snapshot();
      }
      if (status === 'confirmed') {
        const redirectUrl = typeof data.redirect_url === 'string' ? data.redirect_url : '';
        if (!redirectUrl || !isDoubaoUrl(redirectUrl)) {
          this.state = 'failed';
          this.message = '豆包网页登录未返回有效的确认地址。';
          return this.snapshot();
        }
        await this.completeLogin(redirectUrl);
        if (this.confirmedCookie) {
          this.state = 'confirmed';
          this.message = undefined;
          return { status: 'confirmed', cookie: this.confirmedCookie };
        }
        this.state = 'failed';
        this.message = '豆包网页登录完成但未获取到会话 Cookie，请重试。';
        return this.snapshot();
      }
      if (status === 'expired') {
        this.state = 'expired';
        this.message = '二维码已过期，请重新获取。';
        return this.snapshot();
      }
      if (status === 'refused') {
        this.state = 'refused';
        this.message = '已在手机上取消登录。';
        return this.snapshot();
      }
      this.state = 'pending';
      return this.snapshot();
    } catch (cause) {
      this.state = 'failed';
      this.message = cause instanceof Error && cause.message ? cause.message : '豆包网页登录暂不可用，请稍后重试。';
      return this.snapshot();
    }
  }

  private snapshot(): DoubaoWebLoginSnapshot {
    return {
      status: this.state,
      ...(this.qrImageDataUrl && (this.state === 'pending' || this.state === 'scanned') ? { qrImageDataUrl: this.qrImageDataUrl } : {}),
      ...(this.expiresAt ? { expiresAt: this.expiresAt } : {}),
      ...(this.message ? { message: this.message } : {}),
    };
  }

  private async completeLogin(redirectUrl: string): Promise<void> {
    const response = await this.request(redirectUrl, {
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      referer: webNext,
    });
    await response.body?.cancel().catch(() => undefined);
    const cookie = [...this.jar].map(([name, value]) => `${name}=${value}`).join('; ');
    const normalized = normalizeDoubaoCookie(cookie);
    if (normalized) this.confirmedCookie = normalized;
  }

  private storeCookies(response: Response): void {
    const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
    const headers = typeof getSetCookie === 'function' ? getSetCookie.call(response.headers) : [];
    for (const header of headers) {
      const [pair, ...attributes] = header.split(';');
      const index = pair.indexOf('=');
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attributes.some((attribute) => {
        const [key, ...rest] = attribute.trim().split('=');
        const lower = key.toLowerCase();
        if (lower === 'max-age') {
          const seconds = Number(rest.join('='));
          return Number.isFinite(seconds) && seconds <= 0;
        }
        if (lower === 'expires') {
          const time = Date.parse(rest.join('='));
          return Number.isFinite(time) && time <= Date.now();
        }
        return false;
      });
      if (!name || expired || !value) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  /** 手动跟随官方跳转，收集每一跳下发的 Cookie；只允许 HTTPS 豆包域名。 */
  private async request(url: string, options: { accept?: string; referer?: string } = {}): Promise<Response> {
    let current = url;
    for (let hop = 0; hop < 6; hop += 1) {
      if (!isDoubaoUrl(current)) throw new Error('豆包网页登录跳转地址无效。');
      const headers: Record<string, string> = {
        'User-Agent': webUserAgent,
        Accept: options.accept ?? 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        ...(options.referer ? { Referer: options.referer } : {}),
        ...(this.csrfToken ? { 'x-tt-passport-csrf-token': this.csrfToken } : {}),
        ...(this.jar.size ? { Cookie: [...this.jar].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
      };
      const response = await fetch(current, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) }).catch(() => {
        throw new Error('无法连接豆包网页登录服务，请检查网络后重试。');
      });
      this.storeCookies(response);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location) return response;
        current = new URL(location, current).href;
        continue;
      }
      return response;
    }
    throw new Error('豆包网页登录跳转次数过多。');
  }
}
