import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AstraDataLayout } from '@astra/local-server/astra-data-layout';
import { compareSemverLike } from '@astra/local-server/release-core';

/**
 * 数据根的存储分析与清理。候选仅来自当前数据根内明确的子目录；
 * 只读分析不写盘，清理沿用离线维护的作用域、租约和审计约定。
 */

export type DataStorageCategoryKey = 'updateDownloads' | 'skillSnapshots' | 'artifacts' | 'providers' | 'database' | 'localData' | 'electron' | 'commandLedger' | 'other';

export interface DataStorageCategory {
  key: DataStorageCategoryKey;
  bytes: number;
  allocatedBytes: number;
  files: number;
  dirs: number;
}

export interface DataStorageUsage {
  root: string;
  categories: DataStorageCategory[];
  totalBytes: number;
  totalFiles: number;
  database: {
    path: string;
    bytes: number;
    pageSize: number;
    pageCount: number;
    freelistCount: number;
    reclaimableBytes: number;
  };
  scannedAt: string;
}

export type CleanupCandidateKind = 'updateDownload' | 'skillSnapshot';

export interface CleanupCandidate {
  path: string;
  relativePath: string;
  kind: CleanupCandidateKind;
  bytes: number;
  files: number;
  reason: string;
}

export interface CleanupPlan {
  root: string;
  candidates: CleanupCandidate[];
  reclaimableBytes: number;
  confirmationToken: string;
  kept: {
    updateDownload: string | null;
    skillSnapshots: number;
    referencedSkillSnapshots: number;
  };
  generatedAt: string;
}

export interface CleanupFailure {
  path: string;
  message: string;
}

export interface CleanupResult {
  freedBytes: number;
  removed: number;
  failures: CleanupFailure[];
  auditPath: string;
  completedAt: string;
}

export interface CompactionStatus {
  state: 'idle' | 'pending' | 'completed' | 'failed';
  requestedAt?: string;
  completedAt?: string;
  freedBytes?: number;
  message?: string;
}

interface PathFacts {
  bytes: number;
  allocatedBytes: number;
  files: number;
  dirs: number;
}

const cleanupPolicyVersion = 'astra-data-storage-cleanup-v1';
const analysisCacheTtlMs = 60_000;
const freeSpaceReserveBytes = 512 * 1024 * 1024;
const skillSnapshotPattern = /^[a-f0-9]{64}$/u;
const updateVersionPattern = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u;
const categoryKeys: DataStorageCategoryKey[] = ['updateDownloads', 'skillSnapshots', 'artifacts', 'providers', 'database', 'localData', 'electron', 'commandLedger', 'other'];

let cachedAnalysis: { root: string; expiresAt: number; value: DataStorageUsage } | null = null;

function emptyFacts(): PathFacts {
  return { bytes: 0, allocatedBytes: 0, files: 0, dirs: 0 };
}

function addFacts(target: PathFacts, source: PathFacts): void {
  target.bytes += source.bytes;
  target.allocatedBytes += source.allocatedBytes;
  target.files += source.files;
  target.dirs += source.dirs;
}

function requireDirectory(path: string): void {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats || !stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`维护目标不是普通目录：${path}`);
  if (resolve(path) !== path) throw new Error(`维护目标不是规范绝对路径：${path}`);
}

function assertInsideRoot(root: string, path: string): void {
  if (!isAbsolute(root) || !isAbsolute(path)) throw new Error('维护路径必须是绝对路径。');
  const value = relative(root, resolve(path));
  if (!value || value === '..' || value.startsWith(`..${sep}`)) throw new Error(`维护路径逃逸数据根：${path}`);
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats || stats.isSymbolicLink()) throw new Error(`维护目标已变化或为符号链接：${path}`);
}

/** 不跟随符号链接的递归统计；excluded 子树单独归类，不在本类别重复计数。 */
function scanPath(path: string, excluded?: string): PathFacts {
  const result = emptyFacts();
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats) return result;
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    result.files += 1;
    result.bytes += Number(stats.size);
    result.allocatedBytes += Number(stats.blocks) * 512;
    return result;
  }
  result.dirs += 1;
  const pending = [path];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const child = join(current, entry.name);
      if (excluded && child === excluded) continue;
      const value = lstatSync(child, { bigint: true });
      result.bytes += Number(value.size);
      result.allocatedBytes += Number(value.blocks) * 512;
      if (value.isSymbolicLink() || value.isFile()) result.files += 1;
      else if (value.isDirectory()) {
        result.dirs += 1;
        pending.push(child);
      }
    }
  }
  return result;
}

