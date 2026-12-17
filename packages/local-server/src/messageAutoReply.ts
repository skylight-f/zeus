import { randomUUID } from 'node:crypto';
import type { MessageAiSettings, MessageAutoReplyRule, MessageAutoReplySettings, MessageEntry, MessageReplyRuleAction, MessageTableFieldMapping, MessageTableRuleAction } from '@astra/shared';
import type { AstraDatabase, MessageAssistantStore } from '@astra/storage';
import { silent } from './messageAssistantAnalysis.js';

interface IncomingMessage {
  sequence: number;
  text: string;
  sender: string;
  kind: 'direct' | 'mention';
  senderId: string;
  conversationId: string;
}

export interface TableWriteOutcome {
  status: 'succeeded' | 'failed' | 'unknown';
  recordId?: string;
  result?: string;
  error?: string;
}

function matchKeyword(rule: MessageAutoReplyRule, keyword: string, text: string) {
  const pattern = keyword.trim();
  if (rule.match === 'regex') {
    try {
      // 限制参与正则匹配的正文长度，避免超长输入放大复杂表达式的开销。
      return new RegExp(pattern, 'iu').test(text.slice(0, 2000));
    } catch {
      return false;
    }
  }
  if (rule.match === 'equals') return text.trim().toLowerCase() === pattern.toLowerCase();
  return text.toLowerCase().includes(pattern.toLowerCase());
}

function scopeMatches(rule: MessageAutoReplyRule, kind: IncomingMessage['kind'], senderId: string) {
  if (!rule.enabled) return false;
  if (rule.scope === 'direct' && kind !== 'direct') return false;
  if (rule.scope === 'mention' && kind !== 'mention') return false;
  if (rule.contacts?.length && !rule.contacts.includes(senderId)) return false;
  return true;
}

function keywordMatches(rule: MessageAutoReplyRule, text: string) {
  const matched = rule.keywords.filter((keyword) => matchKeyword(rule, keyword, text));
  return rule.mode === 'all' ? matched.length === rule.keywords.length && rule.keywords.length > 0 : matched.length > 0;
}

function timeRangeMatches(rule: MessageAutoReplyRule, now = new Date()) {
  if (rule.timeFrom === undefined && rule.timeTo === undefined) return true;
  if (!rule.timeFrom || !rule.timeTo || rule.timeFrom === rule.timeTo) return false;
  const local = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  return rule.timeFrom < rule.timeTo ? local >= rule.timeFrom && local < rule.timeTo : local >= rule.timeFrom || local < rule.timeTo;
}

export function matchesAutoReplyRule(rule: MessageAutoReplyRule, text: string, kind: IncomingMessage['kind'], senderId: string, now = new Date()) {
  if (rule.match === 'ai') return false;
  if (!scopeMatches(rule, kind, senderId) || !timeRangeMatches(rule, now)) return false;
  if (rule.match === 'any') return true;
  return keywordMatches(rule, text);
}

function ruleLabel(rule: MessageAutoReplyRule) {
  return rule.name.trim() || (rule.match === 'any' ? '任意消息' : (rule.intent ?? '').trim().slice(0, 24)) || rule.keywords[0]?.trim() || '规则';
}

function utc8Now() {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
  return { date, time: `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}` };
}

function validDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) return false;
  }
  return true;
}

function normalizeCellValue(field: MessageTableFieldMapping, raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  const type = field.type.trim().toLowerCase();
  const fail = (error: string) => ({ ok: false as const, error: `字段「${field.fieldName}」${error}` });
  if (type === 'number') {
    if (typeof raw === 'number' && Number.isFinite(raw)) return { ok: true, value: raw };
    if (typeof raw !== 'string' || !raw.trim()) return fail('不是有效数字');
    const value = Number(raw.trim());
    return Number.isFinite(value) ? { ok: true, value } : fail('不是有效数字');
  }
  if (type === 'checkbox') {
    if (typeof raw === 'boolean') return { ok: true, value: raw };
    if (raw === 'true' || raw === '1') return { ok: true, value: true };
    if (raw === 'false' || raw === '0') return { ok: true, value: false };
    return fail('不是有效的勾选值');
  }
  if (type === 'multiselect') {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，、]/) : [];
    const values = list.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
    return values.length ? { ok: true, value: values } : fail('没有有效选项');
  }
  if (typeof raw !== 'string') return fail(type === 'singleselect' ? '不是有效选项' : '不是有效文本');
  const text = raw.trim();
  if (!text) return fail('为空');
  if (text.length > 4000) return fail('内容过长');
  if (type === 'date') return validDate(text) ? { ok: true, value: text } : fail('不是有效日期（YYYY-MM-DD）');
  if (type === 'url') {
    try {
      const url = new URL(text);
      return url.protocol === 'http:' || url.protocol === 'https:' ? { ok: true, value: text } : fail('不是 http(s) 链接');
    } catch {
      return fail('不是有效链接');
    }
  }
  if (type === 'richtext') return { ok: true, value: { markdown: text } };
  if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return fail('不是有效邮箱');
  return { ok: true, value: text };
}

