import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 豆包账号档案保存在 Astra 数据根，凭据留在各自隔离的 CLI 数据目录。 */
export interface DoubaoStoredAccount {
  id: string;
  name: string;
  /** 官方账号 ID 的不可逆摘要，用于识别重复账号。 */
  key?: string;
}

/** Astra 管理的豆包账号集合；activeId 为空表示尚未登录任何账号。 */
export interface DoubaoAccountStore {
  activeId: string | null;
  accounts: DoubaoStoredAccount[];
}

/** 账号元数据与隔离数据目录共用数据根。 */
function storePath(dataRoot: string): string {
  return join(dataRoot, 'doubao', 'accounts.json');
}

/** 每个账号独立的 CLI 用户目录，通过 CFFIXED_USER_HOME 隔离官方 CLI 的登录与服务状态。 */
export function doubaoAccountHome(dataRoot: string, accountId: string): string {
  return join(dataRoot, 'doubao', 'accounts', accountId, 'home');
}

/** 只接受 Astra 生成的 UUID，防止路径穿越。 */
function safeAccountId(accountId: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(accountId);
}

export function readDoubaoAccountStore(dataRoot: string): DoubaoAccountStore {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(storePath(dataRoot), 'utf8'));
  } catch {
    parsed = null;
  }
  const raw = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const accounts: DoubaoStoredAccount[] = [];
  if (Array.isArray(raw.accounts)) {
    for (const item of raw.accounts) {
      if (!item || typeof item !== 'object') continue;
      const value = item as Record<string, unknown>;
      if (typeof value.id !== 'string' || !safeAccountId(value.id) || accounts.some((account) => account.id === value.id)) continue;
      accounts.push({
        id: value.id,
        name: typeof value.name === 'string' ? value.name : '',
        ...(typeof value.key === 'string' && value.key ? { key: value.key } : {}),
      });
    }
  }
  const activeId = typeof raw.activeId === 'string' && accounts.some((account) => account.id === raw.activeId) ? raw.activeId : null;
  return { activeId, accounts };
}

export function saveDoubaoAccountStore(dataRoot: string, store: DoubaoAccountStore): void {
  const path = storePath(dataRoot);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(temporary, path);
}

/** 预建隔离用户目录，保证 CLI 写入的状态只属于当前账号。 */
export function prepareDoubaoAccountHome(dataRoot: string, accountId: string): string {
  if (!safeAccountId(accountId)) throw new Error('非法豆包账号标识。');
  const home = doubaoAccountHome(dataRoot, accountId);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}

/** 清理尚未保存或替换后的账号隔离目录。 */
export function cleanupDoubaoAccountHome(dataRoot: string, accountId: string): void {
  if (!safeAccountId(accountId)) return;
  rmSync(join(dataRoot, 'doubao', 'accounts', accountId), { recursive: true, force: true });
}

/** 把新登录的隔离目录移动到已有同账号档案，保留最新凭据。 */
export function promoteDoubaoAccountHome(dataRoot: string, fromAccountId: string, toAccountId: string): boolean {
  if (!safeAccountId(fromAccountId) || !safeAccountId(toAccountId) || fromAccountId === toAccountId) return false;
  const from = join(dataRoot, 'doubao', 'accounts', fromAccountId);
  const to = join(dataRoot, 'doubao', 'accounts', toAccountId);
  if (!existsSync(from)) return false;
  rmSync(to, { recursive: true, force: true });
  renameSync(from, to);
  return true;
}

/** 官方账号 ID 只保留不可逆摘要。 */
export function doubaoAccountKey(userId: string): string {
  return createHash('sha256').update(userId).digest('hex').slice(0, 24);
}

/** 从官方 auth status 输出读取用户 ID；只保留用于摘要和展示的字段。 */
export function parseDoubaoAuthStatusOutput(output: string): { userId: string | null; name: string | null } {
  const userId = /用户\s*ID[：:]\s*([A-Za-z0-9_-]+)/u.exec(output)?.[1] ?? null;
  const name = /(?:昵称|账号名称|用户名)[：:]\s*([^\r\n]{1,80})/u.exec(output)?.[1]?.trim() || null;
  return { userId, name };
}
