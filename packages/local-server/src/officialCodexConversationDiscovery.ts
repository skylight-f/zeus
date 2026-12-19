import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ConversationExecutionRepository, ConversationProviderSyncCheckpointRepository, ConversationRepository, ProjectRepository, AstraConversationRecord, AstraDatabase } from '@astra/storage';
import type { CodexThreadBinding } from './codexNativeConversationContracts.js';

interface OfficialThread {
  id: string;
  path: string;
  model: string;
  title: string;
  createdAt: string;
  projectId: string;
  projectRoot: string;
}

const nativeThreadId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function canonicalPath(path: string): string | null {
  if (!isAbsolute(path)) return null;
  try {
    return realpathSync(path);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

/** 仅 ENOENT 能佐证删除。单个文件权限不足时保留绑定，其他会话仍可正常同步。 */
function rolloutMissing(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** 项目、标题、来源和文件过滤只用于新增。删除必须单独按原始线程身份核对。 */
function readThreadChanges(index: DatabaseSync, sessions: string, options: Pick<DiscoveryOptions, 'home' | 'managedHome' | 'execution' | 'conversations'>) {
  const lookup = index.prepare('SELECT archived, rollout_path FROM threads WHERE id = ?');
  // 索引重建期间缺行没有删除含义。旧版没有回填进度时仍可接纳明确的归档。
  const hasBackfill = index.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='backfill_state'").get();
  const complete = hasBackfill && index.prepare("SELECT 1 FROM backfill_state WHERE id=1 AND status='complete' AND EXISTS (SELECT 1 FROM threads)").get();
  const archiveRoot = canonicalPath(join(options.home, 'archived_sessions'));
  const managedHome = options.managedHome && canonicalPath(options.managedHome);
  const removed: CodexThreadBinding[] = [];
  const restored: (CodexThreadBinding & { activeThreadPath: string })[] = [];
  for (const conversation of options.conversations.listProviderThreadPathCandidates()) {
    if (conversation.agentKind !== 'codex' || conversation.providerState === 'closed' || conversation.providerState === 'failed') continue;
    const { providerThreadId, providerThreadPath } = conversation;
    if (conversation.workItemId || conversation.originKind !== 'ordinary' || conversation.listingScope !== 'ordinary') continue;
    if (!providerThreadId || !nativeThreadId.test(providerThreadId) || !providerThreadPath || !isAbsolute(providerThreadPath)) continue;
    const filename = basename(providerThreadPath);
    if (!filename.endsWith(`${providerThreadId}.jsonl`)) continue;
    const row = lookup.get(providerThreadId);
    if (conversation.archived) {
      // 仅恢复原来的官方线程，不接管其他目录中的同名文件，也不在后台获取写锁。
      if (conversation.providerState !== 'archived' || row?.archived !== 0 || typeof row.rollout_path !== 'string') continue;
      const activeThreadPath = canonicalPath(row.rollout_path);
      if (!activeThreadPath?.startsWith(sessions + sep) || basename(activeThreadPath) !== filename) continue;
      if (providerThreadPath !== activeThreadPath && (!archiveRoot || providerThreadPath !== join(archiveRoot, filename) || !rolloutMissing(providerThreadPath))) continue;
      const segment = options.execution.segmentByNativeSession(providerThreadId, conversation.id);
      if (segment?.state !== 'current' || segment.runtimeKind !== 'codex' || (segment.nativeSessionPath !== activeThreadPath && segment.nativeSessionPath !== providerThreadPath)) continue;
      restored.push({ conversationId: conversation.id, providerThreadId, activeThreadPath });
      continue;
    }
    if (row ? row.archived !== 1 : !complete) continue;
    const segment = options.execution.segmentByNativeSession(providerThreadId, conversation.id);
    if (segment?.state !== 'current' || segment.runtimeKind !== 'codex') continue;
    // Astra 创建的分段仍保留首次提交身份。仅凭官方索引、归档文件和原始路径三者一致接纳跨端归档。
    if (row && archiveRoot && typeof row.rollout_path === 'string') {
      const archivedThreadPath = canonicalPath(row.rollout_path);
      if (
        archivedThreadPath === join(archiveRoot, filename) &&
        segment.nativeSessionPath &&
        [segment.nativeSessionPath, providerThreadPath].every((path) => path === archivedThreadPath || (resolve(path).startsWith(sessions + sep) && basename(path) === filename && rolloutMissing(path)))
      ) {
        removed.push({ conversationId: conversation.id, providerThreadId, archivedThreadPath });
        continue;
      }
    }
    if (!resolve(providerThreadPath).startsWith(sessions + sep) || segment.nativeSessionPath !== providerThreadPath) continue;
    if (!row && !rolloutMissing(providerThreadPath)) continue;
    // 自建线程迁移后可能仍有受管副本。必须同时排除活动文件、归档文件和受管副本，才接纳完整索引中的缺行。
    if (segment.provisionalForSubmissionId) {
      if (row || !managedHome || !rolloutMissing(join(options.home, 'archived_sessions', filename))) continue;
      if (!rolloutMissing(join(managedHome, 'sessions', relative(sessions, providerThreadPath))) || !rolloutMissing(join(managedHome, 'archived_sessions', filename))) continue;
    }
    removed.push({ conversationId: conversation.id, providerThreadId });
  }
  return { removed, restored };
}

/** 只读取官方目录的会话索引，不启动第二个写入者，也不读取正文。 */
export function readOfficialCodexProjectThreads(home: string, projects: ReturnType<ProjectRepository['list']>): OfficialThread[] {
  return readOfficialCodexIndex(home, projects)?.threads ?? [];
}

function readOfficialCodexIndex(home: string, projects: ReturnType<ProjectRepository['list']>, options?: DiscoveryOptions) {
  const recordsByPath = new Map<string, (typeof projects)[number] | null>();
  for (const project of projects) {
    const path = project.localPath && canonicalPath(project.localPath);
    if (path) recordsByPath.set(path, recordsByPath.has(path) ? null : project);
  }
  if (!recordsByPath.size) return;
  const databasePath = join(home, 'state_5.sqlite');
  const sessions = canonicalPath(join(home, 'sessions'));
  if (!sessions || !existsSync(databasePath)) return;

  const index = new DatabaseSync(databasePath, { readOnly: true, timeout: 200 });
  try {
    index.exec('BEGIN');
    const rows = index
      .prepare(
        `SELECT id, rollout_path, cwd, title, name, model, created_at
        FROM threads WHERE archived=0 AND source IN ('cli', 'vscode', 'exec', 'appServer')
          AND (thread_source IS NULL OR thread_source='user')
          AND lower(coalesce(originator,'')) NOT IN ('astra','astra')
        ORDER BY created_at, id`,
      )
      .all();
    const result: OfficialThread[] = [];
    const workspaces = new Map<string, string | null>();
    for (const row of rows) {
      if (typeof row.cwd !== 'string' || typeof row.id !== 'string' || !nativeThreadId.test(row.id) || typeof row.model !== 'string' || !row.model.trim() || typeof row.rollout_path !== 'string') continue;
      if (!workspaces.has(row.cwd)) workspaces.set(row.cwd, canonicalPath(row.cwd));
      const cwd = workspaces.get(row.cwd);
      if (!cwd) continue;
      const project = recordsByPath.get(cwd);
      if (!project?.localPath) continue;
      const path = canonicalPath(row.rollout_path);
      if (!path?.startsWith(sessions + sep) || !basename(path).endsWith(`${row.id}.jsonl`)) continue;
      const title = [row.name, row.title].find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim();
      const createdAt = typeof row.created_at === 'number' ? new Date(row.created_at * 1000) : null;
      if (!title || !createdAt || !Number.isFinite(createdAt.getTime())) continue;
      result.push({ id: row.id, path, model: row.model.trim(), title, createdAt: createdAt.toISOString(), projectId: project.id, projectRoot: resolve(project.localPath) });
    }
    return { threads: result, ...(options ? readThreadChanges(index, sessions, options) : { removed: [], restored: [] }) };
  } finally {
    index.close();
  }
}

interface DiscoveryOptions {
  managedHome?: string;
  home: string;
  db: Pick<AstraDatabase, 'transaction' | 'save'>;
  projects: Pick<ProjectRepository, 'list'>;
  conversations: Pick<ConversationRepository, 'create' | 'getRecordByProviderThreadId' | 'listProviderThreadPathCandidates'>;
  execution: Pick<ConversationExecutionRepository, 'segmentByNativeSession' | 'createExecutionSnapshot' | 'attachExistingCodexThread'>;
  checkpoints: Pick<ConversationProviderSyncCheckpointRepository, 'initialize'>;
  restoreAvailableThread(input: CodexThreadBinding & { activeThreadPath: string }): Promise<void>;
  archiveRemovedThread(input: CodexThreadBinding): Promise<void>;
  publish(conversation: AstraConversationRecord): void;
  reportFailure(error: unknown): void;
}

/** 扫描同时补齐新增绑定与离线期间错过的归档、删除。正文仍在首次打开时按需加载。 */
export function createOfficialCodexConversationDiscovery(options: DiscoveryOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  let closed = false;
  let lastFailure: string | undefined;

  function attachThreads(threads: OfficialThread[]) {
    return options.db.transaction(() =>
      threads.map((thread) => {
        const conversation = options.conversations.create({
          projectId: thread.projectId,
          title: thread.title,
          createdAt: thread.createdAt,
          transportKind: 'codex_native',
          providerId: 'codex',
          providerThreadId: thread.id,
          providerThreadPath: thread.path,
          providerModel: thread.model,
          providerState: 'ready',
          providerProtocolVersion: 'app-server',
          modelSourceId: 'codex',
          permissionMode: 'read-only',
        });
        const snapshot = options.execution.createExecutionSnapshot({
          conversationId: conversation.id,
          runtimeKind: 'codex',
          credentialSlotId: 'codex-managed-account',
          endpointIdentity: 'codex://managed-account',
          protocolFamily: 'openai_responses',
          modelId: thread.model,
          permissionMode: 'read-only',
          collaborationMode: 'default',
          createdAt: thread.createdAt,
          workspaceIdentity: { projectId: thread.projectId, taskId: null, workspaceId: null, environmentId: null, executionRoot: thread.projectRoot },
        });
        options.execution.attachExistingCodexThread({
          conversationId: conversation.id,
          executionSnapshotId: snapshot.id,
          threadId: thread.id,
          path: thread.path,
          model: thread.model,
          createdAt: thread.createdAt,
        });
        // 未导入任何正文，首次读取应从原生历史起点开始。
        options.checkpoints.initialize({ conversationId: conversation.id, providerThreadId: thread.id, baselineTurnId: null, timestamp: thread.createdAt });
        return conversation;
      }),
    );
  }

  async function refresh(): Promise<void> {
    const snapshot = readOfficialCodexIndex(options.home, options.projects.list(), options);
    if (!snapshot) return;
    const { threads, removed } = snapshot;
    // 周期扫描无新增时不占用本地写事务。已归档的绑定也不能重复导入。
    const unbound = threads.filter((thread) => !options.conversations.getRecordByProviderThreadId(thread.id) && !options.execution.segmentByNativeSession(thread.id));
    if (unbound.length) {
      const added = attachThreads(unbound);
      await options.db.save();
      if (!closed) added.forEach(options.publish);
    }
    for (const restoration of snapshot.restored) {
      if (closed) return;
      await options.restoreAvailableThread(restoration);
    }
    for (const removal of removed) {
      if (closed) return;
      await options.archiveRemovedThread(removal);
    }
  }

  function schedule(delay: number) {
    timer = setTimeout(() => {
      pending = refresh()
        .then(() => {
          lastFailure = undefined;
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          if (message !== lastFailure) options.reportFailure(error);
          lastFailure = message;
        })
        .finally(() => {
          if (!closed) schedule(30_000);
        });
    }, delay);
    timer.unref();
  }

  return {
    start() {
      if (!closed && !timer) schedule(0);
    },
    async close() {
      closed = true;
      clearTimeout(timer);
      await pending;
    },
  };
}