function categoryFor(relativePath: string, layout: AstraDataLayout): DataStorageCategoryKey {
  const parts = relativePath.split(sep);
  const top = parts[0] ?? '';
  if (top === 'runtime') return parts[1] === 'updates' && parts[2] === 'downloads' ? 'updateDownloads' : 'other';
  if (top === 'artifacts') return parts[1] === 'skill-resources' ? 'skillSnapshots' : 'artifacts';
  if (top === 'providers' || top === 'tool-runtimes' || top === 'antigravity' || top === 'codebuddy' || top === 'doubao' || top === 'copilot') return 'providers';
  if (top === 'backups' && parts[1] === 'database') return 'database';
  if (top === 'data') {
    const databaseName = basename(layout.database);
    const isDatabase = parts.length === 2 && (parts[1] === databaseName || parts[1] === `${databaseName}-wal` || parts[1] === `${databaseName}-shm`);
    return isDatabase ? 'database' : 'localData';
  }
  if (top === 'profile') return 'electron';
  if (top === 'main-command-ledger-v1') return 'commandLedger';
  return 'other';
}

function readDatabaseFacts(layout: AstraDataLayout): DataStorageUsage['database'] {
  const path = layout.database;
  const stats = lstatSync(path, { throwIfNoEntry: false });
  const base: DataStorageUsage['database'] = { path, bytes: stats ? Number(stats.size) : 0, pageSize: 0, pageCount: 0, freelistCount: 0, reclaimableBytes: 0 };
  if (!stats || !stats.isFile()) return base;
  const database = new DatabaseSync(path, { readOnly: true, enableForeignKeyConstraints: false });
  try {
    const pageSize = Number((database.prepare('PRAGMA page_size').get() as { page_size: number } | undefined)?.page_size ?? 0);
    const pageCount = Number((database.prepare('PRAGMA page_count').get() as { page_count: number } | undefined)?.page_count ?? 0);
    const freelistCount = Number((database.prepare('PRAGMA freelist_count').get() as { freelist_count: number } | undefined)?.freelist_count ?? 0);
    return { ...base, pageSize, pageCount, freelistCount, reclaimableBytes: pageSize * freelistCount };
  } finally {
    database.close();
  }
}

/** 分类扫描整个数据根；结果在 60 秒内复用，避免设置页反复遍历二十多万个文件。 */
export function analyzeDataStorage(layout: AstraDataLayout): DataStorageUsage {
  const root = layout.root;
  if (cachedAnalysis && cachedAnalysis.root === root && cachedAnalysis.expiresAt > Date.now()) return cachedAnalysis.value;
  requireDirectory(root);
  const byKey = new Map<DataStorageCategoryKey, PathFacts>();
  for (const key of categoryKeys) byKey.set(key, emptyFacts());
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    const stats = lstatSync(path, { bigint: true });
    // 更新下载与冻结快照是明确的可回收类别，必须从 runtime/artifacts 中拆出单独统计。
    if (entry.isDirectory() && entry.name === 'runtime') {
      const downloads = join(path, 'updates', 'downloads');
      addFacts(byKey.get('updateDownloads')!, scanPath(downloads));
      addFacts(byKey.get('other')!, scanPath(path, downloads));
      continue;
    }
    if (entry.isDirectory() && entry.name === 'artifacts') {
      const snapshots = join(path, 'skill-resources');
      addFacts(byKey.get('skillSnapshots')!, scanPath(snapshots));
      addFacts(byKey.get('artifacts')!, scanPath(path, snapshots));
      continue;
    }
    const facts = byKey.get(categoryFor(entry.name, layout))!;
    facts.bytes += Number(stats.size);
    facts.allocatedBytes += Number(stats.blocks) * 512;
    if (stats.isSymbolicLink() || stats.isFile()) facts.files += 1;
    else if (stats.isDirectory()) {
      facts.dirs += 1;
      addFacts(facts, scanPath(path));
    }
  }
  const categories = categoryKeys.map((key) => {
    const facts = byKey.get(key)!;
    return { key, bytes: facts.bytes, allocatedBytes: facts.allocatedBytes, files: facts.files, dirs: facts.dirs };
  });
  const total = emptyFacts();
  for (const category of categories) {
    total.bytes += category.bytes;
    total.allocatedBytes += category.allocatedBytes;
    total.files += category.files;
    total.dirs += category.dirs;
  }
  const value: DataStorageUsage = {
    root,
    categories,
    totalBytes: total.bytes,
    totalFiles: total.files,
    database: readDatabaseFacts(layout),
    scannedAt: new Date().toISOString(),
  };
  cachedAnalysis = { root, expiresAt: Date.now() + analysisCacheTtlMs, value };
  return value;
}

