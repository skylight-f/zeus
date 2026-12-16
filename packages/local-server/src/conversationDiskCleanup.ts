import { createHash } from 'node:crypto';
import { closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AstraDatabase, ArtifactStore, AstraConversationRecord } from '@astra/storage';
import type { AstraDataLayout } from './astraDataLayout.js';

/**
 * 删除会话时清理其在本机保存的内容：内容寻址产物、变更集、会话附件与冻结 Skill 快照。
 * 收集发生在 Provider/DB 删除之前，文件删除发生在 DB 删除之后；全程尽力而为，
 * 失败逐条写入审计，绝不阻断会话删除。
 */

/** 只有这些 owner 随会话删除而失效；带 conversation_id 的 task_work_* 等属于独立实体，必须保留。 */
export const conversationOwnedArtifactOwnerKinds = ['conversation_tool_result', 'conversation_tool_image', 'conversation_portable_context', 'turn_change_set_diff', 'turn_change_file_diff'] as const;

const cleanupFormat = 'astra-conversation-disk-cleanup-v1';
const frozenSkillReference = /skill-resources[\\/]([a-f0-9]{64})[\\/]/gu;
const skillSnapshotPattern = /^[a-f0-9]{64}$/u;
const scanPageSize = 5_000;
const scanRowBudget = 2_000_000;

export interface ConversationDiskPurgePlan {
  conversationId: string;
  artifactOwnerRows: Array<{ ownerKind: string; ownerId: string; sha256: string }>;
  changeSetIds: string[];
  legacyToolResultFiles: string[];
  attachmentDirectories: string[];
  skillSnapshotCandidates: string[];
  scanTruncated: boolean;
  generatedAt: string;
}

export interface ConversationDiskPurgeReport {
  conversationId: string;
  artifactOwnersDetached: number;
  artifactHoldsReleased: number;
  artifactObjectsDeleted: number;
  artifactObjectsKeptShared: number;
  artifactBytesFreed: number;
  changeSetsRemoved: number;
  attachmentDirectoriesRemoved: number;
  legacyToolResultFilesRemoved: number;
  skillSnapshotsRemoved: string[];
  bytesFreed: number;
  failures: Array<{ category: string; path: string; message: string }>;
  auditPath: string;
  completedAt: string;
}

export interface ConversationDiskCleanupPorts {
  db: AstraDatabase;
  artifacts: ArtifactStore;
  layout: AstraDataLayout;
  conversationAttachmentRoot: string;
}

interface SkillScan {
  ids: Set<string>;
  truncated: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 规范化并断言路径位于给定根目录内，拒绝符号链接与逃逸。 */
function assertInsideRoot(root: string, path: string, allowMissing = false): void {
  if (!isAbsolute(root) || !isAbsolute(path)) throw new Error('清理路径必须是绝对路径。');
  const value = relative(root, resolve(path));
  if (!value || value === '..' || value.startsWith(`..${sep}`)) throw new Error(`清理路径逃逸数据根：${path}`);
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats && !allowMissing) throw new Error(`清理目标不存在：${path}`);
  if (stats?.isSymbolicLink()) throw new Error(`清理目标为符号链接：${path}`);
}

function skillSnapshotsRoot(layout: AstraDataLayout): string {
  return join(layout.artifactsDirectory, 'skill-resources');
}

/**
 * 扫描持久化的会话文本中出现的冻结 Skill 快照 ID。
 * scope 省略时扫描全库；提供 conversationId 时只扫描带 conversation_id 的表。
 * 分页读取并设置总行数上限，触及上限即 fail-closed（返回 truncated）。
 */
function collectSkillReferences(db: AstraDatabase, scopeConversationId?: string): SkillScan {
  const ids = new Set<string>();
  let scanned = 0;
  let truncated = false;
  const tables = db
    .select<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .map((row) => row.name)
    .filter((name) => /^[A-Za-z0-9_]+$/u.test(name));
  for (const table of tables) {
    if (truncated) break;
    const columns = db
      .select<{ name: string }>(`PRAGMA table_info("${table}")`)
      .map((row) => row.name)
      .filter((name) => /^[A-Za-z0-9_]+$/u.test(name));
    const scoped = scopeConversationId !== undefined && columns.includes('conversation_id');
    if (scopeConversationId !== undefined && !scoped) continue;
    for (const column of columns) {
      const where = `CAST("${column}" AS TEXT) LIKE '%skill-resources/%'${scoped ? ` AND conversation_id = ?` : ''}`;
      const params: Array<string | number> = scoped ? [scopeConversationId!] : [];
      for (let offset = 0; ; offset += scanPageSize) {
        const rows = db.select<{ value: string | null }>(`SELECT CAST("${column}" AS TEXT) AS value FROM "${table}" WHERE ${where} LIMIT ? OFFSET ?`, [...params, scanPageSize, offset]);
        for (const row of rows) {
          if (typeof row.value !== 'string') continue;
          for (const match of row.value.matchAll(frozenSkillReference)) ids.add(match[1]!);
        }
        scanned += rows.length;
        if (scanned > scanRowBudget) {
          truncated = true;
          break;
        }
        if (rows.length < scanPageSize) break;
      }
      if (truncated) break;
    }
  }
  return { ids, truncated };
}

