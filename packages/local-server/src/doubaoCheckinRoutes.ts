import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  checkInDoubaoAccount,
  DoubaoWebLoginSession,
  isDoubaoSettledOutcome,
  normalizeDoubaoCookie,
  readDoubaoAccountProfile,
  readDoubaoCheckinStatus,
  readDoubaoQuota,
  type DoubaoAutoCheckinResponse,
  type DoubaoCheckinAccountResult,
  type DoubaoCheckinAccountSnapshot,
  type DoubaoCheckinResponse,
  type DoubaoCheckinSnapshot,
  type DoubaoQuotaSummary,
  type DoubaoWebLoginResponse,
} from '@astra/ai-runtime';
import type { SettingRepository } from '@astra/storage';

/** 自动签到开关保存在 Astra 本机设置中，默认关闭。 */
const autoCheckinSetting = 'doubao.auto-checkin';
/** 当天的调度状态：成功或不可执行账号当天跳过，失败账号三小时后再试。 */
const autoCheckinStateSetting = 'doubao.auto-checkin-state';
const autoCheckinRetryDelayMs = 3 * 60 * 60_000;

interface AutoCheckinAccountState {
  done: boolean;
  nextAttemptAt: number | null;
}

interface AutoCheckinState {
  date: string;
  accounts: Record<string, AutoCheckinAccountState>;
  nextRunAt: number;
}

interface CookieSecretStore {
  getSecret(account: string): Promise<string | undefined>;
  setSecret(account: string, value: string): Promise<void>;
  deleteSecret(account: string): Promise<void>;
}

