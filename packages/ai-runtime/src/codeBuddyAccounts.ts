import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 本机官方 CodeBuddy CLI 的全局登录，作为始终保留的默认账号。 */
export const defaultCodeBuddyAccountId = 'default';

/** 从官方账号信息中提取的非敏感身份。 */
export interface CodeBuddyUserInfo {
  /** 账号稳定标识的摘要，用于识别重复账号，不保存原始用户 ID。 */
  key?: string;
  name: string;
  authType?: string;
  enterpriseName?: string;
}

/** 保存到 Astra 数据目录的 CodeBuddy 账号元数据。 */
export interface CodeBuddyStoredAccount extends CodeBuddyUserInfo {
  id: string;
  loginMethod?: string;
}

/** Astra 管理的 CodeBuddy 账号档案，凭据本身仍由官方 CLI 写入独立文件。 */
export interface CodeBuddyAccountStore {
  activeId: string;
  accounts: CodeBuddyStoredAccount[];
  preferredLoginMethod?: string;
}

/** 账号元数据存放在 Astra 自己的数据根，不写入用户主目录。 */
function storePath(dataRoot: string): string {
  return join(dataRoot, 'codebuddy', 'accounts.json');
}

/** 每个非默认账号使用独立凭据文件，避免覆盖官方 CLI 的全局登录。 */
function accountsDirectory(dataRoot: string): string {
  return join(dataRoot, 'codebuddy', 'accounts');
}

/** 只接受由 Astra 生成的安全档案 ID，防止路径穿越。 */
function safeAccountId(accountId: string): boolean {
  return accountId === defaultCodeBuddyAccountId || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(accountId);
}

/** 读取账号档案；损坏文件按空档案处理并保证默认账号存在。 */
export function readCodeBuddyAccountStore(dataRoot: string): CodeBuddyAccountStore {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(storePath(dataRoot), 'utf8'));
  } catch {
    parsed = null;
  }
  const raw = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const accounts: CodeBuddyStoredAccount[] = [];
  if (Array.isArray(raw.accounts)) {
    for (const item of raw.accounts) {
      if (!item || typeof item !== 'object') continue;
      const value = item as Record<string, unknown>;
      if (typeof value.id !== 'string' || !safeAccountId(value.id) || accounts.some((account) => account.id === value.id)) continue;
      accounts.push({
        id: value.id,
        name: typeof value.name === 'string' ? value.name : '',
        ...(typeof value.key === 'string' && value.key ? { key: value.key } : {}),
        ...(typeof value.authType === 'string' && value.authType ? { authType: value.authType } : {}),
        ...(typeof value.enterpriseName === 'string' && value.enterpriseName ? { enterpriseName: value.enterpriseName } : {}),
        ...(typeof value.loginMethod === 'string' && value.loginMethod ? { loginMethod: value.loginMethod } : {}),
      });
    }
  }
  if (!accounts.some((account) => account.id === defaultCodeBuddyAccountId)) accounts.unshift({ id: defaultCodeBuddyAccountId, name: '' });
  const activeId = typeof raw.activeId === 'string' && accounts.some((account) => account.id === raw.activeId) ? raw.activeId : defaultCodeBuddyAccountId;
  return {
    activeId,
    accounts,
    ...(typeof raw.preferredLoginMethod === 'string' && raw.preferredLoginMethod ? { preferredLoginMethod: raw.preferredLoginMethod } : {}),
  };
}

/** 原子写入账号档案，元数据不含令牌。 */
export function saveCodeBuddyAccountStore(dataRoot: string, store: CodeBuddyAccountStore): void {
  const path = storePath(dataRoot);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(temporary, path);
}

/** 默认账号沿用官方 CLI 的全局凭据；其他账号使用 Astra 数据目录内的独立文件。 */
export function codeBuddyAccountAuthPath(dataRoot: string, accountId: string): string | undefined {
  if (!safeAccountId(accountId) || accountId === defaultCodeBuddyAccountId) return undefined;
  return join(accountsDirectory(dataRoot), `${accountId}.info`);
}

/** 预建独立凭据目录，保证 CLI 写入时文件权限由账号档案控制。 */
export function prepareCodeBuddyAccountDirectory(dataRoot: string, accountId: string): void {
  if (!safeAccountId(accountId) || accountId === defaultCodeBuddyAccountId) return;
  mkdirSync(accountsDirectory(dataRoot), { recursive: true, mode: 0o700 });
}

/** 清理尚未保存的账号凭据及其注销标记副本。 */
export function cleanupCodeBuddyAccountFiles(dataRoot: string, accountId: string): void {
  if (!safeAccountId(accountId) || accountId === defaultCodeBuddyAccountId) return;
  const directory = accountsDirectory(dataRoot);
  if (!existsSync(directory)) return;
  for (const name of readdirSync(directory)) {
    if (name !== `${accountId}.info` && !name.startsWith(`${accountId}.info.`)) continue;
    rmSync(join(directory, name), { force: true });
  }
}

/** 把新账号的凭据文件移动到已保存的同账号档案，避免重复条目。 */
export function promoteCodeBuddyAccountAuthFile(dataRoot: string, fromAccountId: string, toAccountId: string): boolean {
  const from = codeBuddyAccountAuthPath(dataRoot, fromAccountId);
  const to = codeBuddyAccountAuthPath(dataRoot, toAccountId);
  if (!from || !to || from === to || !existsSync(from)) return false;
  const directory = accountsDirectory(dataRoot);
  for (const name of readdirSync(directory)) {
    if (name === `${toAccountId}.info` || name.startsWith(`${toAccountId}.info.`)) rmSync(join(directory, name), { force: true });
  }
  renameSync(from, to);
  cleanupCodeBuddyAccountFiles(dataRoot, fromAccountId);
  return true;
}

/** 官方账号标识只保留不可逆摘要。 */
export function codeBuddyAccountKey(userId: string): string {
  return createHash('sha256').update(userId).digest('hex').slice(0, 24);
}

/** 只提取展示和去重需要的字段，明确丢弃令牌、头像地址等敏感或临时数据。 */
export function sanitizeCodeBuddyUserInfo(value: unknown): CodeBuddyUserInfo | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const userId = typeof raw.userId === 'string' ? raw.userId.trim() : '';
  const nickname = typeof raw.userNickname === 'string' ? raw.userNickname.trim() : '';
  const userName = typeof raw.userName === 'string' ? raw.userName.trim() : '';
  const name = nickname || userName;
  if (!name && !userId) return null;
  const authType = typeof raw.authType === 'string' ? raw.authType.trim() : '';
  const enterpriseName = typeof raw.enterpriseName === 'string' && raw.enterpriseName.trim() ? raw.enterpriseName.trim() : typeof raw.enterprise === 'string' ? raw.enterprise.trim() : '';
  return {
    ...(userId ? { key: codeBuddyAccountKey(userId) } : {}),
    name,
    ...(authType ? { authType } : {}),
    ...(enterpriseName ? { enterpriseName } : {}),
  };
}
