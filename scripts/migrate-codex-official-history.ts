import { readdirSync, statSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readAndVerifyAstraDataRootIdentity, astraDataRootHostIdentity } from '../apps/desktop/src/main/dataRootIdentity.js';
import { acquireExecutionHostKernelLease } from '../apps/desktop/src/main/executionHostProtocol.js';
import { createCodexAppServerManager } from '../packages/ai-runtime/src/codexAppServerManager.js';
import { copyCodexThreadRollout } from '../packages/local-server/src/misplacedCodexThreadMigration.js';

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false }, relink: { type: 'boolean', default: false } } });
if (values.relink && !values.apply) throw new Error('--relink 仅用于已经通过官方读取验证的 --apply 迁移。');
const astraRoot = join(homedir(), '.astra');
const managed = join(astraRoot, 'providers', 'codex');
const official = join(homedir(), '.codex');
const commandPath = join(managed, 'packages', 'standalone', 'current', 'bin', 'codex');
const tables = ['thread_turns', 'thread_items', 'thread_history_projection_state', 'thread_realtime_items'] as const;
const rolloutBuckets = ['sessions', 'archived_sessions'] as const;
type Rollout = { bucket: (typeof rolloutBuckets)[number]; path: string };

/** 只选择 Astra 已绑定过的原生线程，包括更换运行时后封存的分段。 */
function readAstraThreadIds(): { ids: string[]; live: Set<string> } {
  const db = new DatabaseSync(join(astraRoot, 'data', 'astra.db'), { readOnly: true });
  try {
    const ids = db
      .prepare(
        `SELECT native_session_id AS id FROM conversation_runtime_segments WHERE runtime_kind='codex' AND native_session_id IS NOT NULL
      UNION SELECT provider_thread_id AS id FROM conversations WHERE agent_kind='codex' AND provider_thread_id IS NOT NULL`,
      )
      .all()
      .map((row) => String(row.id));
    const live = db
      .prepare(
        `WITH busy AS (
      SELECT conversation_id FROM conversation_submissions WHERE status IN ('queued','dispatching','active','paused','waiting')
    )
    SELECT native_session_id AS id FROM conversation_runtime_segments
      WHERE runtime_kind='codex' AND native_session_id IS NOT NULL AND conversation_id IN (SELECT conversation_id FROM busy)
    UNION SELECT provider_thread_id AS id FROM conversations
      WHERE agent_kind='codex' AND provider_thread_id IS NOT NULL AND id IN (SELECT conversation_id FROM busy)`,
      )
      .all()
      .map((row) => String(row.id));
    return { ids, live: new Set(live) };
  } finally {
    db.close();
  }
}

