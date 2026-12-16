import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import type { FastifyInstance } from 'fastify';
import type { ReplyPreview } from '@astra/shared';
import type { AstraDatabase, MessageAssistantStore } from '@astra/storage';
import { findDingTalkCli, readDingTalkAccounts } from './dingTalkCalendarSource.js';
import { learnReply } from './messageAssistantContext.js';

interface Target {
  original: string;
  senderId: string;
}
interface Receipt {
  dryRun?: boolean;
  willSend?: boolean;
  referencedMessage?: { messageId?: string };
  conversationId?: string;
  messageId?: string;
  openMessageId?: string;
  openTaskId?: string;
  messageRef?: { openMessageId?: string; openConversationId?: string };
  deliveryStatus?: string;
  messages?: { messageId: string; conversationId: string }[];
}
interface Ticket extends ReplyPreview, Target {
  profile: string;
  id: string;
  requestId: string;
  cli: string;
  lastSequence: number;
  /** 主动发起的会话没有来信 anchor，投递核对时不按会话 ID 比对。 */
  isOutbound: boolean;
}
function execute(ticket: Ticket, args: string[], body?: string) {
  return new Promise<Receipt | undefined>((resolve) => {
    const child = execFile(ticket.cli, ['--profile', ticket.profile, 'chat', ...args, '--format', 'json'], { cwd: homedir(), timeout: 25000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
      if (error) return resolve(undefined);
      try {
        resolve(JSON.parse(stdout) as Receipt);
      } catch {
        resolve(undefined);
      }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(body);
  });
}
// 预览和确认只变更确认标志。原文与草稿不进入进程参数、日志或命令历史。
function reply(ticket: Ticket, confirmed: boolean) {
  return execute(
    ticket,
    [
      '+messages-reply',
      '--as',
      'user',
      '--group',
      ticket.conversationId,
      '--message-id',
      ticket.original,
      '--ref-sender',
      ticket.senderId,
      '--content',
      '-',
      '--body-stdin',
      '--wait-delivery',
      '--uuid',
      ticket.requestId,
      confirmed ? '--yes' : '--dry-run',
    ],
    ticket.draft,
  );
}
/** 不引用任何消息时按当前会话直接发送；群聊用群 ID，单聊用真实 openDingTalkId。 */
function send(ticket: Ticket, confirmed: boolean) {
  const targetArgs = ticket.group ? ['--group', ticket.conversationId] : ['--open-dingtalk-id', ticket.senderId];
  return execute(ticket, ['+messages-send', '--as', 'user', ...targetArgs, '--text', '-', '--body-stdin', '--wait-delivery', '--uuid', ticket.requestId, confirmed ? '--yes' : '--dry-run'], ticket.draft);
}

async function delivered(ticket: Ticket) {
  if (ticket.mode === 'direct') {
    const result = await send(ticket, true);
    if (!result || result.dryRun) return false;
    // 新发送流程优先返回 openTaskId；查询到真实消息才算送达，未知状态绝不重发。
    if (!result.openTaskId) {
      const messageId = result.openMessageId ?? result.messageId;
      return Boolean(messageId && (ticket.isOutbound || !result.conversationId || result.conversationId === ticket.conversationId));
    }
    const status = await execute(ticket, ['+messages-query-send-status', '--open-task-id', result.openTaskId]);
    const messageId = status?.openMessageId ?? status?.messageRef?.openMessageId ?? status?.messageId;
    const conversationId = status?.conversationId ?? status?.messageRef?.openConversationId;
    if (!messageId) return false;
    // 主动私聊返回的是真实会话 ID，与本地存的 openDingTalkId 不同，不能据此判失败。
    if (!ticket.isOutbound && conversationId && conversationId !== ticket.conversationId) return false;
    if (['failed', 'error', 'rejected', 'canceled'].includes(String(status?.deliveryStatus).toLowerCase())) return false;
    return true;
  }
  const result = await reply(ticket, true);
  if (!result?.messageId || result.dryRun || result.conversationId !== ticket.conversationId || result.messageId === ticket.original) return false;
  if (['success', 'sent', 'delivered'].includes(String(result.deliveryStatus).toLowerCase())) return true;
  // 只有精确读回新消息才能补证未明确标记成功的回执，不重新投递。
  const read = await execute(ticket, ['+messages-mget', '--msg-ids', result.messageId, '--no-threads', '--no-reactions']);
  return read?.messages?.some((m) => m.messageId === result.messageId && m.conversationId === ticket.conversationId) === true;
}

export function registerDingTalkReplies(
  server: FastifyInstance,
  api: string,
  db: AstraDatabase,
  store: MessageAssistantStore,
  options: {
    active(): boolean;
    profile(): string;
    learn(): boolean;
    changed(): void;
    cancel(id: string): void;
  },
) {
  let ticket: Ticket | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function invalidate() {
    clearTimeout(expiry);
    ticket = undefined;
  }
  const pending = new Map<string, number>();
  const route = api + '/threads/:id';
  /** 自动回复固定引用被回复的真实来信，复用同一套投递核对与未知回执保护。 */
  function autoSend(profile: string, id: string, sequence: number, requestId: string, body: string) {
    const skipped = { started: false as const, done: Promise.resolve('skipped' as const) };
    if (!options.active() || !profile || profile !== options.profile() || pending.has(id)) return skipped;
    const cli = findDingTalkCli();
    if (!cli) return skipped;
    const item = store.list(profile, id)[0];
    const address = db.get<{ original: string; senderId: string; conversationId: string; kind: string; group: string; sender: string }>(
      `SELECT coalesce(e.original_id,'') AS original,e.sender_id AS senderId,e.conversation_id AS conversationId,e.kind,e.group_name AS "group",e.sender
       FROM message_assistant_entries e JOIN message_assistant_threads t ON t.id=e.thread_id
       WHERE t.profile=? AND t.id=? AND t.origin='dingtalk' AND e.sequence=? AND e.reply_to IS NULL AND e.sender_id IS NOT NULL AND e.original_id IS NOT NULL`,
      [profile, id, sequence],
    );
    if (!item || !address?.original || !address.senderId) return skipped;
    const ticket: Ticket = {
      token: '',
      account: '',
      conversationId: address.conversationId,
      sender: address.sender,
      group: address.kind === 'mention' ? address.group : '',
      draft: body,
      sequence,
      expiresAt: 0,
      mode: 'quote',
      original: address.original,
      senderId: address.senderId,
      profile,
      id,
      requestId,
      cli,
      lastSequence: item.lastSequence,
      isOutbound: false,
    };
    const outgoing = db.durableTransactionSync(() => store.recordAutoReply(profile, id, sequence, requestId, body, 'unknown'));
    if (!outgoing) return skipped;
    pending.set(id, outgoing);
    options.cancel(id);
    options.changed();
    const done = (async () => {
      let sent = false;
      try {
        sent = await delivered(ticket).catch(() => false);
        if (sent) db.durableTransactionSync(() => store.confirmAutoReply(requestId));
      } catch {
        /* 未知回执保留占位，不重试。 */
      } finally {
        pending.delete(id);
        options.changed();
      }
      return sent ? ('sent' as const) : ('unknown' as const);
    })();
    return { started: true as const, done };
  }
  function current(id: string, profile: string, lastSequence: number, draft: string) {
    if (!options.active() || !profile || profile !== options.profile() || pending.has(id)) return;
    const item = store.list(profile, id)[0];
    if (!item || (item.origin !== 'dingtalk' && item.origin !== 'outbound') || !item.canReply || item.lastSequence !== lastSequence || item.draft !== draft || !draft.trim() || draft.includes('\0')) return;
    // 未知回执不可重试。即使已另发过补充，也不能重发这条来信下仍待核实的原文。
    const uncertain = db.select<{ body: string }>("SELECT d.body FROM message_assistant_entries e JOIN message_assistant_deliveries d ON d.sequence=e.sequence WHERE e.reply_to=? AND d.state='unknown'", [item.sequence]);
    const normalize = (body: string) => body.trim().replace(/\r\n?/g, '\n');
    if (!uncertain.some(({ body }) => normalize(body) === normalize(draft))) return item;
  }
  /**
   * 取本会话里未被回复过的目标及真实收件人身份。
   * dingtalk 来信需带可核对的原消息；outbound 会话的锚点只有 openDingTalkId，天然只能 direct 发送。
   */
  function target(id: string, profile: string, sequence: number) {
    return db.get<Target>(
      `SELECT coalesce(e.original_id,'') AS original,e.sender_id AS senderId FROM message_assistant_entries e
       JOIN message_assistant_threads t ON t.id=e.thread_id
       WHERE t.profile=? AND t.id=? AND e.sequence=? AND e.reply_to IS NULL AND e.sender_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM message_assistant_deliveries d WHERE d.sequence=e.sequence)
       AND (t.origin='outbound' OR e.original_id IS NOT NULL)`,
      [profile, id, sequence],
    );
  }
  server.post<{ Params: { id: string }; Body: { profile: string; lastSequence: number; draft: string; targetSequence?: number | null } }>(route + '/preview', async (req, res) => {
    const { id } = req.params;
    const { profile, lastSequence, draft, targetSequence } = req.body ?? {};
    const item = current(id, profile, lastSequence, draft);
    const mode: ReplyPreview['mode'] = targetSequence == null ? 'direct' : 'quote';
    const quoteSequence = mode === 'quote' ? (targetSequence as number) : undefined;
    const address = item ? target(id, profile, quoteSequence ?? item.sequence) : undefined;
    const cli = findDingTalkCli();
    if (!item || !cli) return res.code(409).send({ message: '请检查账号与草稿。' });
    if (mode === 'quote' && !address) return res.code(409).send({ message: '请检查所选原消息与账号。' });
    // 单聊直接发送必须有真实 openDingTalkId；伪身份只能复制后手动发送。
    if (mode === 'direct' && !item.group && (!address || address.senderId.startsWith('direct:'))) return res.code(409).send({ message: '缺少收件人身份，仅可复制后在钉钉回复。' });
    const account = (await readDingTalkAccounts().catch(() => [])).find((a) => a.profile === profile);
    if (!account) return res.code(409).send({ message: '钉钉账号不可用。' });
    const view: ReplyPreview = {
      account: account.label,
      token: randomUUID(),
      expiresAt: Date.now() + 120000,
      conversationId: item.conversationId,
      group: item.group,
      sender: item.sender,
      draft,
      sequence: item.sequence,
      mode,
      ...(quoteSequence === undefined ? {} : { quotedSequence: quoteSequence }),
    };
    const next: Ticket = { ...view, original: address?.original ?? '', senderId: address?.senderId ?? '', profile, id, lastSequence, cli, requestId: randomUUID(), isOutbound: item.origin === 'outbound' };
    const check = mode === 'quote' ? await reply(next, false) : await send(next, false);
    const addressMatched = mode === 'quote' ? check?.referencedMessage?.messageId === address?.original : true;
    const checkMatched = mode === 'quote' ? check?.dryRun === true && check?.willSend === false : check?.dryRun !== false && check?.willSend !== true;
    const conversationMatched = next.isOutbound || !check?.conversationId || check.conversationId === item.conversationId;
    if (!checkMatched || !addressMatched || !conversationMatched || !current(id, profile, lastSequence, draft))
      return res.code(409).send({ message: mode === 'quote' ? '钉钉未能核对原会话，请重新预览。' : '钉钉未能核对发送目标，请重新预览。' });
    view.expiresAt = Date.now() + 120000;
    next.expiresAt = view.expiresAt;
    invalidate();
    ticket = next;
    expiry = setTimeout(invalidate, 120000);
    expiry.unref();
    return view;
  });
  server.post<{ Params: { id: string }; Body: { token: string; confirmed: boolean } }>(route + '/send', async (req, res) => {
    const saved = ticket;
    if (!saved || req.body?.confirmed !== true || saved.token !== req.body.token || saved.id !== req.params.id) return res.code(409).send({ message: '请重新确认回复。' });
    invalidate();
    const { id, profile, lastSequence, draft, sequence, mode, quotedSequence } = saved;
    const item = current(id, profile, lastSequence, draft);
    if (!item || Date.now() >= saved.expiresAt || findDingTalkCli() !== saved.cli || item.sequence !== sequence || item.conversationId !== saved.conversationId)
      return res.code(409).send({ message: '收件人、消息或草稿已变更，请重新确认。' });
    if (mode === 'quote') {
      const quote = target(id, profile, quotedSequence ?? sequence);
      if (quote?.original !== saved.original || quote?.senderId !== saved.senderId) return res.code(409).send({ message: '引用消息已变更，请重新确认。' });
    } else if (!item.group) {
      // 单聊直接发送的收件人来自最新来信，群聊则只按会话 ID 核对。
      if (target(id, profile, item.sequence)?.senderId !== saved.senderId) return res.code(409).send({ message: '收件人已变更，请重新确认。' });
    }
    // 调用前持久占位。异常中断后仍按未知处理，重启和重复点击都不能触发二次投递。
    const outgoing = db.durableTransactionSync(() => store.recordReply(item, saved.requestId, 'unknown'));
    pending.set(id, outgoing);
    options.cancel(id);
    options.changed();
    const learn = options.learn();
    try {
      const sent = await delivered(saved).catch(() => false);
      if (sent)
        db.durableTransactionSync(() => {
          store.confirmReply(item, saved.requestId);
          if (learn && options.learn() && profile === options.profile()) learnReply(db, profile, item);
        });
      return { delivery: sent ? 'sent' : 'unknown' };
    } finally {
      pending.delete(id);
      options.changed();
    }
  });
  return {
    sending: (id: string) => pending.has(id),
    sendingSequence: (id: string) => pending.get(id),
    busy: () => pending.size > 0,
    invalidate,
    autoSend,
  };
}