export function clearDataStorageAnalysisCache(root?: string): void {
  if (!root || cachedAnalysis?.root === root) cachedAnalysis = null;
}

function updateDownloadEntries(layout: AstraDataLayout): Array<{ path: string; name: string; modifiedAt: number; facts: PathFacts }> {
  const downloads = join(layout.runtimeDirectory, 'updates', 'downloads');
  if (!existsSync(downloads)) return [];
  requireDirectory(downloads);
  return readdirSync(downloads, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const path = join(downloads, entry.name);
      return { path, name: entry.name, modifiedAt: Number(lstatSync(path, { bigint: true }).mtimeMs), facts: scanPath(path) };
    })
    .sort((left, right) => {
      const leftVersion = updateVersionPattern.test(left.name);
      const rightVersion = updateVersionPattern.test(right.name);
      if (leftVersion && rightVersion) {
        const diff = compareSemverLike(right.name, left.name);
        if (diff !== 0) return diff;
      } else if (leftVersion !== rightVersion) {
        return leftVersion ? -1 : 1;
      }
      return right.modifiedAt - left.modifiedAt || left.name.localeCompare(right.name);
    });
}

/** 只保留最新的更新包；指定当前版本时，低于当前版本的更新包全部视为待清理，而不是只按修改时间保留一份。 */
function partitionUpdateDownloads(layout: AstraDataLayout, entries: ReturnType<typeof updateDownloadEntries>, currentVersion?: string): { kept: string | null; candidates: CleanupCandidate[] } {
  const normalizedCurrent = currentVersion?.trim();
  const versioned = entries.filter((entry) => updateVersionPattern.test(entry.name));
  const newest = versioned[0] ?? null;
  const keepNewest = newest !== null && (!normalizedCurrent || compareSemverLike(newest.name, normalizedCurrent) >= 0);
  const kept = keepNewest ? newest!.name : null;
  const candidates = entries.filter((entry) => {
    const versionedEntry = updateVersionPattern.test(entry.name);
    if (versionedEntry) return kept === null || entry.path !== newest!.path;
    // 无法识别版本号的目录不参与自动清理；无当前版本信息时沿用只保留最新一项的保守规则。
    return !normalizedCurrent && entry.path !== entries[0]?.path;
  });
  return {
    kept,
    candidates: candidates.map((item) => ({
      path: item.path,
      relativePath: relative(layout.root, item.path),
      kind: 'updateDownload' as const,
      bytes: item.facts.bytes,
      files: item.facts.files,
      reason: normalizedCurrent && updateVersionPattern.test(item.name) && compareSemverLike(item.name, normalizedCurrent) < 0 ? '低于当前版本的更新包，更新后不再需要' : '非最新版本的更新包，启动不会重新读取',
    })),
  };
}

function readSkillSnapshotCandidates(layout: AstraDataLayout): {
  candidates: CleanupCandidate[];
  kept: number;
  referenced: number;
} {
  const snapshotsRoot = join(layout.artifactsDirectory, 'skill-resources');
  if (!existsSync(snapshotsRoot)) return { candidates: [], kept: 0, referenced: 0 };
  requireDirectory(snapshotsRoot);
  /** Astra 已移除冻结 Skill 的读取链，历史快照不再被任何代码使用，全部可清理。 */
  const candidates = readdirSync(snapshotsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && skillSnapshotPattern.test(entry.name))
    .map((entry) => {
      const path = join(snapshotsRoot, entry.name);
      return { path, facts: scanPath(path) };
    })
    .map(({ path, facts }) => ({
      path,
      relativePath: relative(layout.root, path),
      kind: 'skillSnapshot' as const,
      bytes: facts.bytes,
      files: facts.files,
      reason: '历史冻结的 Skill 快照，当前版本不再读取',
    }));
  return { candidates, kept: 0, referenced: 0 };
}

