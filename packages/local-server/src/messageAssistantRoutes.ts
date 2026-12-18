import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createMessageImageReader } from './dingTalkMessageImage.js';
import { registerDingTalkReplies } from './dingTalkReply.js';
import { createMessageContext, learnReply, replyHabits } from './messageAssistantContext.js';
import { createMessageAutoReply } from './messageAutoReply.js';
import {
  validExtractionFields,
  type ExtractionTrial,
  automationNeedsModel,
  defaultMessageAiSettings,
  defaultMessageAutoReplySettings,
  isPlaceholderGroupName,
  normalizeMessageAutoReplySettings,
  validMessageAutoReplySettings,
  type MessageAnalysis,
  type MessageAiSettings,
  type MessageAutoReplySettings,
  type MessageAutomationAction,
  type MessageAutomationStatus,
  type MessageDraftImage,
} from '@astra/shared';
import { extractMessageFields, ExtractionError, createMessageAnalysis, matchMessageIntents, processMessageText, validAi, type MessageGenerationOptions } from './messageAssistantAnalysis.js';
import { createDingTalkAiTableRecord, listDingTalkAiTableBases, readDingTalkAiTableCatalog, reconcileDingTalkAiTableRecord } from './dingTalkAiTable.js';
import { createCodexTextPool } from './gitCommitCodexGeneration.js';
import { recoverDingTalkMessages } from './dingTalkMessageRecovery.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { MessageAssistantStore, type SettingRepository, type AstraDatabase } from '@astra/storage';
import type { MessageInput, MessageEdits, MessageSourceSnapshot, MessageSourceSettings, DingTalkContact } from '@astra/shared';
import { DingTalkMessageSource } from './dingTalkMessageSource.js';
import { findDingTalkCli, readDingTalkAccounts } from './dingTalkCalendarSource.js';
import { isDingTalkRealContact, listDingTalkDepartmentMembers, listDingTalkDepartments, listDingTalkFriends, resolveDingTalkContactByUserId, searchDingTalkContacts } from './dingTalkContacts.js';
import { readDingTalkGroupName } from './dingTalkGroups.js';
import { hasTaskImageSignature } from './taskAttachmentLifecycle.js';

const key = 'message-assistant.source.v1';
const autoReplyKey = 'message-assistant.autoReply.v1';
const api = '/api/message-assistant';
const initial: MessageSourceSettings = { profile: '', listening: false, direct: true, mentions: true, mentionAll: false, skipBots: true };
const draftImageLimit = 4;
const draftImageMaxBytes = 8 * 1024 * 1024;
const draftImageFormats = ['png', 'jpeg', 'webp', 'gif'] as const;
const draftImageId = /^[a-f0-9]{8}-[a-f0-9]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[a-f0-9]{12}$/;
const draftImageFile = /^[a-f0-9-]{36}\.(png|jpg|jpeg|webp|gif)$/;
const validText = (value: unknown, length: number): value is string => typeof value === 'string' && value.length <= length;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
function decodeDraftImage(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as { name?: unknown; base64?: unknown };
  if (typeof record.name !== 'string' || typeof record.base64 !== 'string') return null;
  const cleaned = Array.from(record.name)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('')
    .trim();
  const name = Array.from(cleaned).slice(0, 120).join('');
  if (!name || record.base64.length > Math.ceil(draftImageMaxBytes / 3) * 4 + 16 || !/^[A-Za-z0-9+/]+={0,2}$/.test(record.base64)) return null;
  const bytes = Buffer.from(record.base64, 'base64');
  if (!bytes.length || bytes.length > draftImageMaxBytes) return null;
  const extension = draftImageFormats.find((format) => hasTaskImageSignature('image/' + format, bytes));
  if (!extension) return null;
  const mime = 'image/' + extension;
  const suffix = extension === 'jpeg' ? 'jpg' : extension;
  return { name, mime, suffix, bytes };
}
function validPatch(value: Partial<MessageEdits>) {
  return (
    value &&
    typeof value === 'object' &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(([key, v]) => {
      if (key === 'replyModel') return validText(v, 2000) && (!v || !!v.trim());
      if (key === 'replyStyle') return v === null || (typeof v === 'object' && 'style' in v && 'instruction' in v && Object.keys(v).length === 2 && validAi({ ...defaultMessageAiSettings, style: v.style, instruction: v.instruction }));
      if (key === 'relatedIds') return Array.isArray(v) && v.length <= 1000 && v.every(validId);
      if (key === 'status') return typeof v === 'string' && ['unread', 'read'].includes(v);
      if (key === 'projectId' || key === 'libraryId') return validText(v, 512);
      return (key === 'draft' || key === 'notes') && validText(v, 64000);
    })
  );
}

