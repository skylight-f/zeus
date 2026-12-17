import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { MessageEntry, MessageHistory, MessageThread, ReplyTarget } from '@astra/shared';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { Button } from '../../ui/Button.js';
import { MessageAvatar } from './MessageAvatar.js';

import { ArrowLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { ChatCircleDotsIcon } from '@phosphor-icons/react/dist/csr/ChatCircleDots';
import { ChatsCircleIcon } from '@phosphor-icons/react/dist/csr/ChatsCircle';
import { ListChecksIcon } from '@phosphor-icons/react/dist/csr/ListChecks';
import { buildMessageTaskDraft, messageDeliveryLabels, type MessageTaskDraft, type SaveMessageImages } from './messageTaskDraft.js';
import { conversationName } from './messageAssistantModel.js';

type Props = {
  client: MessageAssistantApiClient;
  item: MessageThread;
  zh: boolean;
  replyTarget: ReplyTarget | null;
  onPickTarget(target: ReplyTarget | null): void;
  onPrivateReply(entry: MessageEntry): void;
  onBack(): void;
  onRemove(): void;
  onSetPriority(sequence: number, priority: NonNullable<MessageThread['analysis']>['priority']): Promise<void>;
  saveImages: SaveMessageImages;
  onCreateTask(draft: MessageTaskDraft): void;
  selfName: string;
};

export function MessageTimeline({ client, item, zh, replyTarget, onPickTarget, onPrivateReply, onBack, onRemove, onSetPriority, saveImages, onCreateTask, selfName }: Props) {
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [priorityBusy, setPriorityBusy] = useState<number | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<MessageHistory | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const revision = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [locating, setLocating] = useState(false);
  const todoRow = useRef<HTMLDivElement>(null);
  const latestTodo = history?.entries.findLast((entry) => !entry.delivery && entry.analysis && entry.analysis.priority !== 'ignore');
  const scroll = useRef<'bottom' | number | null>('bottom');
  const { id, lastSequence } = item;
  const deliveryLabels = messageDeliveryLabels(zh);
  const automationActionLabels = zh ? { reply: '自动回复', table_record: '写入钉钉表格' } : { reply: 'Auto reply', table_record: 'DingTalk table write' };
  const automationStatusLabels = zh
    ? { planned: '待执行', pending: '执行中', succeeded: '已成功', failed: '失败', unknown: '结果未知', skipped: '已跳过', dry_run: '演练记录' }
    : { planned: 'Queued', pending: 'Running', succeeded: 'Succeeded', failed: 'Failed', unknown: 'Result unknown', skipped: 'Skipped', dry_run: 'Dry run' };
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
  async function setEntryPriority(sequence: number, priority: NonNullable<MessageThread['analysis']>['priority']) {
    if (priorityBusy !== null) return;
    setPriorityBusy(sequence);
    try {
      await onSetPriority(sequence, priority);
    } finally {
      setPriorityBusy(null);
    }
  }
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
          return index < 0 ? next : { entries: [...old.entries.slice(0, index), ...next.entries], more: old.more, automations: next.automations ?? old.automations };
        });
      })
      .catch(() => {
        if (token === revision.current) setError(true);
      });
    return () => {
      revision.current++;
    };
  }, [client, id, lastSequence, retry, item.delivery, item.todoCount, item.latestTodoIntent, item.analysis?.intent, item.analysis?.priority, item.automationUpdatedAt]);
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
  const earlier = useCallback(async () => {
    if (!history?.more) return;
    const token = revision.current;
    try {
      const page = await client.loadMessageHistory(id, history.entries[0]?.sequence);
      if (token !== revision.current) return;
      scroll.current = box.current?.scrollHeight ?? 0;
      setHistory({ entries: [...page.entries, ...history.entries], more: page.more, automations: page.automations ?? history.automations });
      setError(false);
    } catch {
      if (token === revision.current) setError(true);
    }
  }, [client, id, history]);
  useEffect(() => {
    if (!locating) return;
    if (!item.todoCount || error) {
      setLocating(false);
      return;
    }
    if (!history) return;
    const row = todoRow.current;
    if (!row && history.more) {
      void earlier();
      return;
    }
    setLocating(false);
    if (!row) return;
    scroll.current = null;
    const analysis = row.querySelector('.ma-message-analysis');
    const target = analysis && row.offsetHeight > (box.current?.clientHeight ?? 0) ? analysis : row;
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      (analysis ?? row).animate([{ backgroundColor: 'var(--ma-soft)' }, { backgroundColor: 'transparent' }], 1500);
    }
  }, [locating, item.todoCount, error, history, earlier]);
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
          <MessageAvatar name={conversationName(item, zh)} size="lg" />
          <div className="ma-from-text">
            <h2>{conversationName(item, zh)}</h2>
            <small>
              {item.origin === 'manual' ? (zh ? '手动添加' : 'Manual') : item.origin === 'outbound' ? (zh ? '发起会话' : 'Started') : zh ? '钉钉' : 'DingTalk'}
              {item.kind === 'mention' && ' · ' + (zh ? '群聊' : 'Group')} · {item.count}
              {zh ? ' 条消息' : ' messages'}
            </small>
            {item.analysisState === 'working' || item.analysisState === 'waiting' ? (
              <small>{zh ? '分析中…' : 'Analyzing…'}</small>
            ) : item.todoCount > 0 ? (
              <Button
                unstyled
                type="button"
                className="ma-priority-toggle ma-jump-todo"
                title={zh ? '定位到最近一条需处理的消息' : 'Jump to the latest to-do message'}
                disabled={locating}
                onClick={() => {
                  if (error && !history) setRetry((v) => v + 1);
                  setError(false);
                  setLocating(true);
                }}
              >
                {zh ? `需处理 · ${item.todoCount} 条消息` : `To do · ${item.todoCount} message${item.todoCount === 1 ? '' : 's'}`}
              </Button>
            ) : item.analysis ? (
              <small data-need="none">
                {zh ? '无需处理' : 'No action'}
                {item.analysis.intent && ' · ' + item.analysis.intent}
              </small>
            ) : null}
          </div>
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
          <Button size="compact" disabled={locating} onClick={earlier}>
            {zh ? '查看更早消息' : 'Earlier messages'}
          </Button>
        )}
        {error && (
          <Button size="compact" onClick={() => setRetry((v) => v + 1)}>
            {zh ? '消息读取失败，重试' : 'Retry loading history'}
          </Button>
        )}
        <div ref={body}>
          {entries.map((entry) => {
            const quoteEligible = entry.origin === 'dingtalk' && !entry.delivery;
            const privateEligible = entry.kind === 'mention' && entry.origin === 'dingtalk' && !entry.delivery;
            const taskEligible = Boolean(entry.text.trim());
            const quoteTarget = replyTarget?.sequence === entry.sequence;
            const quoteLabel = quoteTarget ? (zh ? '取消引用' : 'Clear quote') : zh ? '引用此条回复' : 'Quote this';
            return (
              <div
                key={entry.sequence}
                ref={entry === latestTodo ? todoRow : undefined}
                className={entry.delivery ? 'ma-outgoing' : 'ma-incoming'}
                data-selected={selected?.has(entry.sequence)}
                data-reply-target={!entry.delivery && replyTarget?.sequence === entry.sequence ? 'true' : undefined}
                onClick={
                  selected && !preparing
                    ? (event) => {
                        if ((event.target as HTMLElement).closest('input, button, details')) return;
                        toggle(entry.sequence);
                      }
                    : undefined
                }
              >
                {!selected && <MessageAvatar name={entry.delivery ? selfName || (zh ? '我' : 'Me') : entry.sender} size="sm" className="ma-message-avatar" />}
                {selected && <input type="checkbox" checked={selected.has(entry.sequence)} disabled={preparing} aria-label={(zh ? '选择消息 ' : 'Select message ') + entry.text.slice(0, 60)} onChange={() => toggle(entry.sequence)} />}
                <div className="ma-row ma-message-meta">
                  <small>
                    {entry.delivery ? (zh ? '我' : 'Me') : entry.sender}
                    {entry.group && ' · ' + entry.group} · <time>{new Date(entry.createdAt).toLocaleString(zh ? 'zh-CN' : 'en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
                    {entry.delivery && ' · ' + deliveryLabels[entry.delivery]}
                  </small>
                </div>
                <div className="ma-message-line">
                  <blockquote>
                    {entry.origin === 'outbound' && !entry.delivery && !entry.text && <span className="ma-started-note">{zh ? '已建立会话 · 发送给 ' + entry.sender : 'Conversation started · to ' + entry.sender}</span>}
                    {entry.imageParts
                      ? entry.imageParts.map((part, index) => (
                          <Fragment key={index}>
                            {index > 0 && <MessageImage client={client} id={id} sequence={entry.sequence} index={index - 1} zh={zh} />}
                            {part}
                          </Fragment>
                        ))
                      : entry.text}
                  </blockquote>
                  {!selected && (quoteEligible || privateEligible || taskEligible) && (
                    <div className="ma-message-actions">
                      {!preparing && quoteEligible && (
                        <Button
                          unstyled
                          className="ma-message-action ma-message-quote"
                          aria-pressed={quoteTarget}
                          aria-label={quoteLabel}
                          title={quoteLabel}
                          onClick={() => onPickTarget(quoteTarget ? null : { sequence: entry.sequence, sender: entry.sender, text: entry.text })}
                        >
                          <ChatCircleDotsIcon size={16} />
                        </Button>
                      )}
                      {!preparing && privateEligible && (
                        <Button unstyled className="ma-message-action ma-message-private" aria-label={zh ? '转到私聊回复' : 'Reply privately'} title={zh ? '转到私聊回复' : 'Reply privately'} onClick={() => onPrivateReply(entry)}>
                          <ChatsCircleIcon size={16} />
                        </Button>
                      )}
                      {taskEligible && (
                        <Button unstyled className="ma-message-action ma-message-task" disabled={preparing} aria-label={zh ? '转为任务' : 'Create task'} title={zh ? '转为任务' : 'Create task'} onClick={() => createTask([entry])}>
                          <ListChecksIcon size={16} />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {!selected &&
                  (history?.automations ?? [])
                    .filter((automation) => automation.sequence === entry.sequence)
                    .map((automation) => (
                      <div className="ma-message-automation" key={automation.id} data-status={automation.status}>
                        <small>
                          <strong>{automationActionLabels[automation.action]}</strong>
                          {automation.action === 'table_record' && automation.tableName && ` · ${automation.tableName}`}
                          {' · '}
                          {automationStatusLabels[automation.status]}
                          {automation.ruleName && ` · ${automation.ruleName}`}
                        </small>
                        {automation.error && <small className="ma-message-automation-error">{automation.error}</small>}
                      </div>
                    ))}
                {!selected && !entry.delivery && entry.analysis && (
                  <div className="ma-message-analysis" data-need={entry.analysis.priority !== 'ignore' ? 'todo' : 'none'}>
                    <small>
                      {entry.analysis.priority !== 'ignore' ? (zh ? '需处理 · ' : 'To do · ') : zh ? '无需处理 · ' : 'No action · '}
                      {entry.analysis.intent}
                    </small>
                    <Button
                      unstyled
                      type="button"
                      className="ma-priority-toggle"
                      disabled={priorityBusy !== null}
                      onClick={() => {
                        const priority = entry.analysis?.priority;
                        if (priority) void setEntryPriority(entry.sequence, priority === 'ignore' ? 'normal' : 'ignore');
                      }}
                    >
                      {entry.analysis.priority === 'ignore' ? (zh ? '设为需处理' : 'Mark to do') : zh ? '设为无需处理' : 'Mark no action'}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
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
