import { createHash } from 'node:crypto';
import type { MessageAnalysis, MessageEdits, MessageEntry, MessageHistory, MessageInput, MessageThread } from '@astra/shared';
import type { AstraDatabasePort } from './databasePort.js';

const schema = [
  `CREATE TABLE IF NOT EXISTS message_assistant_threads (
    id TEXT PRIMARY KEY, profile TEXT NOT NULL, origin TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', project_id TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '', draft TEXT NOT NULL DEFAULT '', related_json TEXT NOT NULL DEFAULT '[]',
    latest INTEGER NOT NULL DEFAULT 0, last_sequence INTEGER NOT NULL DEFAULT 0,
    message_count INTEGER NOT NULL DEFAULT 0, has_direct INTEGER NOT NULL DEFAULT 0, has_mention INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS message_assistant_scope ON message_assistant_threads(profile,status)`,
  `CREATE TABLE IF NOT EXISTS message_assistant_entries (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES message_assistant_threads(id) ON DELETE CASCADE,
    receipt TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL, sender TEXT NOT NULL,
    conversation_id TEXT NOT NULL, kind TEXT NOT NULL, group_name TEXT NOT NULL, body TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS message_assistant_history ON message_assistant_entries(thread_id, created_at DESC, sequence DESC)`,
];

export function migrateMessageAssistant(db: AstraDatabasePort) {
  const id = '20261215_message_assistant_v1';
  const checksum = 'sha256:' + createHash('sha256').update(schema.join('\n')).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [id]);
    if (existing && existing.checksum !== checksum) throw new Error('消息助理迁移校验失败。');
    for (const sql of schema) db.execute(sql);
    if (!existing) db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [id, '新增个人消息会话、消息明细和去重索引', checksum, new Date().toISOString()]);
  });
}

const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const fields = 'd.state AS delivery,e.sequence,e.created_at AS createdAt,e.sender,e.conversation_id AS conversationId,e.kind,e.group_name AS "group"';

// 旧收件箱升级时保留所有历史和草稿，仅为当前消息版本保留一份建议。
export function migrateMessageAnalysis(db: AstraDatabasePort) {
  const sql = `CREATE TABLE IF NOT EXISTS message_assistant_analysis (
 thread_id TEXT PRIMARY KEY REFERENCES message_assistant_threads(id) ON DELETE CASCADE,
 last_sequence INTEGER NOT NULL, result_json TEXT NOT NULL)`;
  const migration = '20261215_message_analysis_v1';
  const checksum = 'sha256:' + createHash('sha256').update(sql).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing && existing.checksum !== checksum) throw new Error('消息分析迁移校验失败。');
    db.execute(sql);
    if (!existing) db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, '消息分析及建议回复', checksum, new Date().toISOString()]);
  });
}

// 来源身份只在后台使用。旧记录没有可核对的原消息 ID，仍可复制回复。
export function migrateMessageReplies(db: AstraDatabasePort) {
  const migration = '20261215_message_replies_v1';
  const statements = [
    'ALTER TABLE message_assistant_entries ADD COLUMN original_id TEXT',
    'ALTER TABLE message_assistant_entries ADD COLUMN sender_id TEXT',
    "ALTER TABLE message_assistant_threads ADD COLUMN library_id TEXT NOT NULL DEFAULT ''",
    `CREATE TABLE message_assistant_deliveries (
    sequence INTEGER PRIMARY KEY REFERENCES message_assistant_entries(sequence) ON DELETE CASCADE,
    request_id TEXT UNIQUE NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE message_assistant_style (
    sequence INTEGER PRIMARY KEY REFERENCES message_assistant_entries(sequence) ON DELETE CASCADE,
    profile TEXT NOT NULL, stats TEXT NOT NULL, learned_at INTEGER NOT NULL)`,
    'CREATE INDEX message_assistant_style_profile ON message_assistant_style(profile,learned_at DESC)',
  ];
  migrateReplyFields(db, migration, statements, '增加回复目标、知识库、发送回执和风格统计');
  migrateReplyFields(
    db,
    '20261215_message_contact_preferences_v1',
    ["ALTER TABLE message_assistant_threads ADD COLUMN reply_model TEXT NOT NULL DEFAULT ''", 'ALTER TABLE message_assistant_threads ADD COLUMN reply_style TEXT'],
    '按账号和发送人保存模型和回复风格',
  );
  // 回执改为关联独立的出站消息，保留历史请求号、投递状态和原来信。latest 始终指向最新来信。
  migrateReplyFields(
    db,
    '20261215_message_reply_history_v1',
    [
      'ALTER TABLE message_assistant_entries ADD COLUMN reply_to INTEGER REFERENCES message_assistant_entries(sequence) ON DELETE CASCADE',
      'CREATE INDEX message_assistant_replies ON message_assistant_entries(reply_to, sequence DESC) WHERE reply_to IS NOT NULL',
      `INSERT INTO message_assistant_entries(thread_id,receipt,created_at,sender,conversation_id,kind,group_name,body,reply_to)
      SELECT e.thread_id,'reply:'||d.request_id,max(e.created_at,d.created_at),e.sender,e.conversation_id,e.kind,e.group_name,'',e.sequence
      FROM message_assistant_deliveries d JOIN message_assistant_entries e ON d.sequence=e.sequence ORDER BY d.created_at,e.sequence`,
      "UPDATE message_assistant_deliveries SET sequence=(SELECT sequence FROM message_assistant_entries WHERE receipt='reply:'||message_assistant_deliveries.request_id)",
      `UPDATE message_assistant_threads SET message_count=(SELECT count(*) FROM message_assistant_entries WHERE thread_id=message_assistant_threads.id),
      last_sequence=(SELECT max(sequence) FROM message_assistant_entries WHERE thread_id=message_assistant_threads.id)
      WHERE id IN (SELECT thread_id FROM message_assistant_entries WHERE reply_to IS NOT NULL)`,
    ],
    '每条回复独立进入消息时间线，支持连续回复',
  );
}

