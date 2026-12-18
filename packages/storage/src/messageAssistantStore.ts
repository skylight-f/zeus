import { createHash } from 'node:crypto';
import { isPlaceholderGroupName } from '@astra/shared';
import type {
  MessageAnalysis,
  MessageAutomationAction,
  MessageAutomationQueryItem,
  MessageAutomationQueryResult,
  MessageAutomationRecord,
  MessageAutomationStatus,
  MessageDraftImage,
  MessageEdits,
  MessageEntry,
  MessageHistory,
  MessageInput,
  MessageThread,
  DingTalkContact,
} from '@astra/shared';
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
// 合并后的发起会话仍保留空白锚点；单独识别它以便时间线显示“已建立会话”而不是空白来信。
const outboundAnchorSql = "e.reply_to IS NULL AND e.original_id IS NULL AND e.body='' AND e.kind='direct' AND e.sender_id IS NOT NULL AND t.origin IN ('dingtalk','outbound')";
const ignoredServiceThreadSql = `EXISTS (SELECT 1 FROM message_assistant_entries x WHERE x.thread_id=t.id AND x.reply_to IS NULL
  AND ((x.kind='direct' AND (trim(x.sender) LIKE 'AI听记%' OR trim(x.sender) IN ('钉钉电话','钉钉通话')))
    OR (x.kind='mention' AND (trim(x.group_name) LIKE 'AI听记%' OR trim(x.group_name) IN ('钉钉电话','钉钉通话')))))`;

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

/** 自动执行记录独立于消息投递；同一来信同一规则同一动作只执行一次。 */
export function migrateMessageAutomations(db: AstraDatabasePort) {
  const sql = `CREATE TABLE IF NOT EXISTS message_assistant_automations (
    id TEXT PRIMARY KEY,
    profile TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES message_assistant_threads(id) ON DELETE CASCADE,
    incoming_sequence INTEGER NOT NULL REFERENCES message_assistant_entries(sequence) ON DELETE CASCADE,
    rule_id TEXT NOT NULL,
    rule_name TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    status TEXT NOT NULL,
    request_id TEXT NOT NULL DEFAULT '',
    base_id TEXT NOT NULL DEFAULT '',
    table_id TEXT NOT NULL DEFAULT '',
    table_name TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL DEFAULT '',
    result TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(incoming_sequence, rule_id, action)
  )`;
  const migration = '20261216_message_automations_v1';
  const checksum = 'sha256:' + createHash('sha256').update(sql).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing && existing.checksum !== checksum) throw new Error('消息自动执行迁移校验失败。');
    db.execute(sql);
    db.execute('CREATE INDEX IF NOT EXISTS message_assistant_automations_scope ON message_assistant_automations(profile,thread_id,incoming_sequence)');
    if (!existing) db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, '消息助理自动执行记录', checksum, new Date().toISOString()]);
  });
  // 同一规则可配置多个执行动作，唯一键改为动作 ID，旧记录按 action 类型回填。
  const v2Sql = [
    `CREATE TABLE message_assistant_automations_next (
      id TEXT PRIMARY KEY,
      profile TEXT NOT NULL,
      thread_id TEXT NOT NULL REFERENCES message_assistant_threads(id) ON DELETE CASCADE,
      incoming_sequence INTEGER NOT NULL REFERENCES message_assistant_entries(sequence) ON DELETE CASCADE,
      rule_id TEXT NOT NULL,
      action_id TEXT NOT NULL,
      rule_name TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      request_id TEXT NOT NULL DEFAULT '',
      base_id TEXT NOT NULL DEFAULT '',
      table_id TEXT NOT NULL DEFAULT '',
      table_name TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '',
      result TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(incoming_sequence, rule_id, action_id)
    )`,
    `INSERT INTO message_assistant_automations_next(id,profile,thread_id,incoming_sequence,rule_id,action_id,rule_name,action,status,request_id,base_id,table_id,table_name,payload,result,error,created_at,updated_at)
     SELECT id,profile,thread_id,incoming_sequence,rule_id,CASE WHEN action='' THEN 'legacy' ELSE action END,rule_name,action,status,request_id,base_id,table_id,table_name,payload,result,error,created_at,updated_at
     FROM message_assistant_automations`,
    'DROP TABLE message_assistant_automations',
    'ALTER TABLE message_assistant_automations_next RENAME TO message_assistant_automations',
    'CREATE INDEX IF NOT EXISTS message_assistant_automations_scope ON message_assistant_automations(profile,thread_id,incoming_sequence)',
  ];
  const migrationV2 = '20261217_message_automation_actions_v1';
  const checksumV2 = 'sha256:' + createHash('sha256').update(v2Sql.join('\n')).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migrationV2]);
    if (existing && existing.checksum !== checksumV2) throw new Error('消息自动化动作迁移校验失败。');
    if (existing) return;
    for (const statement of v2Sql) db.execute(statement);
    db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migrationV2, '支持同一自动化配置多个执行动作', checksumV2, new Date().toISOString()]);
  });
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

function refreshMessageThread(db: AstraDatabasePort, id: string) {
  const top = db.get<{ sequence: number }>('SELECT sequence FROM message_assistant_entries WHERE thread_id=? ORDER BY created_at DESC, sequence DESC LIMIT 1', [id]);
  if (!top) return;
  const stats = db.get<{ last: number; count: number; direct: number; mention: number }>(
    "SELECT max(sequence) AS last,count(*) AS count,coalesce(max(kind='direct'),0) AS direct,coalesce(max(kind='mention'),0) AS mention FROM message_assistant_entries WHERE thread_id=?",
    [id],
  );
  db.execute('UPDATE message_assistant_threads SET latest=?,last_sequence=?,message_count=?,has_direct=?,has_mention=? WHERE id=?', [
    top.sequence,
    stats?.last ?? top.sequence,
    stats?.count ?? 1,
    stats?.direct ?? 0,
    stats?.mention ?? 0,
    id,
  ]);
}

function replaceThreadLinks(db: AstraDatabasePort, from: string, to: string) {
  if (from === to) return;
  const rows = db.select<{ id: string; related_json: string }>('SELECT id,related_json FROM message_assistant_threads WHERE instr(related_json, ?) > 0', [from]);
  for (const row of rows) {
    let links: unknown;
    try {
      links = JSON.parse(row.related_json);
    } catch {
      continue;
    }
    if (!Array.isArray(links) || !links.includes(from)) continue;
    db.execute('UPDATE message_assistant_threads SET related_json=? WHERE id=?', [JSON.stringify(links.map((value) => (value === from ? to : value))), row.id]);
  }
}

const migratedThreadColumns = 'id,profile,origin,status,project_id,notes,draft,related_json,latest,last_sequence,message_count,has_direct,has_mention,library_id,reply_model,reply_style';
const copiedThreadColumns = 'profile,origin,status,project_id,notes,draft,related_json,latest,last_sequence,message_count,has_direct,has_mention,library_id,reply_model,reply_style';

/** 状态简化为已读/未读：升级时存量会话一律视为已读，避免旧待办状态出现在新界面。 */
export function migrateMessageReadStatus(db: AstraDatabasePort) {
  const migration = '20261216_message_read_status_v1';
  const sql = "UPDATE message_assistant_threads SET status='read'";
  const checksum = 'sha256:' + createHash('sha256').update(sql).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing) {
      if (existing.checksum !== checksum) throw new Error('消息已读状态迁移校验失败。');
      return;
    }
    db.execute(sql);
    db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, '存量消息状态迁移为已读', checksum, new Date().toISOString()]);
  });
}

