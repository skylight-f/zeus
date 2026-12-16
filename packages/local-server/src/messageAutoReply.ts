import { randomUUID } from 'node:crypto';
import type { MessageAiSettings, MessageAutoReplyRule, MessageAutoReplySettings, MessageEntry } from '@astra/shared';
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

export function matchesAutoReplyRule(rule: MessageAutoReplyRule, text: string, kind: IncomingMessage['kind'], senderId: string) {
  if (rule.match === 'ai') return false;
  if (!scopeMatches(rule, kind, senderId)) return false;
  return keywordMatches(rule, text);
}

export function createMessageAutoReply(options: {
  db: AstraDatabase;
  store: MessageAssistantStore;
  active(): boolean;
  profile(): string;
  settings(): MessageAutoReplySettings;
  ai(): MessageAiSettings;
  matchIntent(prefs: MessageAiSettings, rule: MessageAutoReplyRule, entries: readonly MessageEntry[], signal: AbortSignal): Promise<boolean>;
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
  function cooling(id: string, seconds: number) {
    if (seconds <= 0) return false;
    const last = options.db.get<{ last: number | null }>('SELECT max(d.created_at) AS last FROM message_assistant_deliveries d JOIN message_assistant_entries r ON r.sequence=d.sequence WHERE r.thread_id=? AND r.reply_to IS NOT NULL', [
      id,
    ])?.last;
    return Boolean(last && Date.now() - last < seconds * 1000);
  }
  function intentEntries(profile: string, id: string, item: IncomingMessage) {
    return options.store
      .history(profile, id)
      .entries.filter((entry) => entry.conversationId === item.conversationId)
      .slice(-6);
  }
  function trigger(config: MessageAutoReplySettings, profile: string, id: string, item: IncomingMessage, rule: MessageAutoReplyRule) {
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
  /** 按规则顺序评估最新来信；关键词规则同步命中，AI 规则先分析意图再决定是否发送。 */
  async function evaluate(profile: string, id: string) {
    const config = options.settings();
    if (!config.enabled || !options.active() || profile !== options.profile()) return false;
    const item = incoming(profile, id);
    if (!item) return false;
    if (config.respectQuiet && silent(options.ai())) return false;
    if (cooling(id, config.cooldownSeconds)) return false;
    const previous = tasks.get(id);
    if (previous) previous.abort();
    const controller = new AbortController();
    tasks.set(id, controller);
    try {
      for (const rule of config.rules) {
        if (!scopeMatches(rule, item.kind, item.senderId)) continue;
        if (rule.match === 'ai') {
          const entries = intentEntries(profile, id, item);
          let matched = false;
          try {
            matched = await options.matchIntent(options.ai(), rule, entries, AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]));
          } catch {
            matched = false;
          }
          // 更新的来信已接管本会话，交给新一轮评估处理，避免重复触发自动分析。
          if (controller.signal.aborted) return true;
          if (!matched) continue;
          if (!options.active() || profile !== options.profile()) return false;
          const latestConfig = options.settings();
          if (!latestConfig.enabled || (latestConfig.respectQuiet && silent(options.ai())) || cooling(id, latestConfig.cooldownSeconds)) return false;
          const latestRule = latestConfig.rules.find((candidate) => candidate.id === rule.id);
          if (!latestRule || JSON.stringify(latestRule) !== JSON.stringify(rule)) return false;
          const latestItem = incoming(profile, id);
          if (!latestItem || latestItem.sequence !== item.sequence) return true;
          return trigger(latestConfig, profile, id, item, latestRule);
        }
        if (!keywordMatches(rule, item.text)) continue;
        return trigger(config, profile, id, item, rule);
      }
      return false;
    } finally {
      if (tasks.get(id) === controller) tasks.delete(id);
    }
  }
  function close() {
    for (const controller of tasks.values()) controller.abort();
    tasks.clear();
  }
  return { evaluate, close };
}
