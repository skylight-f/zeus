import { useEffect, useState } from 'react';
import type { MessageContext, MessageEdits, MessageThread } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import type { InboxController } from './useMessageInbox.js';

export function MessageSources({ zh, item, inbox, client, onUpdate }: { zh: boolean; item: MessageThread; inbox: InboxController; client: MessageAssistantApiClient; onUpdate(patch: Partial<MessageEdits>): void }) {
  const [data, setData] = useState<MessageContext | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const { id, lastSequence, projectId, libraryId } = item;
  const { flush } = inbox;
  const prefs = inbox.data?.ai;
  const keys = JSON.stringify([item.relatedIds, prefs?.knowledge, prefs?.linkThreads, prefs?.sourceCode]);
  const libraries = inbox.data?.libraries ?? [];
  useEffect(() => {
    const ctrl = new AbortController();
    setData(null);
    setError(false);
    void flush(id)
      .then(() => client.loadMessageContext(id, ctrl.signal))
      .then((result) => {
        if (!ctrl.signal.aborted) setData(result);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError(true);
      });
    return () => ctrl.abort();
  }, [id, client, flush, keys, projectId, libraryId, lastSequence, retry]);
  const candidates = (inbox.data?.threads ?? []).filter((t) => data?.suggestions.includes(t.id) && !item.relatedIds.includes(t.id));
  return (
    <>
      <label className="ma-option">
        {zh ? '关联知识库' : 'Knowledge library'}
        <select value={libraryId} onChange={(e) => onUpdate({ libraryId: e.target.value })}>
          <option value="">{zh ? '未关联' : 'None'}</option>
          {libraries.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      {!libraries.length && <small>{zh ? '可先在 Astra 知识库中导入项目文档。' : 'Import project documents in Knowledge first.'}</small>}
      {candidates.length > 0 && (
        <div className="ma-evidence">
          <strong>{zh ? '可能相关 · 仅在本机推荐' : 'Suggested on this device'}</strong>
          {candidates.map((t) => (
            <div className="ma-row" key={t.id}>
              <span>
                {t.sender} · {t.text.slice(0, 60)}
              </span>
              <Button size="compact" disabled={item.relatedIds.length >= 5} onClick={() => onUpdate({ relatedIds: [...item.relatedIds, t.id] })}>
                {zh ? '关联' : 'Link'}
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="ma-evidence">
        <div className="ma-row ma-wrap">
          <strong>{zh ? '下次分析使用的资料' : 'Context for the next analysis'}</strong>
          <Button size="compact" onClick={() => setRetry((x) => x + 1)}>
            {zh ? '刷新检索' : 'Refresh'}
          </Button>
        </div>
        <small>{zh ? '仅在对应来源开启后，以下摘录才会随来信发给模型。资料变化后请重新生成建议。' : 'Only enabled excerpts go to the model. Regenerate after changes.'}</small>
        {error ? (
          <p role="alert">{zh ? '读取失败，请重新检索。' : 'Reload to try again.'}</p>
        ) : !data ? (
          <p>{zh ? '正在检索…' : 'Searching…'}</p>
        ) : (
          <>
            {!data.evidence.length && <p>{zh ? '暂无可用摘录。请检查已关联的资料及来源开关。' : 'No excerpts. Check links and source preferences.'}</p>}
            {data.notices.map((n, i) => (
              <small key={i}>{n}</small>
            ))}
            {data.evidence.map((e, i) => (
              <details key={i}>
                <summary>{e.label}</summary>
                <blockquote>{e.excerpt}</blockquote>
              </details>
            ))}
          </>
        )}
      </div>
    </>
  );
}