/** 本地回复草稿附带的图片；文件由调用方保存，数据库只记录元信息与受管文件名。 */
export function migrateMessageDraftImages(db: AstraDatabasePort) {
  const migration = '20261216_message_draft_images_v1';
  const statements = [
    `CREATE TABLE IF NOT EXISTS message_assistant_draft_images (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT UNIQUE NOT NULL,
    thread_id TEXT NOT NULL REFERENCES message_assistant_threads(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    file_name TEXT UNIQUE NOT NULL,
    created_at INTEGER NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS message_assistant_draft_images_thread ON message_assistant_draft_images(thread_id,sequence)',
  ];
  migrateReplyFields(db, migration, statements, '增加回复草稿图片附件');
}

/** 分析结果归属到具体消息，同一会话中多条消息可分别保留与处理。 */
export function migrateMessageEntryAnalysis(db: AstraDatabasePort) {
  const migration = '20261216_message_entry_analysis_v1';
  const statements = [
    'ALTER TABLE message_assistant_entries ADD COLUMN analysis_json TEXT',
    `UPDATE message_assistant_entries SET analysis_json=(
      SELECT a.result_json FROM message_assistant_analysis a
      WHERE a.thread_id=message_assistant_entries.thread_id AND a.last_sequence=message_assistant_entries.sequence
    ) WHERE EXISTS (
      SELECT 1 FROM message_assistant_analysis a
      WHERE a.thread_id=message_assistant_entries.thread_id AND a.last_sequence=message_assistant_entries.sequence
    )`,
  ];
  migrateReplyFields(db, migration, statements, '消息分析归属到具体消息');
}

/** 分析只归属来信；发出去的消息不参与是否需要处理的判断。 */
export function migrateMessageIncomingAnalysis(db: AstraDatabasePort) {
  const migration = '20261217_message_incoming_analysis_v1';
  const statements = [
    `UPDATE message_assistant_entries SET analysis_json=(
      SELECT c.analysis_json FROM message_assistant_entries c JOIN message_assistant_deliveries d ON d.sequence=c.sequence
      WHERE c.reply_to=message_assistant_entries.sequence AND c.analysis_json IS NOT NULL ORDER BY c.sequence DESC LIMIT 1
    ) WHERE reply_to IS NULL AND analysis_json IS NULL AND EXISTS (
      SELECT 1 FROM message_assistant_entries c JOIN message_assistant_deliveries d ON d.sequence=c.sequence
      WHERE c.reply_to=message_assistant_entries.sequence AND c.analysis_json IS NOT NULL
    )`,
    `UPDATE message_assistant_entries SET analysis_json=NULL
     WHERE reply_to IS NOT NULL AND analysis_json IS NOT NULL
       AND EXISTS (SELECT 1 FROM message_assistant_deliveries d WHERE d.sequence=message_assistant_entries.sequence)`,
  ];
  migrateReplyFields(db, migration, statements, '送出的消息不保留处理分析');
}

/** 群聊按会话归集：旧版本按发送人建会话，升级时把群聊消息拆到对应群会话，私聊和其它字段保持不变。 */
export function migrateMessageGroupThreads(db: AstraDatabasePort) {
  const migration = '20261215_message_group_threads_v1';
  const checksum = 'sha256:' + createHash('sha256').update(migration).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing) {
      if (existing.checksum !== checksum) throw new Error('消息助理群聊会话迁移校验失败。');
      return;
    }
    const threads = db.select<{ id: string; profile: string; origin: string }>('SELECT id,profile,origin FROM message_assistant_threads');
    for (const thread of threads) {
      const entries = db.select<{ sequence: number; kind: string; conversationId: string }>('SELECT sequence,kind,conversation_id AS conversationId FROM message_assistant_entries WHERE thread_id=? ORDER BY created_at DESC, sequence DESC', [
        thread.id,
      ]);
      const mentions = entries.filter((entry) => entry.kind === 'mention');
      if (!mentions.length) continue;
      const hasDirect = entries.some((entry) => entry.kind !== 'mention');
      const conversations = [...new Set(mentions.map((entry) => entry.conversationId))];
      // 没有私聊的旧群聊线程把会话级状态（草稿、备注、状态等）交给最新消息所属的群会话。
      const carry = hasDirect ? '' : mentions[0]!.conversationId;
      for (const conversationId of conversations) {
        const nextId = digest(thread.profile, thread.origin, 'group', conversationId);
        if (nextId === thread.id) continue;
        if (!db.get('SELECT 1 FROM message_assistant_threads WHERE id=?', [nextId])) {
          if (conversationId === carry) {
            db.execute(`INSERT INTO message_assistant_threads(${migratedThreadColumns}) SELECT ?,${copiedThreadColumns} FROM message_assistant_threads WHERE id=?`, [nextId, thread.id]);
          } else {
            db.execute('INSERT INTO message_assistant_threads(id,profile,origin) VALUES(?,?,?)', [nextId, thread.profile, thread.origin]);
          }
        }
        db.execute('UPDATE message_assistant_entries SET thread_id=? WHERE thread_id=? AND kind=? AND conversation_id=?', [nextId, thread.id, 'mention', conversationId]);
        refreshMessageThread(db, nextId);
      }
      if (hasDirect) {
        refreshMessageThread(db, thread.id);
      } else {
        const carryId = digest(thread.profile, thread.origin, 'group', carry);
        if (carryId !== thread.id) {
          db.execute('UPDATE OR IGNORE message_assistant_analysis SET thread_id=? WHERE thread_id=?', [carryId, thread.id]);
          replaceThreadLinks(db, thread.id, carryId);
          db.execute('DELETE FROM message_assistant_analysis WHERE thread_id=?', [thread.id]);
          db.execute('DELETE FROM message_assistant_threads WHERE id=?', [thread.id]);
        }
      }
    }
    db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, '群聊消息按群会话归集', checksum, new Date().toISOString()]);
  });
}

/** 补回已转换自发消息的原始正文，供图片定位与新消息内容保持一致。 */
export function restoreSelfMessageBodies(db: AstraDatabasePort) {
  const migration = '20261216_message_self_body_v1';
  const checksum = 'sha256:' + createHash('sha256').update(migration).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing) {
      if (existing.checksum !== checksum) throw new Error('消息助理自发消息正文迁移校验失败。');
      return;
    }
    db.execute(
      `UPDATE message_assistant_entries SET body=coalesce((SELECT d.body FROM message_assistant_deliveries d WHERE d.sequence=message_assistant_entries.sequence),body)
       WHERE body='' AND original_id IS NOT NULL AND EXISTS (SELECT 1 FROM message_assistant_deliveries d WHERE d.sequence=message_assistant_entries.sequence AND d.body<>'')`,
    );
    db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, '保留自发消息原始正文以支持图片查看', checksum, new Date().toISOString()]);
  });
}

/** 本地发送成功后钉钉会把同一条消息作为自发消息回显；合并历史重复记录，保留本地回复与投递回执。 */
export function mergeSelfMessageEchoes(db: AstraDatabasePort) {
  const migration = '20261216_message_echo_merge_v1';
  const checksum = 'sha256:' + createHash('sha256').update(migration).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing) {
      if (existing.checksum !== checksum) throw new Error('消息助理回显合并迁移校验失败。');
      return;
    }
    const normalize = (body: string) => body.trim().replace(/\r\n?/g, '\n');
    const echoes = db.select<{ sequence: number; threadId: string; receipt: string; body: string; originalId: string | null; createdAt: number }>(
      `SELECT e.sequence,e.thread_id AS threadId,e.receipt,e.body,e.original_id AS originalId,e.created_at AS createdAt
       FROM message_assistant_entries e JOIN message_assistant_deliveries d ON d.sequence=e.sequence
       WHERE e.reply_to IS NOT NULL AND e.original_id IS NOT NULL AND d.request_id LIKE 'dingtalk:%' AND e.body<>''
       ORDER BY e.created_at,e.sequence`,
    );
    const affected = new Set<string>();
    for (const echo of echoes) {
      const replies = db.select<{ sequence: number; body: string }>(
        `SELECT e.sequence,d.body FROM message_assistant_entries e JOIN message_assistant_deliveries d ON d.sequence=e.sequence
         WHERE e.thread_id=? AND e.reply_to IS NOT NULL AND e.original_id IS NULL AND d.request_id NOT LIKE 'dingtalk:%'
         AND d.state IN ('sent','unknown') AND abs(e.created_at-?)<=300000
         ORDER BY abs(e.created_at-?)`,
        [echo.threadId, echo.createdAt, echo.createdAt],
      );
      const match = replies.find((reply) => normalize(reply.body) === normalize(echo.body));
      if (!match) continue;
      // 先删回显再改写回执，避免 receipt 唯一索引冲突。
      db.execute('DELETE FROM message_assistant_entries WHERE sequence=?', [echo.sequence]);
      db.execute('UPDATE message_assistant_entries SET receipt=?,original_id=? WHERE sequence=?', [echo.receipt, echo.originalId, match.sequence]);
      db.execute("UPDATE message_assistant_deliveries SET state='sent' WHERE sequence=? AND state='unknown'", [match.sequence]);
      db.execute('UPDATE message_assistant_analysis SET last_sequence=? WHERE thread_id=? AND last_sequence=?', [match.sequence, echo.threadId, echo.sequence]);
      affected.add(echo.threadId);
    }
    for (const id of affected) refreshMessageThread(db, id);
    db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, '合并本地回复与钉钉自发回显', checksum, new Date().toISOString()]);
  });
}

/** 旧版本把用户自己发出的单聊消息也当成来信，按发送人（自己）单独成会话；把它们并回对应联系人会话。 */
export function reclassifySelfMessageDirections(db: AstraDatabasePort) {
  const migration = '20261216_message_self_direction_v1';
  const checksum = 'sha256:' + createHash('sha256').update(migration).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing) {
      if (existing.checksum !== checksum) throw new Error('消息助理自发消息方向迁移校验失败。');
      return;
    }
    const affected = new Set<string>();
    const profiles = db.select<{ profile: string }>("SELECT DISTINCT profile FROM message_assistant_threads WHERE origin='dingtalk'");
    for (const { profile } of profiles) {
      // 同一发送人在多个单聊会话里出现，只能是当前账号自己；普通联系人只存在于自己的单聊会话。
      const selfIds = db
        .select<{ senderId: string }>(
          `SELECT e.sender_id AS senderId FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id
           WHERE t.profile=? AND t.origin='dingtalk' AND e.kind='direct' AND e.sender_id IS NOT NULL AND e.reply_to IS NULL AND e.original_id IS NOT NULL
           GROUP BY e.sender_id HAVING count(DISTINCT e.conversation_id)>1`,
          [profile],
        )
        .map((row) => row.senderId);
      for (const selfId of selfIds) {
        const rows = db.select<{ sequence: number; threadId: string; receipt: string; createdAt: number; conversationId: string; body: string; kind: string; sender: string; groupName: string }>(
          `SELECT e.sequence,e.thread_id AS threadId,e.receipt,e.created_at AS createdAt,e.conversation_id AS conversationId,e.body,e.kind,e.sender,e.group_name AS groupName
           FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id
           WHERE t.profile=? AND t.origin='dingtalk' AND e.sender_id=? AND e.reply_to IS NULL AND e.original_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM message_assistant_deliveries d WHERE d.sequence=e.sequence)
           ORDER BY e.created_at,e.sequence`,
          [profile, selfId],
        );
        for (const row of rows) {
          const target =
            row.kind === 'direct'
              ? db.get<{ id: string }>(
                  `SELECT t.id FROM message_assistant_threads t JOIN message_assistant_entries e ON e.thread_id=t.id
                   WHERE t.profile=? AND t.origin='dingtalk' AND e.kind='direct' AND e.conversation_id=? AND e.sender_id IS NOT NULL AND e.sender_id<>? AND t.id<>?
                   ORDER BY e.created_at DESC LIMIT 1`,
                  [profile, row.conversationId, selfId, row.threadId],
                )
              : db.get<{ id: string }>('SELECT id FROM message_assistant_threads WHERE profile=? AND origin=? AND id=? AND id<>?', [profile, 'dingtalk', digest(profile, 'dingtalk', 'group', row.conversationId), row.threadId]);
          if (!target) continue;
          const previous = db.get<{ sequence: number }>(
            `SELECT e.sequence FROM message_assistant_entries e
             WHERE e.thread_id=? AND e.reply_to IS NULL AND e.original_id IS NOT NULL AND e.sender_id IS NOT NULL AND e.sender_id<>? AND e.created_at<=?
             AND NOT EXISTS (SELECT 1 FROM message_assistant_deliveries d WHERE d.sequence=e.sequence)
             ORDER BY e.created_at DESC, e.sequence DESC LIMIT 1`,
            [target.id, selfId, row.createdAt],
          );
          db.execute('UPDATE message_assistant_entries SET thread_id=?,reply_to=? WHERE sequence=?', [target.id, previous?.sequence ?? null, row.sequence]);
          db.execute("INSERT OR IGNORE INTO message_assistant_deliveries(sequence,request_id,state,body,created_at) VALUES(?,?,'sent',?,?)", [row.sequence, 'dingtalk:' + row.receipt, row.body, row.createdAt]);
          affected.add(row.threadId);
          affected.add(target.id);
        }
      }
    }
    for (const id of affected) {
      const exists = db.get<{ id: string }>('SELECT id FROM message_assistant_threads WHERE id=?', [id]);
      if (!exists) continue;
      const latest = db.get<{ sequence: number }>(
        `SELECT e.sequence FROM message_assistant_entries e
         WHERE e.thread_id=? AND e.reply_to IS NULL AND NOT EXISTS (SELECT 1 FROM message_assistant_deliveries d WHERE d.sequence=e.sequence)
         ORDER BY e.created_at DESC, e.sequence DESC LIMIT 1`,
        [id],
      );
      const stats = db.get<{ count: number; direct: number; mention: number; last: number }>(
        "SELECT count(*) AS count,coalesce(max(kind='direct'),0) AS direct,coalesce(max(kind='mention'),0) AS mention,coalesce(max(sequence),0) AS last FROM message_assistant_entries WHERE thread_id=?",
        [id],
      );
      if (!stats?.count) {
        db.execute('DELETE FROM message_assistant_threads WHERE id=?', [id]);
        continue;
      }
      db.execute('UPDATE message_assistant_threads SET latest=?,last_sequence=?,message_count=?,has_direct=?,has_mention=? WHERE id=?', [latest?.sequence ?? stats.last, stats.last, stats.count, stats.direct, stats.mention, id]);
    }
    db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, '区分自己发出的消息并归入联系人会话', checksum, new Date().toISOString()]);
  });
}

/** 主动发起的会话曾单独成会话，和同一联系人的钉钉来信分裂成两条；合并到来信会话。 */
export function mergeMessageOutboundThreads(db: AstraDatabasePort) {
  const migration = '20261216_message_outbound_merge_v1';
  const checksum = 'sha256:' + createHash('sha256').update(migration).digest('hex');
  db.transaction(() => {
    const existing = db.get<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE migration_id=?', [migration]);
    if (existing) {
      if (existing.checksum !== checksum) throw new Error('消息助理会话合并迁移校验失败。');
      return;
    }
    const outbound = db.select<{ id: string; profile: string; draft: string }>("SELECT id,profile,draft FROM message_assistant_threads WHERE origin='outbound'");
    for (const thread of outbound) {
      const anchor = db.get<{ senderId: string }>('SELECT sender_id AS senderId FROM message_assistant_entries WHERE thread_id=? AND reply_to IS NULL AND sender_id IS NOT NULL ORDER BY sequence LIMIT 1', [thread.id]);
      if (!anchor?.senderId) continue;
      const target = db.get<{ id: string }>(
        `SELECT t.id FROM message_assistant_threads t JOIN message_assistant_entries e ON e.thread_id=t.id
         WHERE t.profile=? AND t.origin='dingtalk' AND e.kind='direct' AND e.sender_id=? AND e.reply_to IS NULL
         ORDER BY e.created_at DESC LIMIT 1`,
        [thread.profile, anchor.senderId],
      );
      if (!target || target.id === thread.id) continue;
      // 已有草稿不覆盖，避免丢失用户正在写的内容。
      db.execute('UPDATE message_assistant_threads SET draft=? WHERE id=? AND draft=?', [thread.draft, target.id, '']);
      db.execute('UPDATE message_assistant_entries SET thread_id=? WHERE thread_id=?', [target.id, thread.id]);
      db.execute('UPDATE OR IGNORE message_assistant_analysis SET thread_id=? WHERE thread_id=?', [target.id, thread.id]);
      db.execute('DELETE FROM message_assistant_analysis WHERE thread_id=?', [thread.id]);
      replaceThreadLinks(db, thread.id, target.id);
      const stats = db.get<{ count: number; direct: number; mention: number; last: number }>(
        "SELECT count(*) AS count,coalesce(max(kind='direct'),0) AS direct,coalesce(max(kind='mention'),0) AS mention,coalesce(max(sequence),0) AS last FROM message_assistant_entries WHERE thread_id=?",
        [target.id],
      );
      db.execute('UPDATE message_assistant_threads SET message_count=?,has_direct=?,has_mention=?,last_sequence=? WHERE id=?', [stats?.count ?? 0, stats?.direct ?? 0, stats?.mention ?? 0, stats?.last ?? 0, target.id]);
      db.execute('DELETE FROM message_assistant_threads WHERE id=?', [thread.id]);
    }
    db.execute('INSERT INTO schema_migrations(migration_id,description,checksum,applied_at) VALUES(?,?,?,?)', [migration, '合并主动发起会话与同一联系人的钉钉会话', checksum, new Date().toISOString()]);
  });
}

// DWS 的图片占位符包含账号内的资源标识。仅在读取时解析，旧消息无需重写。
const imageMarker = /\[图片消息\]\(mediaId=([^()\s]{1,2048})\)/gu;

function parseAnalysis(value: string | null | undefined): MessageAnalysis | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as MessageAnalysis;
  } catch {
    return null;
  }
}

function presentMessage<T extends { text: string }>(entry: T, origin: string): T & { imageParts?: string[] } {
  if (origin === 'manual' || !entry.text.includes('[图片消息](mediaId=')) return entry;
  const parts = entry.text.split(imageMarker);
  if (parts.length === 1) return entry;
  const imageParts = parts.filter((_part, index) => index % 2 === 0);
  return { ...entry, text: imageParts.join('[图片]'), imageParts };
}

export class MessageAssistantStore {
  constructor(private readonly db: AstraDatabasePort) {}

  unread(profile: string) {
    return this.db.get<{ n: number }>(`SELECT count(*) AS n FROM message_assistant_threads t WHERE t.profile=? AND t.status='unread' AND NOT (t.origin='dingtalk' AND ${ignoredServiceThreadSql})`, [profile])?.n ?? 0;
  }

  /** 补齐群聊消息的真实群名；返回是否改写了已有记录。 */
  updateGroupName(profile: string, conversationId: string, name: string) {
    const count =
      this.db.get<{ n: number }>(
        `SELECT count(*) AS n FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id
         WHERE t.profile=? AND t.origin='dingtalk' AND e.kind='mention' AND e.conversation_id=? AND e.group_name<>?`,
        [profile, conversationId, name],
      )?.n ?? 0;
    if (!count) return false;
    this.db.execute(
      `UPDATE message_assistant_entries SET group_name=?
       WHERE kind='mention' AND conversation_id=? AND thread_id IN (SELECT id FROM message_assistant_threads WHERE profile=? AND origin='dingtalk')`,
      [name, conversationId, profile],
    );
    return true;
  }

  /** 仍未解析出真实群名的群聊会话，供后台补齐。 */
  placeholderGroupConversations(profile: string) {
    return this.db.select<{ conversationId: string }>(
      `SELECT DISTINCT e.conversation_id AS conversationId FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id
       WHERE t.profile=? AND t.origin='dingtalk' AND e.kind='mention' AND (e.group_name='' OR e.group_name='群聊' OR e.group_name LIKE '群聊 · %')`,
      [profile],
    );
  }

  list(profile: string, id?: string): MessageThread[] {
    return this.db
      .select<Omit<MessageThread, 'relatedIds' | 'analysis' | 'replyStyle' | 'todoCount' | 'latestTodoIntent'> & { styleJson: string | null; links: string; incomingAnalysis: string | null; outgoingSequence: number | null }>(
        `SELECT t.reply_model AS replyModel, t.reply_style AS styleJson, t.library_id AS libraryId, ((e.original_id IS NOT NULL AND e.sender_id IS NOT NULL) OR (t.origin='outbound' AND e.sender_id IS NOT NULL)) AS canReply,
      e.analysis_json AS incomingAnalysis,o.sequence AS outgoingSequence,
      coalesce((SELECT max(a.updated_at) FROM message_assistant_automations a WHERE a.thread_id=t.id),0) AS automationUpdatedAt,
      t.id,t.origin,t.status,t.project_id AS projectId,t.notes,t.draft,t.related_json AS links,
      t.message_count AS count,t.has_direct AS hasDirect,t.has_mention AS hasMention,t.last_sequence AS lastSequence,e.body AS text,d.body AS sentReply,o.created_at AS repliedAt,${fields}
      FROM message_assistant_threads t JOIN message_assistant_entries e ON e.sequence=t.latest
      LEFT JOIN message_assistant_entries o ON o.sequence=(SELECT max(sequence) FROM message_assistant_entries WHERE reply_to=e.sequence)
      LEFT JOIN message_assistant_deliveries d ON d.sequence=o.sequence
      WHERE t.profile=? AND NOT (t.origin='dingtalk' AND ${ignoredServiceThreadSql}) ${id ? 'AND t.id=?' : ''} ORDER BY coalesce(o.created_at,e.created_at) DESC, t.last_sequence DESC`,
        id ? [profile, id] : [profile],
      )
      .map(({ links, incomingAnalysis, outgoingSequence, styleJson, ...row }) => {
        const analysis = parseAnalysis(incomingAnalysis);
        // 已发送回复之前生成的建议不再展示；引用消息重新生成后保留新建议。
        const visible = analysis && (outgoingSequence == null || (analysis.updatedAt ?? 0) > (row.repliedAt ?? 0)) ? analysis : null;
        const todo = this.todoSummary(row.id);
        return {
          replyStyle: styleJson ? (JSON.parse(styleJson) as MessageThread['replyStyle']) : null,
          ...presentMessage(row, row.origin),
          canReply: Boolean(row.canReply),
          analysis: visible,
          todoCount: todo.todoCount,
          latestTodoIntent: todo.latestTodoIntent,
          relatedIds: JSON.parse(links) as string[],
          hasDirect: Boolean(row.hasDirect),
          hasMention: Boolean(row.hasMention),
          draftImages: this.draftImages(row.id),
        };
      });
  }

  private todoSummary(threadId: string) {
    const rows = this.db.select<{ analysisJson: string }>(
      `SELECT e.analysis_json AS analysisJson FROM message_assistant_entries e
       LEFT JOIN message_assistant_deliveries d ON d.sequence=e.sequence
       WHERE e.thread_id=? AND e.analysis_json IS NOT NULL AND e.reply_to IS NULL AND d.sequence IS NULL
       ORDER BY e.sequence DESC`,
      [threadId],
    );
    let todoCount = 0;
    let latestTodoIntent: string | null = null;
    for (const row of rows) {
      const analysis = parseAnalysis(row.analysisJson);
      if (!analysis || analysis.priority === 'ignore') continue;
      todoCount += 1;
      if (latestTodoIntent === null && analysis.intent) latestTodoIntent = analysis.intent;
    }
    return { todoCount, latestTodoIntent };
  }

  draftImages(threadId: string): MessageDraftImage[] {
    return this.db.select<MessageDraftImage>('SELECT id,name,mime,size FROM message_assistant_draft_images WHERE thread_id=? ORDER BY sequence', [threadId]);
  }

  /** 发送与预览需要受管文件名；只返回当前账号会话里的附件。 */
  draftImageFiles(profile: string, threadId: string): (MessageDraftImage & { fileName: string })[] {
    return this.db.select<MessageDraftImage & { fileName: string }>(
      `SELECT i.id,i.name,i.mime,i.size,i.file_name AS fileName FROM message_assistant_draft_images i
       JOIN message_assistant_threads t ON t.id=i.thread_id WHERE t.profile=? AND i.thread_id=? ORDER BY i.sequence`,
      [profile, threadId],
    );
  }

  findDraftImage(profile: string, threadId: string, imageId: string): (MessageDraftImage & { fileName: string }) | undefined {
    return this.db.get<MessageDraftImage & { fileName: string }>(
      `SELECT i.id,i.name,i.mime,i.size,i.file_name AS fileName FROM message_assistant_draft_images i
       JOIN message_assistant_threads t ON t.id=i.thread_id WHERE t.profile=? AND i.thread_id=? AND i.id=?`,
      [profile, threadId, imageId],
    );
  }

  addDraftImage(threadId: string, image: MessageDraftImage & { fileName: string }) {
    this.db.execute('INSERT INTO message_assistant_draft_images(id,thread_id,name,mime,size,file_name,created_at) VALUES(?,?,?,?,?,?,?)', [image.id, threadId, image.name, image.mime, image.size, image.fileName, Date.now()]);
    return { id: image.id, name: image.name, mime: image.mime, size: image.size } satisfies MessageDraftImage;
  }

  removeDraftImage(profile: string, threadId: string, imageId: string): string | null {
    const image = this.findDraftImage(profile, threadId, imageId);
    if (!image) return null;
    this.db.execute('DELETE FROM message_assistant_draft_images WHERE thread_id=? AND id=?', [threadId, imageId]);
    return image.fileName;
  }

  deleteDraftImages(threadId: string, imageIds?: readonly string[]): string[] {
    const rows = imageIds
      ? imageIds.length
        ? this.db.select<{ fileName: string }>(`SELECT file_name AS fileName FROM message_assistant_draft_images WHERE thread_id=? AND id IN (${imageIds.map(() => '?').join(',')})`, [threadId, ...imageIds])
        : []
      : this.db.select<{ fileName: string }>('SELECT file_name AS fileName FROM message_assistant_draft_images WHERE thread_id=?', [threadId]);
    if (imageIds) {
      if (imageIds.length) this.db.execute(`DELETE FROM message_assistant_draft_images WHERE thread_id=? AND id IN (${imageIds.map(() => '?').join(',')})`, [threadId, ...imageIds]);
    } else {
      this.db.execute('DELETE FROM message_assistant_draft_images WHERE thread_id=?', [threadId]);
    }
    return rows.map((row) => row.fileName);
  }

  /** 建议跟随当前轮次消息；补入更早的历史不能使当前建议失效。 */
  saveAnalysis(thread: MessageThread, result: MessageAnalysis) {
    this.db.execute('UPDATE message_assistant_entries SET analysis_json=? WHERE thread_id=? AND sequence=? AND reply_to IS NULL', [JSON.stringify({ ...result, updatedAt: Date.now() }), thread.id, thread.sequence]);
  }

  /** 读取单条来信（含图片分段），供按引用消息重新分析时使用。 */
  entry(profile: string, id: string, sequence: number): MessageEntry | null {
    const row = this.db.get<MessageEntry & { origin: string; analysisJson: string | null }>(
      `SELECT CASE WHEN ${outboundAnchorSql} THEN 'outbound' ELSE t.origin END AS origin,coalesce(d.body,e.body) AS text,e.analysis_json AS analysisJson,${fields}
       FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id
       LEFT JOIN message_assistant_deliveries d ON d.sequence=e.sequence
       WHERE t.profile=? AND t.id=? AND e.sequence=? AND e.reply_to IS NULL`,
      [profile, id, sequence],
    );
    if (!row) return null;
    const { origin, analysisJson, ...entry } = row;
    return { ...presentMessage(entry, origin), analysis: parseAnalysis(analysisJson), origin: origin as MessageEntry['origin'] };
  }

  /** 当前轮次分析的归属消息；用于判断是否需要取消正在进行的分析。 */
  analysisTarget(profile: string, id: string) {
    return this.db.get<{ sequence: number }>('SELECT latest AS sequence FROM message_assistant_threads WHERE profile=? AND id=?', [profile, id])?.sequence ?? null;
  }

  /** 人工覆盖单条消息的分析优先级；保留原文和建议正文，新分析仍可再次更新。 */
  setAnalysisPriority(profile: string, id: string, sequence: number, priority: MessageAnalysis['priority']): MessageAnalysis | null {
    return this.db.transaction(() => {
      const row = this.db.get<{ analysisJson: string | null }>(
        `SELECT e.analysis_json AS analysisJson FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id
         WHERE t.profile=? AND t.id=? AND e.sequence=?`,
        [profile, id, sequence],
      );
      const analysis = parseAnalysis(row?.analysisJson);
      if (!analysis || typeof analysis.intent !== 'string' || typeof analysis.reply !== 'string' || !['important', 'normal', 'ignore'].includes(analysis.priority)) return null;
      const next = { ...analysis, priority };
      this.db.execute('UPDATE message_assistant_entries SET analysis_json=? WHERE sequence=?', [JSON.stringify(next), sequence]);
      return next;
    });
  }

  history(profile: string, id: string, before?: number): MessageHistory {
    const rows = this.db.select<MessageEntry & { origin: string; analysisJson: string | null }>(
      `SELECT CASE WHEN ${outboundAnchorSql} THEN 'outbound' ELSE t.origin END AS origin,coalesce(d.body,e.body) AS text,e.analysis_json AS analysisJson,${fields} FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id LEFT JOIN message_assistant_deliveries d ON d.sequence=e.sequence
      WHERE t.profile=? AND t.id=? ${before ? 'AND (e.created_at,e.sequence)<(SELECT created_at,sequence FROM message_assistant_entries WHERE thread_id=? AND sequence=?)' : ''}
      ORDER BY e.created_at DESC,e.sequence DESC LIMIT 51`,
      before ? [profile, id, id, before] : [profile, id],
    );
    return {
      entries: rows
        .slice(0, 50)
        .reverse()
        .map(({ origin, analysisJson, ...entry }) => ({
          ...presentMessage(entry, origin),
          analysis: parseAnalysis(analysisJson),
          origin: origin as MessageEntry['origin'],
        })),
      more: rows.length > 50,
      automations: this.automations(profile, id),
    };
  }

  automations(profile: string, threadId: string): MessageAutomationRecord[] {
    return this.db
      .select<{
        id: string;
        threadId: string;
        sequence: number;
        ruleId: string;
        ruleName: string;
        action: MessageAutomationAction;
        status: MessageAutomationStatus;
        requestId: string;
        baseId: string;
        tableId: string;
        tableName: string;
        payload: string;
        result: string;
        error: string;
        createdAt: number;
        updatedAt: number;
      }>(
        `SELECT id,thread_id AS threadId,incoming_sequence AS sequence,rule_id AS ruleId,rule_name AS ruleName,action,status,request_id AS requestId,
         base_id AS baseId,table_id AS tableId,table_name AS tableName,payload,result,error,created_at AS createdAt,updated_at AS updatedAt
         FROM message_assistant_automations WHERE profile=? AND thread_id=? ORDER BY incoming_sequence,created_at,id`,
        [profile, threadId],
      )
      .map((row) => ({ ...row }));
  }

  pendingAutomations(): (MessageAutomationRecord & { profile: string })[] {
    return this.db
      .select<{
        id: string;
        profile: string;
        threadId: string;
        sequence: number;
        ruleId: string;
        ruleName: string;
        action: MessageAutomationAction;
        status: MessageAutomationStatus;
        requestId: string;
        baseId: string;
        tableId: string;
        tableName: string;
        payload: string;
        result: string;
        error: string;
        createdAt: number;
        updatedAt: number;
      }>(
        `SELECT id,profile,thread_id AS threadId,incoming_sequence AS sequence,rule_id AS ruleId,rule_name AS ruleName,action,status,request_id AS requestId,
         base_id AS baseId,table_id AS tableId,table_name AS tableName,payload,result,error,created_at AS createdAt,updated_at AS updatedAt
         FROM message_assistant_automations WHERE action='table_record' AND status IN ('pending','unknown') ORDER BY created_at`,
      )
      .map((row) => ({ ...row }));
  }

  /** 调用方在耐久事务内先占位，确保同一来信同一规则同一动作不会重复执行。 */
  createAutomation(input: {
    id: string;
    profile: string;
    threadId: string;
    sequence: number;
    ruleId: string;
    actionId: string;
    ruleName: string;
    action: MessageAutomationAction;
    status: MessageAutomationStatus;
    requestId?: string;
    baseId?: string;
    tableId?: string;
    tableName?: string;
    payload?: string;
    error?: string;
  }): MessageAutomationRecord | null {
    const existing = this.db.get<{ id: string }>('SELECT id FROM message_assistant_automations WHERE incoming_sequence=? AND rule_id=? AND action_id=?', [input.sequence, input.ruleId, input.actionId]);
    if (existing) return null;
    const now = Date.now();
    this.db.execute(
      `INSERT INTO message_assistant_automations(id,profile,thread_id,incoming_sequence,rule_id,action_id,rule_name,action,status,request_id,base_id,table_id,table_name,payload,result,error,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'',?,?,?)`,
      [
        input.id,
        input.profile,
        input.threadId,
        input.sequence,
        input.ruleId,
        input.actionId,
        input.ruleName,
        input.action,
        input.status,
        input.requestId ?? '',
        input.baseId ?? '',
        input.tableId ?? '',
        input.tableName ?? '',
        input.payload ?? '',
        input.error ?? '',
        now,
        now,
      ],
    );
    return (
      this.db.get<MessageAutomationRecord>(
        `SELECT id,thread_id AS threadId,incoming_sequence AS sequence,rule_id AS ruleId,rule_name AS ruleName,action,status,request_id AS requestId,
       base_id AS baseId,table_id AS tableId,table_name AS tableName,payload,result,error,created_at AS createdAt,updated_at AS updatedAt
       FROM message_assistant_automations WHERE id=?`,
        [input.id],
      ) ?? null
    );
  }

  updateAutomation(id: string, patch: { status?: MessageAutomationStatus; requestId?: string; payload?: string; result?: string; error?: string }) {
    this.db.execute(
      `UPDATE message_assistant_automations SET
       status=coalesce(?,status),request_id=CASE WHEN ? THEN ? ELSE request_id END,
       payload=CASE WHEN ? THEN ? ELSE payload END,result=CASE WHEN ? THEN ? ELSE result END,
       error=CASE WHEN ? THEN ? ELSE error END,updated_at=? WHERE id=?`,
      [
        patch.status ?? null,
        Number(patch.requestId !== undefined),
        patch.requestId ?? '',
        Number(patch.payload !== undefined),
        patch.payload ?? '',
        Number(patch.result !== undefined),
        patch.result ?? '',
        Number(patch.error !== undefined),
        patch.error ?? '',
        Date.now(),
        id,
      ],
    );
  }

  /** 跨会话查询自动化执行记录，按时间倒序返回并支持关键词、状态和动作筛选。 */
  queryAutomations(profile: string, options: { query?: string; status?: MessageAutomationStatus | 'all'; action?: MessageAutomationAction | 'all'; limit?: number } = {}): MessageAutomationQueryResult {
    const limit = Math.max(1, Math.min(200, Math.round(options.limit ?? 100)));
    const where: string[] = ['a.profile=?'];
    const params: (string | number)[] = [profile];
    const status = options.status ?? 'all';
    if (status !== 'all') {
      where.push('a.status=?');
      params.push(status);
    }
    const action = options.action ?? 'all';
    if (action !== 'all') {
      where.push('a.action=?');
      params.push(action);
    }
    const query = (options.query ?? '').trim().toLowerCase();
    if (query) {
      where.push(`(instr(lower(e.sender),?)>0 OR instr(lower(e.body),?)>0 OR instr(lower(a.rule_name),?)>0 OR instr(lower(a.table_name),?)>0 OR instr(lower(a.payload),?)>0 OR instr(lower(a.error),?)>0)`);
      params.push(query, query, query, query, query, query);
    }
    const clause = where.join(' AND ');
    const total = this.db.get<{ n: number }>(`SELECT count(*) AS n FROM message_assistant_automations a JOIN message_assistant_entries e ON e.sequence=a.incoming_sequence WHERE ${clause}`, params)?.n ?? 0;
    const items = this.db
      .select<MessageAutomationQueryItem>(
        `SELECT a.id,a.thread_id AS threadId,a.incoming_sequence AS sequence,a.rule_id AS ruleId,a.rule_name AS ruleName,a.action,a.status,
         a.request_id AS requestId,a.base_id AS baseId,a.table_id AS tableId,a.table_name AS tableName,a.payload,a.result,a.error,
         a.created_at AS createdAt,a.updated_at AS updatedAt,coalesce(e.sender,'') AS sender,coalesce(e.body,'') AS messageText
         FROM message_assistant_automations a JOIN message_assistant_entries e ON e.sequence=a.incoming_sequence
         WHERE ${clause} ORDER BY a.created_at DESC,a.id DESC LIMIT ?`,
        [...params, limit],
      )
      .map((row) => ({ ...row }));
    return { items, total, limit };
  }

  /** 同一会话冷却按自动化分开计时，只看自动执行，不把用户手动发出的消息算入。 */
  lastAutomationAt(threadId: string, ruleId?: string): number | null {
    return (
      this.db.get<{ last: number | null }>(
        `SELECT max(created_at) AS last FROM message_assistant_automations WHERE thread_id=? ${ruleId ? 'AND rule_id=?' : ''} AND status IN ('planned','pending','succeeded','unknown','dry_run')`,
        ruleId ? [threadId, ruleId] : [threadId],
      )?.last ?? null
    );
  }

  findAutomation(sequence: number, ruleId: string, actionId: string) {
    return this.db.get<{ id: string; status: MessageAutomationStatus }>('SELECT id,status FROM message_assistant_automations WHERE incoming_sequence=? AND rule_id=? AND action_id=?', [sequence, ruleId, actionId]);
  }

  /**
   * 主动发起会话：只为真实收件人登记一条锚点消息，不产生任何出站回执。
   * 同一联系人只保留一个会话：已有钉钉来信会话时直接复用，自己的消息不再单独成会话。
   */
  openOutboundThread(profile: string, contact: Pick<DingTalkContact, 'name' | 'userId' | 'openDingTalkId'>, draft: string) {
    const openId = contact.openDingTalkId;
    const existing = this.db.get<{ id: string }>(
      `SELECT t.id FROM message_assistant_threads t JOIN message_assistant_entries e ON e.thread_id=t.id
       WHERE t.profile=? AND t.origin IN ('dingtalk','outbound') AND e.kind='direct' AND e.sender_id=? AND e.reply_to IS NULL
       ORDER BY (t.origin='dingtalk') DESC, e.created_at DESC LIMIT 1`,
      [profile, openId],
    );
    if (existing) {
      // 仅在还没有回复时覆盖草稿，避免打断在途发送。
      this.db.execute('UPDATE message_assistant_threads SET draft=? WHERE id=? AND NOT EXISTS (SELECT 1 FROM message_assistant_entries WHERE thread_id=? AND reply_to IS NOT NULL)', [draft, existing.id, existing.id]);
      return existing.id;
    }
    const id = digest(profile, 'outbound', openId);
    const receipt = digest(profile, 'outbound', 'anchor', openId);
    const now = Date.now();
    this.db.execute('INSERT INTO message_assistant_threads(id,profile,origin,status,draft) VALUES(?,?,?,?,?)', [id, profile, 'outbound', 'read', draft]);
    this.db.execute(
      `INSERT INTO message_assistant_entries(thread_id,receipt,created_at,sender,conversation_id,kind,group_name,body,original_id,sender_id)
       VALUES(?,?,?,?,?,?,?,?,NULL,?)`,
      [id, receipt, now, contact.name, openId, 'direct', '', '', openId],
    );
    const sequence = this.db.get<{ sequence: number }>('SELECT sequence FROM message_assistant_entries WHERE receipt=?', [receipt])!.sequence;
    this.db.execute('UPDATE message_assistant_threads SET latest=?,last_sequence=?,message_count=1,has_direct=1 WHERE id=?', [sequence, sequence, id]);
    return id;
  }

  /** 调用方在持久事务内先登记再投递。来信版本、草稿或目标变化时，不得追加。 */
  recordReply(item: MessageThread, requestId: string, state: 'local' | 'unknown', body = item.draft) {
    const receipt = 'reply:' + requestId;
    const now = Date.now();
    this.db.execute(
      `INSERT INTO message_assistant_entries(thread_id,receipt,created_at,sender,conversation_id,kind,group_name,body,reply_to)
       SELECT t.id,?,max(e.created_at,?),e.sender,e.conversation_id,e.kind,e.group_name,'',e.sequence
       FROM message_assistant_threads t JOIN message_assistant_entries e ON e.sequence=t.latest
       WHERE t.id=? AND t.latest=? AND t.last_sequence=? AND t.draft=? AND ${state === 'local' ? "t.origin='manual'" : "t.origin IN ('dingtalk','outbound')"}`,
      [receipt, now, item.id, item.sequence, item.lastSequence, item.draft],
    );
    const row = this.db.get<{ sequence: number }>('SELECT sequence FROM message_assistant_entries WHERE receipt=?', [receipt]);
    if (!row) throw new Error('来信或草稿已变更，请重新核对。');
    this.db.execute('INSERT INTO message_assistant_deliveries(sequence,request_id,state,body,created_at) VALUES(?,?,?,?,?)', [row.sequence, requestId, state, body, now]);
    this.db.execute("UPDATE message_assistant_threads SET last_sequence=?,message_count=message_count+1,draft=CASE WHEN ? THEN '' ELSE draft END WHERE id=?", [row.sequence, Number(state === 'local'), item.id]);
    return row.sequence;
  }

  /** 钉钉确认投递后回填实际消息身份与含图片占位符的正文，时间线可复用图片渲染。 */
  applySentImageMessage(sequence: number, requestId: string, input: { messageId?: string | null; conversationId?: string | null; text?: string | null }) {
    const receipt = 'reply:' + requestId;
    if (input.text?.includes('[图片消息](mediaId=')) {
      this.db.execute('UPDATE message_assistant_entries SET body=? WHERE sequence=? AND receipt=?', [input.text, sequence, receipt]);
      this.db.execute('UPDATE message_assistant_deliveries SET body=? WHERE sequence=? AND request_id=?', [input.text, sequence, requestId]);
    }
    if (input.messageId) this.db.execute('UPDATE message_assistant_entries SET original_id=? WHERE sequence=? AND receipt=?', [input.messageId, sequence, receipt]);
    if (input.conversationId) this.db.execute('UPDATE message_assistant_entries SET conversation_id=? WHERE sequence=? AND receipt=?', [input.conversationId, sequence, receipt]);
  }

  confirmReply(item: MessageThread, requestId: string) {
    this.db.execute("UPDATE message_assistant_deliveries SET state='sent' WHERE request_id=?", [requestId]);
    // 投递过程中如收到新来信，保留其待处理状态；不得清除另写的补充草稿。
    this.db.execute("UPDATE message_assistant_threads SET draft='',status=CASE WHEN latest=? THEN 'read' ELSE status END WHERE id=? AND draft=?", [item.sequence, item.id, item.draft]);
  }

  /** 自动回复直接写入指定来信的时间线，不改动用户草稿，也不重复回复同一封来信。 */
  recordAutoReply(profile: string, id: string, incomingSequence: number, requestId: string, body: string, state: 'local' | 'unknown') {
    const receipt = 'reply:' + requestId;
    const now = Date.now();
    this.db.execute(
      `INSERT INTO message_assistant_entries(thread_id,receipt,created_at,sender,conversation_id,kind,group_name,body,reply_to)
       SELECT t.id,?,max(e.created_at,?),e.sender,e.conversation_id,e.kind,e.group_name,'',e.sequence
       FROM message_assistant_threads t JOIN message_assistant_entries e ON e.sequence=t.latest
       WHERE t.id=? AND t.profile=? AND t.origin='dingtalk' AND t.latest=? AND e.reply_to IS NULL AND e.original_id IS NOT NULL`,
      [receipt, now, id, profile, incomingSequence],
    );
    const row = this.db.get<{ sequence: number }>('SELECT sequence FROM message_assistant_entries WHERE receipt=?', [receipt]);
    if (!row) return 0;
    this.db.execute('INSERT INTO message_assistant_deliveries(sequence,request_id,state,body,created_at) VALUES(?,?,?,?,?)', [row.sequence, requestId, state, body, now]);
    this.db.execute("UPDATE message_assistant_threads SET last_sequence=?,message_count=message_count+1,status=CASE WHEN latest=? THEN 'read' ELSE status END WHERE id=?", [row.sequence, incomingSequence, id]);
    return row.sequence;
  }

  confirmAutoReply(requestId: string) {
    this.db.execute("UPDATE message_assistant_deliveries SET state='sent' WHERE request_id=?", [requestId]);
  }

  imageTarget(profile: string, id: string, sequence: number, index: number) {
    const row = this.db.get<{ body: string; messageId: string; conversationId: string }>(
      `SELECT e.body,e.original_id AS messageId,e.conversation_id AS conversationId FROM message_assistant_entries e JOIN message_assistant_threads t ON e.thread_id=t.id
       WHERE t.profile=? AND t.id=? AND t.origin IN ('dingtalk','outbound') AND e.sequence=? AND e.original_id IS NOT NULL`,
      [profile, id, sequence],
    );
    if (!row?.messageId || !row.conversationId) return null;
    const resourceId = row.body.split(imageMarker)[index * 2 + 1];
    return resourceId ? { resourceId, messageId: row.messageId, conversationId: row.conversationId } : null;
  }

  /** 群聊按群会话归集，私聊按发送人决定会话；原始会话和消息标识决定去重。手动录入与真实钉钉身份互不合并。 */
  append(profile: string, input: MessageInput, source: { originalId?: string; origin: MessageThread['origin']; senderId: string; conversationId: string; messageId: string; createdAt: number; outgoing?: boolean }) {
    if (source.outgoing && source.origin === 'dingtalk') return this.appendOutgoing(profile, input, source);
    const { origin, senderId, conversationId, messageId, createdAt } = source;
    // 该联系人已有只含自己消息的发起会话时，把来信并入同一会话，不再生成第二个。
    const outbound =
      origin === 'dingtalk' && input.kind === 'direct' && senderId && !senderId.startsWith('direct:')
        ? this.db.get<{ id: string }>(
            `SELECT t.id FROM message_assistant_threads t JOIN message_assistant_entries e ON e.thread_id=t.id
           WHERE t.profile=? AND t.origin='outbound' AND e.kind='direct' AND e.sender_id=? AND e.reply_to IS NULL LIMIT 1`,
            [profile, senderId],
          )
        : undefined;
    const id = input.kind === 'mention' ? digest(profile, origin, 'group', conversationId) : (outbound?.id ?? digest(profile, origin, senderId));
    const receipt = digest(profile, origin, conversationId, messageId);
    return this.db.transaction(() => {
      if (this.db.get('SELECT 1 FROM message_assistant_entries WHERE receipt=?', [receipt])) {
        // 已有消息在补收时可恢复引用身份，必须同时匹配原会话、发送人和去重标识。
        if (origin === 'dingtalk' && source.originalId && !senderId.startsWith('direct:')) {
          this.db.execute('UPDATE message_assistant_entries SET original_id=?,sender_id=? WHERE receipt=? AND thread_id=? AND conversation_id=? AND original_id IS NULL', [source.originalId, senderId, receipt, id, conversationId]);
        }
        if (origin === 'dingtalk' && input.kind === 'mention' && !isPlaceholderGroupName(input.group)) this.updateGroupName(profile, conversationId, input.group);
        return null;
      }
      this.db.execute('INSERT OR IGNORE INTO message_assistant_threads(id,profile,origin,status) VALUES(?,?,?,?)', [id, profile, origin, 'unread']);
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
        origin=CASE WHEN ? THEN 'dingtalk' ELSE origin END,
        latest=CASE WHEN ? >= coalesce((SELECT created_at FROM message_assistant_entries WHERE sequence=latest),0) THEN ? ELSE latest END,
        last_sequence=?,message_count=message_count+1,status=CASE WHEN ? >= coalesce((SELECT created_at FROM message_assistant_entries WHERE sequence=latest),0) THEN 'unread' ELSE status END,has_direct=max(has_direct,?),has_mention=max(has_mention,?)
        WHERE id=?`,
        [Number(Boolean(outbound)), createdAt, sequence, sequence, createdAt, Number(input.kind === 'direct'), Number(input.kind === 'mention'), id],
      );
      return id;
    });
  }

  /**
   * 用户在钉钉客户端自己发出的消息也会进入订阅事件。按会话归入对应联系人的来信会话并记为已发送，
   * 绝不按发送人（自己）新立会话；找不到联系会话时忽略，等待有来信身份后再记录。
   */
  private appendOutgoing(profile: string, input: MessageInput, source: { originalId?: string; origin: MessageThread['origin']; senderId: string; conversationId: string; messageId: string; createdAt: number }) {
    const { origin, senderId, conversationId, messageId, createdAt } = source;
    const receipt = digest(profile, origin, conversationId, messageId);
    return this.db.transaction(() => {
      if (this.db.get('SELECT 1 FROM message_assistant_entries WHERE receipt=?', [receipt])) return null;
      // 本地回复已回填真实消息 ID 后，回显只用于补全图片正文，不再重复插入。
      if (source.originalId) {
        const linked = this.db.get<{ sequence: number }>(
          `SELECT e.sequence FROM message_assistant_entries e JOIN message_assistant_deliveries d ON d.sequence=e.sequence
           WHERE e.original_id=? AND d.request_id NOT LIKE 'dingtalk:%' ORDER BY e.sequence LIMIT 1`,
          [source.originalId],
        );
        if (linked) {
          if (input.text.includes('[图片消息](mediaId=')) {
            this.db.execute('UPDATE message_assistant_entries SET body=? WHERE sequence=?', [input.text, linked.sequence]);
            this.db.execute("UPDATE message_assistant_deliveries SET state='sent',body=? WHERE sequence=?", [input.text, linked.sequence]);
          }
          return null;
        }
      }
      const target =
        input.kind === 'direct'
          ? this.db.get<{ id: string }>(
              `SELECT t.id FROM message_assistant_threads t JOIN message_assistant_entries e ON e.thread_id=t.id
               WHERE t.profile=? AND t.origin='dingtalk' AND e.kind='direct' AND e.conversation_id=? AND e.sender_id IS NOT NULL AND e.sender_id<>?
               ORDER BY e.created_at DESC LIMIT 1`,
              [profile, conversationId, senderId],
            )
          : this.db.get<{ id: string }>('SELECT id FROM message_assistant_threads WHERE profile=? AND origin=? AND id=?', [profile, origin, digest(profile, origin, 'group', conversationId)]);
      if (!target) return null;
      // 本地发送或自动回复成功后，钉钉会把同一条消息回显为自发消息。按同会话、同正文、发送时间接近匹配，
      // 合并到已有回复并接管回显回执，避免时间线出现两条相同消息。
      const normalize = (body: string) => body.trim().replace(/\r\n?/g, '\n');
      const replies = this.db.select<{ sequence: number; body: string }>(
        `SELECT e.sequence,d.body FROM message_assistant_entries e JOIN message_assistant_deliveries d ON d.sequence=e.sequence
         WHERE e.thread_id=? AND e.reply_to IS NOT NULL AND e.original_id IS NULL AND d.request_id NOT LIKE 'dingtalk:%'
         AND d.state IN ('sent','unknown') AND abs(e.created_at-?)<=300000
         ORDER BY abs(e.created_at-?)`,
        [target.id, createdAt, createdAt],
      );
      const echo = replies.find((reply) => normalize(reply.body) === normalize(input.text));
      if (echo) {
        this.db.execute('UPDATE message_assistant_entries SET receipt=?,original_id=?,body=CASE WHEN ? THEN ? ELSE body END WHERE sequence=?', [
          receipt,
          source.originalId ?? null,
          Number(input.text.includes('[图片消息](mediaId=')),
          input.text,
          echo.sequence,
        ]);
        this.db.execute("UPDATE message_assistant_deliveries SET state='sent',body=CASE WHEN ? THEN ? ELSE body END WHERE sequence=?", [Number(input.text.includes('[图片消息](mediaId=')), input.text, echo.sequence]);
        return null;
      }
      const previous = this.db.get<{ sequence: number }>(
        `SELECT e.sequence FROM message_assistant_entries e
         WHERE e.thread_id=? AND e.reply_to IS NULL AND e.original_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM message_assistant_deliveries d WHERE d.sequence=e.sequence)
         ORDER BY e.created_at DESC, e.sequence DESC LIMIT 1`,
        [target.id],
      );
      this.db.execute(
        `INSERT INTO message_assistant_entries(thread_id,receipt,created_at,sender,conversation_id,kind,group_name,body,original_id,sender_id,reply_to)
         VALUES(?,?,?,?,?,?,?,?,?,NULL,?)`,
        [target.id, receipt, createdAt, input.sender, conversationId, input.kind, input.group, input.text, source.originalId ?? null, previous?.sequence ?? null],
      );
      const sequence = this.db.get<{ sequence: number }>('SELECT sequence FROM message_assistant_entries WHERE receipt=?', [receipt])!.sequence;
      this.db.execute("INSERT INTO message_assistant_deliveries(sequence,request_id,state,body,created_at) VALUES(?,?,'sent',?,?)", [sequence, 'dingtalk:' + receipt, input.text, createdAt]);
      this.db.execute('UPDATE message_assistant_threads SET last_sequence=?,message_count=message_count+1,has_direct=max(has_direct,?),has_mention=max(has_mention,?) WHERE id=?', [
        sequence,
        Number(input.kind === 'direct'),
        Number(input.kind === 'mention'),
        target.id,
      ]);
      return target.id;
    });
  }

  /** 仅写入实际编辑的字段。旧窗口不能把刚刚收到的消息标为已处理或整组删除。 */
  edit(profile: string, id: string, lastSequence: number, patch: Partial<MessageEdits> | null) {
    return this.db.transaction(() => {
      const thread = this.db.get<{ seq: number }>('SELECT last_sequence AS seq FROM message_assistant_threads WHERE profile=? AND id=?', [profile, id]);
      if (!thread || ((patch?.status !== undefined || !patch) && thread.seq !== lastSequence)) return false;
      // 已发送并清空的回复不接受携带旧来信版本的迟到草稿保存，避免把刚发送的内容写回输入框。
      if (patch?.draft && thread.seq !== lastSequence) {
        const sent = this.db.get<{ body: string }>(
          `SELECT d.body AS body FROM message_assistant_entries e JOIN message_assistant_deliveries d ON d.sequence=e.sequence
           WHERE e.thread_id=? AND e.reply_to IS NOT NULL ORDER BY e.sequence DESC LIMIT 1`,
          [id],
        );
        if (sent?.body === patch.draft) return false;
      }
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
