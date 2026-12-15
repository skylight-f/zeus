import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  checkInAllWorkBuddyAccounts,
  checkInWorkBuddyAccount,
  listWorkBuddyAccountIds,
  readWorkBuddyAccountSnapshot,
  type WorkBuddyAccountCheckinResult,
  type WorkBuddyAutoCheckinResponse,
  type WorkBuddyCheckinResponse,
} from '@astra/ai-runtime';
import type { SettingRepository } from '@astra/storage';

/** 自动签到开关保存在 Astra 本机设置中，默认关闭。 */
const autoCheckinSetting = 'workbuddy.auto-checkin';
/** 当天的调度状态：成功账号当天跳过，失败账号按三小时重试。 */
const autoCheckinStateSetting = 'workbuddy.auto-checkin-state';
/** 失败账号的重试间隔。 */
const autoCheckinRetryDelayMs = 3 * 60 * 60_000;

/** 单个账号在当天的自动签到进度。 */
interface AutoCheckinAccountState {
  /** 今日已成功或已确认签到，次日恢复执行。 */
  done: boolean;
  /** 今日需要再次尝试的时间；已完成时为 null。 */
  nextAttemptAt: number | null;
}

/** 自动签到持久化状态，应用重启后沿用当天进度，避免重复执行已成功账号。 */
interface AutoCheckinState {
  /** 本地自然日 YYYY-MM-DD。 */
  date: string;
  accounts: Record<string, AutoCheckinAccountState>;
  /** 下一次调度时间：有失败账号为三小时后，全部完成为次日零点。 */
  nextRunAt: number;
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

/** WorkBuddy 积分与签到融入 CodeBuddy 账号卡片，凭据只在本机服务进程中解密。 */
export function registerWorkBuddyAccountRoutes(options: { server: FastifyInstance; settings: Pick<SettingRepository, 'getJson' | 'setJson'>; persist: () => Promise<void>; readOnlyValidation: boolean; dataRoot: string }): void {
  const { server } = options;
  /** 读取当前自动签到开关，只接受布尔真值。 */
  const autoCheckinEnabled = (): boolean => options.settings.getJson(autoCheckinSetting) === true;

  /** 只读验证模式不启动 WorkBuddy 进程，也不发起外部积分请求。 */
  const readOnlySnapshot = () =>
    ({
      status: 'unavailable',
      reason: 'read_only',
      message: '只读验证模式不读取 WorkBuddy 积分。',
      accounts: [],
      autoCheckin: autoCheckinEnabled(),
      updatedAt: new Date().toISOString(),
    }) as const;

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
      console.warn('WorkBuddy auto check-in state save failed', cause instanceof Error ? cause.message : String(cause));
    }
  };

  let autoTimer: ReturnType<typeof setTimeout> | undefined;
  const clearAutoTimer = (): void => {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = undefined;
  };
  const scheduleAutoCheckin = (runAt: number): void => {
    clearAutoTimer();
    if (options.readOnlyValidation || !autoCheckinEnabled()) return;
    const delay = Math.max(0, runAt - Date.now());
    autoTimer = setTimeout(() => {
      autoTimer = undefined;
      void runAutoCheckin();
    }, delay);
    autoTimer.unref?.();
  };

  let schedulerRunning = false;

  /** 按账号执行自动签到：成功或已签到后当天暂停，失败账号三小时后再试。 */
  async function runAutoCheckin(): Promise<WorkBuddyAccountCheckinResult[]> {
    if (options.readOnlyValidation || schedulerRunning || !autoCheckinEnabled()) return [];
    schedulerRunning = true;
    try {
      const now = Date.now();
      const today = localDateKey(now);
      const accountIds = await listWorkBuddyAccountIds({ dataRoot: options.dataRoot });
      const previous = readAutoCheckinState();
      const accounts: Record<string, AutoCheckinAccountState> = {};
      const dueIds: string[] = [];
      for (const accountId of accountIds) {
        const saved = previous && previous.date === today ? previous.accounts[accountId] : undefined;
        if (saved?.done) {
          accounts[accountId] = saved;
          continue;
        }
        if (saved && saved.nextAttemptAt !== null && saved.nextAttemptAt > now) {
          accounts[accountId] = saved;
          continue;
        }
        accounts[accountId] = { done: false, nextAttemptAt: now };
        dueIds.push(accountId);
      }
      const results: WorkBuddyAccountCheckinResult[] = [];
      for (const accountId of dueIds) {
        const result = await checkInWorkBuddyAccount(accountId, { dataRoot: options.dataRoot });
        results.push({ accountId, result });
        if (result.outcome === 'checked_in' || result.outcome === 'already_checked_in') {
          accounts[accountId] = { done: true, nextAttemptAt: null };
        } else {
          accounts[accountId] = { done: false, nextAttemptAt: Date.now() + autoCheckinRetryDelayMs };
        }
      }
      const checked = results.filter((item) => item.result.outcome === 'checked_in');
      if (checked.length > 0) {
        const credits = checked.reduce((sum, item) => sum + (item.result.outcome === 'checked_in' ? item.result.credit : 0), 0);
        console.info(`[WorkBuddy] 自动签到成功 ${checked.length} 个账号，获得 ${credits} 积分。`);
      }
      const failed = results.filter((item) => item.result.outcome === 'failed' || item.result.outcome === 'unavailable');
      if (failed.length > 0) {
        const message = failed.map((item) => (item.result.outcome === 'failed' || item.result.outcome === 'unavailable' ? item.result.message : '')).join('；');
        console.warn(`[WorkBuddy] 自动签到未完成 ${failed.length} 个账号，将每 3 小时重试：${message}`);
      }
      const pending = Object.values(accounts).filter((item) => !item.done && item.nextAttemptAt !== null);
      const nextRunAt = accountIds.length === 0 ? now + autoCheckinRetryDelayMs : pending.length > 0 ? Math.min(...pending.map((item) => item.nextAttemptAt ?? now)) : nextLocalMidnight(now);
      const state: AutoCheckinState = { date: today, accounts, nextRunAt };
      await saveAutoCheckinState(state);
      if (autoCheckinEnabled()) scheduleAutoCheckin(nextRunAt);
      else clearAutoTimer();
      return results;
    } catch (cause) {
      console.warn('WorkBuddy background check-in failed', cause instanceof Error ? cause.message : String(cause));
      if (autoCheckinEnabled()) scheduleAutoCheckin(Date.now() + autoCheckinRetryDelayMs);
      return [];
    } finally {
      schedulerRunning = false;
    }
  }

  /** 手动签到成功时同步当天自动签到进度，避免后续重复检查该账号。 */
  async function rememberManualCheckin(results: WorkBuddyAccountCheckinResult[]): Promise<void> {
    const succeeded = results.filter((item) => item.result.outcome === 'checked_in' || item.result.outcome === 'already_checked_in');
    if (succeeded.length === 0) return;
    const now = Date.now();
    const today = localDateKey(now);
    const state = readAutoCheckinState();
    if (!state || state.date !== today) return;
    let changed = false;
    for (const item of succeeded) {
      if (state.accounts[item.accountId]?.done) continue;
      if (!state.accounts[item.accountId] && !autoCheckinEnabled()) continue;
      state.accounts[item.accountId] = { done: true, nextAttemptAt: null };
      changed = true;
    }
    if (!changed) return;
    const pending = Object.values(state.accounts).filter((item) => !item.done && item.nextAttemptAt !== null);
    state.nextRunAt = pending.length > 0 ? Math.min(...pending.map((item) => item.nextAttemptAt ?? now)) : nextLocalMidnight(now);
    await saveAutoCheckinState(state);
    if (autoCheckinEnabled()) scheduleAutoCheckin(state.nextRunAt);
  }

  server.get('/api/workbuddy/account', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (options.readOnlyValidation) return readOnlySnapshot();
    return readWorkBuddyAccountSnapshot({ autoCheckin: autoCheckinEnabled(), dataRoot: options.dataRoot });
  });

  /** 指定账号时只签该账号；省略账号时逐个账号检查今日状态，已签到直接跳过。 */
  server.post<{ Body?: { accountId?: unknown } }>('/api/workbuddy/account/checkin', async (request, reply) => {
    if (options.readOnlyValidation) return readOnlyUnavailable(reply);
    try {
      const accountId = typeof request.body?.accountId === 'string' && request.body.accountId.trim() ? request.body.accountId.trim() : undefined;
      const results: WorkBuddyAccountCheckinResult[] = accountId
        ? [{ accountId, result: await checkInWorkBuddyAccount(accountId, { dataRoot: options.dataRoot }) }]
        : await checkInAllWorkBuddyAccounts({ dataRoot: options.dataRoot });
      await rememberManualCheckin(results);
      const snapshot = await readWorkBuddyAccountSnapshot({ autoCheckin: autoCheckinEnabled(), dataRoot: options.dataRoot });
      return { snapshot, results } satisfies WorkBuddyCheckinResponse;
    } catch (cause) {
      console.warn('WorkBuddy check-in failed', cause instanceof Error ? cause.message : String(cause));
      return reply.code(503).send({ error: 'ASTRA_WORKBUDDY_CHECKIN_FAILED', message: '暂时无法完成 WorkBuddy 签到，请稍后重试。' });
    }
  });

  /** 保存自动签到开关；启用时按当天进度执行到期账号，关闭时停止后续调度。 */
  server.post<{ Body?: { enabled?: unknown } }>('/api/workbuddy/account/auto-checkin', async (request, reply) => {
    if (options.readOnlyValidation) return readOnlyUnavailable(reply);
    const enabled = request.body?.enabled === true;
    const previous = autoCheckinEnabled();
    if (previous !== enabled) {
      options.settings.setJson(autoCheckinSetting, enabled);
      try {
        await options.persist();
      } catch (cause) {
        options.settings.setJson(autoCheckinSetting, previous);
        console.warn('WorkBuddy auto check-in setting save failed', cause instanceof Error ? cause.message : String(cause));
        return reply.code(503).send({ error: 'ASTRA_WORKBUDDY_SETTING_FAILED', message: '暂时无法保存 WorkBuddy 自动签到设置。' });
      }
    }
    let results: WorkBuddyAccountCheckinResult[] = [];
    if (enabled) results = await runAutoCheckin();
    else clearAutoTimer();
    const snapshot = await readWorkBuddyAccountSnapshot({ autoCheckin: enabled, dataRoot: options.dataRoot });
    return { snapshot, results } satisfies WorkBuddyAutoCheckinResponse;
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
  server.addHook('onClose', async () => clearAutoTimer());
}

/** 只读验证进程不能对外部 WorkBuddy 账号执行签到或写入设置。 */
function readOnlyUnavailable(reply: FastifyReply): FastifyReply {
  return reply.code(409).send({ error: 'ASTRA_WORKBUDDY_READ_ONLY_VALIDATION' });
}
