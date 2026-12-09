import { existsSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, sep, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ConversationExecutionRepository, ConversationProviderSyncCheckpointRepository, ConversationRepository, ProjectRepository, AstraConversationRecord, AstraDatabase } from '@astra/storage';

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

/** 只读取官方目录的会话索引，不启动第二个写入者，也不读取正文。 */
export function readOfficialCodexProjectThreads(home: string, projects: ReturnType<ProjectRepository['list']>): OfficialThread[] {
  const recordsByPath = new Map<string, (typeof projects)[number] | null>();
  for (const project of projects) {
    const path = project.localPath && canonicalPath(project.localPath);
    if (path) recordsByPath.set(path, recordsByPath.has(path) ? null : project);
  }
  if (!recordsByPath.size) return [];
  const databasePath = join(home, 'state_5.sqlite');
  const sessions = canonicalPath(join(home, 'sessions'));
  if (!sessions || !existsSync(databasePath)) return [];

  const index = new DatabaseSync(databasePath, { readOnly: true, timeout: 200 });
  try {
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
    return result;
  } finally {
    index.close();
  }
}

interface DiscoveryOptions {
  home: string;
  db: Pick<AstraDatabase, 'transaction' | 'save'>;
  projects: Pick<ProjectRepository, 'list'>;
  conversations: Pick<ConversationRepository, 'create' | 'getRecordByProviderThreadId'>;
  execution: Pick<ConversationExecutionRepository, 'segmentByNativeSession' | 'createExecutionSnapshot' | 'attachExistingCodexThread'>;
  checkpoints: Pick<ConversationProviderSyncCheckpointRepository, 'initialize'>;
  publish(conversation: AstraConversationRecord): void;
  reportFailure(error: unknown): void;
}

/** 后台只创建原生 ID 绑定。首次打开会话沿用已有原生历史分页和实时补齐流程。 */
export function createOfficialCodexConversationDiscovery(options: DiscoveryOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  let closed = false;
  let lastFailure: string | undefined;

  async function refresh(): Promise<void> {
    const threads = readOfficialCodexProjectThreads(options.home, options.projects.list());
    const added = options.db.transaction(() => {
      const conversations: AstraConversationRecord[] = [];
      for (const thread of threads) {
        if (options.conversations.getRecordByProviderThreadId(thread.id) || options.execution.segmentByNativeSession(thread.id)) continue;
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
        conversations.push(conversation);
      }
      return conversations;
    });
    if (added.length === 0) return;
    await options.db.save();
    if (!closed) added.forEach(options.publish);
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