function identityOf(path: string): { path: string; device: string; inode: string; modifiedAtMs: string } {
  const stats = lstatSync(path, { bigint: true });
  return { path: resolve(path), device: String(stats.dev), inode: String(stats.ino), modifiedAtMs: String(stats.mtimeMs) };
}

function tokenFor(root: string, candidates: readonly CleanupCandidate[]): string {
  const payload = {
    policy: cleanupPolicyVersion,
    root: resolve(root),
    candidates: candidates.map((candidate) => ({ ...identityOf(candidate.path), kind: candidate.kind })).sort((left, right) => left.path.localeCompare(right.path)),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** 生成可审阅的清理候选；不修改任何文件。 */
export function planDataStorageCleanup(layout: AstraDataLayout, currentVersion?: string): CleanupPlan {
  requireDirectory(layout.root);
  const updates = partitionUpdateDownloads(layout, updateDownloadEntries(layout), currentVersion);
  const snapshots = readSkillSnapshotCandidates(layout);
  const candidates = [...updates.candidates, ...snapshots.candidates].sort((left, right) => left.path.localeCompare(right.path));
  return {
    root: layout.root,
    candidates,
    reclaimableBytes: candidates.reduce((sum, candidate) => sum + candidate.bytes, 0),
    confirmationToken: tokenFor(layout.root, candidates),
    kept: { updateDownload: updates.kept, skillSnapshots: snapshots.kept, referencedSkillSnapshots: snapshots.referenced },
    generatedAt: new Date().toISOString(),
  };
}

function removeCleanupCandidates(layout: AstraDataLayout, candidates: readonly CleanupCandidate[], trigger: CleanupTrigger = 'manual'): Promise<CleanupResult> {
  return withMaintenanceLease(layout.root, async () => {
    assertCandidatesNotOpen(candidates);
    const { freedBytes, removed, failures, auditPath, completedAt } = stageAndRemoveCandidates(layout, candidates, trigger);
    return { freedBytes, removed, failures, auditPath, completedAt };
  });
}

/** 更新后自动清理低于当前版本（或非最新版本）的更新包缓存；只扫描更新包目录，失败不阻塞启动。 */
export async function cleanupObsoleteUpdateDownloads(layout: AstraDataLayout, currentVersion: string): Promise<CleanupResult | null> {
  const { candidates } = partitionUpdateDownloads(layout, updateDownloadEntries(layout), currentVersion);
  if (candidates.length === 0) return null;
  return removeCleanupCandidates(layout, candidates, 'startup');
}

/** 同一数据根一次只允许一个清理任务。 */
function withMaintenanceLease<T>(root: string, operation: () => Promise<T>): Promise<T> {
  requireDirectory(root);
  const runtimeRoot = join(root, 'runtime');
  if (!existsSync(runtimeRoot)) mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
  requireDirectory(runtimeRoot);
  const path = join(runtimeRoot, 'generated-data-maintenance.lock');
  let descriptor: number;
  try {
    descriptor = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`数据根已有维护任务正在进行：${path}`);
    throw error;
  }
  const before = lstatSync(path, { bigint: true });
  writeFileSync(descriptor, `${JSON.stringify({ format: cleanupPolicyVersion, pid: process.pid, startedAt: new Date().toISOString() })}\n`);
  const finish = (): void => {
    closeSync(descriptor);
    const after = lstatSync(path, { bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino) throw new Error('维护锁身份变化，已保留现场。');
    rmSync(path, { force: true });
  };
  return (async () => {
    try {
      return await operation();
    } finally {
      finish();
    }
  })();
}

/** macOS 用系统打开文件表证明候选未被占用；其他平台以 rename 失败作为占用栅栏。 */
function assertCandidatesNotOpen(candidates: readonly CleanupCandidate[]): void {
  if (candidates.length === 0 || process.platform !== 'darwin') return;
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-F', 'pn'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0 || result.stderr?.trim()) throw new Error(`无法检查候选占用情况：${result.error?.message ?? result.stderr?.trim() ?? `exit=${result.status}`}`);
  let pid = 0;
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (!line.startsWith('n') || pid === process.pid || pid === process.ppid) continue;
    const opened = line.slice(1);
    if (!isAbsolute(opened)) continue;
    if (candidates.some((candidate) => opened === candidate.path || opened.startsWith(`${candidate.path}${sep}`))) {
      throw new Error(`维护候选仍被进程 ${pid} 打开，已保留数据。`);
    }
  }
}

type CleanupTrigger = 'manual' | 'startup';

interface StagedCleanupResult {
  freedBytes: number;
  removed: number;
  failures: CleanupFailure[];
  auditPath: string;
  completedAt: string;
}

/** 逐项先改名到隔离目录再删除，失败项保留在隔离目录以便回滚；审计记录触发来源。 */
function stageAndRemoveCandidates(layout: AstraDataLayout, candidates: readonly CleanupCandidate[], trigger: CleanupTrigger): StagedCleanupResult {
  for (const candidate of candidates) assertInsideRoot(layout.root, candidate.path);
  const completedAt = new Date().toISOString();
  const auditDirectory = join(layout.backupsDirectory, 'data-cleanup', `${completedAt.replaceAll(':', '-')}-${trigger}`);
  mkdirSync(auditDirectory, { recursive: true, mode: 0o700 });
  let freedBytes = 0;
  let removed = 0;
  const failures: CleanupFailure[] = [];
  for (const candidate of candidates) {
    const staged = join(auditDirectory, candidate.kind, basename(candidate.path));
    try {
      mkdirSync(dirname(staged), { recursive: true, mode: 0o700 });
      renameSync(candidate.path, staged);
      rmSync(staged, { recursive: true, force: true });
      freedBytes += candidate.bytes;
      removed += 1;
    } catch (error) {
      failures.push({ path: candidate.path, message: error instanceof Error ? error.message : String(error) });
    }
  }
  clearDataStorageAnalysisCache(layout.root);
  const auditPath = join(auditDirectory, 'cleanup-audit.json');
  writeFileSync(
    auditPath,
    `${JSON.stringify({ format: cleanupPolicyVersion, trigger, completedAt, root: layout.root, freedBytes, removed, failures, candidates: candidates.map((candidate) => ({ path: candidate.path, kind: candidate.kind, bytes: candidate.bytes, files: candidate.files })) }, null, 2)}\n`,
    { mode: 0o600 },
  );
  return { freedBytes, removed, failures, auditPath, completedAt };
}

/** 用户确认后的手动清理：令牌与候选校验通过后复用隔离删除流程。 */
export async function applyDataStorageCleanup(layout: AstraDataLayout, token: string, expected?: readonly string[], currentVersion?: string): Promise<CleanupResult> {
  requireDirectory(layout.root);
  const plan = planDataStorageCleanup(layout, currentVersion);
  if (!plan.candidates.length) throw new Error('没有可清理的项目；请重新分析。');
  if (token !== plan.confirmationToken) throw new Error('清理确认与当前候选不一致，请重新分析后再执行。');
  const requested = expected ? new Set(expected) : null;
  const candidates = requested ? plan.candidates.filter((candidate) => requested.has(candidate.path)) : plan.candidates;
  if (!candidates.length) throw new Error('清理目标不在当前候选中，请重新分析。');
  return removeCleanupCandidates(layout, candidates, 'manual');
}

export interface UpdateDownloadPruneResult {
  freedBytes: number;
  removed: number;
  failures: CleanupFailure[];
  auditPath: string;
  trigger: 'startup';
}

/**
 * 启动阶段自动回收历史更新包：仅保留最近一个版本目录，同步且尽力而为。
 * 维护租约存在（手动清理或外部维护进行中，或崩溃遗留）时本轮跳过，不自动删除遗留锁。
 */
export function pruneStaleUpdateDownloads(layout: AstraDataLayout): UpdateDownloadPruneResult | null {
  requireDirectory(layout.root);
  if (existsSync(join(layout.runtimeDirectory, 'generated-data-maintenance.lock'))) return null;
  const candidates = partitionUpdateDownloads(layout, updateDownloadEntries(layout)).candidates;
  if (candidates.length === 0) return null;
  assertCandidatesNotOpen(candidates);
  const { freedBytes, removed, failures, auditPath } = stageAndRemoveCandidates(layout, candidates, 'startup');
  return { freedBytes, removed, failures, auditPath, trigger: 'startup' };
}

const compactionMarkerName = 'database-compaction-requested.json';
const compactionResultName = 'database-compaction-result.json';

function compactionPaths(layout: AstraDataLayout): { marker: string; result: string } {
  const directory = join(layout.runtimeDirectory, 'migrations');
  return { marker: join(directory, compactionMarkerName), result: join(directory, compactionResultName) };
}

export function getDatabaseCompactionStatus(layout: AstraDataLayout): CompactionStatus {
  const { marker, result } = compactionPaths(layout);
  if (existsSync(result)) {
    try {
      const value = JSON.parse(readFileSync(result, 'utf8')) as CompactionStatus;
      if (value && (value.state === 'completed' || value.state === 'failed')) return value;
    } catch {
      // 损坏的结果文件不阻断读取当前请求状态。
    }
  }
  if (existsSync(marker)) {
    try {
      const value = JSON.parse(readFileSync(marker, 'utf8')) as { requestedAt?: string };
      return { state: 'pending', requestedAt: value?.requestedAt };
    } catch {
      return { state: 'pending' };
    }
  }
  return { state: 'idle' };
}

/** 设置页只登记请求；真正的 VACUUM 在下次启动、Core 打开数据库之前执行。 */
export function requestDatabaseCompaction(layout: AstraDataLayout): CompactionStatus {
  requireDirectory(layout.root);
  const { marker, result } = compactionPaths(layout);
  const directory = dirname(marker);
  if (!existsSync(directory)) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const requestedAt = new Date().toISOString();
  writeFileSync(marker, `${JSON.stringify({ format: cleanupPolicyVersion, requestedAt }, null, 2)}\n`, { mode: 0o600 });
  if (existsSync(result)) rmSync(result, { force: true });
  return { state: 'pending', requestedAt };
}

function writeCompactionResult(path: string, value: CompactionStatus): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

/** 启动阶段调用：失败只写状态文件，不阻断应用启动。 */
export function runPendingDatabaseCompaction(layout: AstraDataLayout): CompactionStatus | null {
  const { marker, result } = compactionPaths(layout);
  if (!existsSync(marker)) return null;
  let requestedAt: string | undefined;
  try {
    requestedAt = (JSON.parse(readFileSync(marker, 'utf8')) as { requestedAt?: string })?.requestedAt;
  } catch {
    // 请求文件损坏时仍按用户显式请求处理。
  }
  try {
    if (!existsSync(layout.database)) throw new Error(`数据库不存在：${layout.database}`);
    const database = new DatabaseSync(layout.database, { timeout: 5_000, enableForeignKeyConstraints: true });
    let value: CompactionStatus;
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      const pageSize = Number((database.prepare('PRAGMA page_size').get() as { page_size: number } | undefined)?.page_size ?? 0);
      const pageCount = Number((database.prepare('PRAGMA page_count').get() as { page_count: number } | undefined)?.page_count ?? 0);
      const freelistCount = Number((database.prepare('PRAGMA freelist_count').get() as { freelist_count: number } | undefined)?.freelist_count ?? 0);
      const liveBytes = Math.max(0, (pageCount - freelistCount) * pageSize);
      const filesystem = statfsSync(dirname(layout.database));
      const availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
      if (availableBytes < liveBytes + freeSpaceReserveBytes) throw new Error(`磁盘可用空间不足：需要 ${liveBytes + freeSpaceReserveBytes} 字节，当前 ${availableBytes} 字节。`);
      const beforeBytes = Number(lstatSync(layout.database).size);
      database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      database.exec('VACUUM');
      const after = Number((database.prepare('PRAGMA freelist_count').get() as { freelist_count: number } | undefined)?.freelist_count ?? 0);
      const quick = (database.prepare('PRAGMA quick_check').get() as { quick_check: string } | undefined)?.quick_check;
      if (quick !== 'ok') throw new Error(`整理后数据库完整性检查失败：${quick ?? 'unknown'}`);
      value = { state: 'completed', requestedAt, completedAt: new Date().toISOString(), freedBytes: Math.max(0, beforeBytes - Number(lstatSync(layout.database).size)), message: `freelist ${freelistCount} → ${after}` };
    } finally {
      database.close();
    }
    writeCompactionResult(result, value);
    rmSync(marker, { force: true });
    clearDataStorageAnalysisCache(layout.root);
    return value;
  } catch (error) {
    const value: CompactionStatus = { state: 'failed', requestedAt, completedAt: new Date().toISOString(), message: error instanceof Error ? error.message : String(error) };
    writeCompactionResult(result, value);
    rmSync(marker, { force: true });
    return value;
  }
}