export function registerMessageAssistantRoutes(
  options: MessageGenerationOptions & {
    ocrExecutable?: string;
    server: FastifyInstance;
    db: AstraDatabase;
    settings: SettingRepository;
    enabled: boolean;
    projectPath(id: string): string | undefined;
    canSync(): boolean;
    changed(): void;
    replyImagesRoot: string;
  },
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
  const replies = registerDingTalkReplies(server, api, db, store, {
    active: () => active() && !configuring,
    profile: () => config.settings.profile,
    learn: () => ai.learnStyle,
    changed,
    cancel: analysis.cancel,
    imageRoot: options.replyImagesRoot,
  });
  async function removeDraftImageFiles(fileNames: string[]) {
    await Promise.all(fileNames.map((fileName) => unlink(join(options.replyImagesRoot, fileName)).catch(() => {})));
  }
  const intentPool = createCodexTextPool();
  const runtime = { pool: intentPool, codexOptions: options.codexOptions, codeBuddy: options.codeBuddy, modelConnections: options.modelConnections };
  const autoReply = createMessageAutoReply({
    db,
    store,
    active: () => active() && !configuring,
    profile: () => config.settings.profile,
    settings: () => autoReplySettings,
    ai: () => ai,
    matchIntents: (rules, entries, sender, signal) => matchMessageIntents(ai, rules, entries, sender, runtime, signal),
    processText: (step, input, signal, timestamp) => processMessageText(ai, step, input, runtime, signal, timestamp),
    lookup: context.lookup,
    writeTable: async (input) => {
      const cli = findDingTalkCli();
      if (!cli) return { status: 'failed', error: '未找到钉钉 DWS CLI' };
      return createDingTalkAiTableRecord({ cli, profile: input.profile, baseId: input.baseId, tableId: input.tableId, cells: input.cells, clientToken: input.clientToken }, input.fields);
    },
    reconcileTable: async (input) => {
      const cli = findDingTalkCli();
      if (!cli) return { status: 'failed' as const, error: '未找到钉钉 DWS CLI' };
      return reconcileDingTalkAiTableRecord({ cli, profile: input.profile, baseId: input.baseId, tableId: input.tableId, clientToken: input.clientToken });
    },
    cancel: analysis.cancel,
    changed,
    isRealContact,
    send: (profile, id, sequence, requestId, body) => replies.autoSend(profile, id, sequence, requestId, body),
  });
  void autoReply.reconcilePending().catch(() => {});
  const groupNames = new Map<string, string>();
  const resolvingGroups = new Set<string>();
  /** 来信 senderId 是否为通讯录真实人；机器人/系统通知反查不到 user_id，据此阻止自动回复。 */
  const realContactCache = new Map<string, Promise<boolean>>();
  function isRealContact(profile: string, senderId: string): Promise<boolean> {
    // 伪身份（缺 sender_open_dingtalk_id 的单聊）无法判定，放行真实单聊。
    if (!senderId || senderId.startsWith('direct:')) return Promise.resolve(true);
    const key = profile + '\0' + senderId;
    const cached = realContactCache.get(key);
    if (cached) return cached;
    if (realContactCache.size >= 5000) realContactCache.delete(realContactCache.keys().next().value!);
    const cli = findDingTalkCli();
    const check = cli ? isDingTalkRealContact(cli, profile, senderId, AbortSignal.timeout(10000)) : Promise.reject(new Error('未找到 DWS'));
    realContactCache.set(key, check);
    // 失败不缓存，并吞掉 rejection 避免未处理拒绝；对外显式 fail-closed。
    void check.catch(() => realContactCache.delete(key));
    return check.catch(() => false);
  }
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
        if (!message.outgoing) {
          changed();
          void autoReply
            .evaluate(profile, id)
            .catch(() => false)
            .then((handled) => {
              if (!handled) {
                analysis.schedule(id);
                changed();
              }
            });
          return;
        }
        // 自己发出的消息只更新时间线，不分析是否需要处理。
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
            if (!manual && !message.outgoing && message.createdAt >= enabledAt) fresh.add(id);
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
      for (const id of fresh) {
        void autoReply
          .evaluate(scope.profile, id)
          .catch(() => false)
          .then((handled) => {
            if (!handled && scope.profile === config.settings.profile) {
              analysis.schedule(id);
              changed();
            }
          });
      }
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
    unread: enabled ? store.unread(config.settings.profile) : 0,
  });
  const unavailable = (reply: FastifyReply) => reply.code(409).send({ message: '消息助理当前不可写或账号已变更，请刷新重试。' });
  const invalid = (reply: FastifyReply) => reply.code(400).send({ message: '请检查消息或监听范围。' });

  server.get(api + '/status', async () => status());
  // 试运行只调用字段提取器，不读取会话、不进入动作执行队列。
  server.post<{ Body: ExtractionTrial }>(api + '/extract-preview', async (req, reply) => {
    if (!active()) return unavailable(reply);
    const body = req.body;
    if (
      !body ||
      !validExtractionFields(body.fields) ||
      typeof body.model !== 'string' ||
      !body.model.trim() ||
      body.model.length > 2000 ||
      typeof body.instruction !== 'string' ||
      body.instruction.length > 2000 ||
      typeof body.input !== 'string' ||
      !body.input.trim() ||
      body.input.length > 4000
    )
      return invalid(reply);
    const timestamp = Date.now();
    try {
      const values = await extractMessageFields({ ...ai, model: body.model }, body.fields, body.instruction, body.input.trim(), runtime, AbortSignal.timeout(45000), timestamp);
      return { values, baseDate: new Date(timestamp + 8 * 3600000).toISOString().slice(0, 10) };
    } catch (error) {
      if (error instanceof ExtractionError) return { error: error.message };
      const reason = error instanceof Error ? error.message : '';
      if (/quota|rate[ _-]?limit|429|限流|额度已用尽/i.test(reason)) return { error: '模型额度已用尽或受到限流，请稍后重试或选择其他试运行模型。' };
      if (/timeout|timed out|超时/i.test(reason)) return { error: '试运行超时，请稍后重试。' };
      if (error instanceof SyntaxError || reason === '意图判断格式无效') return { error: '模型未返回有效的字段数据，请调整提取要求后重试。' };
      return { error: '无法完成提取，请检查模型连接和登录状态。' };
    }
  });
  server.get(api + '/auto-reply', async () => autoReplySettings);
  server.get<{ Querystring: { query?: string; status?: string; action?: string; limit?: string } }>(api + '/automation-records', async (req, reply) => {
    if (!enabled || !config.settings.profile) return unavailable(reply);
    const query = (req.query.query ?? '').trim();
    const status = (req.query.status ?? 'all') as string;
    const action = (req.query.action ?? 'all') as string;
    const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
    const statuses = ['all', 'planned', 'pending', 'succeeded', 'failed', 'unknown', 'skipped', 'dry_run'];
    const actions = ['all', 'reply', 'table_record'];
    if (query.length > 200 || !statuses.includes(status) || !actions.includes(action) || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) return invalid(reply);
    return store.queryAutomations(config.settings.profile, {
      query,
      status: status as MessageAutomationStatus | 'all',
      action: action as MessageAutomationAction | 'all',
      limit,
    });
  });
  server.get<{ Querystring: { query?: string } }>(api + '/dingtalk-aitable/bases', async (req, reply) => {
    const query = (req.query.query ?? '').trim();
    if (!active() || !config.settings.profile || query.length > 80) return unavailable(reply);
    const cli = findDingTalkCli();
    if (!cli) return unavailable(reply);
    try {
      return { bases: await listDingTalkAiTableBases(cli, config.settings.profile, query, AbortSignal.timeout(15000)) };
    } catch {
      return unavailable(reply);
    }
  });
  server.get<{ Querystring: { baseId?: string } }>(api + '/dingtalk-aitable/tables', async (req, reply) => {
    const baseId = (req.query.baseId ?? '').trim();
    if (!active() || !config.settings.profile || !baseId || baseId.length > 128) return unavailable(reply);
    const cli = findDingTalkCli();
    if (!cli) return unavailable(reply);
    try {
      return { catalog: await readDingTalkAiTableCatalog(cli, config.settings.profile, baseId, AbortSignal.timeout(15000)) };
    } catch {
      return unavailable(reply);
    }
  });
  server.put<{ Body: MessageAutoReplySettings }>(api + '/auto-reply', async (req, reply) => {
    if (!active()) return unavailable(reply);
    if (!validMessageAutoReplySettings(req.body)) return reply.code(400).send({ message: '请检查自动回复规则。' });
    const next = normalizeMessageAutoReplySettings(req.body);
    if (next.enabled && next.rules.some((rule) => rule.enabled && automationNeedsModel(rule)) && !ai.model.trim()) return reply.code(400).send({ message: 'AI 意图匹配或前置处理需要先选择全局默认模型。' });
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
  // 通讯录浏览：好友列表、部门树与部门成员，均只读当前账号可见范围。
  server.get<{ Querystring: { profile?: string; cursor?: string } }>(api + '/contacts/friends', async (req, reply) => {
    const profile = (req.query.profile ?? '').trim();
    const cursor = (req.query.cursor ?? '').trim();
    if (!active() || !profile || profile !== config.settings.profile || (cursor && !/^\d{1,20}$/.test(cursor))) return invalid(reply);
    const cli = findDingTalkCli();
    if (!cli) return unavailable(reply);
    try {
      return await listDingTalkFriends(cli, profile, cursor || undefined, AbortSignal.timeout(15000));
    } catch {
      return unavailable(reply);
    }
  });
  server.get<{ Querystring: { profile?: string; parent?: string } }>(api + '/contacts/departments', async (req, reply) => {
    const profile = (req.query.profile ?? '').trim();
    const parent = (req.query.parent ?? '1').trim();
    if (!active() || !profile || profile !== config.settings.profile || !/^\d{1,20}$/.test(parent)) return invalid(reply);
    const cli = findDingTalkCli();
    if (!cli) return unavailable(reply);
    try {
      return await listDingTalkDepartments(cli, profile, parent, AbortSignal.timeout(15000));
    } catch {
      return unavailable(reply);
    }
  });
  server.get<{ Querystring: { profile?: string; dept?: string } }>(api + '/contacts/department-members', async (req, reply) => {
    const profile = (req.query.profile ?? '').trim();
    const dept = (req.query.dept ?? '').trim();
    if (!active() || !profile || profile !== config.settings.profile || !/^\d{1,20}$/.test(dept)) return invalid(reply);
    const cli = findDingTalkCli();
    if (!cli) return unavailable(reply);
    try {
      return await listDingTalkDepartmentMembers(cli, profile, dept, AbortSignal.timeout(15000));
    } catch {
      return unavailable(reply);
    }
  });
  // 部门成员按 userId 精确匹配搜索候选，解析出可直接发送的真实 openDingTalkId。
  server.get<{ Querystring: { profile?: string; userId?: string; name?: string } }>(api + '/contacts/resolve', async (req, reply) => {
    const profile = (req.query.profile ?? '').trim();
    const userId = (req.query.userId ?? '').trim();
    const name = (req.query.name ?? '').trim();
    if (!active() || !profile || profile !== config.settings.profile || !userId || userId.length > 128 || /\s/.test(userId) || !name || name.length > 80) return invalid(reply);
    const cli = findDingTalkCli();
    if (!cli) return unavailable(reply);
    try {
      return await resolveDingTalkContactByUserId(cli, profile, name, userId, AbortSignal.timeout(15000));
    } catch {
      return unavailable(reply);
    }
  });
  // 群消息转到私聊回复：按来信序号解析发送人的真实 openDingTalkId 作为默认收件人。
  // 只取 mention 来信的真实身份，direct: 伪身份不可用于私聊发送。
  server.get<{ Params: { id: string }; Querystring: { profile?: string; sequence?: string } }>(api + '/threads/:id/recipient', async (req, reply) => {
    const profile = (req.query.profile ?? '').trim();
    const sequence = Number(req.query.sequence);
    if (!active() || !validId(req.params.id) || !profile || profile !== config.settings.profile || !Number.isSafeInteger(sequence) || sequence <= 0) return invalid(reply);
    const address = db.get<{ name: string; openDingTalkId: string }>(
      `SELECT e.sender AS name,e.sender_id AS openDingTalkId FROM message_assistant_entries e
       JOIN message_assistant_threads t ON t.id=e.thread_id
       WHERE t.profile=? AND t.id=? AND e.sequence=? AND t.origin='dingtalk'
         AND e.kind='mention' AND e.reply_to IS NULL
         AND e.sender_id IS NOT NULL AND e.sender_id NOT LIKE 'direct:%'`,
      [profile, req.params.id, sequence],
    );
    if (!address || !validText(address.name, 80) || !address.name.trim() || !validText(address.openDingTalkId, 512) || /\s/.test(address.openDingTalkId) || address.openDingTalkId.startsWith('direct:')) return unavailable(reply);
    return { name: address.name.trim(), openDingTalkId: address.openDingTalkId.trim(), userId: '' };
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
  // 本地回复草稿图片：仅当前账号下的钉钉会话可附加，文件保存在受管目录并按需读取。
  server.get<{ Params: { id: string; imageId: string } }>(api + '/threads/:id/draft-images/:imageId', async (req, reply) => {
    const profile = config.settings.profile;
    const { id, imageId } = req.params;
    if (!active() || !validId(id) || !draftImageId.test(imageId)) return invalid(reply);
    const image = store.findDraftImage(profile, id, imageId);
    if (!image || !draftImageFile.test(image.fileName)) return reply.code(404).send({ message: '图片不可用。' });
    try {
      const bytes = await readFile(join(options.replyImagesRoot, image.fileName));
      if (!hasTaskImageSignature(image.mime, bytes)) throw new Error('图片不可用');
      return reply.header('Cache-Control', 'no-store').send({ dataUrl: `data:${image.mime};base64,${bytes.toString('base64')}` });
    } catch {
      return reply.code(422).send({ message: '图片暂时无法读取，请重新添加。' });
    }
  });
  server.post<{ Params: { id: string }; Body: { profile: string; images?: unknown } }>(api + '/threads/:id/draft-images', { bodyLimit: 48 * 1024 * 1024 }, async (req, reply) => {
    const folder = req.params.id;
    const body = req.body;
    if (!active() || !validId(folder) || body?.profile !== config.settings.profile || !Array.isArray(body.images) || body.images.length < 1 || body.images.length > draftImageLimit) return invalid(reply);
    if (replies.sending(folder)) return unavailable(reply);
    const decoded = body.images.map(decodeDraftImage);
    if (decoded.some((image) => !image)) return reply.code(400).send({ message: '仅支持 PNG、JPEG、WebP、GIF 图片，单张不超过 8 MB。' });
    const profile = config.settings.profile;
    const item = store.list(profile, folder)[0];
    if (!item || item.origin === 'manual' || !item.canReply) return unavailable(reply);
    if (store.draftImages(folder).length + decoded.length > draftImageLimit) return reply.code(400).send({ message: '每条回复最多添加 4 张图片。' });
    const saved: Array<MessageDraftImage & { fileName: string }> = [];
    try {
      await mkdir(options.replyImagesRoot, { recursive: true, mode: 0o700 });
      for (const image of decoded) {
        const id = randomUUID();
        const fileName = `${id}.${image!.suffix}`;
        await writeFile(join(options.replyImagesRoot, fileName), image!.bytes, { mode: 0o600, flag: 'wx' });
        saved.push({ id, name: image!.name, mime: image!.mime, size: image!.bytes.length, fileName });
      }
      db.durableTransactionSync(() => {
        for (const image of saved) store.addDraftImage(folder, image);
      });
    } catch {
      await removeDraftImageFiles(saved.map((image) => image.fileName));
      return unavailable(reply);
    }
    changed();
    const images: MessageDraftImage[] = store.draftImages(folder);
    return { images };
  });
  server.post<{ Params: { id: string }; Body: { profile: string; imageId?: unknown } }>(api + '/threads/:id/draft-images/remove', async (req, reply) => {
    const body = req.body;
    const folder = req.params.id;
    if (!active() || !validId(folder) || body?.profile !== config.settings.profile || typeof body.imageId !== 'string' || !draftImageId.test(body.imageId)) return invalid(reply);
    if (replies.sending(folder)) return unavailable(reply);
    const fileName = store.removeDraftImage(config.settings.profile, folder, body.imageId);
    if (!fileName) return reply.code(404).send({ message: '图片已不存在。' });
    await removeDraftImageFiles([fileName]);
    changed();
    const images: MessageDraftImage[] = store.draftImages(folder);
    return { images };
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
  server.post<{ Params: { id: string }; Body: { profile: string; sequence: number; priority?: unknown } }>(api + '/threads/:id/priority', async (req, reply) => {
    const body = req.body;
    if (!active() || !validId(req.params.id) || body?.profile !== config.settings.profile || !Number.isSafeInteger(body.sequence) || body.sequence < 1 || !['important', 'normal', 'ignore'].includes(String(body.priority)))
      return invalid(reply);
    const target = store.analysisTarget(body.profile, req.params.id);
    const updated = db.durableTransactionSync(() => store.setAnalysisPriority(body.profile, req.params.id, body.sequence, body.priority as MessageAnalysis['priority']));
    if (!updated) return unavailable(reply);
    if (target === body.sequence) analysis.cancel(req.params.id);
    changed();
    return { analysis: updated };
  });
  server.post<{ Params: { id: string }; Body: { profile: string; lastSequence: number; quotedSequence?: number | null } }>(api + '/threads/:id/analyze', async (req, reply) => {
    const body = req.body;
    if (!active() || !validId(req.params.id) || replies.sending(req.params.id) || body?.profile !== config.settings.profile || !Number.isSafeInteger(body.lastSequence)) return unavailable(reply);
    const quoted = body.quotedSequence;
    if (quoted !== undefined && quoted !== null && (!Number.isSafeInteger(quoted) || quoted <= 0)) return invalid(reply);
    if (!analysis.schedule(req.params.id, true, body.lastSequence, quoted)) return unavailable(reply);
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
      if (next.settings.profile !== config.settings.profile) {
        reader.clear();
        realContactCache.clear();
      }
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
    const draftImageFiles = !body.patch ? store.draftImageFiles(body.profile, req.params.id).map((image) => image.fileName) : [];
    const updated = db.durableTransactionSync(() => store.edit(body.profile, req.params.id, body.lastSequence, body.patch));
    if (!updated) return unavailable(reply);
    if (draftImageFiles.length) await removeDraftImageFiles(draftImageFiles);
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
    autoReply.close();
    reader.clear();
    replies.invalidate();
    cancelRecovery();
    await Promise.all([source.configure(null), analysis.close(), intentPool.close()]);
  });
}
