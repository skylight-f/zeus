import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import type { FastifyInstance } from 'fastify';
import type { MessageThread, ReplyPreview } from '@astra/shared';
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
  deliveryStatus?: string;
  messages?: { messageId: string; conversationId: string }[];
}
interface Ticket extends ReplyPreview, Target {
  profile: string;
  id: string;
  requestId: string;
  cli: string;
  lastSequence: number;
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
async function delivered(ticket: Ticket) {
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
  function current(id: string, profile: string, lastSequence: number, draft: string) {
    if (!options.active() || !profile || profile !== options.profile() || pending.has(id)) return;
    const item = store.list(profile, id)[0];
    if (item?.origin !== 'dingtalk' || !item.canReply || item.lastSequence !== lastSequence || item.draft !== draft || !draft.trim() || draft.includes('\0')) return;
    // 未知回执不可重试。即使已另发过补充，也不能重发这条来信下仍待核实的原文。
    const uncertain = db.select<{ body: string }>("SELECT d.body FROM message_assistant_entries e JOIN message_assistant_deliveries d ON d.sequence=e.sequence WHERE e.reply_to=? AND d.state='unknown'", [item.sequence]);
    const normalize = (body: string) => body.trim().replace(/\r\n?/g, '\n');
    if (!uncertain.some(({ body }) => normalize(body) === normalize(draft))) return item;
  }
  function target(item: MessageThread) {
    return db.get<Target>('SELECT original_id AS original,sender_id AS senderId FROM message_assistant_entries WHERE thread_id=? AND sequence=?', [item.id, item.sequence]);
  }
  server.post<{ Params: { id: string }; Body: { profile: string; lastSequence: number; draft: string } }>(route + '/preview', async (req, res) => {
    const { id } = req.params;
    const { profile, lastSequence, draft } = req.body ?? {};
    const item = current(id, profile, lastSequence, draft);
    const address = item && target(item);
    const cli = findDingTalkCli();
    if (!item || !address || !cli) return res.code(409).send({ message: '请检查账号、原消息与草稿。' });
    const account = (await readDingTalkAccounts().catch(() => [])).find((a) => a.profile === profile);
    if (!account) return res.code(409).send({ message: '钉钉账号不可用。' });
    const view: ReplyPreview = { account: account.label, token: randomUUID(), expiresAt: Date.now() + 120000, conversationId: item.conversationId, group: item.group, sender: item.sender, draft, sequence: item.sequence };
    const next: Ticket = { ...view, ...address, profile, id, lastSequence, cli, requestId: randomUUID() };
    const check = await reply(next, false);
    if (check?.dryRun !== true || check.willSend !== false || check.referencedMessage?.messageId !== address.original || check.conversationId !== item.conversationId || !current(id, profile, lastSequence, draft))
      return res.code(409).send({ message: '钉钉未能核对原会话，请重新预览。' });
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
    const { id, profile, lastSequence, draft, sequence } = saved;
    const item = current(id, profile, lastSequence, draft);
    if (
      !item ||
      Date.now() >= saved.expiresAt ||
      findDingTalkCli() !== saved.cli ||
      item.sequence !== sequence ||
      item.conversationId !== saved.conversationId ||
      target(item)?.original !== saved.original ||
      target(item)?.senderId !== saved.senderId
    )
      return res.code(409).send({ message: '收件人、消息或草稿已变更，请重新确认。' });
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
  };
}
