import { randomUUID } from 'node:crypto';
import type { MessageAiSettings, MessageAutoReplyRule, MessageAutoReplySettings } from '@astra/shared';
import type { AstraDatabase, MessageAssistantStore } from '@astra/storage';
import { silent } from './messageAssistantAnalysis.js';

interface IncomingMessage {
  sequence: number;
  text: string;
  sender: string;
  kind: 'direct' | 'mention';
  senderId: string;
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

export function matchesAutoReplyRule(rule: MessageAutoReplyRule, text: string, kind: IncomingMessage['kind'], senderId: string) {
  if (!rule.enabled) return false;
  if (rule.scope === 'direct' && kind !== 'direct') return false;
  if (rule.scope === 'mention' && kind !== 'mention') return false;
  if (rule.contacts?.length && !rule.contacts.includes(senderId)) return false;
  const matched = rule.keywords.filter((keyword) => matchKeyword(rule, keyword, text));
  return rule.mode === 'all' ? matched.length === rule.keywords.length && rule.keywords.length > 0 : matched.length > 0;
}

export function createMessageAutoReply(options: {
  db: AstraDatabase;
  store: MessageAssistantStore;
  active(): boolean;
  profile(): string;
  settings(): MessageAutoReplySettings;
  ai(): MessageAiSettings;
  cancel(id: string): void;
  changed(): void;
  send(profile: string, id: string, sequence: number, requestId: string, body: string): { started: boolean; done: Promise<'skipped' | 'sent' | 'unknown'> };
}) {
  function incoming(profile: string, id: string) {
    return options.db.get<IncomingMessage>(
      `SELECT e.sequence,e.body AS text,e.sender,e.kind,e.sender_id AS senderId
       FROM message_assistant_threads t JOIN message_assistant_entries e ON e.sequence=t.latest
       WHERE t.profile=? AND t.id=? AND t.origin='dingtalk' AND e.reply_to IS NULL AND e.original_id IS NOT NULL AND e.sender_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM message_assistant_entries r JOIN message_assistant_deliveries d ON d.sequence=r.sequence WHERE r.reply_to=e.sequence)`,
      [profile, id],
    );
  }
  function cooling(id: string, seconds: number) {
    if (seconds <= 0) return false;
    const last = options.db.get<{ last: number | null }>(
      "SELECT max(d.created_at) AS last FROM message_assistant_deliveries d JOIN message_assistant_entries r ON r.sequence=d.sequence WHERE r.thread_id=? AND r.reply_to IS NOT NULL",
      [id],
    )?.last;
    return Boolean(last && Date.now() - last < seconds * 1000);
  }
  /** 只评估最新的真实钉钉来信；命中后同步完成占位或本地演练记录，返回是否已接管本次来信。 */
  function evaluate(profile: string, id: string) {
    const config = options.settings();
    if (!config.enabled || !options.active() || profile !== options.profile()) return false;
    const item = incoming(profile, id);
    if (!item) return false;
    if (config.respectQuiet && silent(options.ai())) return false;
    if (cooling(id, config.cooldownSeconds)) return false;
    const rule = config.rules.find((candidate) => matchesAutoReplyRule(candidate, item.text, item.kind, item.senderId));
    if (!rule) return false;
    const body = rule.reply.replaceAll('{sender}', item.sender).trim();
    if (!body) return false;
    const requestId = randomUUID();
    if (config.dryRun) {
      const recorded = options.db.durableTransactionSync(() => options.store.recordAutoReply(profile, id, item.sequence, requestId, body, 'local'));
      if (!recorded) return false;
      options.cancel(id);
      options.changed();
      return true;
    }
    const result = options.send(profile, id, item.sequence, requestId, body);
    if (!result.started) return false;
    void result.done.catch(() => {});
    options.cancel(id);
    return true;
  }
  return { evaluate };
}
