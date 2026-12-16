import { randomUUID } from 'node:crypto';
import { createMessageImageReader } from './dingTalkMessageImage.js';
import { registerDingTalkReplies } from './dingTalkReply.js';
import { createMessageContext, learnReply, replyHabits } from './messageAssistantContext.js';
import { createMessageAutoReply } from './messageAutoReply.js';
import {
  defaultMessageAiSettings,
  defaultMessageAutoReplySettings,
  isPlaceholderGroupName,
  normalizeMessageAutoReplySettings,
  validMessageAutoReplySettings,
  type MessageAiSettings,
  type MessageAutoReplySettings,
} from '@astra/shared';
import { createMessageAnalysis, validAi, type MessageGenerationOptions } from './messageAssistantAnalysis.js';
import { recoverDingTalkMessages } from './dingTalkMessageRecovery.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { MessageAssistantStore, type SettingRepository, type AstraDatabase } from '@astra/storage';
import type { MessageInput, MessageEdits, MessageSourceSnapshot, MessageSourceSettings, DingTalkContact } from '@astra/shared';
import { DingTalkMessageSource } from './dingTalkMessageSource.js';
import { findDingTalkCli, readDingTalkAccounts } from './dingTalkCalendarSource.js';
import { searchDingTalkContacts } from './dingTalkContacts.js';
import { readDingTalkGroupName } from './dingTalkGroups.js';

const key = 'message-assistant.source.v1';
const autoReplyKey = 'message-assistant.autoReply.v1';
const api = '/api/message-assistant';
const initial: MessageSourceSettings = { profile: '', listening: false, direct: true, mentions: true, mentionAll: false, skipBots: true };
const validText = (value: unknown, length: number): value is string => typeof value === 'string' && value.length <= length;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
function validPatch(value: Partial<MessageEdits>) {
  return (
    value &&
    typeof value === 'object' &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(([key, v]) => {
      if (key === 'replyModel') return validText(v, 2000) && (!v || !!v.trim());
      if (key === 'replyStyle') return v === null || (typeof v === 'object' && 'style' in v && 'instruction' in v && Object.keys(v).length === 2 && validAi({ ...defaultMessageAiSettings, style: v.style, instruction: v.instruction }));
      if (key === 'relatedIds') return Array.isArray(v) && v.length <= 1000 && v.every(validId);
      if (key === 'status') return typeof v === 'string' && ['pending', 'done', 'later', 'ignored'].includes(v);
      if (key === 'projectId' || key === 'libraryId') return validText(v, 512);
      return (key === 'draft' || key === 'notes') && validText(v, 64000);
    })
  );
}

