import { useState, useRef, type RefObject } from 'react';
import type { MessageThread, ReplyTarget } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import type { InboxController } from './useMessageInbox.js';

export function MessageReplyActions({
  zh,
  item,
  inbox,
  client,
  submitRef,
  replyTarget,
  hasImages,
  attachmentsBusy = false,
  onSupplement,
  onComplete,
}: {
  submitRef: RefObject<HTMLButtonElement | null>;
  hasImages: boolean;
  attachmentsBusy?: boolean;
  onSupplement(): void;
  onComplete(): void;
  zh: boolean;
  item: MessageThread;
  inbox: InboxController;
  client: MessageAssistantApiClient;
  replyTarget: ReplyTarget | null;
}) {
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const profile = inbox.data?.settings.profile ?? '';
  const local = item.origin === 'manual';
  const sentReply = item.sentReply?.trim() ?? '';
  const duplicate = item.delivery === 'unknown' && (item.draft.trim() === sentReply || (hasImages && (item.draft.trim() || '[图片]') === sentReply));
  const eligible = !local && item.canReply && !duplicate && item.delivery !== 'sending';
  const learn = inbox.data?.ai.learnStyle;
  async function run(action: 'send' | 'learn' | 'local') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFeedback('');
    let completed = false;
    // 发送前先由服务端 dry-run 核对收件人并换取一次性 token，随后立即发送，不再二次弹窗确认。
    let stage: 'prepare' | 'send' = 'prepare';
    try {
      await inbox.flush(item.id);
      if (action === 'local' && local) {
        await client.recordLocalReply(item.id, profile, item.lastSequence, item.draft);
        completed = true;
      } else if (action === 'learn') {
        const habits = await client.learnReply(item.id, profile, item.lastSequence, item.draft);
        setFeedback(zh ? '已学习 · ' + habits.summary : 'Style updated · ' + habits.count);
      } else if (action === 'send' && eligible) {
        const preview = await client.previewReply(item.id, profile, item.lastSequence, item.draft, replyTarget?.sequence ?? null);
        stage = 'send';
        const response = await client.sendReply(item.id, preview.token);
        completed = response.delivery === 'sent';
      }
    } catch {
      setFeedback(
        action === 'send' && stage === 'send'
          ? zh
            ? '未确认发送结果，请在钉钉核实，避免重复发送。'
            : 'Check DingTalk before trying again.'
          : action === 'local'
            ? zh
              ? '记录失败，草稿已保留，请重试。'
              : 'Reply not recorded. Check your draft and retry.'
            : action === 'learn'
              ? zh
                ? '学习失败，请检查草稿是否已保存。'
                : 'Save your draft and try again.'
              : zh
                ? '无法核对原消息或账号。请刷新后重试。'
                : 'Could not verify the account or original message. Refresh and try again.',
      );
    } finally {
      await inbox.refresh();
      setBusy(false);
      lock.current = false;
      if (completed) requestAnimationFrame(onComplete);
    }
  }
  return (
    <>
      {item.delivery === 'sending' && <small role="status">{zh ? '正在核实投递…' : 'Checking delivery…'}</small>}
      {item.delivery === 'unknown' && <small role="alert">{zh ? '上次投递结果不明，请在钉钉核实。已阻止重复发送。' : 'Delivery unknown. Check DingTalk. Resending is blocked.'}</small>}
      {(item.origin === 'dingtalk' || item.origin === 'outbound') && !item.canReply && <p className="ma-hint">{zh ? '缺少收件人身份，无法直接发送。' : 'Missing recipient identity. This reply cannot be sent directly.'}</p>}
      <div className="ma-row ma-wrap">
        {learn && (
          <Button size="compact" disabled={busy || !item.draft.trim() || item.draft.trim() === item.analysis?.reply} onClick={() => run('learn')}>
            {zh ? '从此草稿学习' : 'Learn from draft'}
          </Button>
        )}
        {duplicate && (
          <Button size="compact" disabled={busy} onClick={onSupplement}>
            {zh ? '另写一条' : 'Write another reply'}
          </Button>
        )}
        {(eligible || local) && (
          <Button
            ref={submitRef}
            size="compact"
            variant="primary"
            title={zh ? 'Enter 发送，Shift + Enter 换行' : 'Enter to send, Shift + Enter for a new line'}
            disabled={(!item.draft.trim() && !hasImages) || busy || attachmentsBusy}
            onClick={() => run(local ? 'local' : 'send')}
          >
            {local ? (zh ? '记录回复 · 仅本机' : 'Record locally') : zh ? '发送' : 'Send'}
          </Button>
        )}
        {feedback && <small role="status">{feedback}</small>}
      </div>
    </>
  );
}
