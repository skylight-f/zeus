import { execFile } from 'node:child_process';
import { createDecipheriv, createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { codeBuddyAccountAuthPath, codeBuddyAccountKey, readCodeBuddyAccountStore } from './codeBuddyAccounts.js';

/** WorkBuddy 桌面端保存加密登录信息的默认位置。 */
function workBuddyAuthPath(): string {
  return join(homedir(), '.workbuddy', 'auth', 'workbuddy-desktop.info');
}

/** WorkBuddy 加密凭据的密钥槽文件。 */
function workBuddyKeyblobPath(): string {
  return join(homedir(), '.workbuddy', 'keyblob');
}

/** CodeBuddy CLI 默认全局登录文件，沿用与 WorkBuddy 相同的扩展数据目录。 */
function codeBuddyGlobalAuthPath(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info');
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info');
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info');
}

/** 查找 WorkBuddy 自带的 Electron 可执行文件，用于读取其构建期加密密钥。 */
function resolveWorkBuddyElectronExecutable(): string | null {
  if (process.platform === 'darwin') {
    const candidates = ['/Applications/WorkBuddy.app/Contents/MacOS/Electron', join(homedir(), 'Applications/WorkBuddy.app/Contents/MacOS/Electron')];
    return candidates.find((candidate) => existsSync(candidate)) ?? null;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;
    const candidates = [join(localAppData, 'Programs', 'WorkBuddy', 'WorkBuddy.exe'), join(localAppData, 'WorkBuddy', 'WorkBuddy.exe')];
    return candidates.find((candidate) => existsSync(candidate)) ?? null;
  }
  return null;
}

/** 凭据读取失败时返回给界面的稳定原因。 */
export type WorkBuddyUnavailableReason = 'workbuddy_not_installed' | 'unsupported_platform' | 'credentials_unavailable' | 'read_only';

/** 积分分类，对应 WorkBuddy 的套餐、赠送、购买与活动等口径。 */
export interface WorkBuddyCreditGroup {
  kind: string;
  name: string;
  total: number;
  remain: number;
  used: number;
}

/** 当前账号可用的积分余额和分类。 */
export interface WorkBuddyCredits {
  total: number;
  planName: string;
  paid: boolean;
  groups: WorkBuddyCreditGroup[];
}

/** 今日签到与连续签到进度。 */
export interface WorkBuddyCheckInStatus {
  active: boolean;
  todayCheckedIn: boolean;
  todayCredit: number;
  dailyCredit: number;
  tomorrowCredit: number;
  cumulativeDays: number;
  streakDays: number;
  isStreakDay: boolean;
  nextStreakDay: number;
  streakBonusDays: number;
  streakBonusCredit: number;
  activityName: string;
  periodStart: string;
  periodEnd: string;
  claimButtonText: string;
}

/** 单个 CodeBuddy 或 WorkBuddy 账号的积分、签到和连接状态。 */
export interface WorkBuddyAccountItem {
  /** 稳定标识；CodeBuddy 账号沿用其档案 ID，WorkBuddy 桌面账号为 workbuddy-desktop。 */
  id: string;
  name: string;
  source: 'codebuddy' | 'workbuddy';
  /** CodeBuddy 当前用于模型的账号。 */
  active?: boolean;
  status: 'ready' | 'signed_out' | 'error';
  message?: string;
  credits?: WorkBuddyCredits;
  checkIn?: WorkBuddyCheckInStatus;
  updatedAt: string;
}

/** 设置页和状态栏一次读取得到的全部账号、积分与签到状态。 */
export type WorkBuddyAccountSnapshot =
  | { status: 'ready'; accounts: WorkBuddyAccountItem[]; autoCheckin: boolean; updatedAt: string }
  | { status: 'signed_out'; accounts: WorkBuddyAccountItem[]; message: string; autoCheckin: boolean; updatedAt: string }
  | { status: 'unavailable'; accounts: WorkBuddyAccountItem[]; reason: WorkBuddyUnavailableReason; message: string; autoCheckin: boolean; updatedAt: string }
  | { status: 'error'; accounts: WorkBuddyAccountItem[]; message: string; autoCheckin: boolean; updatedAt: string };

/** 手动签到、自动签到或后台补签的实际结果。 */
export type WorkBuddyCheckinOutcome =
  | { outcome: 'checked_in'; credit: number; streakDays: number; isStreakDay: boolean }
  | { outcome: 'already_checked_in'; message?: string }
  | { outcome: 'unavailable'; message: string }
  | { outcome: 'failed'; message: string };

/** 单个账号的签到回执，多账号签到按账号 ID 返回。 */
export interface WorkBuddyAccountCheckinResult {
  accountId: string;
  result: WorkBuddyCheckinOutcome;
}

/** 手动签到接口同时返回最新快照，页面无需再次请求。 */
export interface WorkBuddyCheckinResponse {
  snapshot: WorkBuddyAccountSnapshot;
  results: WorkBuddyAccountCheckinResult[];
}

/** 开关自动签到时返回保存后的快照，启用时附带本次各账号补签结果。 */
export interface WorkBuddyAutoCheckinResponse {
  snapshot: WorkBuddyAccountSnapshot;
  results: WorkBuddyAccountCheckinResult[];
}

/** 已解密的 WorkBuddy 会话只保留在服务端内存。 */
interface WorkBuddyCredential {
  accessToken: string;
  accountName: string;
  baseUrl: string;
}

/** 从本机凭据文件发现的账号来源；失败时保留稳定的展示信息。 */
interface WorkBuddyCredentialSource {
  id: string;
  name: string;
  source: 'codebuddy' | 'workbuddy';
  active?: boolean;
  credential?: WorkBuddyCredential;
  failure?: { status: 'signed_out' | 'error'; message: string };
}

/** 凭据读取失败的结构化错误，不包含任何令牌内容。 */
class WorkBuddyCredentialError extends Error {
  readonly reason: WorkBuddyUnavailableReason;

  constructor(reason: WorkBuddyUnavailableReason, message: string) {
    super(message);
    this.name = 'WorkBuddyCredentialError';
    this.reason = reason;
  }
}

/** WorkBuddy 接口调用的结构化错误，用于区分登录失效、网络失败和业务错误。 */
class WorkBuddyApiError extends Error {
  readonly kind: 'unauthorized' | 'http' | 'network' | 'invalid_response';
  readonly status?: number;
  readonly code?: number;

  constructor(kind: WorkBuddyApiError['kind'], message: string, details: { status?: number; code?: number } = {}) {
    super(message);
    this.name = 'WorkBuddyApiError';
    this.kind = kind;
    this.status = details.status;
    this.code = details.code;
  }
}

/** 进程内缓存构建期密钥，避免每次刷新都启动 WorkBuddy 的 Electron。 */
let cachedProtectorKey: Buffer | null = null;
/** 进程内缓存密钥槽解出的字段密钥，用于兼容后续字段密钥轮换。 */
let cachedUserKey: Buffer | null = null;
/** 同一账号的手动与后台签到共用一个在途请求，避免重复领取。 */
const checkinInFlight = new Map<string, Promise<WorkBuddyCheckinOutcome>>();

const executeFile = promisify(execFile);

/** 与 WorkBuddy 凭据保护一致的 AEAD 上下文，按文件或字段区分。 */
function buildAad(keyId: string, framing: 'file' | 'field', suite = 1): Buffer {
  const label = framing === 'file' ? 'WBEF1' : 'WBEV1';
  const framingCode = framing === 'file' ? 1 : 2;
  const uint32 = (value: number): Buffer => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(value);
    return buffer;
  };
  const lengthPrefixed = (value: string): Buffer => {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([uint32(bytes.length), bytes]);
  };
  return Buffer.concat([
    Buffer.from('WB-AAD\0', 'ascii'),
    Buffer.from([1]),
    lengthPrefixed(label),
    lengthPrefixed('sym-v1'),
    uint32(suite),
    lengthPrefixed(keyId),
    Buffer.from([framingCode]),
    Buffer.from([0]),
    Buffer.from([0]),
  ]);
}

