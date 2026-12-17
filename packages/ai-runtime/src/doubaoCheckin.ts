/** 豆包工作每日签到：使用豆包网页 Cookie 调用官方活动接口，多账号由上层逐个调用。 */
import { randomUUID } from 'node:crypto';

/** 豆包签到结果；成功必须由活动详情回读 checked_in_today=true 确认。 */
export type DoubaoCheckinOutcome =
  | { outcome: 'checked_in'; reward: number | null; streak: number | null }
  | { outcome: 'already_checked_in'; reward: number | null; streak: number | null }
  | { outcome: 'confirming'; message: string }
  | { outcome: 'inactive'; message: string }
  | { outcome: 'needs_sdk'; message: string }
  | { outcome: 'needs_cookie'; message: string }
  | { outcome: 'unavailable'; message: string }
  | { outcome: 'failed'; message: string };

/** 通过活动详情读取到的今日签到状态。 */
export interface DoubaoCheckinStatus {
  active: boolean;
  todayCheckedIn: boolean;
  rewardAmount: number | null;
  streakDays: number | null;
  title?: string | null;
  message?: string;
}

/** 豆包账号额度分组；total/used/remaining 均来自官方订阅总览接口。 */
export interface DoubaoQuotaGroup {
  name: string;
  total: number;
  used: number;
  remaining: number;
}

/** 豆包当前账号的可用额度与订阅信息。 */
export interface DoubaoQuotaSummary {
  planName: string | null;
  gift: boolean;
  expiresAt: number | null;
  total: number;
  used: number;
  remaining: number;
  groups: DoubaoQuotaGroup[];
}

export interface DoubaoCheckinAccountSnapshot {
  id: string;
  name: string;
  active: boolean;
  cookieConfigured: boolean;
  nameUpdated?: boolean;
  quota?: DoubaoQuotaSummary;
  checkIn?: DoubaoCheckinStatus;
  message?: string;
}

export interface DoubaoCheckinSnapshot {
  accounts: DoubaoCheckinAccountSnapshot[];
  autoCheckin: boolean;
  updatedAt: string;
}

export interface DoubaoCheckinAccountResult {
  accountId: string;
  result: DoubaoCheckinOutcome;
}

export interface DoubaoCheckinResponse {
  snapshot: DoubaoCheckinSnapshot;
  results: DoubaoCheckinAccountResult[];
}

export interface DoubaoAutoCheckinResponse {
  snapshot: DoubaoCheckinSnapshot;
  results: DoubaoCheckinAccountResult[];
}

const baseUrl = 'https://www.doubao.com';
const v3Group = 'pc_incentive_task_mvp_v3';
const clientVersion = '2.33.5';
const runtimeVersion = '3.42.2';
const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 SamanthaDoubao/2.33.5';
const officialSdkErrorCode = 710010702;
const confirmPollDelaysMs = [0, 1_500, 3_000];

class DoubaoCheckinError extends Error {
  readonly kind: 'auth' | 'rate' | 'sdk' | 'api' | 'invalid' | 'network';
  readonly code: number | null;
  readonly status: number | null;