export interface DoubaoCheckinAccountOption {
  id: string;
  name: string;
  active?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function localDateKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function nextLocalMidnight(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

function cookieSecretAccount(accountId: string): string {
  return `doubao.checkin.cookie.${accountId}`;
}

/** 豆包每日签到：Cookie 保存在 Astra 凭据后端，多个账号逐个读取官方活动状态并领取。 */
export function registerDoubaoCheckinRoutes(options: {
  server: FastifyInstance;
  settings: Pick<SettingRepository, 'getJson' | 'setJson'>;
  persist: () => Promise<void>;
  readOnlyValidation: boolean;
  secretStore: CookieSecretStore;
  accounts: () => DoubaoCheckinAccountOption[];
  /** 用网页账号昵称补全本地账号显示名；返回是否实际更新。 */
  renameAccount?: (accountId: string, name: string) => boolean;
}): void {
  const { server } = options;
  const autoCheckinEnabled = (): boolean => options.settings.getJson(autoCheckinSetting) === true;
  const webLoginSessions = new Map<string, DoubaoWebLoginSession>();
  const readOnlySnapshot = (): DoubaoCheckinSnapshot => ({ accounts: [], autoCheckin: autoCheckinEnabled(), updatedAt: new Date().toISOString() });

  const readAutoCheckinState = (): AutoCheckinState | null => {
    const raw = options.settings.getJson<unknown>(autoCheckinStateSetting);
    if (!isRecord(raw) || typeof raw.date !== 'string' || typeof raw.nextRunAt !== 'number' || !isRecord(raw.accounts)) return null;
    const accounts: Record<string, AutoCheckinAccountState> = {};
    for (const [accountId, value] of Object.entries(raw.accounts)) {
      if (!isRecord(value) || typeof value.done !== 'boolean') continue;
      accounts[accountId] = {
        done: value.done,
        nextAttemptAt: typeof value.nextAttemptAt === 'number' && Number.isFinite(value.nextAttemptAt) ? value.nextAttemptAt : null,
      };
    }
    return { date: raw.date, accounts, nextRunAt: raw.nextRunAt };
  };

  const saveAutoCheckinState = async (state: AutoCheckinState): Promise<void> => {
    try {
      options.settings.setJson(autoCheckinStateSetting, state);
      await options.persist();
    } catch (cause) {
      console.warn('Doubao auto check-in state save failed', cause instanceof Error ? cause.message : String(cause));
    }
  };

  /** 读取当前账号列表并尽量不重复远程查询；失败时保留账号与原因。 */
  async function readSnapshot(): Promise<DoubaoCheckinSnapshot> {
    const seen = new Set<string>();
    const accounts: DoubaoCheckinAccountSnapshot[] = [];
    for (const account of options.accounts()) {
      if (seen.has(account.id)) continue;
      seen.add(account.id);
      const cookie = await options.secretStore.getSecret(cookieSecretAccount(account.id)).catch(() => undefined);
      const base = { id: account.id, name: account.name, active: account.active === true, cookieConfigured: Boolean(cookie) };
      if (!cookie) {
        accounts.push({ ...base, message: '尚未登录豆包网页账号，登录后即可读取昵称、可用额度并签到。' });
        continue;
      }
      const [checkResult, profileResult, quotaResult] = await Promise.allSettled([readDoubaoCheckinStatus(cookie), readDoubaoAccountProfile(cookie), readDoubaoQuota(cookie)]);
      let name = base.name;
      let nameUpdated = false;
      let quota: DoubaoQuotaSummary | undefined;
      if (profileResult.status === 'fulfilled' && profileResult.value.nickname) {
        name = profileResult.value.nickname;
        nameUpdated = options.renameAccount?.(account.id, name) === true;
      }
      if (quotaResult.status === 'fulfilled' && quotaResult.value) quota = quotaResult.value;
      if (checkResult.status === 'fulfilled') {
        const checkIn = checkResult.value;
        accounts.push({
          ...base,
          name,
          ...(nameUpdated ? { nameUpdated: true } : {}),
          ...(quota ? { quota } : {}),
          checkIn,
          ...(checkIn.message ? { message: checkIn.message } : {}),
        });
      } else {
        const error = checkResult.reason;
        accounts.push({
          ...base,
          name,
          ...(nameUpdated ? { nameUpdated: true } : {}),
          ...(quota ? { quota } : {}),
          message: error instanceof Error ? error.message : '读取豆包签到状态失败。',
        });
      }
    }
    return { accounts, autoCheckin: autoCheckinEnabled(), updatedAt: new Date().toISOString() };
  }

  async function runAccount(account: DoubaoCheckinAccountOption): Promise<DoubaoCheckinAccountResult> {
    const cookie = await options.secretStore.getSecret(cookieSecretAccount(account.id)).catch(() => undefined);
    if (!cookie) return { accountId: account.id, result: { outcome: 'needs_cookie', message: '该账号尚未绑定豆包网页 Cookie。' } };
    return { accountId: account.id, result: await checkInDoubaoAccount(cookie) };
  }

  let autoTimer: ReturnType<typeof setTimeout> | undefined;
  const clearAutoTimer = (): void => {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = undefined;
  };
  const scheduleAutoCheckin = (runAt: number): void => {
    clearAutoTimer();
    if (options.readOnlyValidation || !autoCheckinEnabled()) return;
    autoTimer = setTimeout(
      () => {
        autoTimer = undefined;
        void runAutoCheckin();
      },
      Math.max(0, runAt - Date.now()),
    );
    autoTimer.unref?.();
  };
  let schedulerRunning = false;

  async function runAutoCheckin(): Promise<DoubaoCheckinAccountResult[]> {
    if (options.readOnlyValidation || schedulerRunning || !autoCheckinEnabled()) return [];
    schedulerRunning = true;
    try {
      const now = Date.now();
      const today = localDateKey(now);
      const accounts = options.accounts();
      const previous = readAutoCheckinState();
      const states: Record<string, AutoCheckinAccountState> = {};
      const due: DoubaoCheckinAccountOption[] = [];
      for (const account of accounts) {
        const saved = previous && previous.date === today ? previous.accounts[account.id] : undefined;
        if (saved?.done || (saved && saved.nextAttemptAt !== null && saved.nextAttemptAt > now)) {
          states[account.id] = saved;
          continue;
        }
        states[account.id] = { done: false, nextAttemptAt: now };
        due.push(account);
      }
      const results: DoubaoCheckinAccountResult[] = [];
      for (const account of due) {
        const result = await runAccount(account);
        results.push(result);
        if (isDoubaoSettledOutcome(result.result)) states[account.id] = { done: true, nextAttemptAt: null };
        else states[account.id] = { done: false, nextAttemptAt: Date.now() + autoCheckinRetryDelayMs };
      }
      const failed = results.filter((item) => item.result.outcome === 'failed' || item.result.outcome === 'unavailable');
      if (failed.length > 0) console.warn(`[Doubao] 自动签到未完成 ${failed.length} 个账号，将每 3 小时重试。`);
      const pending = Object.values(states).filter((item) => !item.done && item.nextAttemptAt !== null);
      const nextRunAt = accounts.length === 0 ? now + autoCheckinRetryDelayMs : pending.length > 0 ? Math.min(...pending.map((item) => item.nextAttemptAt ?? now)) : nextLocalMidnight(now);
      await saveAutoCheckinState({ date: today, accounts: states, nextRunAt });
      if (autoCheckinEnabled()) scheduleAutoCheckin(nextRunAt);
      else clearAutoTimer();
      return results;
    } catch (cause) {
      console.warn('Doubao background check-in failed', cause instanceof Error ? cause.message : String(cause));
      if (autoCheckinEnabled()) scheduleAutoCheckin(Date.now() + autoCheckinRetryDelayMs);
      return [];
    } finally {
      schedulerRunning = false;
    }
  }

  async function rememberManualCheckin(results: DoubaoCheckinAccountResult[]): Promise<void> {
    const succeeded = results.filter((item) => isDoubaoSettledOutcome(item.result));
    if (succeeded.length === 0) return;
    const now = Date.now();
    const today = localDateKey(now);
    const state = readAutoCheckinState();
    if (!state || state.date !== today) return;
    let changed = false;
    for (const item of succeeded) {
      if (state.accounts[item.accountId]?.done) continue;
      state.accounts[item.accountId] = { done: true, nextAttemptAt: null };
      changed = true;
    }
    if (!changed) return;
    const pending = Object.values(state.accounts).filter((item) => !item.done && item.nextAttemptAt !== null);
    state.nextRunAt = pending.length > 0 ? Math.min(...pending.map((item) => item.nextAttemptAt ?? now)) : nextLocalMidnight(now);
    await saveAutoCheckinState(state);
    if (autoCheckinEnabled()) scheduleAutoCheckin(state.nextRunAt);
  }

  server.get('/api/doubao/checkin', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (options.readOnlyValidation) return readOnlySnapshot();
    return readSnapshot();
  });

  /** 绑定或清除指定账号的豆包网页 Cookie；明文只在服务端凭据存储中保存。 */
  server.post<{ Body?: { accountId?: unknown; cookie?: unknown } }>('/api/doubao/checkin/cookie', async (request, reply) => {
    if (options.readOnlyValidation) return readOnlyUnavailable(reply);
    const body = request.body;
    const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : '';
    const account = options.accounts().find((item) => item.id === accountId);
    if (!account) return reply.code(400).send({ error: 'ASTRA_DOUBAO_ACCOUNT_INVALID', message: '找不到指定豆包账号。' });
    const raw = typeof body?.cookie === 'string' ? body.cookie.trim() : '';
    try {
      if (!raw) {
        await options.secretStore.deleteSecret(cookieSecretAccount(account.id));
      } else {
        const cookie = normalizeDoubaoCookie(raw);
        if (!cookie) return reply.code(400).send({ error: 'ASTRA_DOUBAO_COOKIE_INVALID', message: 'Cookie 无效，需要包含 sessionid 或 sessionid_ss，且不能包含换行。' });
        await options.secretStore.setSecret(cookieSecretAccount(account.id), cookie);
      }
      return await readSnapshot();
    } catch (cause) {
      console.warn('Doubao check-in cookie save failed', cause instanceof Error ? cause.message : String(cause));
      return reply.code(503).send({ error: 'ASTRA_DOUBAO_COOKIE_SAVE_FAILED', message: '暂时无法保存豆包网页 Cookie，请重试。' });
    }
  });

  /** 发起豆包网页扫码登录：服务端保存临时 Cookie 与二维码 token，界面只拿到二维码图片。 */
  server.post<{ Body?: { accountId?: unknown } }>('/api/doubao/checkin/web-login', async (request, reply) => {
    if (options.readOnlyValidation) return readOnlyUnavailable(reply);
    const accountId = typeof request.body?.accountId === 'string' ? request.body.accountId.trim() : '';
    const account = options.accounts().find((item) => item.id === accountId);
    if (!account) return reply.code(400).send({ error: 'ASTRA_DOUBAO_ACCOUNT_INVALID', message: '找不到指定豆包账号。' });
    const session = new DoubaoWebLoginSession();
    webLoginSessions.set(accountId, session);
    try {
      return await session.start();
    } catch (cause) {
      if (webLoginSessions.get(accountId) === session) webLoginSessions.delete(accountId);
      console.warn('Doubao web login start failed', cause instanceof Error ? cause.message : String(cause));
      return reply.code(502).send({ error: 'ASTRA_DOUBAO_WEB_LOGIN_FAILED', message: cause instanceof Error ? cause.message : '暂时无法获取豆包网页登录二维码，请重试。' });
    }
  });

  /** 轮询一次豆包网页扫码状态；确认后自动保存会话 Cookie 并返回最新账号快照。 */
  server.get<{ Querystring?: { accountId?: unknown } }>('/api/doubao/checkin/web-login', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (options.readOnlyValidation) return readOnlyUnavailable(reply);
    const accountId = typeof request.query?.accountId === 'string' ? request.query.accountId.trim() : '';
    const account = options.accounts().find((item) => item.id === accountId);
    if (!account) return reply.code(400).send({ error: 'ASTRA_DOUBAO_ACCOUNT_INVALID', message: '找不到指定豆包账号。' });
    const session = webLoginSessions.get(accountId);
    if (!session) return reply.code(404).send({ error: 'ASTRA_DOUBAO_WEB_LOGIN_MISSING', message: '豆包网页登录已结束，请重新发起。' });
    const result = await session.poll();
    if (result.status === 'confirmed' && result.cookie) {
      try {
        await options.secretStore.setSecret(cookieSecretAccount(accountId), result.cookie);
      } catch (cause) {
        webLoginSessions.delete(accountId);
        console.warn('Doubao web login cookie save failed', cause instanceof Error ? cause.message : String(cause));
        return reply.code(503).send({ error: 'ASTRA_DOUBAO_COOKIE_SAVE_FAILED', message: '暂时无法保存豆包网页登录状态，请重试。' });
      }
      webLoginSessions.delete(accountId);
      const snapshot = await readSnapshot();
      return { status: result.status, snapshot } satisfies DoubaoWebLoginResponse;
    }
    if (result.status === 'expired' || result.status === 'refused' || result.status === 'failed') webLoginSessions.delete(accountId);
    return {
      status: result.status,
      ...(result.qrImageDataUrl ? { qrImageDataUrl: result.qrImageDataUrl } : {}),
      ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}),
      ...(result.message ? { message: result.message } : {}),
    } satisfies DoubaoWebLoginResponse;
  });

  /** 取消指定账号尚未完成的网页扫码登录。 */
  server.post<{ Body?: { accountId?: unknown } }>('/api/doubao/checkin/web-login/cancel', async (request, reply) => {
    if (options.readOnlyValidation) return readOnlyUnavailable(reply);
    const accountId = typeof request.body?.accountId === 'string' ? request.body.accountId.trim() : '';
    if (accountId) webLoginSessions.delete(accountId);
    return { status: 'cancelled' as const };
  });

  /** 手动签到；指定账号时只签该账号，省略时逐个账号检查今日状态。 */
  server.post<{ Body?: { accountId?: unknown } }>('/api/doubao/checkin/run', async (request, reply) => {
    if (options.readOnlyValidation) return readOnlyUnavailable(reply);
    const rawId = typeof request.body?.accountId === 'string' && request.body.accountId.trim() ? request.body.accountId.trim() : undefined;
    const accounts = options.accounts();
    if (rawId && !accounts.some((account) => account.id === rawId)) return reply.code(400).send({ error: 'ASTRA_DOUBAO_ACCOUNT_INVALID', message: '找不到指定豆包账号。' });
    const targets = rawId ? accounts.filter((account) => account.id === rawId) : accounts;
    const results: DoubaoCheckinAccountResult[] = [];
    for (const account of targets) results.push(await runAccount(account));
    await rememberManualCheckin(results);
    return { snapshot: await readSnapshot(), results } satisfies DoubaoCheckinResponse;
  });

  /** 保存自动签到开关；启用时立即执行当天到期账号。 */
  server.post<{ Body?: { enabled?: unknown } }>('/api/doubao/checkin/auto', async (request, reply) => {
    if (options.readOnlyValidation) return readOnlyUnavailable(reply);
    const enabled = request.body?.enabled === true;
    const previous = autoCheckinEnabled();
    if (previous !== enabled) {
      options.settings.setJson(autoCheckinSetting, enabled);
      try {
        await options.persist();
      } catch (cause) {
        options.settings.setJson(autoCheckinSetting, previous);
        console.warn('Doubao auto check-in setting save failed', cause instanceof Error ? cause.message : String(cause));
        return reply.code(503).send({ error: 'ASTRA_DOUBAO_SETTING_FAILED', message: '暂时无法保存豆包自动签到设置。' });
      }
    }
    const results = enabled ? await runAutoCheckin() : [];
    if (!enabled) clearAutoTimer();
    return { snapshot: await readSnapshot(), results } satisfies DoubaoAutoCheckinResponse;
  });

  server.addHook('onReady', async () => {
    if (options.readOnlyValidation || !autoCheckinEnabled()) return;
    const now = Date.now();
    const today = localDateKey(now);
    const saved = readAutoCheckinState();
    if (saved && saved.date === today && Number.isFinite(saved.nextRunAt) && saved.nextRunAt > now) {
      scheduleAutoCheckin(saved.nextRunAt);
      return;
    }
    void runAutoCheckin();
  });
  server.addHook('onClose', async () => {
    clearAutoTimer();
    webLoginSessions.clear();
  });
}

function readOnlyUnavailable(reply: FastifyReply): FastifyReply {
  return reply.code(409).send({ error: 'ASTRA_DOUBAO_READ_ONLY_VALIDATION', message: '只读验证模式不执行豆包签到。' });
}
