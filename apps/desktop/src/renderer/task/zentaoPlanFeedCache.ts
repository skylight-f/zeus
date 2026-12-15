import type { ZentaoPlanItemsResult, ZentaoRemoteExecutionSummary, ZentaoRemoteProjectSummary } from '@astra/shared';

/** 禅道计划页只读数据的本地副本：取数成功后落盘，重启后首帧即可显示。 */
type PlanFeedValues = {
  projects: ZentaoRemoteProjectSummary[];
  executions: ZentaoRemoteExecutionSummary[];
  items: ZentaoPlanItemsResult;
};

export type ZentaoPlanFeedResource = keyof PlanFeedValues;
export type CachedPlanFeed<T> = { value: T; updatedAt: number };

type PersistedEnvelope<T> = {
  version: number;
  resource: ZentaoPlanFeedResource;
  key: string;
  cachedAt: number;
  value: T;
};

const storagePrefix = 'astra:zentao-plan-feed:v1:';
const envelopeVersion = 1;
const maximumEntries = 16;
const maximumEntryBytes = 1024 * 1024;
const maximumAgeMs = 14 * 24 * 60 * 60 * 1000;

/** localStorage 不可用时的兜底，仅在当前页面生命周期有效。 */
const memory = new Map<string, CachedPlanFeed<unknown>>();

export function readPlanFeedCache<K extends ZentaoPlanFeedResource>(resource: K, key: string): CachedPlanFeed<PlanFeedValues[K]> | undefined {
  if (!key) return undefined;
  const identity = storageKey(resource, key);
  const raw = browserStorage()?.getItem(identity);
  const parsed = raw ? parseEnvelope(raw) : undefined;
  const stored = memory.get(identity);
  const entry = stored ? { resource, key, cachedAt: stored.updatedAt, value: stored.value } : parsed;
  if (!entry || entry.resource !== resource || entry.key !== key) return undefined;
  const now = Date.now();
  if (!Number.isFinite(entry.cachedAt) || entry.cachedAt > now + 60_000 || now - entry.cachedAt > maximumAgeMs) return undefined;
  const value = validators[resource](entry.value);
  return value === undefined ? undefined : { value, updatedAt: entry.cachedAt };
}

export function writePlanFeedCache<K extends ZentaoPlanFeedResource>(resource: K, key: string, value: PlanFeedValues[K]): void {
  if (!key || validators[resource](value) === undefined) return;
  const cachedAt = Date.now();
  const identity = storageKey(resource, key);
  const envelope: PersistedEnvelope<PlanFeedValues[K]> = { version: envelopeVersion, resource, key, cachedAt, value };
  let serialized: string;
  try {
    serialized = JSON.stringify(envelope);
  } catch {
    return;
  }
  if (serialized.length > maximumEntryBytes) return;
  remember(identity, { value, updatedAt: cachedAt });

  const storage = browserStorage();
  if (!storage) return;
  const write = () => storage.setItem(identity, serialized);
  try {
    write();
  } catch {
    /** 配额不足时先淘汰最旧记录再试一次，仍失败则只留在内存中。 */
    try {
      prune(storage, identity);
      write();
    } catch {
      return;
    }
  }
  prune(storage, identity);
}

function storageKey(resource: ZentaoPlanFeedResource, key: string): string {
  return `${storagePrefix}${resource}:${encodeURIComponent(key)}`;
}

function browserStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function parseEnvelope(raw: string): PersistedEnvelope<unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || value.version !== envelopeVersion || typeof value.resource !== 'string' || typeof value.key !== 'string' || typeof value.cachedAt !== 'number') return undefined;
    return value as unknown as PersistedEnvelope<unknown>;
  } catch {
    return undefined;
  }
}

function remember(identity: string, entry: CachedPlanFeed<unknown>): void {
  memory.set(identity, entry);
  const excess = memory.size - maximumEntries;
  if (excess > 0) {
    for (const oldKey of [...memory.keys()].slice(0, excess)) memory.delete(oldKey);
  }
}

/** 先清理过期项，再按时间淘汰至数量上限；保留本次写入的 identity。 */
function prune(storage: Storage, keepIdentity: string): void {
  const now = Date.now();
  const entries: Array<{ identity: string; cachedAt: number }> = [];
  for (let index = 0; index < storage.length; index += 1) {
    const identity = storage.key(index);
    if (!identity?.startsWith(storagePrefix) || identity === keepIdentity) continue;
    const raw = storage.getItem(identity);
    if (!raw) continue;
    const parsed = parseEnvelope(raw);
    if (parsed) entries.push({ identity, cachedAt: parsed.cachedAt });
    else remove(storage, identity);
  }
  entries.sort((left, right) => left.cachedAt - right.cachedAt);
  const live = entries.filter((entry) => {
    if (now - entry.cachedAt > maximumAgeMs) {
      remove(storage, entry.identity);
      return false;
    }
    return true;
  });
  /** 保留本次写入，其余按最旧淘汰至数量上限。 */
  let excess = live.length - (maximumEntries - 1);
  for (const entry of live) {
    if (excess <= 0) break;
    remove(storage, entry.identity);
    excess -= 1;
  }
}

function remove(storage: Storage, identity: string): void {
  try {
    storage.removeItem(identity);
  } catch {
    // 只读或受限的 localStorage 不影响读取旧值。
  }
  memory.delete(identity);
}

type Validator<K extends ZentaoPlanFeedResource> = (value: unknown) => PlanFeedValues[K] | undefined;

const validators: { [K in ZentaoPlanFeedResource]: Validator<K> } = {
  projects: (value) => (Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.id === 'string' && item.id && typeof item.name === 'string' && item.name) ? (value as PlanFeedValues['projects']) : undefined),
  executions: (value) =>
    Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.id === 'string' && item.id && typeof item.projectId === 'string' && typeof item.name === 'string' && item.name)
      ? (value as PlanFeedValues['executions'])
      : undefined,
  items: (value) =>
    isRecord(value) && Array.isArray(value.items) && typeof value.truncated === 'boolean' && value.items.every((item) => isRecord(item) && typeof item.kind === 'string' && typeof item.objectId === 'string' && item.objectId)
      ? (value as unknown as PlanFeedValues['items'])
      : undefined,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