function indexRollouts(home: string): Map<string, Rollout | null> {
  const index = new Map<string, Rollout | null>();
  for (const bucket of rolloutBuckets) {
    const root = join(home, bucket);
    let entries: Dirent[];
    try {
      entries = readdirSync(root, { recursive: true, withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const id = /([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/u.exec(entry.name)?.[1];
      if (id) index.set(id, index.has(id) ? null : { bucket, path: join(entry.parentPath, entry.name) });
    }
  }
  return index;
}

function readOnlyUri(path: string): string {
  const url = pathToFileURL(path);
  url.searchParams.set('mode', 'ro');
  return url.href;
}

function assertCompatibleTable(db: DatabaseSync, target: 'main' | 'official_state', source: 'managed_history' | 'managed_state', table: string): string[] {
  const definition = (schema: string) => db.prepare(`SELECT sql FROM ${schema}.sqlite_master WHERE type='table' AND name=?`).get(table)?.sql;
  const targetSql = definition(target);
  if (typeof targetSql !== 'string' || targetSql !== definition(source)) throw new Error(`Codex 表结构不同 ${table}`);
  return db
    .prepare(`PRAGMA ${target}.table_info(${table})`)
    .all()
    .map((column) => String(column.name));
}

/** 只改原生路径，继续保留 Astra 的项目关联、执行状态和原有历史。 */
function relinkAstraPaths(paths: ReadonlyMap<string, string>): { conversations: number; segments: number } {
  const marker = readAndVerifyAstraDataRootIdentity(astraRoot);
  if (marker.profile !== 'production') throw new Error('正式 Astra 数据根校验失败');
  const lease = acquireExecutionHostKernelLease(astraRoot, astraDataRootHostIdentity(marker), 'probe');
  try {
    const db = new DatabaseSync(join(astraRoot, 'data', 'astra.db'), { timeout: 8_000 });
    try {
      db.exec('BEGIN IMMEDIATE');
      const bindConversation = db.prepare(`UPDATE conversations SET provider_thread_path=?, native_session_path=?
        WHERE agent_kind='codex' AND provider_thread_id=? AND (native_session_id IS NULL OR native_session_id=?)
        AND (provider_thread_path IS NOT ? OR native_session_path IS NOT ?)`);
      const bindSegment = db.prepare(`UPDATE conversation_runtime_segments SET native_session_path=?
        WHERE runtime_kind='codex' AND native_session_id=? AND native_session_path IS NOT ?`);
      let conversations = 0;
      let segments = 0;
      for (const [id, path] of paths) {
        conversations += Number(bindConversation.run(path, path, id, id, path, path).changes);
        segments += Number(bindSegment.run(path, id, path).changes);
      }
      db.exec('COMMIT');
      return { conversations, segments };
    } finally {
      db.close();
    }
  } finally {
    lease.close();
  }
}

const { ids, live } = readAstraThreadIds();
const sources = indexRollouts(managed);
const targets = indexRollouts(official);
const candidates = ids.flatMap((id) => {
  const source = sources.get(id);
  const target = targets.get(id);
  if (live.has(id) || !source || target === null || (target && target.bucket !== source.bucket)) return [];
  return [{ id, source, target }];
});
const report = {
  discovered: ids.length,
  candidates: candidates.length,
  missingSource: ids.filter((id) => !sources.has(id) && !targets.has(id)).length,
  active: live.size,
  copied: 0,
  verifiedExisting: 0,
  officialOnly: ids.filter((id) => targets.has(id) && !sources.has(id)).length,
  verified: 0,
  skipped: 0,
};
if (!values.apply) {
  console.log(JSON.stringify(report));
} else {
  const db = new DatabaseSync(join(official, 'thread_history_1.sqlite'), { timeout: 8_000 });
  const manager = createCodexAppServerManager({ codexHome: official, lightweightGeneration: true });
  const verifiedPaths = new Map<string, string>();
  const providerConfirmedPaths = new Map<string, string>();
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.prepare('ATTACH DATABASE ? AS managed_history').run(readOnlyUri(join(managed, 'thread_history_1.sqlite')));
    db.prepare('ATTACH DATABASE ? AS managed_state').run(readOnlyUri(join(managed, 'state_5.sqlite')));
    db.prepare('ATTACH DATABASE ? AS official_state').run(join(official, 'state_5.sqlite'));
    for (const table of tables) assertCompatibleTable(db, 'main', 'managed_history', table);
    const threadColumns = assertCompatibleTable(db, 'official_state', 'managed_state', 'threads');
    const selectThreadColumns = threadColumns.map((column) => (column === 'rollout_path' ? '?' : ['project_id', 'thread_section_id', 'section_position', 'section_entered_at_ms'].includes(column) ? 'NULL' : column)).join(',');
    const selectThread = db.prepare('SELECT rollout_path, history_mode, archived FROM managed_state.threads WHERE id=?');
    const getTarget = db.prepare('SELECT rollout_path, history_mode, archived FROM official_state.threads WHERE id=?');
    const getCursor = db.prepare('SELECT next_rollout_byte_offset FROM managed_history.thread_history_projection_state WHERE thread_id=?');
    const insertThread = db.prepare(`INSERT INTO official_state.threads (${threadColumns.join(',')}) SELECT ${selectThreadColumns} FROM managed_state.threads WHERE id=?`);
    for (const { id, source, target } of candidates) {
      try {
        const original = selectThread.get(id);
        if (!original || original.archived !== Number(source.bucket === 'archived_sessions')) throw new Error('源线程缺少有效的官方索引');
        const cursor = getCursor.get(id)?.next_rollout_byte_offset;
        if (original.history_mode === 'paginated' && (typeof cursor !== 'number' || cursor > statSync(source.path).size)) throw new Error('分页历史与原生文件不一致');
        const existing = getTarget.get(id);
        if (existing && (!target || existing.rollout_path !== target.path || existing.archived !== original.archived || existing.history_mode !== original.history_mode)) throw new Error('官方库中存在冲突会话');
        const copied = await copyCodexThreadRollout({ sourcePath: source.path, sourceRoot: join(managed, source.bucket), targetRoot: join(official, source.bucket), providerThreadId: id });
        db.exec('BEGIN IMMEDIATE');
        try {
          const current = getTarget.get(id);
          if (current && (current.rollout_path !== copied.targetPath || current.history_mode !== original.history_mode || current.archived !== original.archived)) throw new Error('复制期间官方索引发生变化');
          for (const table of tables) {
            const total = db.prepare(`SELECT count(*) AS count FROM main.${table} WHERE thread_id=?`).get(id)?.count;
            if (total) {
              const difference = db
                .prepare(
                  `SELECT 1 FROM (SELECT * FROM main.${table} WHERE thread_id=? EXCEPT SELECT * FROM managed_history.${table} WHERE thread_id=?)
                UNION ALL SELECT 1 FROM (SELECT * FROM managed_history.${table} WHERE thread_id=? EXCEPT SELECT * FROM main.${table} WHERE thread_id=?) LIMIT 1`,
                )
                .get(id, id, id, id);
              if (difference) throw new Error('已存在的官方分页历史与源不同');
            } else {
              db.prepare(`INSERT INTO main.${table} SELECT * FROM managed_history.${table} WHERE thread_id=?`).run(id);
            }
          }
          if (!current) insertThread.run(copied.targetPath, id);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        verifiedPaths.set(id, copied.targetPath);
        if (copied.result === 'copied') report.copied++;
        else report.verifiedExisting++;
      } catch (error) {
        console.warn(error instanceof Error ? error.message : String(error));
        report.skipped++;
      }
    }
  } finally {
    db.close();
  }
  try {
    await manager.ensureReady({ commandPath });
    for (const [threadId, path] of verifiedPaths) {
      try {
        const native = await manager.readThread({ threadId, includeTurns: false });
        if (native.id !== threadId || native.path !== path) throw new Error('官方 app-server 返回了不同的会话路径');
        await manager.listThreadTurns({ threadId, limit: 1, itemsView: 'summary' });
        providerConfirmedPaths.set(threadId, path);
        report.verified++;
      } catch {
        report.skipped++;
      }
    }
  } finally {
    await manager.close();
  }
  const relinked = values.relink ? relinkAstraPaths(providerConfirmedPaths) : undefined;
  console.log(JSON.stringify({ ...report, ...(relinked ? { relinked } : {}) }));
  if (report.skipped || report.verified !== verifiedPaths.size) process.exitCode = 1;
}