/** 32 字节密钥的标识为 SHA-256 摘要前 16 位十六进制。 */
function keyIdOf(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** 使用 WorkBuddy 的 AES-256-GCM 信封格式解密单个值。 */
function openEnvelope(envelope: { keyId?: unknown; suite?: unknown; nonce?: unknown; authTag?: unknown; ciphertext?: unknown }, key: Buffer, framing: 'file' | 'field'): Buffer {
  if (typeof envelope.keyId !== 'string' || envelope.suite !== 1 || typeof envelope.nonce !== 'string' || typeof envelope.authTag !== 'string' || typeof envelope.ciphertext !== 'string') {
    throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 凭据格式已变化，暂时无法读取。');
  }
  if (envelope.keyId !== keyIdOf(key)) throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 凭据密钥不匹配，请更新 WorkBuddy 或 Astra 后重试。');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'), { authTagLength: 16 });
    decipher.setAAD(buildAad(envelope.keyId, framing));
    decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]);
  } catch {
    throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 凭据解密失败，请在 WorkBuddy 或 CodeBuddy 中重新登录后重试。');
  }
}

/** 读取 WorkBuddy 安装包提供的构建期密钥，不写入磁盘。 */
async function readWorkBuddyProtectorKey(): Promise<Buffer> {
  if (cachedProtectorKey) return cachedProtectorKey;
  const executable = resolveWorkBuddyElectronExecutable();
  if (!executable) {
    throw new WorkBuddyCredentialError(process.platform === 'darwin' || process.platform === 'win32' ? 'workbuddy_not_installed' : 'unsupported_platform', '未检测到 WorkBuddy 桌面端。');
  }
  let payload: unknown;
  try {
    const { stdout } = await executeFile(
      executable,
      ['-e', 'const b=process._linkedBinding("electron_browser_workbuddy_storage");process.stdout.write(b.loggerGet());'],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 5_000, maxBuffer: 64 * 1024, windowsHide: true },
    );
    payload = JSON.parse(stdout);
  } catch {
    throw new WorkBuddyCredentialError('credentials_unavailable', '无法读取 WorkBuddy 凭据密钥，请确认 WorkBuddy 可正常运行。');
  }
  const secret = payload && typeof payload === 'object' && 'atRestSecretKey' in payload && typeof payload.atRestSecretKey === 'string' ? payload.atRestSecretKey : '';
  if (!secret) throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 未提供可用的凭据密钥。');
  const protectorKey = createHash('sha256').update(secret, 'utf8').digest();
  cachedProtectorKey = protectorKey;
  return protectorKey;
}