function resolveTableCell(action: MessageTableRuleAction, field: MessageTableFieldMapping, item: IncomingMessage, extracted: Record<string, unknown>) {
  switch (field.source) {
    case 'fixed':
      return field.value ?? '';
    case 'sender':
      return item.sender;
    case 'today':
      return utc8Now().date;
    case 'now': {
      const now = utc8Now();
      return `${now.date} ${now.time}`;
    }
    case 'message':
      return item.text;
    case 'ai':
      return extracted[`${action.id}:${field.fieldId}`];
    default:
      return undefined;
  }
}

function buildTableCells(action: MessageTableRuleAction, item: IncomingMessage, extracted: Record<string, unknown>): { ok: true; cells: Record<string, unknown> } | { ok: false; error: string } {
  const cells: Record<string, unknown> = {};
  for (const field of action.fields) {
    if (!field.fieldId || !field.fieldName) return { ok: false, error: '字段配置不完整' };
    const raw = resolveTableCell(action, field, item, extracted);
    if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) {
      return { ok: false, error: `字段「${field.fieldName}」未提取到值` };
    }
    const normalized = normalizeCellValue(field, raw);
    if (!normalized.ok) return normalized;
    cells[field.fieldId] = normalized.value;
  }
  return Object.keys(cells).length ? { ok: true, cells } : { ok: false, error: '未配置可写入字段' };
}

