import { useRef, useState } from 'react';
import { SparkleIcon } from '@phosphor-icons/react/dist/csr/Sparkle';
import { ContactReplySettings } from './ContactReplySettings.js';
import type { MessageModels } from './useMessageModels.js';
import type { MessageAiSettings, MessageEdits, MessageThread, ReplyTarget } from '@astra/shared';
import type { StructuredToken } from '../../session/StructuredComposerInput.js';
import { MarkdownComposerEditor, type ComposerInputHandle } from '../../session/MarkdownComposerEditor.js';
import { Button } from '../../ui/Button.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import type { InboxController } from './useMessageInbox.js';
import { MessageReplyActions } from './MessageReplyActions.js';

const noTokens: StructuredToken[] = [];
const draftLimit = 64000;

type Props = {
  zh: boolean;
  item: MessageThread;
  inbox: InboxController;
  client: MessageAssistantApiClient;
  configured: boolean;
  defaults: MessageAiSettings;
  modelCatalog: MessageModels;
  feedback: string;
  replyTarget: ReplyTarget | null;
  onClearTarget(): void;
  onSent(): void;
  onUpdate(patch: Partial<MessageEdits>): void;
  onSettings(): void;
  onAnalyze(): Promise<void>;
  onCopy(value: string): Promise<void>;
  clearFeedback(): void;
};