/** 同一数据根一次只允许一个会话清理任务。 */
function withPurgeLease<T>(layout: AstraDataLayout, operation: () => Promise<T>): Promise<T> {
  const runtimeRoot = join(layout.root, 'runtime');
  if (!existsSync(runtimeRoot)) mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
  assertInsideRoot(layout.root, runtimeRoot);
  const lockPath = join(runtimeRoot, 'conversation-purge.lock');
  let descriptor: number;
  try {
    descriptor = openSync(lockPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`数据根已有会话清理任务正在进行：${lockPath}`);
    throw error;
  }
  const before = lstatSync(lockPath, { bigint: true });
  try {
    writeFileSync(descriptor, `${JSON.stringify({ format: cleanupFormat, pid: process.pid, startedAt: new Date().toISOString() })}\n`);
  } catch (error) {
    closeSync(descriptor);
    rmSync(lockPath, { force: true });
    throw error;
  }
  const finish = (): void => {
    closeSync(descriptor);
    const after = lstatSync(lockPath, { bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino) throw new Error('会话清理锁身份变化，已保留现场。');
    rmSync(lockPath, { force: true });
  };
  return (async () => {
    try {
      return await operation();
    } finally {
      finish();
    }
  })();
}

export function createConversationDiskCleanup(ports: ConversationDiskCleanupPorts): {
  plan(input: { conversation: AstraConversationRecord }): ConversationDiskPurgePlan;
  apply(input: { plan: ConversationDiskPurgePlan }): Promise<ConversationDiskPurgeReport>;
} {
  const { db, artifacts, layout, conversationAttachmentRoot } = ports;

  function plan(input: { conversation: AstraConversationRecord }): ConversationDiskPurgePlan {
    const conversationId = input.conversation.id;
    const ownerKinds = [...conversationOwnedArtifactOwnerKinds];
    const placeholders = ownerKinds.map(() => '?').join(', ');
    const artifactOwnerRows = db
      .select<{ owner_kind: string; owner_id: string; artifact_sha256: string }>(
        `SELECT owner_kind, owner_id, artifact_sha256
           FROM artifact_owners
          WHERE conversation_id = ? AND owner_kind IN (${placeholders})`,
        [conversationId, ...ownerKinds],
      )
      .map((row) => ({ ownerKind: row.owner_kind, ownerId: row.owner_id, sha256: row.artifact_sha256 }));
    const changeSetIds = db.select<{ id: string }>(`SELECT id FROM turn_change_sets WHERE conversation_id = ?`, [conversationId]).map((row) => row.id);
    const legacyToolResultFiles = db
      .select<{ relative_path: string }>(`SELECT relative_path FROM conversation_tool_results WHERE conversation_id = ?`, [conversationId])
      .map((row) => row.relative_path)
      .filter((path) => typeof path === 'string' && !path.startsWith('/') && !path.includes('\\'))
      .filter((path) => {
        const resolved = resolve(layout.conversationToolResults, path);
        const inside = relative(layout.conversationToolResults, resolved);
        return Boolean(inside) && inside !== '..' && !inside.startsWith(`..${sep}`);
      })
      .map((path) => resolve(layout.conversationToolResults, path));

    const attachmentDirectories: string[] = [];
    const assistantDirectory = join(conversationAttachmentRoot, 'assistant-markdown-images', createHash('sha256').update(conversationId).digest('hex').slice(0, 24));
    if (existsSync(assistantDirectory)) attachmentDirectories.push(assistantDirectory);
    const imOutboundRoot = join(conversationAttachmentRoot, 'im-outbound');
    if (existsSync(imOutboundRoot)) {
      for (const connection of readdirSync(imOutboundRoot, { withFileTypes: true })) {
        if (!connection.isDirectory()) continue;
        const path = join(imOutboundRoot, connection.name, conversationId);
        if (existsSync(path)) attachmentDirectories.push(path);
      }
    }

    const referencedByConversation = collectSkillReferences(db, conversationId);
    const scanTruncated = referencedByConversation.truncated;
    const candidates = scanTruncated
      ? []
      : [...referencedByConversation.ids]
          .filter((id) => skillSnapshotPattern.test(id))
          .filter((id) => existsSync(join(skillSnapshotsRoot(layout), id)))
          .sort((left, right) => left.localeCompare(right));

    return {
      conversationId,
      artifactOwnerRows,
      changeSetIds,
      legacyToolResultFiles,
      attachmentDirectories,
      skillSnapshotCandidates: candidates,
      scanTruncated,
      generatedAt: new Date().toISOString(),
    };
  }

  async function apply(input: { plan: ConversationDiskPurgePlan }): Promise<ConversationDiskPurgeReport> {
    const plan = input.plan;
    const completedAt = new Date().toISOString();
    const failures: ConversationDiskPurgeReport['failures'] = [];
    const addFailure = (category: string, path: string, error: unknown): void => {
      failures.push({ category, path, message: errorMessage(error) });
    };
    const auditDirectory = join(layout.backupsDirectory, 'conversation-cleanup', `${completedAt.replaceAll(':', '-')}-${plan.conversationId}`);
    const report: ConversationDiskPurgeReport = {
      conversationId: plan.conversationId,
      artifactOwnersDetached: 0,
      artifactHoldsReleased: 0,
      artifactObjectsDeleted: 0,
      artifactObjectsKeptShared: 0,
      artifactBytesFreed: 0,
      changeSetsRemoved: 0,
      attachmentDirectoriesRemoved: 0,
      legacyToolResultFilesRemoved: 0,
      skillSnapshotsRemoved: [],
      bytesFreed: 0,
      failures,
      auditPath: join(auditDirectory, 'cleanup-audit.json'),
      completedAt,
    };

    try {
      await withPurgeLease(layout, async () => {
        mkdirSync(auditDirectory, { recursive: true, mode: 0o700 });

        try {
          const purge = await artifacts.purgeConversationArtifacts({
            conversationId: plan.conversationId,
            ownerKinds: conversationOwnedArtifactOwnerKinds,
            deletedAt: completedAt,
          });
          report.artifactOwnersDetached = purge.ownersDetached;
          report.artifactHoldsReleased = purge.holdsReleased;
          report.artifactObjectsDeleted = purge.objectsDeleted;
          report.artifactObjectsKeptShared = purge.objectsKeptShared;
          report.artifactBytesFreed = purge.bytesFreed;
          for (const failure of purge.failures) addFailure('artifact', failure.sha256, new Error(failure.message));
        } catch (error) {
          addFailure('artifact', '', error);
        }

        const removeEntry = (category: string, path: string, expectedRoot = layout.root): boolean => {
          try {
            assertInsideRoot(expectedRoot, path);
            const staged = join(auditDirectory, category, `${basename(path)}-${createHash('sha256').update(path).digest('hex').slice(0, 8)}`);
            mkdirSync(dirname(staged), { recursive: true, mode: 0o700 });
            let bytes = 0;
            const stats = lstatSync(path);
            if (stats.isDirectory()) {
              const collect = (dir: string): void => {
                for (const entry of readdirSync(dir, { withFileTypes: true })) {
                  const child = join(dir, entry.name);
                  if (entry.isDirectory()) collect(child);
                  else bytes += Number(lstatSync(child).size);
                }
              };
              collect(path);
            } else {
              bytes = Number(stats.size);
            }
            renameSync(path, staged);
            rmSync(staged, { recursive: true, force: true });
            report.bytesFreed += bytes;
            return true;
          } catch (error) {
            addFailure(category, path, error);
            return false;
          }
        };

        for (const changeSetId of plan.changeSetIds) {
          const path = join(layout.turnChangeSets, changeSetId);
          if (existsSync(path) && removeEntry('change-set', path)) report.changeSetsRemoved += 1;
        }
        for (const path of plan.attachmentDirectories) {
          if (existsSync(path) && removeEntry('attachment', path, conversationAttachmentRoot)) report.attachmentDirectoriesRemoved += 1;
        }
        for (const relativePath of plan.legacyToolResultFiles) {
          const path = relativePath;
          if (existsSync(path) && removeEntry('tool-result', path, layout.conversationToolResults)) report.legacyToolResultFilesRemoved += 1;
        }

        if (plan.scanTruncated) {
          addFailure('skill-snapshot', '', new Error('引用扫描触及行数上限，本次保留全部快照以免误删。'));
        } else if (plan.skillSnapshotCandidates.length > 0) {
          const after = collectSkillReferences(db);
          if (after.truncated) {
            addFailure('skill-snapshot', '', new Error('删除后引用扫描触及行数上限，本次保留全部快照以免误删。'));
          } else {
            for (const id of plan.skillSnapshotCandidates) {
              if (after.ids.has(id)) continue;
              const path = join(skillSnapshotsRoot(layout), id);
              if (existsSync(path) && removeEntry('skill-snapshot', path)) report.skillSnapshotsRemoved.push(id);
            }
          }
        }

        report.bytesFreed += report.artifactBytesFreed;
        writeFileSync(
          report.auditPath,
          `${JSON.stringify(
            {
              format: cleanupFormat,
              completedAt,
              conversationId: plan.conversationId,
              generatedAt: plan.generatedAt,
              scanTruncated: plan.scanTruncated,
              report,
            },
            null,
            2,
          )}\n`,
          { mode: 0o600 },
        );
      });
    } catch (error) {
      addFailure('lease', layout.root, error);
      try {
        mkdirSync(auditDirectory, { recursive: true, mode: 0o700 });
        writeFileSync(report.auditPath, `${JSON.stringify({ format: cleanupFormat, completedAt, conversationId: plan.conversationId, report }, null, 2)}\n`, { mode: 0o600 });
      } catch {
        /* 审计写入失败不再向上抛出。 */
      }
    }
    return report;
  }

  return { plan, apply };
}