function migrateReplyFields(db: AstraDatabasePort, migration: string, statements: string[], description: string) {
  const checksum = 'sha256:' + createHash('sha256').update(statements.join('\n')).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing) {
      if (existing.checksum !== checksum) throw new Error('消息回复迁移校验失败。');
      return;
    }
    for (const sql of statements) db.execute(sql);
    db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, description, checksum, new Date().toISOString()]);
  });
}

// DWS 的图片占位符包含账号内的资源标识。仅在读取时解析，旧消息无需重写。
const imageMarker = /\[图片消息\]\(mediaId=([^()\s]{1,2048})\)/gu;

function presentMessage<T extends { text: string }>(entry: T, origin: string): T & { imageParts?: string[] } {
  if (origin !== 'dingtalk' || !entry.text.includes('[图片消息](mediaId=')) return entry;
  const parts = entry.text.split(imageMarker);
  if (parts.length === 1) return entry;
  const imageParts = parts.filter((_part, index) => index % 2 === 0);
  return { ...entry, text: imageParts.join('[图片]'), imageParts };
}

export class MessageAssistantStore {
  constructor(private readonly db: AstraDatabasePort) {}

  pending(profile: string) {
    return this.db.get<{ n: number }>("SELECT count(*) AS n FROM message_assistant_threads WHERE profile=? AND status='pending'", [profile])?.n ?? 0;
  }

  list(profile: string, id?: string): MessageThread[] {
    return this.db
      .select<Omit<MessageThread, 'relatedIds' | 'analysis' | 'replyStyle'> & { styleJson: string | null; links: string; result: string | null }>(
        `SELECT t.reply_model AS replyModel, t.reply_style AS styleJson, t.library_id AS libraryId, (e.original_id IS NOT NULL AND e.sender_id IS NOT NULL) AS canReply,a.result_json AS result,t.id,t.origin,t.status,t.project_id AS projectId,t.notes,t.draft,t.related_json AS links,
      t.message_count AS count,t.has_direct AS hasDirect,t.has_mention AS hasMention,t.last_sequence AS lastSequence,e.body AS text,d.body AS sentReply,o.created_at AS repliedAt,${fields}
      FROM message_assistant_threads t JOIN message_assistant_entries e ON e.sequence=t.latest
      LEFT JOIN message_assistant_entries o ON o.sequence=(SELECT max(sequence) FROM message_assistant_entries WHERE reply_to=e.sequence)
      LEFT JOIN message_assistant_deliveries d ON d.sequence=o.sequence
      LEFT JOIN message_assistant_analysis a ON a.thread_id=t.id AND a.last_sequence=coalesce(o.sequence,t.latest)
      WHERE t.profile=? ${id ? 'AND t.id=?' : ''} ORDER BY coalesce(o.created_at,e.created_at) DESC, t.last_sequence DESC`,
        id ? [profile, id] : [profile],
      )
      .map(({ links, result, styleJson, ...row }) => ({
        replyStyle: styleJson ? (JSON.parse(styleJson) as MessageThread['replyStyle']) : null,
        ...presentMessage(row, row.origin),
        canReply: Boolean(row.canReply),
        analysis: result ? (JSON.parse(result) as MessageAnalysis) : null,
        relatedIds: JSON.parse(links) as string[],
        hasDirect: Boolean(row.hasDirect),
        hasMention: Boolean(row.hasMention),
      }));
  }