  constructor(kind: DoubaoCheckinError['kind'], message: string, details: { code?: number | null; status?: number | null } = {}) {
    super(message);
    this.name = 'DoubaoCheckinError';
    this.kind = kind;
    this.code = details.code ?? null;
    this.status = details.status ?? null;
  }
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** 校验并规范化豆包网页 Cookie；必须包含会话字段，拒绝换行注入。 */
export function normalizeDoubaoCookie(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let raw = value.trim();
  if (/^cookie\s*:/iu.test(raw)) raw = raw.replace(/^cookie\s*:/iu, '').trim();
  if (!raw || raw.length > 128 * 1024 || hasControlCharacter(raw)) return null;
  const pairs = parseCookiePairs(raw);
  if (!pairs) return null;
  if (!pairs.sessionid && !pairs.sessionid_ss) return null;
  return raw;
}

function parseCookiePairs(raw: string): Record<string, string> | null {
  const pairs: Record<string, string> = {};
  for (const segment of raw.split(';')) {
    const index = segment.indexOf('=');
    if (index <= 0) continue;
    const key = segment.slice(0, index).trim();
    const value = segment.slice(index + 1).trim();
    if (!key || !value || hasControlCharacter(key) || hasControlCharacter(value)) return null;
    pairs[key] = value;
  }
  return Object.keys(pairs).length ? pairs : null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^[+-]?\d+$/u.test(value.trim())) return Number(value.trim());
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function firstText(value: unknown, keys: readonly string[]): string {
  if (!isRecord(value)) return '';
  for (const key of keys) {
    const item = value[key];
    if (typeof item === 'string' && item.trim()) return item.trim();
    if (typeof item === 'number' && Number.isFinite(item)) return String(item);
  }
  return '';
}

function buildQuery(pairs: Record<string, string>, desktop = false): string {
  const deviceId = pairs.device_id ?? '';
  const webId = pairs.web_id ?? '';
  const fingerprint = deviceId ? `verify_${deviceId}` : pairs.s_v_web_id || pairs.fp || '';
  const aid = desktop ? '582478' : '1044603';
  const params = [
    ['aid', aid],
    ['real_aid', aid],
    ['device_platform', 'web'],
    ['version_code', '20800'],
    ['samantha_web', '1'],
    ['web_platform', 'desktop'],
    ['doubao_device_platform', 'desktop'],
    ['client_platform', 'pc_client'],
    ['pkg_type', 'release_version'],
    ['runtime', 'web'],
    ['runtime_version', runtimeVersion],
    ['pc_version', clientVersion],
    ['doubao_pc_version', clientVersion],
    ['use-olympus-account', '1'],
    ['language', 'zh'],
    ['region', 'CN'],
    ['sys_region', 'CN'],
    ...(desktop
      ? [
          ['channel', 'win'],
          ['tz_name', 'Asia/Shanghai'],
        ]
      : []),
    ...(deviceId ? [['device_id', deviceId]] : []),
    ...(webId ? [['web_id', webId]] : []),
    ...(fingerprint ? [['fp', fingerprint]] : []),
  ];
  return new URLSearchParams(params).toString();
}

interface DoubaoApiRequestOptions {
  method: 'GET' | 'POST';
  body?: Record<string, unknown>;
  /** 账号资料等接口可能省略 code，只在 HTTP 成功且信封可解析时放行。 */
  allowMissingCode?: boolean;
  /** 账号资料与额度总览沿用客户端请求头（Referer 必须为 chrome://doubao-chat/）。 */
  desktop?: boolean;
}

/** 调用豆包网页接口并归一化业务错误。 */
async function sendDoubaoApi(cookie: string, path: string, options: DoubaoApiRequestOptions): Promise<Record<string, unknown>> {
  const pairs = parseCookiePairs(cookie);
  if (!pairs) throw new DoubaoCheckinError('invalid', '豆包网页 Cookie 格式无效。');
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}?${buildQuery(pairs, options.desktop === true)}`, {
      method: options.method,
      headers: {
        Cookie: cookie,
        ...(options.desktop === true
          ? {
              Referer: 'chrome://doubao-chat/',
              Accept: '*/*',
              'Accept-Language': 'zh-CN,zh;q=0.9',
              'Sec-Fetch-Dest': 'empty',
              'Sec-Fetch-Mode': 'cors',
              'Sec-Fetch-Site': 'same-origin',
              'x-flow-trace': `${randomUUID().replace(/-/gu, '')}-${randomUUID().replace(/-/gu, '')}-01`,
              'last-event-id': 'undefined',
            }
          : {
              Origin: baseUrl,
              Referer: `${baseUrl}/chat/`,
              Accept: 'application/json, text/plain, */*',
            }),
        'User-Agent': userAgent,
        'Agw-Js-Conv': 'str',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new DoubaoCheckinError('network', '无法连接豆包工作服务，请检查网络后重试。');
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new DoubaoCheckinError('invalid', `豆包工作未返回有效 JSON（HTTP ${response.status}）。`, { status: response.status });
  }
  if (!isRecord(payload)) throw new DoubaoCheckinError('invalid', '豆包工作返回的数据格式无效。', { status: response.status });
  const code = toInteger(payload.code);
  const detail = isRecord(payload.error_detail) ? payload.error_detail : isRecord(payload.error) ? payload.error : payload;
  const message = firstText(detail, ['message', 'msg', 'error_msg', 'error_message', 'detail']) || firstText(payload, ['msg', 'message']);
  const okCode = code === 0 || (code === 200 && path.startsWith('/alice/ug/')) || (options.allowMissingCode === true && (code === null || code === 200));
  if (response.status < 200 || response.status >= 300 || !okCode) {
    if (response.status === 401 || code === 710012001 || message.toLowerCase().includes('not logged in')) {
      throw new DoubaoCheckinError('auth', '豆包网页登录态已失效，请更新该账号的网页 Cookie。', { code, status: response.status });
    }
    if (response.status === 429 || code === 710022004) {
      throw new DoubaoCheckinError('rate', '豆包工作签到触发限流，请稍后重试。', { code, status: response.status });
    }
    if (code === officialSdkErrorCode) {
      throw new DoubaoCheckinError('sdk', '豆包要求先在官方客户端完成活动页风控校验（710010702），暂无法通过接口领取。', { code, status: response.status });
    }
    throw new DoubaoCheckinError('api', `豆包工作接口失败：${message || `HTTP ${response.status}`}`, { code, status: response.status });
  }
  return payload;
}

/** 调用豆包工作活动接口并归一化业务错误。 */
async function postDoubaoApi(cookie: string, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  return sendDoubaoApi(cookie, path, { method: 'POST', body });
}

function activityGroup(payload: Record<string, unknown>): string {
  const data = isRecord(payload.data) ? payload.data : null;
  const info = data && isRecord(data.ug_campaign_info) ? data.ug_campaign_info : null;
  return firstText(info, ['campaign_group_code']);
}

interface DailyTask {
  key: string;
  title: string;
  group: string;
  checked: boolean;
  points: number | null;
  streak: number | null;
}

function walkTasks(value: unknown, group: string, output: DailyTask[], depth = 0): void {
  if (depth > 8 || !isRecord(value)) return;
  const currentGroup = firstText(value, ['campaign_group_code', 'campaign_code']) || group;
  for (const key of ['tasks', 'campaigns', 'milestones'] as const) {
    const rows = value[key];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const item = firstText(row, ['campaign_code', 'task_code', 'code']);
      if (!item) continue;
      const dailyInfo = row.daily_checkin;
      if (!isRecord(dailyInfo) || typeof dailyInfo.checked_in_today !== 'boolean') continue;
      const reward = isRecord(dailyInfo.reward) ? dailyInfo.reward : null;
      let points = reward ? toNumber(reward.reward_amount) : null;
      if (points === null && Array.isArray(row.reward_summaries) && row.reward_summaries.length > 0 && isRecord(row.reward_summaries[0])) {
        points = toNumber(row.reward_summaries[0].reward_amount);
      }
      const task: DailyTask = {
        key: item,
        title: firstText(row, ['title', 'name']) || item,
        group: firstText(row, ['campaign_group_code']) || currentGroup,
        checked: dailyInfo.checked_in_today === true,
        points,
        streak: toInteger(dailyInfo.continuous_days),
      };
      if (!output.some((old) => old.key === task.key && old.group === task.group)) output.push(task);
    }
  }
  if (isRecord(value.campaign_group)) walkTasks(value.campaign_group, currentGroup, output, depth + 1);
  if (Array.isArray(value.campaign_groups)) for (const child of value.campaign_groups) walkTasks(child, currentGroup, output, depth + 1);
}

function collectDailyTasks(payload: Record<string, unknown>, group: string): DailyTask[] {
  const root = isRecord(payload.data) ? payload.data : payload;
  const output: DailyTask[] = [];
  walkTasks(root, group, output);
  return output;
}

async function readDailyTask(cookie: string): Promise<{ active: false; message: string } | { active: true; group: string; task: DailyTask }> {
  const launch = await postDoubaoApi(cookie, '/alice/user/launch', {});
  const group = activityGroup(launch);
  if (!group) return { active: false, message: '当前没有豆包工作签到活动（请确认网页 Cookie 仍有效）。' };
  const detailPath = group === v3Group ? '/alice/ug/campaign/v3/detail/' : '/alice/ug/campaign/list/';
  const detail = await postDoubaoApi(cookie, detailPath, { campaign_group_code: group });
  const data = isRecord(detail.data) ? detail.data : null;
  const campaignCode = data ? firstText(data, ['campaign_code']) : '';
  if (group === v3Group && campaignCode && campaignCode !== group) throw new DoubaoCheckinError('invalid', '豆包工作返回了不匹配的活动组。');
  const tasks = collectDailyTasks(detail, group);
  if (tasks.length === 0) return { active: false, message: '当前活动未提供每日签到任务。' };
  if (tasks.length > 1) throw new DoubaoCheckinError('invalid', '当前活动返回了多个每日签到任务，无法确定领取对象。');
  return { active: true, group, task: tasks[0]! };
}

/** 只读查询今日签到活动与状态，不提交领取。 */
export async function readDoubaoCheckinStatus(cookie: string): Promise<DoubaoCheckinStatus> {
  const result = await readDailyTask(cookie);
  if (!result.active) return { active: false, todayCheckedIn: false, rewardAmount: null, streakDays: null, message: result.message };
  return {
    active: true,
    todayCheckedIn: result.task.checked,
    rewardAmount: result.task.points,
    streakDays: result.task.streak,
    title: result.task.title,
  };
}

/** 在账号信息响应中查找展示昵称，不读取或返回手机号等敏感字段。 */
function findDoubaoNickname(value: unknown, depth = 0): string | null {
  if (depth > 5 || !isRecord(value)) return null;
  for (const key of ['nickname', 'nick_name', 'user_nickname', 'screen_name', 'user_name', 'username']) {
    const item = value[key];
    if (typeof item === 'string' && item.trim()) return item.trim().slice(0, 80);
  }
  for (const child of Object.values(value)) {
    const found = findDoubaoNickname(child, depth + 1);
    if (found) return found;
  }
  const name = value.name;
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : null;
}

/** 只读查询豆包网页账号资料中的昵称。 */
export async function readDoubaoAccountProfile(cookie: string): Promise<{ nickname: string | null }> {
  const normalized = normalizeDoubaoCookie(cookie);
  if (!normalized) return { nickname: null };
  const payload = await sendDoubaoApi(normalized, '/passport/account/info/v2/', { method: 'GET', allowMissingCode: true, desktop: true });
  return { nickname: findDoubaoNickname(isRecord(payload.data) ? payload.data : payload) };
}

/** 官方额度字段可能是带千分位的字符串或 `<1` 阈值，保守解析为数字。 */
export function parseDoubaoAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  let text = value.trim();
  if (!text) return null;
  if (text.startsWith('<')) text = text.slice(1);
  text = text.replace(/[,_\s]/gu, '');
  if (!/^-?\d+(?:\.\d+)?$/u.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 汇总窗口限额与活动赠送额度中的可用额度。 */
function collectDoubaoQuotaGroups(data: Record<string, unknown>): DoubaoQuotaGroup[] {
  const groups = new Map<string, DoubaoQuotaGroup>();
  for (const sectionKey of ['window_limit_section', 'incentive_quota_section'] as const) {
    const section = data[sectionKey];
    if (!isRecord(section) || !Array.isArray(section.window_limit_groups)) continue;
    for (const rawGroup of section.window_limit_groups) {
      if (!isRecord(rawGroup) || !Array.isArray(rawGroup.window_limits)) continue;
      const name = firstText(rawGroup, ['feature_group_name', 'feature_group']) || '额度';
      for (const rawLimit of rawGroup.window_limits) {
        if (!isRecord(rawLimit)) continue;
        const total = parseDoubaoAmount(rawLimit.total_amount);
        const used = parseDoubaoAmount(rawLimit.used_amount);
        if (total === null && used === null) continue;
        const safeTotal = Math.max(0, total ?? 0);
        const safeUsed = Math.max(0, used ?? 0);
        const existing = groups.get(name);
        if (existing) {
          existing.total += safeTotal;
          existing.used += safeUsed;
          existing.remaining += Math.max(0, safeTotal - safeUsed);
        } else {
          groups.set(name, { name, total: safeTotal, used: safeUsed, remaining: Math.max(0, safeTotal - safeUsed) });
        }
      }
    }
  }
  return [...groups.values()];
}

/** 只读查询豆包订阅额度总览；无可用额度字段时返回 null。 */
export async function readDoubaoQuota(cookie: string): Promise<DoubaoQuotaSummary | null> {
  const normalized = normalizeDoubaoCookie(cookie);
  if (!normalized) return null;
  const payload = await sendDoubaoApi(normalized, '/alice/commerce/sale/subscription/overview/', {
    method: 'POST',
    body: { product_line: 'membership' },
    allowMissingCode: true,
    desktop: true,
  });
  const data = isRecord(payload.data) ? payload.data : null;
  if (!data) return null;
  const groups = collectDoubaoQuotaGroups(data);
  const subscription = isRecord(data.current_subscription) ? data.current_subscription : null;
  const display = subscription && isRecord(subscription.display) ? subscription.display : null;
  const planName = display ? firstText(display, ['short_name', 'product_name']) || null : null;
  const expiresAt = subscription ? toInteger(subscription.end_time) : null;
  if (groups.length === 0 && !planName) return null;
  const total = groups.reduce((sum, group) => sum + group.total, 0);
  const used = groups.reduce((sum, group) => sum + group.used, 0);
  const remaining = groups.reduce((sum, group) => sum + group.remaining, 0);
  return {
    planName,
    gift: data.is_membership_gift === true,
    expiresAt,
    total,
    used,
    remaining,
    groups,
  };
}

function validateReceipt(payload: Record<string, unknown>): number | null {
  const data = isRecord(payload.data) ? payload.data : null;
  if (!data) throw new DoubaoCheckinError('invalid', '豆包工作未返回奖励领取回执。');
  const biz = data.biz_error;
  if (biz !== undefined && biz !== null) {
    if (!isRecord(biz)) throw new DoubaoCheckinError('invalid', '豆包工作奖励领取回执格式无效。');
    const code = toInteger(biz.code);
    if (code === officialSdkErrorCode) throw new DoubaoCheckinError('sdk', '豆包要求先在官方客户端完成活动页风控校验（710010702），暂无法通过接口领取。', { code });
    if (code !== 0) throw new DoubaoCheckinError('api', firstText(biz, ['message', 'msg']) || '豆包工作签到回执返回业务错误。', { code });
  }
  if (data.checked_in !== true) throw new DoubaoCheckinError('invalid', data.checked_in === false ? '豆包工作未完成签到，稍后查询官方状态。' : '豆包工作签到回执缺少 checked_in。');
  return toNumber(data.reward_amount);
}

/** 领取指定账号的每日签到奖励；已签到直接返回，不重复提交。 */
export async function checkInDoubaoAccount(cookie: string): Promise<DoubaoCheckinOutcome> {
  const normalized = normalizeDoubaoCookie(cookie);
  if (!normalized) return { outcome: 'needs_cookie', message: '豆包网页 Cookie 无效或缺少 sessionid，请重新获取并保存。' };
  try {
    const initial = await readDailyTask(normalized);
    if (!initial.active) return { outcome: 'inactive', message: initial.message };
    if (initial.task.checked) return { outcome: 'already_checked_in', reward: initial.task.points, streak: initial.task.streak };
    let received: number | null = null;
    try {
      const receipt = await postDoubaoApi(normalized, '/alice/ug/campaign/landing/checkin', { scene: initial.task.group });
      received = validateReceipt(receipt);
    } catch (error) {
      if (error instanceof DoubaoCheckinError && error.kind === 'sdk') return { outcome: 'needs_sdk', message: error.message };
      if (error instanceof DoubaoCheckinError && (error.kind === 'auth' || error.kind === 'rate')) throw error;
      return { outcome: 'confirming', message: '签到请求已提交但回执未确认，请稍后刷新官方状态，不会重复提交。' };
    }
    for (const delay of confirmPollDelaysMs) {
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        const checked = await readDailyTask(normalized);
        if (!checked.active) continue;
        if (checked.task.checked) {
          return { outcome: 'checked_in', reward: received ?? checked.task.points, streak: checked.task.streak };
        }
      } catch (error) {
        if (error instanceof DoubaoCheckinError && (error.kind === 'auth' || error.kind === 'rate')) throw error;
      }
    }
    return { outcome: 'confirming', message: '签到已提交，官方状态尚未确认；稍后刷新仅查询结果，不会重复提交。' };
  } catch (error) {
    if (error instanceof DoubaoCheckinError) {
      if (error.kind === 'sdk') return { outcome: 'needs_sdk', message: error.message };
      if (error.kind === 'auth') return { outcome: 'failed', message: error.message };
      return { outcome: 'failed', message: error.message };
    }
    return { outcome: 'failed', message: '豆包签到暂不可用，请稍后重试。' };
  }
}

/** 把单个账号的签到结果映射为自动签到进度所需的成功/终止判定。 */
export function isDoubaoSettledOutcome(outcome: DoubaoCheckinOutcome): boolean {
  return outcome.outcome !== 'failed' && outcome.outcome !== 'unavailable';
}
