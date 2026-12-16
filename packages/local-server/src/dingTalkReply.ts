import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
  messages?: { messageId: string; conversationId: string; text?: string }[];
}
type ReplyImage = { id: string; name: string; mime: string; size: number; fileName: string };
type Delivery = { sent: boolean; messageId?: string; conversationId?: string; text?: string };
interface Ticket extends ReplyPreview, Target {
  profile: string;
  id: string;
  requestId: string;
  cli: string;
  lastSequence: number;
  /** 主动发起的会话没有来信 anchor，投递核对时不按会话 ID 比对。 */
  isOutbound: boolean;
  images: ReplyImage[];
  imageRoot: string;
}
function execute(ticket: Ticket, args: string[], body?: string, cwd = homedir()) {
  return new Promise<Receipt | undefined>((resolve) => {
    const child = execFile(ticket.cli, ['--profile', ticket.profile, 'chat', ...args, '--format', 'json'], { cwd, timeout: 25000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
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
  if (ticket.images.length) {
    // 本地图片由 DWS 上传后以单条富文本发送，正文和图片引用都不能进入进程参数。
    const images = ticket.images.map((image) => `![图片](./${image.fileName})`).join('\n');
    const markdown = [ticket.draft.trim(), images].filter(Boolean).join('\n\n');
    return execute(ticket, ['+messages-send', '--as', 'user', ...targetArgs, '--markdown', '-', '--body-stdin', '--wait-delivery', '--uuid', ticket.requestId, confirmed ? '--yes' : '--dry-run'], markdown, ticket.imageRoot);
  }
  return execute(ticket, ['+messages-send', '--as', 'user', ...targetArgs, '--text', '-', '--body-stdin', '--wait-delivery', '--uuid', ticket.requestId, confirmed ? '--yes' : '--dry-run'], ticket.draft);
}

async function imagesAvailable(root: string, images: ReplyImage[]) {
  if (!images.length) return true;
  try {
    await Promise.all(
      images.map(async (image) => {
        const info = await stat(join(root, image.fileName));
        if (!info.isFile() || info.size <= 0) throw new Error('图片不可用');
      }),
    );
    return true;
  } catch {
    return false;
  }
}

async function delivered(ticket: Ticket): Promise<Delivery> {
  if (ticket.mode === 'direct') {
    const result = await send(ticket, true);
    if (!result || result.dryRun) return { sent: false };
    let messageId = result.openMessageId ?? result.messageId;
    let conversationId = result.conversationId;
    let deliveryStatus = result.deliveryStatus;
    // 新发送流程优先返回 openTaskId；查询到真实消息才算送达，未知状态绝不重发。
    if (result.openTaskId) {
      const status = await execute(ticket, ['+messages-query-send-status', '--open-task-id', result.openTaskId]);
      messageId = status?.openMessageId ?? status?.messageRef?.openMessageId ?? status?.messageId;
      conversationId = status?.conversationId ?? status?.messageRef?.openConversationId;
      deliveryStatus = status?.deliveryStatus;
      if (!messageId) return { sent: false };
      // 主动私聊返回的是真实会话 ID，与本地存的 openDingTalkId 不同，不能据此判失败。
      if (!ticket.isOutbound && conversationId && conversationId !== ticket.conversationId) return { sent: false };
      if (['failed', 'error', 'rejected', 'canceled'].includes(String(deliveryStatus).toLowerCase())) return { sent: false };
    } else if (!messageId || (!ticket.isOutbound && result.conversationId && result.conversationId !== ticket.conversationId)) {
      return { sent: false };
    }
    let text: string | undefined;
    // 带图片的本地回复读取钉钉实际正文，保留媒体占位符供时间线加载原图。
    if (ticket.images.length && messageId) {
      const read = await execute(ticket, ['+messages-mget', '--msg-ids', messageId, '--no-threads', '--no-reactions']);
      const message = read?.messages?.find((item) => item.messageId === messageId);
      if (typeof message?.text === 'string' && message.text.trim()) text = message.text;
    }
    return { sent: true, messageId, conversationId, text };
  }
  const result = await reply(ticket, true);
  if (!result?.messageId || result.dryRun || result.conversationId !== ticket.conversationId || result.messageId === ticket.original) return { sent: false };
  if (['success', 'sent', 'delivered'].includes(String(result.deliveryStatus).toLowerCase())) return { sent: true, messageId: result.messageId, conversationId: result.conversationId };
  // 只有精确读回新消息才能补证未明确标记成功的回执，不重新投递。
  const read = await execute(ticket, ['+messages-mget', '--msg-ids', result.messageId, '--no-threads', '--no-reactions']);
  const sent = read?.messages?.some((m) => m.messageId === result.messageId && m.conversationId === ticket.conversationId) === true;
  return sent ? { sent: true, messageId: result.messageId, conversationId: result.conversationId } : { sent: false };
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
    imageRoot: string;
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
      images: [],
      imageRoot: options.imageRoot,
    };
    const outgoing = db.durableTransactionSync(() => store.recordAutoReply(profile, id, sequence, requestId, body, 'unknown'));
    if (!outgoing) return skipped;
    pending.set(id, outgoing);
    options.cancel(id);
    options.changed();
    const done = (async () => {
      let sent = false;
      try {
        sent = (await delivered(ticket).catch(() => ({ sent: false }))).sent;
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
    if (!item || (item.origin !== 'dingtalk' && item.origin !== 'outbound') || !item.canReply || item.lastSequence !== lastSequence || item.draft !== draft || draft.includes('\0')) return;
    const hasImages = store.draftImages(id).length > 0;
    if (!draft.trim() && !hasImages) return;
    // 未知回执不可重试。即使已另发过补充，也不能重发这条来信下仍待核实的原文。
    const uncertain = db.select<{ body: string }>("SELECT d.body FROM message_assistant_entries e JOIN message_assistant_deliveries d ON d.sequence=e.sequence WHERE e.reply_to=? AND d.state='unknown'", [item.sequence]);
    const normalize = (body: string) => body.trim().replace(/\r\n?/g, '\n');
    const candidates = [normalize(draft), normalize(hasImages ? draft.trim() || '[图片]' : draft)];
    if (!uncertain.some(({ body }) => candidates.includes(normalize(body)))) return item;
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
  /** 直接发送只需要当前来信的真实身份；已回复过的单聊仍可继续发送后续消息。 */
  function recipient(id: string, profile: string, sequence: number) {
    return db.get<Target>(
      `SELECT coalesce(e.original_id,'') AS original,e.sender_id AS senderId FROM message_assistant_entries e
       JOIN message_assistant_threads t ON t.id=e.thread_id
       WHERE t.profile=? AND t.id=? AND e.sequence=? AND e.reply_to IS NULL AND e.sender_id IS NOT NULL
       AND (t.origin='outbound' OR e.original_id IS NOT NULL)`,
      [profile, id, sequence],
    );
  }
  function sameImages(current: ReplyImage[], expected: ReplyImage[]) {
    return current.length === expected.length && current.every((image, index) => image.id === expected[index]?.id && image.fileName === expected[index]?.fileName);
  }
  server.post<{ Params: { id: string }; Body: { profile: string; lastSequence: number; draft: string; targetSequence?: number | null } }>(route + '/preview', async (req, res) => {
    const { id } = req.params;
    const { profile, lastSequence, draft, targetSequence } = req.body ?? {};
    const item = current(id, profile, lastSequence, draft);
    const images = item ? store.draftImageFiles(profile, id) : [];
    // 单聊直接发送必须有真实 openDingTalkId；伪身份只能复制后手动发送。
    const hasImages = images.length > 0;
    // 引用回复不支持图片，附带图片时按直接消息发送，不引用原消息。
    const mode: ReplyPreview['mode'] = hasImages ? 'direct' : targetSequence == null ? 'direct' : 'quote';
    const quoteSequence = mode === 'quote' ? (targetSequence as number) : undefined;
    const address = item ? (mode === 'quote' ? target(id, profile, quoteSequence as number) : recipient(id, profile, item.sequence)) : undefined;
    const cli = findDingTalkCli();
    if (!item || !cli) return res.code(409).send({ message: '请检查账号与草稿。' });
    if (mode === 'quote' && !address) return res.code(409).send({ message: '请检查所选原消息与账号。' });
    if (!(await imagesAvailable(options.imageRoot, images))) return res.code(409).send({ message: '草稿图片不可用，请重新添加后再试。' });
    // 单聊直接发送必须有真实 openDingTalkId；伪身份只能复制后手动发送。
    if (mode === 'direct' && !item.group && (!address || address.senderId.startsWith('direct:'))) return res.code(409).send({ message: '缺少收件人身份，无法直接发送。' });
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
    const next: Ticket = {
      ...view,
      original: address?.original ?? '',
      senderId: address?.senderId ?? '',
      profile,
      id,
      lastSequence,
      cli,
      requestId: randomUUID(),
      isOutbound: item.origin === 'outbound',
      images,
      imageRoot: options.imageRoot,
    };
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
    if (!sameImages(store.draftImageFiles(profile, id), saved.images)) return res.code(409).send({ message: '草稿图片已变更，请重新确认。' });
    if (mode === 'quote') {
      const quote = target(id, profile, quotedSequence ?? sequence);
      if (quote?.original !== saved.original || quote?.senderId !== saved.senderId) return res.code(409).send({ message: '引用消息已变更，请重新确认。' });
    } else if (!item.group) {
      // 单聊直接发送的收件人来自最新来信，群聊则只按会话 ID 核对。
      if (recipient(id, profile, item.sequence)?.senderId !== saved.senderId) return res.code(409).send({ message: '收件人已变更，请重新确认。' });
    }
    // 调用前持久占位。异常中断后仍按未知处理，重启和重复点击都不能触发二次投递。
    const placeholder = saved.images.length ? item.draft.trim() || '[图片]' : item.draft;
    const outgoing = db.durableTransactionSync(() => store.recordReply(item, saved.requestId, 'unknown', placeholder));
    pending.set(id, outgoing);
    options.cancel(id);
    options.changed();
    const learn = options.learn();
    try {
      const result: Delivery = await delivered(saved).catch(() => ({ sent: false }));
      const sent = result.sent;
      let removedFiles: string[] = [];
      if (sent)
        db.durableTransactionSync(() => {
          store.confirmReply(item, saved.requestId);
          if (saved.images.length) {
            store.applySentImageMessage(outgoing, saved.requestId, { messageId: result.messageId, conversationId: result.conversationId, text: result.text });
            removedFiles = store.deleteDraftImages(
              item.id,
              saved.images.map((image) => image.id),
            );
          }
          if (learn && options.learn() && profile === options.profile()) learnReply(db, profile, item);
        });
      for (const fileName of removedFiles) {
        await unlink(join(options.imageRoot, fileName)).catch(() => {});
      }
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