export function registerMessageAssistantRoutes(
  options: MessageGenerationOptions & { ocrExecutable?: string; server: FastifyInstance; db: AstraDatabase; settings: SettingRepository; enabled: boolean; projectPath(id: string): string | undefined; canSync(): boolean; changed(): void },
) {
  const { server, db, settings, enabled, changed } = options;
  const store = new MessageAssistantStore(db);
  let config = (enabled ? settings.getJson<Pick<MessageSourceSnapshot, 'settings' | 'account'>>(key) : null) ?? { settings: initial, account: null };
  let state: MessageSourceSnapshot['state'] = 'off';
  const checkpointKey = key + '.checkpoint';
  let since = settings.getJson<number>(checkpointKey) ?? Date.now();
  // 已授权时间是自动补收的下界。手动补收才允许回看开启前的消息。
  let enabledAt = settings.getJson<number>(key + '.enabledAt') ?? since;
  let recovery: MessageSourceSnapshot['recovery'] = 'idle';
  let lastCheck: number | null = null;
  let recovered = 0;
  let job: AbortController | null = null;
  let clock: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let configuring = false;
  const active = () => enabled && !closed && options.canSync();
  let ai: MessageAiSettings = { ...defaultMessageAiSettings, ...(enabled ? settings.getJson<MessageAiSettings>(key + '.ai') : null) };
  let autoReplySettings: MessageAutoReplySettings = enabled ? normalizeMessageAutoReplySettings(settings.getJson(autoReplyKey)) : { ...defaultMessageAutoReplySettings, rules: [] };
  const context = createMessageContext(db, store, options.projectPath);
  const habits = (profile: string) => replyHabits(db, profile);
  const reader = createMessageImageReader(store, () => (active() ? config.settings.profile : ''), options.ocrExecutable);
  const analysis = createMessageAnalysis({
    reader,
    ...options,
    store,
    active,
    profile: () => config.settings.profile,
    preferences: () => ai,
    context: context.retrieve,
    habits: (profile) => habits(profile).summary,
    persist: (item, result) => db.durableTransactionSync(() => store.saveAnalysis(item, result)),
  });
  const replies = registerDingTalkReplies(server, api, db, store, { active: () => active() && !configuring, profile: () => config.settings.profile, learn: () => ai.learnStyle, changed, cancel: analysis.cancel });
  const autoReply = createMessageAutoReply({
    db,
    store,
    active: () => active() && !configuring,
    profile: () => config.settings.profile,
    settings: () => autoReplySettings,
    ai: () => ai,
    cancel: analysis.cancel,
    changed,
    send: (profile, id, sequence, requestId, body) => replies.autoSend(profile, id, sequence, requestId, body),
  });
  const groupNames = new Map<string, string>();
  const resolvingGroups = new Set<string>();
  function applyGroupName(profile: string, conversationId: string, name: string) {
    if (closed) return;
    if (db.durableTransactionSync(() => store.updateGroupName(profile, conversationId, name))) changed();
  }
  function resolveGroupName(profile: string, conversationId: string) {
    const cacheKey = profile + '\0' + conversationId;
    const cached = groupNames.get(cacheKey);
    if (cached) return applyGroupName(profile, conversationId, cached);
    if (resolvingGroups.has(cacheKey)) return;
    const cli = findDingTalkCli();
    if (!cli) return;
    resolvingGroups.add(cacheKey);
    void readDingTalkGroupName(cli, profile, conversationId, AbortSignal.timeout(15000))
      .then((name) => {
        groupNames.set(cacheKey, name);
        applyGroupName(profile, conversationId, name);
      })
      .catch(() => {})
      .finally(() => resolvingGroups.delete(cacheKey));
  }
  function backfillGroupNames(profile: string) {
    if (!profile || closed) return;
    for (const { conversationId } of store.placeholderGroupConversations(profile)) resolveGroupName(profile, conversationId);
  }
  const source = new DingTalkMessageSource({
    canListen: active,
    changed(next) {
      const previous = state;
      state = next;
      if (!closed) changed();
      if (next === 'reconnecting' || (previous === 'reconnecting' && next === 'connected')) schedule(1000);
    },
    receive(profile, message) {
      if (profile !== config.settings.profile || !config.settings.listening) return;
      const id = db.durableTransactionSync(() => store.append(profile, message.input, { ...message, origin: 'dingtalk' }));
      if (message.input.kind === 'mention' && isPlaceholderGroupName(message.input.group)) resolveGroupName(profile, message.conversationId);
      if (id) {
        if (!message.outgoing && autoReply.evaluate(profile, id)) {
          changed();
          return;
        }
        analysis.schedule(id);
        changed();
      }
    },
  });
  function schedule(delay: number) {
    clearTimeout(clock);
    if (!config.settings.listening || closed || job) return;
    clock = setTimeout(() => {
      void recover(false);
    }, delay);
    clock.unref();
  }
  function cancelRecovery() {
    clearTimeout(clock);
    job?.abort();
    job = null;
    recovery = 'idle';
    recovered = 0;
    lastCheck = null;
  }
  async function recover(manual: boolean) {
    const scope = config.settings;
    if (!active() || job || !scope.profile || (!manual && !scope.listening)) return;
    const controller = new AbortController();
    job = controller;
    const end = Math.floor(Date.now() / 1000) * 1000;
    const halfHour = 30 * 60 * 1000;
    const start = manual ? end - halfHour : Math.max(enabledAt, since - 3000, end - halfHour);
    if (start >= end) {
      job = null;
      schedule(3000);
      return;
    }
    recovery = 'running';
    recovered = 0;
    changed();
    try {
      const result = await recoverDingTalkMessages(scope, start, end, controller.signal);
      if (job !== controller) return;
      if (!active()) {
        recovery = 'failed';
        return;
      }
      const fresh = new Set<string>();
      const backfilled = new Set<string>();
      const added = db.durableTransactionSync(() => {
        let count = 0;
        for (const message of result.messages) {
          if (message.input.kind === 'mention' && !isPlaceholderGroupName(message.input.group)) store.updateGroupName(scope.profile, message.conversationId, message.input.group);
          const id = store.append(scope.profile, message.input, { ...message, origin: 'dingtalk' });
          if (id) {
            count++;
            if (!manual && message.createdAt >= enabledAt) fresh.add(id);
            if (manual) backfilled.add(id);
          }
        }
        if (scope.listening) settings.setJson(checkpointKey, end);
        return count;
      });
      recovered = added;
      for (const id of backfilled) {
        const thread = store.list(scope.profile, id)[0];
        if (thread && thread.lastSequence === thread.sequence) analysis.cancel(id);
      }
      for (const id of fresh) if (!autoReply.evaluate(scope.profile, id)) analysis.schedule(id);
      // 权限不够的会话不在后台反复重放。用户可在恢复授权后手动补收。
      if (scope.listening) since = end;
      recovery = result.complete ? 'complete' : 'partial';
      backfillGroupNames(scope.profile);
    } catch {
      if (job === controller) recovery = 'failed';
    } finally {
      if (job === controller) {
        job = null;
        lastCheck = Date.now();
        changed();
        if (state === 'reconnecting' && recovery !== 'failed') schedule(45000);
      }
    }
  }
  const status = (): MessageSourceSnapshot => ({
    ...config,
    ai,
    habits: enabled ? habits(config.settings.profile) : { count: 0, summary: '' },
    recovery,
    recovered,
    lastCheck,
    state,
    pending: enabled ? store.pending(config.settings.profile) : 0,
  });
  const unavailable = (reply: FastifyReply) => reply.code(409).send({ message: '消息助理当前不可写或账号已变更，请刷新重试。' });
  const invalid = (reply: FastifyReply) => reply.code(400).send({ message: '请检查消息或监听范围。' });

  server.get(api + '/status', async () => status());
  server.get(api + '/auto-reply', async () => autoReplySettings);
  server.put<{ Body: MessageAutoReplySettings }>(api + '/auto-reply', async (req, reply) => {
    if (!active()) return unavailable(reply);
    if (!validMessageAutoReplySettings(req.body)) return reply.code(400).send({ message: '请检查自动回复规则。' });
    const next = normalizeMessageAutoReplySettings(req.body);
    db.durableTransactionSync(() => settings.setJson(autoReplyKey, next));
    autoReplySettings = next;
    changed();
    return autoReplySettings;
  });
  server.get(api, async () => ({
    ...status(),
    libraries: enabled ? context.libraries() : [],
    threads: enabled ? store.list(config.settings.profile).map((t) => ({ ...t, delivery: replies.sending(t.id) ? 'sending' : t.delivery, analysisState: analysis.state(t.id) })) : [],
  }));
  // 搜索钉钉通讯录。姓名是搜索词而非秘密，但搜索与发送必须落在同一账号下。
  server.get<{ Querystring: { query?: string; profile?: string } }>(api + '/contacts', async (req, reply) => {
    const query = (req.query.query ?? '').trim();
    const profile = (req.query.profile ?? '').trim();
    if (!active() || !profile || profile !== config.settings.profile || !query || query.length > 80) return invalid(reply);
    const cli = findDingTalkCli();
    if (!cli) return unavailable(reply);
    try {
      return await searchDingTalkContacts(cli, profile, query, AbortSignal.timeout(15000));
    } catch {
      return unavailable(reply);
    }
  });
  // 主动发起会话：仅登记真实收件人身份，首条消息存为草稿，发送仍走既有预览确认流程。
  server.post<{ Body: { profile: string; contact?: DingTalkContact; draft?: string } }>(api + '/threads/outbound', async (req, reply) => {
    const { profile, contact, draft } = req.body ?? {};
    const openDingTalkId = typeof contact?.openDingTalkId === 'string' ? contact.openDingTalkId.trim() : '';
    const name = typeof contact?.name === 'string' ? contact.name.trim() : '';
    if (!active() || !profile || profile !== config.settings.profile) return invalid(reply);
    if (!openDingTalkId || openDingTalkId.length > 512 || /\s/.test(openDingTalkId) || openDingTalkId.startsWith('direct:') || !name || name.length > 80 || !validText(draft ?? '', 64000)) return invalid(reply);
    const id = db.durableTransactionSync(() => store.openOutboundThread(profile, { name, userId: contact?.userId ?? '', openDingTalkId }, (draft ?? '').trim()));
    if (!id) return unavailable(reply);
    changed();
    return { id };
  });
  server.get<{ Params: { id: string }; Querystring: { before?: string } }>(api + '/threads/:id', async (req, reply) => {
    const before = req.query.before === undefined ? undefined : Number(req.query.before);
    if (!enabled || !validId(req.params.id) || (before !== undefined && (!Number.isSafeInteger(before) || before <= 0))) return invalid(reply);
    const history = store.history(config.settings.profile, req.params.id, before);
    const sending = replies.sendingSequence(req.params.id);
    for (const entry of history.entries) if (entry.sequence === sending) entry.delivery = 'sending';
    return history;
  });
  // 手动录入的会话只能在本地记录回复，绝不根据联系人姓名推断钉钉地址。
  server.post<{ Params: { id: string }; Body: { profile: string; lastSequence: number; draft: string } }>(api + '/threads/:id/local-reply', async (req, reply) => {
    const { profile, lastSequence, draft } = req.body ?? {};
    if (!active() || !validId(req.params.id) || profile !== config.settings.profile || !validText(draft, 64000) || !draft.trim()) return invalid(reply);
    const item = store.list(profile, req.params.id)[0];
    if (!item || item.origin !== 'manual' || item.lastSequence !== lastSequence || item.draft !== draft) return unavailable(reply);
    db.durableTransactionSync(() => store.recordReply(item, randomUUID(), 'local'));
    analysis.cancel(item.id);
    changed();
    return { delivery: 'local' };
  });
  server.post<{ Params: { id: string }; Body: { sequence: number; index: number; recognize?: boolean } }>(api + '/threads/:id/image', async (req, reply) => {
    const { sequence, index } = req.body ?? {};
    const { id } = req.params;
    if (!validId(id) || !Number.isSafeInteger(sequence) || sequence < 1 || !Number.isSafeInteger(index) || index < 0) return invalid(reply);
    const profile = config.settings.profile;
    if (!profile || !active()) return unavailable(reply);
    try {
      const signal = AbortSignal.timeout(60000);
      const image = await reader.read(profile, id, sequence, index, signal);
      const preview = req.body.recognize === true ? { recognizedText: await reader.recognize(image, signal) } : { dataUrl: `data:image/${image.extension};base64,${image.bytes.toString('base64')}` };
      if (!active() || profile !== config.settings.profile || !store.imageTarget(profile, id, sequence, index)) return unavailable(reply);
      return reply.header('Cache-Control', 'no-store').send(preview);
    } catch {
      return reply.code(422).send({ message: '图片暂时无法读取，请在钉钉查看原消息。' });
    }
  });
  server.post<{ Body: { profile: string } }>(api + '/recover', async (req, reply) => {
    if (!active() || job || configuring || !config.settings.profile || req.body?.profile !== config.settings.profile || (!config.settings.direct && !config.settings.mentions)) return unavailable(reply);
    await recover(true);
    return status();
  });
  server.get<{ Params: { id: string } }>(api + '/threads/:id/context', async (req, reply) => {
    const profile = config.settings.profile;
    const item = active() && validId(req.params.id) && store.list(profile, req.params.id)[0];
    if (!item) return unavailable(reply);
    const selected = ai;
    const result = await context.retrieve(profile, item, selected, AbortSignal.timeout(10000), true);
    if (profile !== config.settings.profile || selected !== ai || !active()) return unavailable(reply);
    return result;
  });
  server.post<{ Params: { id: string }; Body: { profile: string; lastSequence: number; draft: string } }>(api + '/threads/:id/learn', async (req, reply) => {
    const { profile, lastSequence, draft } = req.body ?? {};
    if (!active() || !ai.learnStyle || profile !== config.settings.profile || !validId(req.params.id)) return unavailable(reply);
    const thread = store.list(profile, req.params.id)[0];
    if (!thread || thread.lastSequence !== lastSequence || thread.draft !== draft || !db.durableTransactionSync(() => learnReply(db, profile, thread))) return unavailable(reply);
    changed();
    return habits(profile);
  });
  server.post<{ Body: { profile: string } }>(api + '/habits/clear', async (req, reply) => {
    if (!active() || replies.busy() || req.body?.profile !== config.settings.profile) return unavailable(reply);
    db.durableTransactionSync(() => db.execute('DELETE FROM message_assistant_style WHERE profile=?', [req.body.profile]));
    analysis.reset();
    changed();
    return habits(req.body.profile);
  });
  server.post<{ Params: { id: string }; Body: { profile: string; lastSequence: number } }>(api + '/threads/:id/analyze', async (req, reply) => {
    const body = req.body;
    if (!active() || !validId(req.params.id) || replies.sending(req.params.id) || body?.profile !== config.settings.profile || !Number.isSafeInteger(body.lastSequence) || !analysis.schedule(req.params.id, true, body.lastSequence))
      return unavailable(reply);
    changed();
    return { accepted: true };
  });
  server.put<{ Body: MessageSourceSettings & { ai?: MessageAiSettings } }>(api + '/source', async (req, reply) => {
    if (!active() || configuring || replies.busy()) return unavailable(reply);
    const input = req.body;
    if (
      !input ||
      !validText(input.profile, 512) ||
      ![input.listening, input.direct, input.mentions, input.skipBots, input.mentionAll].every((value) => typeof value === 'boolean') ||
      (input.listening && (!input.profile || (!input.direct && !input.mentions)))
    )
      return invalid(reply);
    configuring = true;
    try {
      const { profile, listening, direct, mentions, skipBots, mentionAll } = input;
      const account = profile === config.account?.profile && !listening ? config.account : profile ? ((await readDingTalkAccounts().catch(() => [])).find((item) => item.profile === profile) ?? null) : null;
      if ((profile && !account) || !active()) return unavailable(reply);
      const next = { settings: { profile, listening, direct, mentions, skipBots, mentionAll }, account };
      const nextAi = input.ai ? { ...defaultMessageAiSettings, ...input.ai } : profile === config.settings.profile ? ai : defaultMessageAiSettings;
      replies.invalidate();
      if (!validAi(nextAi)) return invalid(reply);
      const aiChanged = JSON.stringify(nextAi) !== JSON.stringify(ai);
      if (JSON.stringify(config.settings) === JSON.stringify(next.settings) && state !== 'unavailable' && state !== 'storage_error' && state !== 'invalid_event') {
        if (aiChanged) {
          db.durableTransactionSync(() => settings.setJson(key + '.ai', nextAi));
          ai = nextAi;
          analysis.reset();
          changed();
        }
        return status();
      }
      const checkpoint = Date.now();
      db.durableTransactionSync(() => {
        settings.setJson(key, next);
        settings.setJson(key + '.ai', nextAi);
        settings.setJson(checkpointKey, checkpoint);
        settings.setJson(key + '.enabledAt', checkpoint);
      });
      cancelRecovery();
      since = checkpoint;
      enabledAt = checkpoint;
      if (next.settings.profile !== config.settings.profile) reader.clear();
      config = next;
      analysis.reset();
      ai = nextAi;
      await source.configure(config.settings);
      backfillGroupNames(config.settings.profile);
      changed();
      return status();
    } finally {
      configuring = false;
    }
  });
  server.post<{ Body: MessageInput & { profile: string; id: string } }>(api + '/messages', async (req, reply) => {
    const body = req.body;
    if (!active() || body?.profile !== config.settings.profile) return unavailable(reply);
    if (
      !validText(body.sender, 80) ||
      !body.sender.trim() ||
      !validText(body.text, 16000) ||
      !body.text.trim() ||
      !validText(body.id, 80) ||
      !body.id ||
      !validText(body.group, 120) ||
      !['direct', 'mention'].includes(body.kind) ||
      (body.kind === 'mention' && !body.group.trim())
    )
      return invalid(reply);
    const sender = body.sender.trim();
    const group = body.kind === 'direct' ? '' : body.group.trim();
    const id = db.durableTransactionSync(() =>
      store.append(body.profile, { kind: body.kind, sender, group, text: body.text.trim() }, { origin: 'manual', senderId: sender, conversationId: JSON.stringify([sender, group]), messageId: body.id, createdAt: Date.now() }),
    );
    if (!id) return unavailable(reply);
    if (ai.automatic) analysis.schedule(id);
    changed();
    return { id };
  });
  server.patch<{ Params: { id: string }; Body: { profile: string; lastSequence: number; patch: Partial<MessageEdits> | null } }>(api + '/threads/:id', async (req, reply) => {
    const body = req.body;
    if (!active() || body?.profile !== config.settings.profile) return unavailable(reply);
    if (!validId(req.params.id) || !Number.isSafeInteger(body.lastSequence) || (body.patch !== null && !validPatch(body.patch))) return invalid(reply);
    if (!body.patch && replies.sending(req.params.id)) return unavailable(reply);
    if (body.patch?.libraryId && !context.libraries().some((l) => l.id === body.patch?.libraryId)) return invalid(reply);
    if (body.patch?.projectId && !options.projectPath(body.patch.projectId)) return invalid(reply);
    const updated = db.durableTransactionSync(() => store.edit(body.profile, req.params.id, body.lastSequence, body.patch));
    if (!updated) return unavailable(reply);
    const scopeChanged = !body.patch || body.patch.status !== undefined || body.patch.relatedIds || body.patch.projectId !== undefined || body.patch.libraryId !== undefined;
    const preferencesChanged = body.patch?.replyModel !== undefined || body.patch?.replyStyle !== undefined;
    // 尚在等待合并的消息会在执行时读取新偏好，不丢弃原定分析。
    if (scopeChanged || (preferencesChanged && analysis.state(req.params.id) !== 'waiting')) analysis.cancel(req.params.id);
    if (!body.patch) reader.clear();
    if (!body.patch || body.patch.draft !== undefined) replies.invalidate();
    if (scopeChanged || preferencesChanged) changed();
    return { updated };
  });
  server.addHook('onReady', async () => {
    if (active()) {
      await source.configure(config.settings);
      if (config.settings.listening) schedule(3000);
      backfillGroupNames(config.settings.profile);
    }
  });
  server.addHook('preClose', async () => {
    closed = true;
    reader.clear();
    replies.invalidate();
    cancelRecovery();
    await Promise.all([source.configure(null), analysis.close()]);
  });
}