/** 必要时解出密钥槽中的字段密钥，兼容后续 WorkBuddy 切换字段密钥。 */
function readWorkBuddyUserKey(protectorKey: Buffer): Buffer | null {
  if (cachedUserKey) return cachedUserKey;
  try {
    const keyblob = JSON.parse(readFileSync(workBuddyKeyblobPath(), 'utf8')) as { keyId?: unknown; slots?: unknown };
    if (!keyblob || typeof keyblob !== 'object' || !Array.isArray(keyblob.slots)) return null;
    const slot = keyblob.slots.find((item): item is { type?: unknown; wrapped?: unknown } => Boolean(item) && typeof item === 'object' && (item as { type?: unknown }).type === 'static-v1');
    if (!slot || typeof slot.wrapped !== 'string') return null;
    const wrapped = JSON.parse(Buffer.from(slot.wrapped, 'base64').toString('utf8')) as Parameters<typeof openEnvelope>[0];
    const key = openEnvelope(wrapped, protectorKey, 'file');
    if (key.length !== 32 || typeof keyblob.keyId !== 'string' || keyIdOf(key) !== keyblob.keyId) return null;
    cachedUserKey = key;
    return key;
  } catch {
    return null;
  }
}

/** 解密 WorkBuddy 的单个加密字段；当前版本只支持 AES-256-GCM 信封。 */
function decryptWorkBuddyField(value: unknown, protectorKey: Buffer): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 凭据字段缺失。');
  const wrapper = value as { $wbEncrypted?: unknown; envelope?: unknown };
  if (wrapper.$wbEncrypted === 1 && typeof wrapper.envelope === 'string') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(wrapper.envelope, 'base64').toString('utf8'));
    } catch {
      throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 凭据信封无效。');
    }
    const envelope = parsed as Parameters<typeof openEnvelope>[0];
    const keyId = typeof envelope.keyId === 'string' ? envelope.keyId : '';
    if (keyId === keyIdOf(protectorKey)) return openEnvelope(envelope, protectorKey, 'field').toString('utf8');
    const userKey = readWorkBuddyUserKey(protectorKey);
    if (userKey && keyId === keyIdOf(userKey)) return openEnvelope(envelope, userKey, 'field').toString('utf8');
    throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 凭据密钥不匹配，请更新 WorkBuddy 或 Astra 后重试。');
  }
  throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 凭据格式不受支持。');
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toFiniteNumber(value: unknown): number {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : 0;
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function toBoolean(value: unknown): boolean {
  return value === true;
}

/** CodeBuddy 令牌授权范围在 codebuddy 域名，积分接口仍使用对应的 WorkBuddy 站点。 */
function resolveWorkBuddyBaseUrl(domain: string): string {
  const normalized = domain.trim().toLowerCase();
  if (normalized.includes('staging')) return 'https://staging.workbuddy.cn';
  if (normalized.endsWith('workbuddy.ai') || normalized.endsWith('codebuddy.ai')) return 'https://www.workbuddy.ai';
  return 'https://www.workbuddy.cn';
}

/** CodeBuddy CLI 凭据文件通常为明文，WorkBuddy 桌面端保留加密信封，两者都统一解析。 */
async function readCredentialField(value: unknown, getProtectorKey: () => Promise<Buffer>, label: string): Promise<string> {
  if (typeof value === 'string') return value.trim();
  if (isObjectRecord(value) && value.$wbEncrypted === 1) {
    const protectorKey = await getProtectorKey();
    return decryptWorkBuddyField(value, protectorKey).trim();
  }
  if (value === undefined) throw new WorkBuddyCredentialError('credentials_unavailable', `${label}未登录。`);
  throw new WorkBuddyCredentialError('credentials_unavailable', `${label}凭据格式不受支持。`);
}

function describeCredentialFailure(error: unknown, label: string): { status: 'signed_out' | 'error'; message: string } {
  if (error instanceof WorkBuddyCredentialError) {
    return error.reason === 'workbuddy_not_installed' || error.reason === 'unsupported_platform'
      ? { status: 'error', message: error.message }
      : { status: 'signed_out', message: `${label}${error.message}` };
  }
  if (error instanceof WorkBuddyApiError && error.kind === 'unauthorized') return { status: 'signed_out', message: '登录已失效，请重新登录该账号。' };
  return { status: 'error', message: error instanceof Error ? error.message : `${label}积分暂时不可用。` };
}

/** 读取所有 CodeBuddy 账号和本机 WorkBuddy 登录，同一账号优先复用 CodeBuddy 凭据。 */
async function loadWorkBuddyCredentialSources(dataRoot?: string): Promise<WorkBuddyCredentialSource[]> {
  const sources: WorkBuddyCredentialSource[] = [];
  const loadedKeys = new Set<string>();
  let protectorKeyPromise: Promise<Buffer> | null = null;
  const getProtectorKey = () => (protectorKeyPromise ??= readWorkBuddyProtectorKey());
  const seenIds = new Set<string>();

  if (dataRoot) {
    const store = readCodeBuddyAccountStore(dataRoot);
    for (const account of store.accounts) {
      const authPath = codeBuddyAccountAuthPath(dataRoot, account.id) ?? codeBuddyGlobalAuthPath();
      if (!existsSync(authPath)) continue;
      seenIds.add(account.id);
      const label = account.name?.trim() || 'CodeBuddy 账号';
      const base = {
        id: account.id,
        name: label,
        source: 'codebuddy' as const,
        ...(account.id === store.activeId ? { active: true } : {}),
      };
      const raw = readJsonFile(authPath);
      if (!isObjectRecord(raw)) {
        sources.push({ ...base, failure: { status: 'error', message: '登录信息无法解析，请重新登录该账号。' } });
        continue;
      }
      const auth = isObjectRecord(raw.auth) ? raw.auth : {};
      const accountInfo = isObjectRecord(raw.account) ? raw.account : {};
      const uid = toText(accountInfo.uid);
      const key = account.key || (uid ? codeBuddyAccountKey(uid) : '');
      let name = account.name?.trim() || '';
      if (!name) {
        try {
          name = typeof accountInfo.nickname === 'string' ? accountInfo.nickname.trim() : '';
        } catch {
          name = '';
        }
      }
      base.name = name || 'CodeBuddy 账号';
      if (typeof auth.expiresAt === 'number' && Number.isFinite(auth.expiresAt) && auth.expiresAt <= Date.now()) {
        sources.push({ ...base, failure: { status: 'signed_out', message: '登录已过期，请重新登录该账号。' } });
        continue;
      }
      try {
        const accessToken = await readCredentialField(auth.accessToken, getProtectorKey, '该账号');
        if (!accessToken) throw new WorkBuddyCredentialError('credentials_unavailable', '登录凭据为空，请重新登录该账号。');
        const domain = typeof auth.domain === 'string' ? auth.domain : '';
        sources.push({ ...base, credential: { accessToken, accountName: base.name, baseUrl: resolveWorkBuddyBaseUrl(domain) } });
        if (key) loadedKeys.add(key);
      } catch (error) {
        sources.push({ ...base, failure: describeCredentialFailure(error, '该账号') });
      }
    }
  }

  const localAuthPath = workBuddyAuthPath();
  if (existsSync(localAuthPath)) {
    const raw = readJsonFile(localAuthPath);
    if (isObjectRecord(raw)) {
      const auth = isObjectRecord(raw.auth) ? raw.auth : {};
      const accountInfo = isObjectRecord(raw.account) ? raw.account : {};
      const uid = toText(accountInfo.uid);
      const key = uid ? codeBuddyAccountKey(uid) : '';
      const id = seenIds.has('workbuddy-desktop') ? 'workbuddy-desktop-local' : 'workbuddy-desktop';
      if (!key || !loadedKeys.has(key)) {
        const base: WorkBuddyCredentialSource = { id, name: 'WorkBuddy 账号', source: 'workbuddy' };
        if (typeof auth.expiresAt === 'number' && Number.isFinite(auth.expiresAt) && auth.expiresAt <= Date.now()) {
          sources.push({ ...base, failure: { status: 'signed_out', message: 'WorkBuddy 登录已过期，请重新打开 WorkBuddy 完成登录。' } });
        } else {
          try {
            const protectorKey = await getProtectorKey();
            let name = '';
            try {
              name = decryptWorkBuddyField(accountInfo.nickname, protectorKey).trim();
            } catch {
              name = '';
            }
            base.name = name || 'WorkBuddy 账号';
            const accessToken = decryptWorkBuddyField(auth.accessToken, protectorKey).trim();
            if (!accessToken) throw new WorkBuddyCredentialError('credentials_unavailable', 'WorkBuddy 登录凭据为空，请重新登录 WorkBuddy。');
            const domain = typeof auth.domain === 'string' ? auth.domain : '';
            sources.push({ ...base, credential: { accessToken, accountName: base.name, baseUrl: resolveWorkBuddyBaseUrl(domain) } });
          } catch (error) {
            sources.push({ ...base, failure: describeCredentialFailure(error, 'WorkBuddy ') });
          }
        }
      }
    }
  }
  return sources;
}

/** WorkBuddy 上传使用的是桌面端接口，保持与客户端一致的鉴权头和 JSON 请求体。 */
async function requestWorkBuddy(credential: WorkBuddyCredential, path: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`${credential.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        'Content-Type': 'application/json',
        'Accept-Language': 'zh',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
      redirect: 'error',
    });
  } catch {
    throw new WorkBuddyApiError('network', '无法连接 WorkBuddy 服务，请检查网络后重试。');
  }
  if (response.status === 401 || response.status === 403) throw new WorkBuddyApiError('unauthorized', '登录已失效，请重新登录该账号。', { status: response.status });
  if (!response.ok) throw new WorkBuddyApiError('http', `WorkBuddy 服务返回异常状态（${response.status}）。`, { status: response.status });
  try {
    const json = (await response.json()) as unknown;
    if (!isObjectRecord(json)) throw new Error('not object');
    return json;
  } catch {
    throw new WorkBuddyApiError('invalid_response', 'WorkBuddy 返回了无法识别的数据。');
  }
}

/** 解析 WorkBuddy 的积分汇总，金额与剩余量按接口原值保留。 */
function parseWorkBuddyCredits(data: Record<string, unknown>): WorkBuddyCredits {
  const groupsRaw = Array.isArray(data.CreditGroups) ? data.CreditGroups : [];
  const groups: WorkBuddyCreditGroup[] = [];
  for (const item of groupsRaw) {
    if (!isObjectRecord(item)) continue;
    const total = toFiniteNumber(item.CycleTotalCapacity);
    const remain = toFiniteNumber(item.CycleRemainCapacity);
    const used = toFiniteNumber(item.CycleUsedCapacity);
    if (total <= 0 && remain <= 0 && used <= 0) continue;
    groups.push({ kind: toText(item.Kind) || 'unknown', name: toText(item.Name) || toText(item.Kind) || '积分', total, remain, used });
  }
  if (groups.length === 0 && Array.isArray(data.Packages)) {
    for (const item of data.Packages) {
      if (!isObjectRecord(item)) continue;
      const total = toFiniteNumber(item.CycleTotalCapacity);
      const remain = toFiniteNumber(item.CycleRemainCapacity);
      const used = toFiniteNumber(item.CycleUsedCapacity);
      if (total <= 0 && remain <= 0 && used <= 0) continue;
      groups.push({ kind: toText(item.PackageCode) || 'package', name: toText(item.PackageCode) || '积分', total, remain, used });
    }
  }
  const total = data.TotalCredits !== undefined ? toFiniteNumber(data.TotalCredits) : groups.reduce((sum, group) => sum + group.remain, 0);
  return {
    total: Math.max(0, total),
    planName: toText(data.SubscriptionPackageName),
    paid: toBoolean(data.IsPaidUser),
    groups,
  };
}

/** 解析签到状态字段，缺失字段按未参与活动处理。 */
function parseWorkBuddyCheckIn(data: Record<string, unknown>): WorkBuddyCheckInStatus {
  return {
    active: toBoolean(data.active),
    todayCheckedIn: toBoolean(data.today_checked_in),
    todayCredit: toFiniteNumber(data.today_credit),
    dailyCredit: toFiniteNumber(data.daily_credit),
    tomorrowCredit: toFiniteNumber(data.tomorrow_credit),
    cumulativeDays: toFiniteNumber(data.cumulative_days),
    streakDays: toFiniteNumber(data.streak_days),
    isStreakDay: toBoolean(data.is_streak_day),
    nextStreakDay: toFiniteNumber(data.next_streak_day),
    streakBonusDays: toFiniteNumber(data.streak_bonus_days),
    streakBonusCredit: toFiniteNumber(data.streak_bonus_credit),
    activityName: toText(data.activity_name),
    periodStart: toText(data.start_time),
    periodEnd: toText(data.end_time),
    claimButtonText: toText(data.claim_button_text),
  };
}

function requireBusinessSuccess(payload: Record<string, unknown>, errorMessage: string): Record<string, unknown> {
  const code = toFiniteNumber(payload.code);
  if (code !== 0) {
    const message = toText(payload.msg) || errorMessage;
    throw new WorkBuddyApiError('http', message, { code });
  }
  return isObjectRecord(payload.data) ? payload.data : payload;
}

/** 读取签到活动状态；自动补签只调用这一步和签到接口，不拉取积分明细。 */
async function fetchWorkBuddyCheckInStatus(credential: WorkBuddyCredential): Promise<WorkBuddyCheckInStatus> {
  const payload = await requestWorkBuddy(credential, '/v2/billing/meter/checkin-activity-status');
  return parseWorkBuddyCheckIn(requireBusinessSuccess(payload, 'WorkBuddy 签到状态读取失败。'));
}

/** 读取积分余额汇总。 */
async function fetchWorkBuddyCredits(credential: WorkBuddyCredential): Promise<WorkBuddyCredits> {
  const payload = await requestWorkBuddy(credential, '/billing/meter/get-user-resource-summary');
  return parseWorkBuddyCredits(requireBusinessSuccess(payload, 'WorkBuddy 积分读取失败。'));
}

function snapshotBase(autoCheckin: boolean): { autoCheckin: boolean; updatedAt: string } {
  return { autoCheckin, updatedAt: new Date().toISOString() };
}

function accountFailure(error: unknown): { status: 'signed_out' | 'error'; message: string } {
  if (error instanceof WorkBuddyCredentialError) {
    if (error.reason === 'workbuddy_not_installed' || error.reason === 'unsupported_platform') return { status: 'error', message: error.message };
    return { status: 'signed_out', message: error.message };
  }
  if (error instanceof WorkBuddyApiError && error.kind === 'unauthorized') return { status: 'signed_out', message: error.message };
  return { status: 'error', message: error instanceof Error ? error.message : 'WorkBuddy 积分暂时不可用。' };
}

function failureSnapshot(error: unknown, autoCheckin: boolean): WorkBuddyAccountSnapshot {
  const base = snapshotBase(autoCheckin);
  if (error instanceof WorkBuddyCredentialError) {
    return error.reason === 'workbuddy_not_installed' || error.reason === 'unsupported_platform'
      ? { status: 'unavailable', reason: error.reason, message: error.message, accounts: [], ...base }
      : { status: 'signed_out', message: error.message, accounts: [], ...base };
  }
  if (error instanceof WorkBuddyApiError && error.kind === 'unauthorized') return { status: 'signed_out', message: error.message, accounts: [], ...base };
  return { status: 'error', message: error instanceof Error ? error.message : 'WorkBuddy 积分暂时不可用。', accounts: [], ...base };
}

async function readWorkBuddyAccountItem(source: WorkBuddyCredentialSource): Promise<WorkBuddyAccountItem> {
  const updatedAt = new Date().toISOString();
  const base = { id: source.id, name: source.name, source: source.source, updatedAt, ...(source.active ? { active: true } : {}) };
  if (!source.credential) return { ...base, status: source.failure?.status ?? 'signed_out', ...(source.failure?.message ? { message: source.failure.message } : {}) };
  try {
    const [credits, checkIn] = await Promise.all([fetchWorkBuddyCredits(source.credential), fetchWorkBuddyCheckInStatus(source.credential)]);
    return { ...base, status: 'ready', credits, checkIn };
  } catch (error) {
    return { ...base, ...accountFailure(error) };
  }
}

/** 读取全部 WorkBuddy 账号的积分和签到状态；不修改任何 CodeBuddy 或 WorkBuddy 凭据。 */
export async function readWorkBuddyAccountSnapshot(options: { autoCheckin?: boolean; dataRoot?: string } = {}): Promise<WorkBuddyAccountSnapshot> {
  const autoCheckin = options.autoCheckin === true;
  try {
    const sources = await loadWorkBuddyCredentialSources(options.dataRoot);
    if (sources.length === 0) {
      return {
        status: 'signed_out',
        accounts: [],
        message: '尚未检测到 WorkBuddy 或 CodeBuddy 登录，请先登录 WorkBuddy 桌面端，或在 CodeBuddy 中添加账号。',
        ...snapshotBase(autoCheckin),
      };
    }
    const accounts = await Promise.all(sources.map((source) => readWorkBuddyAccountItem(source)));
    if (accounts.some((account) => account.status === 'ready')) return { status: 'ready', accounts, ...snapshotBase(autoCheckin) };
    const message = accounts.find((account) => account.message)?.message ?? 'WorkBuddy 积分暂时不可用。';
    if (accounts.every((account) => account.status === 'signed_out')) return { status: 'signed_out', accounts, message, ...snapshotBase(autoCheckin) };
    return { status: 'error', accounts, message, ...snapshotBase(autoCheckin) };
  } catch (error) {
    return failureSnapshot(error, autoCheckin);
  }
}

function mapCheckinFailure(error: unknown): WorkBuddyCheckinOutcome {
  if (error instanceof WorkBuddyCredentialError) return { outcome: 'unavailable', message: error.message };
  if (error instanceof WorkBuddyApiError && error.kind === 'unauthorized') return { outcome: 'unavailable', message: error.message };
  return { outcome: 'failed', message: error instanceof Error ? error.message : 'WorkBuddy 签到失败。' };
}

async function performWorkBuddyCheckin(source: WorkBuddyCredentialSource): Promise<WorkBuddyCheckinOutcome> {
  if (!source.credential) return { outcome: 'unavailable', message: source.failure?.message ?? '该账号未登录，无法签到。' };
  try {
    const status = await fetchWorkBuddyCheckInStatus(source.credential);
    if (!status.active) return { outcome: 'failed', message: '当前账号暂未参与签到活动。' };
    if (status.todayCheckedIn) return { outcome: 'already_checked_in' };
    const payload = await requestWorkBuddy(source.credential, '/v2/billing/meter/daily-checkin');
    const code = toFiniteNumber(payload.code);
    if (code === 1001) return { outcome: 'already_checked_in', message: toText(payload.msg) || undefined };
    if (code !== 0) return { outcome: 'failed', message: toText(payload.msg) || 'WorkBuddy 签到失败。' };
    const data = isObjectRecord(payload.data) ? payload.data : payload;
    const credit = toFiniteNumber(data.credit ?? data.today_credit ?? status.dailyCredit);
    return {
      outcome: 'checked_in',
      credit,
      streakDays: toFiniteNumber(data.streak_days ?? status.streakDays + 1),
      isStreakDay: toBoolean(data.is_streak_day),
    };
  } catch (error) {
    return mapCheckinFailure(error);
  }
}

/** 列出当前可检查的 WorkBuddy 账号 ID；只读取本机凭据，不请求网络。 */
export async function listWorkBuddyAccountIds(options: { dataRoot?: string } = {}): Promise<string[]> {
  try {
    const sources = await loadWorkBuddyCredentialSources(options.dataRoot);
    return sources.map((source) => source.id);
  } catch {
    return [];
  }
}

/** 单个账号手动签到和后台补签共用；已签到当天直接返回，不发送重复写请求。 */
export async function checkInWorkBuddyAccount(accountId: string, options: { dataRoot?: string } = {}): Promise<WorkBuddyCheckinOutcome> {
  const key = `${options.dataRoot ?? ''}::${accountId}`;
  const existing = checkinInFlight.get(key);
  if (existing) return existing;
  const task = (async (): Promise<WorkBuddyCheckinOutcome> => {
    try {
      const sources = await loadWorkBuddyCredentialSources(options.dataRoot);
      const source = sources.find((item) => item.id === accountId);
      if (!source) return { outcome: 'unavailable', message: '未找到该 WorkBuddy 账号，请刷新后重试。' };
      return performWorkBuddyCheckin(source);
    } catch (error) {
      return mapCheckinFailure(error);
    }
  })().finally(() => {
    if (checkinInFlight.get(key) === task) checkinInFlight.delete(key);
  });
  checkinInFlight.set(key, task);
  return task;
}

/** 逐个账号检查今日状态，只对未签到账号发送签到请求，避免并发触发平台限流。 */
export async function checkInAllWorkBuddyAccounts(options: { dataRoot?: string } = {}): Promise<WorkBuddyAccountCheckinResult[]> {
  try {
    const sources = await loadWorkBuddyCredentialSources(options.dataRoot);
    const results: WorkBuddyAccountCheckinResult[] = [];
    for (const source of sources) {
      const result = await checkInWorkBuddyAccount(source.id, options);
      results.push({ accountId: source.id, result });
    }
    return results;
  } catch {
    return [];
  }
}

/** 只供本机调试或后续探针使用，不导出到渲染层。 */
export function clearWorkBuddyCredentialCache(): void {
  cachedProtectorKey?.fill(0);
  cachedProtectorKey = null;
  cachedUserKey?.fill(0);
  cachedUserKey = null;
}
