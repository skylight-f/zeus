import { useEffect, useRef, useState } from 'react';
import type { MessageHistory, MessageThread } from '@astra/shared';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { Button } from '../../ui/Button.js';

export function MessageTimeline({ client, item, zh }: { client: MessageAssistantApiClient; item: MessageThread; zh: boolean }) {
  const [history, setHistory] = useState<MessageHistory | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const revision = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const scroll = useRef<'bottom' | number | null>('bottom');
  const { id, lastSequence } = item;
  useEffect(() => {
    const token = ++revision.current;
    void client
      .loadMessageHistory(id)
      .then((next) => {
        if (token !== revision.current) return;
        setError(false);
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
  return (
    <div
      className="ma-timeline"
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
      {(history?.entries ?? [item]).map((entry) => (
        <div key={entry.sequence}>
          <small>
            {entry.kind === 'direct' ? (zh ? '私聊' : 'Direct') : entry.group} · <time>{new Date(entry.createdAt).toLocaleString(zh ? 'zh-CN' : 'en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
          </small>
          <blockquote>{entry.text}</blockquote>
          {entry.delivery && (
            <div className="ma-outgoing">
              <small>{entry.delivery === 'sent' ? (zh ? '我的回复 · 已发送' : 'My reply · Sent') : zh ? '投递待核实' : 'Delivery unverified'}</small>
              <blockquote>{entry.sentReply}</blockquote>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