  /** 建议跟随按时间排序的最新消息，补入更早的历史不能使当前建议失效。 */
  saveAnalysis(thread: MessageThread, result: MessageAnalysis) {
    this.db.execute(
      'INSERT OR REPLACE INTO message_assistant_analysis(thread_id,last_sequence,result_json) SELECT id,coalesce((SELECT max(sequence) FROM message_assistant_entries WHERE reply_to=latest),latest),? FROM message_assistant_threads WHERE id=? AND latest=?',
      [JSON.stringify(result), thread.id, thread.sequence],
    );
  }

  history(profile: string, id: string, before?: number): MessageHistory {
    const rows = this.db.select<MessageEntry & { origin: string }>(
      `SELECT t.origin,coalesce(d.body,e.body) AS text,${fields} FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id LEFT JOIN message_assistant_deliveries d ON d.sequence=e.sequence
      WHERE t.profile=? AND t.id=? ${before ? 'AND (e.created_at,e.sequence)<(SELECT created_at,sequence FROM message_assistant_entries WHERE thread_id=? AND sequence=?)' : ''}
      ORDER BY e.created_at DESC,e.sequence DESC LIMIT 51`,
      before ? [profile, id, id, before] : [profile, id],
    );
    return {
      entries: rows
        .slice(0, 50)
        .reverse()
        .map(({ origin, ...entry }) => (entry.delivery ? entry : presentMessage(entry, origin))),
      more: rows.length > 50,
    };
  }

  /** 调用方在持久事务内先登记再投递。来信版本、草稿或目标变化时，不得追加。 */
  recordReply(item: MessageThread, requestId: string, state: 'local' | 'unknown') {
    const receipt = 'reply:' + requestId;
    const now = Date.now();
    this.db.execute(
      `INSERT INTO message_assistant_entries(thread_id,receipt,created_at,sender,conversation_id,kind,group_name,body,reply_to)
       SELECT t.id,?,max(e.created_at,?),e.sender,e.conversation_id,e.kind,e.group_name,'',e.sequence
       FROM message_assistant_threads t JOIN message_assistant_entries e ON e.sequence=t.latest
       WHERE t.id=? AND t.latest=? AND t.last_sequence=? AND t.draft=? AND t.origin=?`,
      [receipt, now, item.id, item.sequence, item.lastSequence, item.draft, state === 'local' ? 'manual' : 'dingtalk'],
    );
    const row = this.db.get<{ sequence: number }>('SELECT sequence FROM message_assistant_entries WHERE receipt=?', [receipt]);
    if (!row) throw new Error('来信或草稿已变更，请重新核对。');
    this.db.execute('INSERT INTO message_assistant_deliveries(sequence,request_id,state,body,created_at) VALUES(?,?,?,?,?)', [row.sequence, requestId, state, item.draft, now]);
    this.db.execute("UPDATE message_assistant_threads SET last_sequence=?,message_count=message_count+1,draft=CASE WHEN ? THEN '' ELSE draft END WHERE id=?", [row.sequence, Number(state === 'local'), item.id]);
    return row.sequence;
  }

  confirmReply(item: MessageThread, requestId: string) {
    this.db.execute("UPDATE message_assistant_deliveries SET state='sent' WHERE request_id=?", [requestId]);
    // 投递过程中如收到新来信，保留其待处理状态；不得清除另写的补充草稿。
    this.db.execute("UPDATE message_assistant_threads SET draft='',status=CASE WHEN latest=? THEN 'done' ELSE status END WHERE id=? AND draft=?", [item.sequence, item.id, item.draft]);
  }

  imageTarget(profile: string, id: string, sequence: number, index: number) {
    const row = this.db.get<{ body: string; messageId: string; conversationId: string }>(
      `SELECT e.body,e.original_id AS messageId,e.conversation_id AS conversationId FROM message_assistant_entries e JOIN message_assistant_threads t ON e.thread_id=t.id
       WHERE t.profile=? AND t.id=? AND t.origin='dingtalk' AND e.sequence=? AND e.original_id IS NOT NULL`,
      [profile, id, sequence],
    );
    if (!row?.messageId || !row.conversationId) return null;
    const resourceId = row.body.split(imageMarker)[index * 2 + 1];
    return resourceId ? { resourceId, messageId: row.messageId, conversationId: row.conversationId } : null;
  }

