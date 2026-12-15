import { Fragment, useEffect, useRef, useState } from 'react';
import type { MessageEntry, MessageHistory, MessageThread } from '@astra/shared';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { Button } from '../../ui/Button.js';

import { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { buildMessageTaskDraft, messageDeliveryLabels, type MessageTaskDraft, type SaveMessageImages } from './messageTaskDraft.js';

type Props = {
  client: MessageAssistantApiClient;
  item: MessageThread;
  zh: boolean;
  onBack(): void;
  onRemove(): void;
  saveImages: SaveMessageImages;
  onCreateTask(draft: MessageTaskDraft): void;
};

export function MessageTimeline({ client, item, zh, onBack, onRemove, saveImages, onCreateTask }: Props) {
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const [preparing, setPreparing] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<MessageHistory | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const revision = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef<'bottom' | number | null>('bottom');
  const { id, lastSequence } = item;
  const deliveryLabels = messageDeliveryLabels(zh);
  const entries = history?.entries ?? [{ ...item, delivery: null }];
  // 从当前时间线提取，点击顺序、补收和投递状态更新都不改变选中消息的顺序。
  const chosen = selected ? entries.filter((entry) => selected.has(entry.sequence)) : [];
  function toggle(sequence: number) {
    setSelected((current) => {
      if (!current) return null;
      const next = new Set(current);
      if (next.has(sequence)) next.delete(sequence);
      else next.add(sequence);
      return next;
    });
  }
  function cancelSelection() {
    pending.current?.abort();
    pending.current = null;
    setPreparing(false);
    setSelected(null);
  }
  useEffect(() => () => pending.current?.abort(), []);
  async function createTask(messages: MessageEntry[]) {
    if (!messages.length || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setPreparing(true);
    try {
      const draft = await buildMessageTaskDraft(messages, zh, client, id, saveImages, controller.signal);
      if (controller.signal.aborted) return;
      onCreateTask(draft);
      setSelected(null);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setPreparing(false);
      }
    }
  }
  useEffect(() => {
    const token = ++revision.current;
    void client
      .loadMessageHistory(id)
      .then((next) => {
        if (token !== revision.current) return;
        setError(false);
        const last = next.entries.at(-1);
        if (last?.delivery && last.sequence === lastSequence) scroll.current = 'bottom';
        setHistory((old) => {
          if (!old || !next.entries.length) return next;
          const first = next.entries[0]!;
          const index = old.entries.findIndex((e) => e.sequence === first.sequence);
          return index < 0 ? next : { entries: [...old.entries.slice(0, index), ...next.entries], more: old.more };
        });
      })
      .catch(() => {
        if (token === revision.current) setError(true);
      });
    return () => {
      revision.current++;
    };
  }, [client, id, lastSequence, retry, item.delivery]);
  useEffect(() => {
    const node = box.current;
    if (!node || !history) return;
    if (scroll.current === 'bottom') node.scrollTop = node.scrollHeight;
    else if (scroll.current !== null) node.scrollTop += node.scrollHeight - scroll.current;
    scroll.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40 ? 'bottom' : null;
  }, [history]);
  // 回复框随内容增高时保持最新来信可见，翻阅历史时不抢滚动位置。
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (scroll.current === 'bottom') node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    if (body.current) observer.observe(body.current);
    return () => observer.disconnect();
  }, []);
  async function earlier() {
    const token = revision.current;
    try {
      const page = await client.loadMessageHistory(id, history?.entries[0]?.sequence);
      if (token !== revision.current || !history) return;
      scroll.current = box.current?.scrollHeight ?? 0;
      setHistory({ entries: [...page.entries, ...history.entries], more: page.more });
      setError(false);
    } catch {
      setError(true);
    }
  }
  function escapeSelection(event: React.KeyboardEvent) {
    if ((selected || preparing) && event.key === 'Escape') {
      event.stopPropagation();
      cancelSelection();
    }
  }
  return (
    <>
      <header className="ma-row" data-selecting={Boolean(selected)} onKeyDown={escapeSelection}>
        <Button className="ma-back" aria-label={zh ? '返回收件箱' : 'Back to inbox'} size="compact" onClick={onBack}>
          <ArrowLeftIcon />
        </Button>
        <div className="ma-from">
          <h2>{item.sender}</h2>
          <small>
            {item.origin === 'manual' ? (zh ? '手动添加' : 'Manual') : zh ? '钉钉' : 'DingTalk'} · {item.count}
            {zh ? ' 条消息' : ' messages'}
          </small>
        </div>
        <div className="ma-spacer" />
        {selected || preparing ? (
          <>
            <Button size="compact" onClick={cancelSelection}>
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button variant="primary" size="compact" disabled={preparing || !chosen.length} onClick={() => createTask(chosen)}>
              {preparing ? (zh ? '准备中…' : 'Preparing…') : zh ? `转为任务（${chosen.length}）` : `Create task (${chosen.length})`}
            </Button>
          </>
        ) : (
          <>
            <Button size="compact" onClick={() => setSelected(new Set())}>
              {zh ? '多选转任务' : 'Select for task'}
            </Button>
            <Button size="compact" onClick={onRemove}>
              {zh ? '移除' : 'Remove'}
            </Button>
          </>
        )}
      </header>
      <div
        className="ma-timeline"
        onKeyDown={escapeSelection}
        ref={box}
        onScroll={(event) => {
          const el = event.currentTarget;
          scroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 ? 'bottom' : null;
        }}
      >
        {history?.more && (
          <Button size="compact" onClick={earlier}>
            {zh ? '查看更早消息' : 'Earlier messages'}
          </Button>
        )}
        {error && (
          <Button size="compact" onClick={() => setRetry((v) => v + 1)}>
            {zh ? '消息读取失败，重试' : 'Retry loading history'}
          </Button>
        )}
        <div ref={body}>
          {entries.map((entry) => (
            <div
              key={entry.sequence}
              className={entry.delivery ? 'ma-outgoing' : 'ma-incoming'}
              data-selected={selected?.has(entry.sequence)}
              onClick={
                selected && !preparing
                  ? (event) => {
                      if ((event.target as HTMLElement).closest('input, button, details')) return;
                      toggle(entry.sequence);
                    }
                  : undefined
              }
            >
              {selected && <input type="checkbox" checked={selected.has(entry.sequence)} disabled={preparing} aria-label={(zh ? '选择消息 ' : 'Select message ') + entry.text.slice(0, 60)} onChange={() => toggle(entry.sequence)} />}
              <div className="ma-row ma-message-meta">
                <small>
                  {entry.delivery ? (zh ? '我' : 'Me') : entry.sender}
                  {entry.group && ' · ' + entry.group} · <time>{new Date(entry.createdAt).toLocaleString(zh ? 'zh-CN' : 'en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
                  {entry.delivery && ' · ' + deliveryLabels[entry.delivery]}
                </small>
                {!selected && (
                  <Button unstyled className="ma-message-task" disabled={preparing} onClick={() => createTask([entry])}>
                    {zh ? '转为任务' : 'Create task'}
                  </Button>
                )}
              </div>
              <blockquote>
                {entry.imageParts
                  ? entry.imageParts.map((part, index) => (
                      <Fragment key={index}>
                        {index > 0 && <MessageImage client={client} id={id} sequence={entry.sequence} index={index - 1} zh={zh} />}
                        {part}
                      </Fragment>
                    ))
                  : entry.text}
              </blockquote>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

// 只加载进入可视范围的消息。图片先显示，用户展开识别文字时再做本机识别。
function MessageImage({ client, id, sequence, index, zh }: { client: MessageAssistantApiClient; id: string; sequence: number; index: number; zh: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [text, setText] = useState<string | null>();
  const ocr = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || controller.signal.aborted) return;
        observer.disconnect();
        void client.loadMessageImage(id, sequence, index, controller.signal).then(
          ({ dataUrl }) => {
            if (!controller.signal.aborted) setUrl(dataUrl);
          },
          () => {
            if (!controller.signal.aborted) setFailed(true);
          },
        );
      },
      { root: box.current?.closest('.ma-timeline'), rootMargin: '120px' },
    );
    observer.observe(box.current!);
    return () => {
      observer.disconnect();
      controller.abort();
      ocr.current?.abort();
      ocr.current = null;
    };
  }, [client, id, sequence, index, retry]);
  async function recognize() {
    if (ocr.current || text !== undefined) return;
    const controller = new AbortController();
    ocr.current = controller;
    try {
      const result = await client.recognizeMessageImage(id, sequence, index, controller.signal);
      if (!controller.signal.aborted) setText(result.recognizedText);
    } catch {
      if (!controller.signal.aborted) setText(null);
    }
  }
  return (
    <div ref={box} className="ma-message-image">
      {failed ? (
        <Button
          size="compact"
          onClick={() => {
            setFailed(false);
            setRetry((v) => v + 1);
          }}
        >
          {zh ? '图片加载失败，重试' : 'Image unavailable. Retry'}
        </Button>
      ) : url ? (
        <>
          <img
            src={url}
            alt={zh ? '钉钉消息图片' : 'DingTalk message image'}
            onError={() => {
              setUrl(null);
              setFailed(true);
            }}
          />
          <details
            onToggle={(event) => {
              if (event.currentTarget.open) void recognize();
            }}
          >
            <summary>{zh ? '识别文字' : 'Recognize text'}</summary>
            {text === undefined ? (
              <small>{zh ? '本机识别中…' : 'Recognizing locally…'}</small>
            ) : text === null ? (
              <small>{zh ? '本机文字识别不可用' : 'Local recognition unavailable'}</small>
            ) : text ? (
              <p>{text}</p>
            ) : (
              <small>{zh ? '未识别到文字' : 'No text detected'}</small>
            )}
          </details>
        </>
      ) : (
        <small className="ma-image-loading">{zh ? '图片加载中…' : 'Loading image…'}</small>
      )}
    </div>
  );
}
