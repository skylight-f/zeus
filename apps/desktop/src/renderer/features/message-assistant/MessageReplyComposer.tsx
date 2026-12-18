import { useEffect, useRef, useState, type DragEvent } from 'react';
import { SparkleIcon } from '@phosphor-icons/react/dist/csr/Sparkle';
import { ImageIcon } from '@phosphor-icons/react/dist/csr/Image';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { ContactReplySettings } from './ContactReplySettings.js';
import type { MessageModels } from './useMessageModels.js';
import type { MessageAiSettings, MessageDraftImage, MessageEdits, MessageThread, ReplyTarget } from '@astra/shared';
import type { StructuredToken } from '../../session/StructuredComposerInput.js';
import { MarkdownComposerEditor, type ComposerInputHandle } from '../../session/MarkdownComposerEditor.js';
import { Button } from '../../ui/Button.js';
import { dataTransferFiles } from '../../ui/usePendingResourcePreviews.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import type { InboxController } from './useMessageInbox.js';
import { MessageReplyActions } from './MessageReplyActions.js';

const noTokens: StructuredToken[] = [];
const draftLimit = 64000;
const draftImageLimit = 4;
const draftImageMaxBytes = 8 * 1024 * 1024;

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
  onAnalyze(quotedSequence?: number | null): Promise<void>;
  onCopy(value: string): Promise<void>;
  clearFeedback(): void;
};

function isImageFile(file: File) {
  return file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/iu.test(file.name);
}

function hasImageFiles(dataTransfer: DataTransfer) {
  return dataTransferFiles(dataTransfer).some(isImageFile) || dataTransfer.types.includes('Files');
}

function readImageBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      if (comma < 0) reject(new Error('读取图片失败'));
      else resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