export function createMessageAutoReply(options: {
  db: AstraDatabase;
  store: MessageAssistantStore;
  active(): boolean;
  profile(): string;
  settings(): MessageAutoReplySettings;
  ai(): MessageAiSettings;
  matchIntent(prefs: MessageAiSettings, rule: MessageAutoReplyRule, entries: readonly MessageEntry[], signal: AbortSignal): Promise<boolean>;
  matchTableIntent(prefs: MessageAiSettings, rule: MessageAutoReplyRule, entries: readonly MessageEntry[], sender: string, signal: AbortSignal): Promise<{ matched: boolean; reason: string; values: Record<string, unknown> }>;
  writeTable(input: { profile: string; baseId: string; tableId: string; fields: { fieldId: string; type: string }[]; cells: Record<string, unknown>; clientToken: string }): Promise<TableWriteOutcome>;
  reconcileTable(input: { profile: string; baseId: string; tableId: string; clientToken: string }): Promise<{ status: 'succeeded' | 'pending' | 'failed'; recordId?: string; result?: string; error?: string }>;
  cancel(id: string): void;
  changed(): void;
  send(profile: string, id: string, sequence: number, requestId: string, body: string): { started: boolean; done: Promise<'skipped' | 'sent' | 'unknown'> };
}) {
  const tasks = new Map<string, AbortController>();
  function incoming(profile: string, id: string) {
    return options.db.get<IncomingMessage>(
      `SELECT e.sequence,e.body AS text,e.sender,e.kind,e.sender_id AS senderId,e.conversation_id AS conversationId
       FROM message_assistant_threads t JOIN message_assistant_entries e ON e.sequence=t.latest
       WHERE t.profile=? AND t.id=? AND t.origin='dingtalk' AND e.reply_to IS NULL AND e.original_id IS NOT NULL AND e.sender_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM message_assistant_entries r JOIN message_assistant_deliveries d ON d.sequence=r.sequence WHERE r.reply_to=e.sequence)`,
      [profile, id],
    );
  }
  function cooling(id: string, ruleId: string, seconds: number) {
    if (seconds <= 0) return false;
    const last = options.store.lastAutomationAt(id, ruleId);
    return Boolean(last && Date.now() - last < seconds * 1000);
  }
  function intentEntries(profile: string, id: string, item: IncomingMessage) {
    return options.store
      .history(profile, id)
      .entries.filter((entry) => entry.conversationId === item.conversationId)
      .slice(-6);
  }
  async function executeReply(config: MessageAutoReplySettings, profile: string, id: string, item: IncomingMessage, rule: MessageAutoReplyRule, action: MessageReplyRuleAction) {
    const body = action.reply.replaceAll('{sender}', item.sender).trim();
    if (!body) return false;
    if (options.store.findAutomation(item.sequence, rule.id, action.id)) return true;
    const requestId = randomUUID();
    const automation = options.db.durableTransactionSync(() =>
      options.store.createAutomation({
        id: randomUUID(),
        profile,
        threadId: id,
        sequence: item.sequence,
        ruleId: rule.id,
        actionId: action.id,
        ruleName: ruleLabel(rule),
        action: 'reply',
        status: config.dryRun ? 'dry_run' : 'planned',
        requestId,
        payload: body,
      }),
    );
    if (!automation) return true;
    if (config.dryRun) {
      const recorded = options.db.durableTransactionSync(() => {
        const sequence = options.store.recordAutoReply(profile, id, item.sequence, requestId, body, 'local');
        options.store.updateAutomation(automation.id, sequence ? { status: 'dry_run' } : { status: 'failed', error: '无法记录演练回复' });
        return Boolean(sequence);
      });
      options.changed();
      if (recorded) options.cancel(id);
      return recorded;
    }
    const result = options.send(profile, id, item.sequence, requestId, body);
    if (!result.started) {
      options.db.durableTransactionSync(() => options.store.updateAutomation(automation.id, { status: 'failed', error: '自动回复未开始' }));
      options.changed();
      return false;
    }
    options.db.durableTransactionSync(() => options.store.updateAutomation(automation.id, { status: 'pending' }));
    let outcome: 'skipped' | 'sent' | 'unknown' = 'unknown';
    try {
      outcome = await result.done;
    } catch {
      outcome = 'unknown';
    }
    options.db.durableTransactionSync(() =>
      options.store.updateAutomation(automation.id, {
        status: outcome === 'sent' ? 'succeeded' : outcome === 'skipped' ? 'failed' : 'unknown',
        ...(outcome === 'skipped' ? { error: '自动回复未发送' } : {}),
      }),
    );
    options.changed();
    if (outcome !== 'skipped') options.cancel(id);
    return outcome !== 'skipped';
  }
  async function executeTable(config: MessageAutoReplySettings, profile: string, id: string, item: IncomingMessage, rule: MessageAutoReplyRule, action: MessageTableRuleAction, extracted: Record<string, unknown>, reason: string) {
    if (options.store.findAutomation(item.sequence, rule.id, action.id)) return true;
    const cells = buildTableCells(action, item, extracted);
    if (!cells.ok) {
      options.db.durableTransactionSync(() =>
        options.store.createAutomation({
          id: randomUUID(),
          profile,
          threadId: id,
          sequence: item.sequence,
          ruleId: rule.id,
          actionId: action.id,
          ruleName: ruleLabel(rule),
          action: 'table_record',
          status: 'skipped',
          baseId: action.baseId,
          tableId: action.tableId,
          tableName: action.tableName,
          payload: JSON.stringify({ extracted, reason }),
          error: cells.error,
        }),
      );
      options.changed();
      return false;
    }
    const clientToken = randomUUID();
    const payload = JSON.stringify({ baseId: action.baseId, tableId: action.tableId, tableName: action.tableName, cells: cells.cells });
    const automation = options.db.durableTransactionSync(() =>
      options.store.createAutomation({
        id: randomUUID(),
        profile,
        threadId: id,
        sequence: item.sequence,
        ruleId: rule.id,
        actionId: action.id,
        ruleName: ruleLabel(rule),
        action: 'table_record',
        status: config.dryRun ? 'dry_run' : 'pending',
        requestId: clientToken,
        baseId: action.baseId,
        tableId: action.tableId,
        tableName: action.tableName,
        payload,
      }),
    );
    if (!automation) return true;
    options.changed();
    if (config.dryRun) return true;
    if (!options.active() || profile !== options.profile()) {
      options.db.durableTransactionSync(() => options.store.updateAutomation(automation.id, { status: 'skipped', error: '当前账号或监听状态已变化' }));
      options.changed();
      return false;
    }
    let outcome: TableWriteOutcome;
    try {
      outcome = await options.writeTable({
        profile,
        baseId: action.baseId,
        tableId: action.tableId,
        fields: action.fields.map((field) => ({ fieldId: field.fieldId, type: field.type })),
        cells: cells.cells,
        clientToken,
      });
    } catch (error) {
      outcome = { status: 'unknown', error: (error as Error).message || '表格写入结果未知' };
    }
    options.db.durableTransactionSync(() =>
      options.store.updateAutomation(automation.id, {
        status: outcome.status === 'succeeded' ? 'succeeded' : outcome.status === 'failed' ? 'failed' : 'unknown',
        ...(outcome.recordId ? { result: outcome.result ?? JSON.stringify({ recordId: outcome.recordId }) } : {}),
        error: outcome.status === 'succeeded' ? '' : (outcome.error ?? '表格写入失败'),
      }),
    );
    options.changed();
    if (outcome.status !== 'succeeded') return false;
    options.cancel(id);
    return true;
  }
  async function executeRule(config: MessageAutoReplySettings, profile: string, id: string, item: IncomingMessage, rule: MessageAutoReplyRule, extracted: Record<string, unknown>, reason: string) {
    const actions = rule.actions ?? [];
    if (!actions.length) return false;
    let ok = true;
    for (const action of actions) {
      let result = false;
      if (action.type === 'reply') result = await executeReply(config, profile, id, item, rule, action);
      else if (action.type === 'table-record') result = await executeTable(config, profile, id, item, rule, action, extracted, reason);
      ok = result && ok;
    }
    return ok;
  }
  /** 按规则顺序评估最新来信；关键词规则同步命中，AI 规则先分析意图再决定是否执行动作。 */
  async function evaluate(profile: string, id: string) {
    const config = options.settings();
    if (!config.enabled || !options.active() || profile !== options.profile()) return false;
    const item = incoming(profile, id);
    if (!item) return false;
    if (config.respectQuiet && silent(options.ai())) return false;
    const previous = tasks.get(id);
    if (previous) previous.abort();
    const controller = new AbortController();
    tasks.set(id, controller);
    try {
      for (const rule of config.rules) {
        if (!scopeMatches(rule, item.kind, item.senderId) || !timeRangeMatches(rule)) continue;
        // 冷却按每条自动化单独计时：未单独设置时沿用全局会话冷却。
        if (cooling(id, rule.id, rule.cooldownSeconds ?? config.cooldownSeconds)) continue;
        let extracted: Record<string, unknown> = {};
        let reason = '';
        if (rule.match === 'ai') {
          const entries = intentEntries(profile, id, item);
          const hasTableActions = (rule.actions ?? []).some((action) => action.type === 'table-record');
          let matched = false;
          try {
            if (hasTableActions) {
              const result = await options.matchTableIntent(options.ai(), rule, entries, item.sender, AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]));
              matched = result.matched;
              extracted = result.values;
              reason = result.reason;
            } else {
              matched = await options.matchIntent(options.ai(), rule, entries, AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]));
            }
          } catch {
            matched = false;
          }
          // 更新的来信已接管本会话，交给新一轮评估处理，避免重复触发自动分析。
          if (controller.signal.aborted) return true;
          if (!matched) continue;
          if (!options.active() || profile !== options.profile()) return false;
          const latestConfig = options.settings();
          if (!latestConfig.enabled || (latestConfig.respectQuiet && silent(options.ai()))) return false;
          const latestRule = latestConfig.rules.find((candidate) => candidate.id === rule.id);
          if (!latestRule || JSON.stringify(latestRule) !== JSON.stringify(rule) || !timeRangeMatches(latestRule)) return false;
          if (cooling(id, latestRule.id, latestRule.cooldownSeconds ?? latestConfig.cooldownSeconds)) return false;
          const latestItem = incoming(profile, id);
          if (!latestItem || latestItem.sequence !== item.sequence) return true;
          return executeRule(latestConfig, profile, id, item, latestRule, extracted, reason);
        }
        if (rule.match === 'any') return executeRule(config, profile, id, item, rule, extracted, reason);
        if (!keywordMatches(rule, item.text)) continue;
        return executeRule(config, profile, id, item, rule, extracted, reason);
      }
      return false;
    } finally {
      if (tasks.get(id) === controller) tasks.delete(id);
    }
  }
  /** 启动后只读核对遗留的未知写入，不重放创建。 */
  async function reconcilePending() {
    if (!options.active()) return;
    const profile = options.profile();
    for (const record of options.store.pendingAutomations()) {
      if (record.profile !== profile || !record.requestId || !record.baseId || !record.tableId) continue;
      try {
        const result = await options.reconcileTable({ profile, baseId: record.baseId, tableId: record.tableId, clientToken: record.requestId });
        if (result.status !== 'succeeded') continue;
        options.db.durableTransactionSync(() =>
          options.store.updateAutomation(record.id, {
            status: 'succeeded',
            ...(result.result ? { result: result.result } : result.recordId ? { result: JSON.stringify({ recordId: result.recordId }) } : {}),
            error: '',
          }),
        );
        options.changed();
      } catch {
        /* 保留 unknown，等待后续只读核对。 */
      }
    }
  }
  function close() {
    for (const controller of tasks.values()) controller.abort();
    tasks.clear();
  }
  return { evaluate, reconcilePending, close };
}