  /** 发送人决定会话，原始会话和消息标识决定去重。手动录入与真实钉钉身份互不合并。 */
  append(profile: string, input: MessageInput, source: { originalId?: string; origin: MessageThread['origin']; senderId: string; conversationId: string; messageId: string; createdAt: number }) {
    const { origin, senderId, conversationId, messageId, createdAt } = source;
    const id = digest(profile, origin, senderId);
    const receipt = digest(profile, origin, conversationId, messageId);
    return this.db.transaction(() => {
      if (this.db.get('SELECT 1 FROM message_assistant_entries WHERE receipt=?', [receipt])) {
        // 已有消息在补收时可恢复引用身份，必须同时匹配原会话、发送人和去重标识。
        if (origin === 'dingtalk' && source.originalId && !senderId.startsWith('direct:')) {
          this.db.execute('UPDATE message_assistant_entries SET original_id=?,sender_id=? WHERE receipt=? AND thread_id=? AND conversation_id=? AND original_id IS NULL', [source.originalId, senderId, receipt, id, conversationId]);
        }
        return null;
      }
      this.db.execute('INSERT OR IGNORE INTO message_assistant_threads(id,profile,origin) VALUES(?,?,?)', [id, profile, origin]);
      this.db.execute(`INSERT INTO message_assistant_entries(thread_id,receipt,created_at,sender,conversation_id,kind,group_name,body,original_id,sender_id) VALUES(?,?,?,?,?,?,?,?,?,?)`, [
        id,
        receipt,
        createdAt,
        input.sender,
        conversationId,
        input.kind,
        input.group,
        input.text,
        origin === 'dingtalk' && source.originalId ? source.originalId : null,
        origin === 'dingtalk' && !senderId.startsWith('direct:') ? senderId : null,
      ]);
      const sequence = this.db.get<{ sequence: number }>('SELECT sequence FROM message_assistant_entries WHERE receipt=?', [receipt])!.sequence;
      this.db.execute(
        `UPDATE message_assistant_threads SET
        latest=CASE WHEN ? >= coalesce((SELECT created_at FROM message_assistant_entries WHERE sequence=latest),0) THEN ? ELSE latest END,
        last_sequence=?,message_count=message_count+1,status=CASE WHEN ? >= coalesce((SELECT created_at FROM message_assistant_entries WHERE sequence=latest),0) THEN 'pending' ELSE status END,has_direct=max(has_direct,?),has_mention=max(has_mention,?)
        WHERE id=?`,
        [createdAt, sequence, sequence, createdAt, Number(input.kind === 'direct'), Number(input.kind === 'mention'), id],
      );
      return id;
    });
  }

  /** 仅写入实际编辑的字段。旧窗口不能把刚刚收到的消息标为已处理或整组删除。 */
  edit(profile: string, id: string, lastSequence: number, patch: Partial<MessageEdits> | null) {
    return this.db.transaction(() => {
      const thread = this.db.get<{ seq: number }>('SELECT last_sequence AS seq FROM message_assistant_threads WHERE profile=? AND id=?', [profile, id]);
      if (!thread || ((patch?.status !== undefined || !patch) && thread.seq !== lastSequence)) return false;
      if (!patch) {
        this.db.execute('DELETE FROM message_assistant_deliveries WHERE sequence IN (SELECT sequence FROM message_assistant_entries WHERE thread_id=?)', [id]);
        this.db.execute('DELETE FROM message_assistant_style WHERE sequence IN (SELECT sequence FROM message_assistant_entries WHERE thread_id=?)', [id]);
        this.db.execute('DELETE FROM message_assistant_analysis WHERE thread_id=?', [id]);
        this.db.execute('DELETE FROM message_assistant_entries WHERE thread_id=?', [id]);
        this.db.execute('DELETE FROM message_assistant_threads WHERE id=?', [id]);
        const linked = this.db.select<{ id: string; links: string }>('SELECT id,related_json AS links FROM message_assistant_threads WHERE profile=? AND instr(related_json,?)>0', [profile, id]);
        for (const row of linked) this.db.execute('UPDATE message_assistant_threads SET related_json=? WHERE id=?', [JSON.stringify((JSON.parse(row.links) as string[]).filter((value) => value !== id)), row.id]);
        return true;
      }
      if (patch.relatedIds?.some((other) => other === id || !this.db.get('SELECT 1 FROM message_assistant_threads WHERE profile=? AND id=?', [profile, other]))) return false;
      this.db.execute(
        `UPDATE message_assistant_threads SET library_id=coalesce(?,library_id),status=coalesce(?,status),project_id=coalesce(?,project_id),draft=coalesce(?,draft),notes=coalesce(?,notes),related_json=coalesce(?,related_json),
        reply_model=coalesce(?,reply_model),reply_style=CASE WHEN ? THEN ? ELSE reply_style END WHERE id=?`,
        [
          patch.libraryId ?? null,
          patch.status ?? null,
          patch.projectId ?? null,
          patch.draft ?? null,
          patch.notes ?? null,
          patch.relatedIds ? JSON.stringify(patch.relatedIds) : null,
          patch.replyModel ?? null,
          Number(patch.replyStyle !== undefined),
          patch.replyStyle ? JSON.stringify(patch.replyStyle) : null,
          id,
        ],
      );
      return true;
    });
  }
}
