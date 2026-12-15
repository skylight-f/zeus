import { useState, useRef } from 'react';
import type { MessageThread, ReplyPreview } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import type { InboxController } from './useMessageInbox.js';

export function MessageReplyActions({ zh, item, inbox, client }: { zh: boolean; item: MessageThread; inbox: InboxController; client: MessageAssistantApiClient }) {
  const [preview, setPreview] = useState<ReplyPreview | null>(null);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const lock = useRef(false);
  const profile = inbox.data?.settings.profile ?? '';
  const eligible = item.origin === 'dingtalk' && item.canReply && !item.delivery;
  const unchanged = preview && preview.sequence === item.sequence && preview.draft === item.draft && preview.conversationId === item.conversationId;
  const learn = inbox.data?.ai.learnStyle;
  async function run(action: 'preview' | 'learn' | 'send') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFeedback('');
    try {
      await inbox.flush(item.id);
      if (action === 'learn') {
        const habits = await client.learnReply(item.id, profile, item.lastSequence, item.draft);
        setFeedback(zh ? '已学习 · ' + habits.summary : 'Style updated · ' + habits.count);
      } else if (action === 'preview') {
        setChecked(false);
        setPreview(await client.previewReply(item.id, profile, item.lastSequence, item.draft));
      } else if (preview && checked && unchanged && eligible) {
        const response = await client.sendReply(item.id, preview.token);
        setFeedback(response.delivery === 'sent' ? (zh ? '已发送' : 'Sent') : zh ? '回执不明，请在钉钉核实。' : 'Check delivery in DingTalk.');
      }
    } catch {
      setFeedback(
        action === 'send'
          ? zh
            ? '未确认发送结果，请在钉钉核实，避免重复发送。'
            : 'Check DingTalk before trying again.'
          : action === 'learn'
            ? zh
              ? '学习失败，请检查草稿是否已保存。'
              : 'Save your draft and try again.'
            : zh
              ? '无法核对原消息或账号。请刷新后重试，或复制回复。'
              : 'Could not verify the account or original message. Refresh or copy your reply.',
      );
    } finally {
      if (action === 'send') setPreview(null);
      await inbox.refresh();
      setBusy(false);
      lock.current = false;
    }
  }
  return (
    <>
      {item.delivery && (
        <p role="status" className="ma-hint">
          {item.delivery === 'sending'
            ? zh
              ? '正在核实投递…'
              : 'Checking delivery…'
            : item.delivery === 'sent'
              ? zh
                ? '已回复这条消息'
                : 'Already replied'
              : zh
                ? '上次投递结果不明，请在钉钉核实。已阻止重复发送。'
                : 'Delivery unknown. Check DingTalk. Resending is blocked.'}
        </p>
      )}
      {item.origin === 'dingtalk' && !item.canReply && <p className="ma-hint">{zh ? '缺少原消息身份，仅可复制后在钉钉回复。' : 'Missing original message ID. Copy your reply to DingTalk.'}</p>}
      <div className="ma-row ma-wrap">
        {learn && (
          <Button size="compact" disabled={busy || !item.draft.trim() || item.draft.trim() === item.analysis?.reply} onClick={() => run('learn')}>
            {zh ? '从此草稿学习' : 'Learn from draft'}
          </Button>
        )}
        {eligible && (
          <Button size="compact" variant="primary" disabled={!item.draft.trim() || busy} onClick={() => run('preview')}>
            {zh ? '预览并发送…' : 'Review and send…'}
          </Button>
        )}
        {feedback && <small role="status">{feedback}</small>}
      </div>
      {preview && (
        <FormDialog
          zh={zh}
          className="ma-dialog"
          title={zh ? '确认引用回复' : 'Confirm quoted reply'}
          busy={busy}
          submitBusyLabel={zh ? '正在发送…' : 'Sending…'}
          submitLabel={zh ? '确认发送到钉钉' : 'Send to DingTalk'}
          onClose={() => setPreview(null)}
          submitDisabled={!unchanged || !eligible || !checked}
          onSubmit={(event) => {
            event.preventDefault();
            void run('send');
          }}
        >
          <p>
            {zh ? '发送账号' : 'Account'} · {preview.account} ({profile})
          </p>
          <strong>{preview.group ? (zh ? '群聊 · ' : 'Group · ') + preview.group + (zh ? '（全群可见）' : ' (visible to all members)') : (zh ? '私聊 · ' : 'Direct · ') + preview.sender}</strong>
          <small className="ma-target">{preview.conversationId}</small>
          {unchanged && eligible ? (
            <>
              <p className="ma-target">
                {preview.sender} · {item.text.slice(0, 300)}
              </p>
              <textarea readOnly aria-label={zh ? '将发送的全文' : 'Full reply'} rows={7} value={preview.draft} />
              <label className="ma-option">
                <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
                {zh ? '已核对收件人和正文，确认可以分享其中的信息' : 'I checked the recipient and content and approve sharing it.'}
              </label>
              <small>{zh ? '预览有效期 2 分钟。仅发送上方回复并引用原消息，保留钉钉默认 AI 标识。' : 'Valid for two minutes. Only the displayed reply and original quote will be sent, with DingTalk’s default AI label.'}</small>
            </>
          ) : (
            <p role="alert">{zh ? '消息或草稿已变化，请关闭并重新预览。' : 'The message or draft changed. Close and review again.'}</p>
          )}
        </FormDialog>
      )}
    </>
  );
}