/** 灰字不进入草稿，发送和学习始终只读取输入框里的正文。 */
export function MessageReplyComposer({ zh, item, inbox, client, configured, defaults, modelCatalog, feedback, replyTarget, onClearTarget, onSent, onUpdate, onSettings, onAnalyze, onCopy, clearFeedback }: Props) {
  const editor = useRef<ComposerInputHandle | null>(null);
  const composing = useRef(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const busy = item.analysisState === 'waiting' || item.analysisState === 'working';
  const failed = item.analysisState === 'failed';
  const continuing = item.delivery === 'sent' || item.delivery === 'local' || item.delivery === 'unknown';
  const reply = !busy && item.delivery !== 'sending' && item.analysis?.reply ? item.analysis.reply.replace(/\r\n?/g, '\n') : '';
  const identity = item.sequence + ':' + reply;
  const suggestion = !item.draft && reply && dismissed !== identity ? reply : null;
  const canPreview = reply && !suggestion && reply !== item.draft;
  const canAppend = item.draft && !item.draft.endsWith('\n' + reply) && item.draft.length + reply.length < draftLimit;
  const disclosure = zh
    ? '生成建议会将来信、同一来源已发或手动记录的回复、已开启的关联资料、备注和草稿发给所选模型。支持图片的模型接收原图，其他模型接收本机识别的文字。'
    : 'The model receives messages, sent or recorded replies from this chat, enabled context, notes and draft. Images are included when supported. Otherwise, locally recognized text is used.';
  function actionLabel() {
    if (!configured) return zh ? '设置默认模型' : 'Set default';
    if (item.analysisState === 'waiting') return zh ? '等待合并…' : 'Waiting…';
    if (busy) return zh ? '生成中…' : 'Generating…';
    if (failed) return zh ? '重试' : 'Retry';
    if (item.analysis) return zh ? '重新生成' : 'Regenerate';
    if (continuing) return zh ? '建议补充' : 'Suggest follow-up';
    return zh ? '生成建议' : 'Suggest reply';
  }

  function accept(append = false) {
    const next = append ? item.draft + '\n' + reply : reply;
    if (!reply || composing.current || !editor.current?.replaceDraft?.(item.draft, next)) return;
    setPreview(false);
    editor.current.focus();
  }

  return (
    <div className="ma-composer session-codex-parity-v1">
      {failed && <p role="alert">{zh ? '生成失败，请检查模型连接后重试。原有建议和草稿已保留。' : 'Generation failed. Check your model and retry. Existing content was kept.'}</p>}
      {canPreview && preview && (
        <div className="ma-suggestion-preview">
          <p>{reply}</p>
          <div className="ma-row ma-wrap">
            <Button size="compact" onClick={() => onCopy(reply)}>
              {zh ? '复制建议' : 'Copy suggestion'}
            </Button>
            {canAppend && (
              <Button size="compact" onClick={() => accept(true)}>
                {zh ? '追加到草稿' : 'Append to draft'}
              </Button>
            )}
            <Button size="compact" onClick={() => accept()}>
              {item.draft ? (zh ? '替换草稿' : 'Replace draft') : zh ? '采纳' : 'Accept'}
            </Button>
          </div>
        </div>
      )}
      {replyTarget && (
        <div className="ma-reply-quote">
          <span>
            {zh ? '引用' : 'Quoting'} · {replyTarget.sender}：{replyTarget.text.slice(0, 120)}
          </span>
          <Button unstyled onClick={onClearTarget}>
            {zh ? '取消引用' : 'Clear quote'}
          </Button>
        </div>
      )}
      <div className="session-composer-input-frame">
        <div
          className="ma-reply-editor"
          onClick={(event) => {
            if (suggestion && event.target instanceof Element && event.target.closest('.cm-placeholder')) accept();
          }}
        >
          <MarkdownComposerEditor
            inputRef={editor}
            value={item.draft}
            language={zh ? 'zh-CN' : 'en-US'}
            tokens={noTokens}
            maxLength={draftLimit}
            ariaLabel={zh ? '回复草稿' : 'Reply draft'}
            ariaKeyShortcuts={suggestion ? 'Tab Escape' : 'Enter'}
            disabled={item.delivery === 'sending'}
            placeholder={
              continuing
                ? zh
                  ? '继续回复…'
                  : 'Write a follow-up…'
                : item.analysis?.priority === 'ignore' && !busy
                  ? zh
                    ? '建议无需回复，仍可在这里写回复…'
                    : 'No reply needed. You can still write one…'
                  : zh
                    ? '写回复…'
                    : 'Write a reply…'
            }
            suggestion={suggestion}
            onChange={(draft) => {
              clearFeedback();
              setPreview(false);
              onUpdate({ draft });
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={(event) => {
              if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
              if (event.key === 'Enter' && submitRef.current) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat && item.draft.trim()) submitRef.current.click();
                return;
              }
              if (!suggestion) return;
              if (event.key !== 'Tab' && event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Tab') accept();
              else setDismissed(identity);
            }}
          />
        </div>
        <div className="ma-row ma-wrap ma-reply-tools">
          <Button
            unstyled
            className="ma-generate"
            disabled={busy || item.delivery === 'sending'}
            title={configured ? disclosure : undefined}
            aria-description={configured ? disclosure : undefined}
            onClick={() => {
              if (!configured) return onSettings();
              setDismissed(null);
              setPreview(!!item.draft);
              return onAnalyze();
            }}
          >
            <SparkleIcon size={16} />
            {actionLabel()}
          </Button>
          {suggestion && (
            <Button unstyled className="ma-accept" onClick={() => accept()}>
              <kbd>Tab</kbd>
              {zh ? '采纳' : 'Accept'}
            </Button>
          )}
          {canPreview && (
            <Button unstyled aria-expanded={preview} onClick={() => setPreview(!preview)}>
              {preview ? (zh ? '收起建议' : 'Hide suggestion') : zh ? '查看建议' : 'View suggestion'}
            </Button>
          )}
          <div className="ma-spacer" />
          <ContactReplySettings {...{ zh, item, modelCatalog, defaults, onUpdate }} />
          {feedback && <small role="status">{feedback}</small>}
          <Button size="compact" disabled={!item.draft.trim() && !suggestion} onClick={() => onCopy(item.draft || suggestion || '')}>
            {suggestion ? (zh ? '复制建议' : 'Copy suggestion') : zh ? '复制回复' : 'Copy reply'}
          </Button>
          <MessageReplyActions
            key={item.sequence}
            {...{ zh, item, inbox, client, submitRef, replyTarget }}
            onSupplement={() => {
              if (editor.current?.replaceDraft?.(item.draft, '')) editor.current.focus();
            }}
            onComplete={() => {
              clearFeedback();
              setPreview(false);
              editor.current?.focus();
              onSent();
            }}
          />
        </div>
      </div>
    </div>
  );
}