function DraftImageThumb({ client, threadId, image, zh, disabled, onRemove }: { client: MessageAssistantApiClient; threadId: string; image: MessageDraftImage; zh: boolean; disabled: boolean; onRemove(): void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useDraftImage(client, threadId, image.id, setUrl, setFailed);
  return (
    <div className="ma-draft-image" title={image.name}>
      {url ? <img src={url} alt={image.name} /> : <span className="ma-draft-image-placeholder">{failed ? (zh ? '图片不可用' : 'Unavailable') : zh ? '加载中…' : 'Loading…'}</span>}
      <Button type="button" unstyled className="ma-draft-image-remove" disabled={disabled} aria-label={zh ? '移除图片' : 'Remove image'} title={zh ? '移除图片' : 'Remove image'} onClick={onRemove}>
        <XIcon size={12} />
      </Button>
    </div>
  );
}

// 缩略图按需从本地服务读取，切换会话或移除附件后释放旧结果。
function useDraftImage(client: MessageAssistantApiClient, threadId: string, imageId: string, setUrl: (url: string | null) => void, setFailed: (failed: boolean) => void) {
  useEffect(() => {
    const controller = new AbortController();
    setUrl(null);
    setFailed(false);
    void client.loadDraftImage(threadId, imageId, controller.signal).then(
      ({ dataUrl }) => {
        if (!controller.signal.aborted) setUrl(dataUrl);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [client, threadId, imageId, setUrl, setFailed]);
}

/** 灰字不进入草稿，发送和学习始终只读取输入框里的正文。 */
export function MessageReplyComposer({ zh, item, inbox, client, configured, defaults, modelCatalog, feedback, replyTarget, onClearTarget, onSent, onUpdate, onSettings, onAnalyze, onCopy, clearFeedback }: Props) {
  const editor = useRef<ComposerInputHandle | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [imageError, setImageError] = useState('');
  const busy = item.analysisState === 'waiting' || item.analysisState === 'working';
  const failed = item.analysisState === 'failed';
  const continuing = item.delivery === 'sent' || item.delivery === 'local' || item.delivery === 'unknown';
  // 引用时只展示针对该引用消息生成的建议，避免误用面向其他消息的旧建议。
  const analysis = item.analysis && (replyTarget ? item.analysis.quotedSequence === replyTarget.sequence : item.analysis.quotedSequence === undefined) ? item.analysis : null;
  const reply = !busy && item.delivery !== 'sending' && analysis?.priority !== 'ignore' && analysis?.reply ? analysis.reply.replace(/\r\n?/g, '\n') : '';
  const identity = item.sequence + ':' + reply;
  const suggestion = !item.draft && reply && dismissed !== identity ? reply : null;
  const canPreview = reply && !suggestion && reply !== item.draft;
  const canAppend = item.draft && !item.draft.endsWith('\n' + reply) && item.draft.length + reply.length < draftLimit;
  const draftImages = item.draftImages ?? [];
  const hasImages = draftImages.length > 0;
  const canAttach = item.origin !== 'manual' && item.canReply && item.delivery !== 'sending';
  const imageActionDisabled = uploading || item.delivery === 'sending';
  const disclosure = zh
    ? '生成建议会将来信、引用的消息及图片、同一来源已发或手动记录的回复、已开启的关联资料、备注和草稿发给所选模型。支持图片的模型接收原图，其他模型接收本机识别的文字。'
    : 'The model receives messages, the quoted message and images, sent or recorded replies from this chat, enabled context, notes and draft. Images are included when supported. Otherwise, locally recognized text is used.';
  function actionLabel() {
    if (!configured) return zh ? '设置默认模型' : 'Set default';
    if (item.analysisState === 'waiting') return zh ? '等待合并…' : 'Waiting…';
    if (busy) return zh ? '生成中…' : 'Generating…';
    if (failed) return zh ? '重试' : 'Retry';
    if (analysis) return zh ? '重新生成' : 'Regenerate';
    if (continuing) return zh ? '建议补充' : 'Suggest follow-up';
    return zh ? '生成建议' : 'Suggest reply';
  }

  async function addFiles(files: File[]) {
    if (!canAttach || imageActionDisabled) return;
    const selected = files.filter(isImageFile);
    if (!selected.length) return;
    setImageError('');
    const remaining = draftImageLimit - draftImages.length;
    if (remaining <= 0) {
      setImageError(zh ? '每条回复最多添加 4 张图片。' : 'Up to 4 images per reply.');
      return;
    }
    if (selected.length > remaining) {
      setImageError(zh ? `最多还可添加 ${remaining} 张图片。` : `You can add ${remaining} more image(s).`);
      return;
    }
    if (selected.some((file) => file.size > draftImageMaxBytes)) {
      setImageError(zh ? '单张图片不能超过 8 MB。' : 'Each image must be 8 MB or smaller.');
      return;
    }
    setUploading(true);
    try {
      const payload = await Promise.all(selected.map(async (file) => ({ name: file.name || 'image.png', base64: await readImageBase64(file) })));
      await inbox.addImages(item, payload);
    } catch {
      setImageError(zh ? '图片添加失败，请重试。' : 'Could not add images. Try again.');
    } finally {
      setUploading(false);
    }
  }

  async function removeImage(imageId: string) {
    if (imageActionDisabled) return;
    setImageError('');
    try {
      await inbox.removeImage(item, imageId);
    } catch {
      setImageError(zh ? '图片移除失败，请重试。' : 'Could not remove the image. Try again.');
    }
  }

  async function clearImages() {
    if (imageActionDisabled || !draftImages.length) return;
    for (const image of [...draftImages]) {
      try {
        await inbox.removeImage(item, image.id);
      } catch {
        setImageError(zh ? '图片移除失败，请重试。' : 'Could not remove the image. Try again.');
        break;
      }
    }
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
      {imageError && <p role="alert">{imageError}</p>}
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
          {hasImages && <small className="ma-reply-quote-note">{zh ? '附带图片时将直接发送，不引用原消息。' : 'Images are sent directly without quoting.'}</small>}
          <Button unstyled onClick={onClearTarget}>
            {zh ? '取消引用' : 'Clear quote'}
          </Button>
        </div>
      )}
      <div
        className="session-composer-input-frame"
        data-attaching={dragging ? 'true' : undefined}
        onDragEnter={(event: DragEvent<HTMLDivElement>) => {
          if (!canAttach || imageActionDisabled || !hasImageFiles(event.dataTransfer)) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragOver={(event: DragEvent<HTMLDivElement>) => {
          if (!canAttach || imageActionDisabled || !hasImageFiles(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(event: DragEvent<HTMLDivElement>) => {
          if (!hasImageFiles(event.dataTransfer)) return;
          event.preventDefault();
          setDragging(false);
        }}
        onDrop={(event: DragEvent<HTMLDivElement>) => {
          if (!canAttach) return;
          const files = dataTransferFiles(event.dataTransfer);
          setDragging(false);
          if (!files.length) return;
          event.preventDefault();
          if (files.some(isImageFile)) void addFiles(files);
        }}
      >
        {draftImages.length > 0 && (
          <div className="ma-draft-images" aria-label={zh ? '已附加图片' : 'Attached images'}>
            {draftImages.map((image) => (
              <DraftImageThumb key={image.id} client={client} threadId={item.id} image={image} zh={zh} disabled={imageActionDisabled} onRemove={() => void removeImage(image.id)} />
            ))}
          </div>
        )}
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
            onPaste={(event) => {
              const files = dataTransferFiles(event.clipboardData).filter(isImageFile);
              if (!files.length) return;
              event.preventDefault();
              void addFiles(files);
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
                if (!event.repeat && (item.draft.trim() || hasImages)) submitRef.current.click();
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
              return onAnalyze(replyTarget?.sequence ?? null);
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
          {canAttach && (
            <>
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                hidden
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = '';
                  if (files.length) void addFiles(files);
                }}
              />
              <Button
                type="button"
                unstyled
                className="ma-attach"
                disabled={imageActionDisabled || draftImages.length >= draftImageLimit}
                title={draftImages.length >= draftImageLimit ? (zh ? '每条回复最多添加 4 张图片' : 'Up to 4 images per reply') : zh ? '添加图片（也可粘贴或拖入）' : 'Add images (paste or drop too)'}
                onClick={() => fileInput.current?.click()}
              >
                <ImageIcon size={16} />
                {uploading ? (zh ? '添加中…' : 'Adding…') : draftImages.length >= draftImageLimit ? (zh ? '图片已满' : 'Image limit') : zh ? '图片' : 'Image'}
              </Button>
            </>
          )}
          <div className="ma-spacer" />
          <ContactReplySettings {...{ zh, item, modelCatalog, defaults, onUpdate }} />
          {feedback && <small role="status">{feedback}</small>}
          <MessageReplyActions
            key={item.sequence}
            {...{ zh, item, inbox, client, submitRef, replyTarget, hasImages, attachmentsBusy: uploading }}
            onSupplement={() => {
              if (editor.current?.replaceDraft?.(item.draft, '')) {
                editor.current.focus();
                void clearImages();
              }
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
