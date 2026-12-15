import { registerDingTalkReplies } from './dingTalkReply.js';
import { createMessageContext, learnReply, replyHabits } from './messageAssistantContext.js';
import { defaultMessageAiSettings, type MessageAiSettings } from '@astra/shared';
import { createMessageAnalysis, validAi, type MessageGenerationOptions } from './messageAssistantAnalysis.js';
import { recoverDingTalkMessages } from './dingTalkMessageRecovery.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { MessageAssistantStore, type SettingRepository, type AstraDatabase } from '@astra/storage';
import type { MessageInput, MessageEdits, MessageSourceSnapshot, MessageSourceSettings } from '@astra/shared';
import { DingTalkMessageSource } from './dingTalkMessageSource.js';
import { readDingTalkAccounts } from './dingTalkCalendarSource.js';

const key = 'message-assistant.source.v1';
const api = '/api/message-assistant';
const initial: MessageSourceSettings = { profile: '', listening: false, direct: true, mentions: true, mentionAll: false, skipBots: true };
const validText = (value: unknown, length: number) => typeof value === 'string' && value.length <= length;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
function validPatch(value: Partial<MessageEdits>) {
  return (
    value &&
    typeof value === 'object' &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(([key, v]) => {
      if (key === 'relatedIds') return Array.isArray(v) && v.length <= 1000 && v.every(validId);
      if (key === 'status') return typeof v === 'string' && ['pending', 'done', 'later', 'ignored'].includes(v);
      if (key === 'projectId' || key === 'libraryId') return validText(v, 512);
      return (key === 'draft' || key === 'notes') && validText(v, 64000);
    })
  );
}

export function registerMessageAssistantRoutes(
  options: MessageGenerationOptions & { server: FastifyInstance; db: AstraDatabase; settings: SettingRepository; enabled: boolean; projectPath(id: string): string | undefined; canSync(): boolean; changed(): void },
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
  const context = createMessageContext(db, store, options.projectPath);
  const habits = (profile: string) => replyHabits(db, profile);
  const analysis = createMessageAnalysis({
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
      if (id) {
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
      for (const id of fresh) analysis.schedule(id);
      // 权限不够的会话不在后台反复重放。用户可在恢复授权后手动补收。
      if (scope.listening) since = end;
      recovery = result.complete ? 'complete' : 'partial';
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
  server.get(api, async () => ({
    ...status(),
    libraries: enabled ? context.libraries() : [],
    threads: enabled ? store.list(config.settings.profile).map((t) => ({ ...t, delivery: replies.sending(t.id) && t.delivery === 'unknown' ? 'sending' : t.delivery, analysisState: analysis.state(t.id) })) : [],
  }));
  server.get<{ Params: { id: string }; Querystring: { before?: string } }>(api + '/threads/:id', async (req, reply) => {
    const before = req.query.before === undefined ? undefined : Number(req.query.before);
    if (!enabled || !validId(req.params.id) || (before !== undefined && (!Number.isSafeInteger(before) || before <= 0))) return invalid(reply);
    return store.history(config.settings.profile, req.params.id, before);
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
    if (!active() || !validId(req.params.id) || body?.profile !== config.settings.profile || !Number.isSafeInteger(body.lastSequence) || !analysis.schedule(req.params.id, true, body.lastSequence)) return unavailable(reply);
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
      config = next;
      analysis.reset();
      ai = nextAi;
      await source.configure(config.settings);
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
    if (!body.patch || body.patch.status || body.patch.relatedIds || body.patch.projectId !== undefined || body.patch.libraryId !== undefined) analysis.cancel(req.params.id);
    if (!body.patch || body.patch.draft !== undefined) replies.invalidate();
    if (!body.patch || body.patch.status !== undefined || body.patch.relatedIds || body.patch.projectId !== undefined || body.patch.libraryId !== undefined) changed();
    return { updated };
  });
  server.addHook('onReady', async () => {
    if (active()) {
      await source.configure(config.settings);
      if (config.settings.listening) schedule(3000);
    }
  });
  server.addHook('preClose', async () => {
    closed = true;
    replies.invalidate();
    cancelRecovery();
    await Promise.all([source.configure(null), analysis.close()]);
  });
}
