import { useEffect, useId, useRef, useState } from 'react';
import type { MessageAutomationAction, MessageAutomationQueryResult, MessageAutomationStatus } from '@astra/shared';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { Button } from '../../ui/Button.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

type HistoryClient = Pick<MessageAssistantApiClient, 'loadMessageAutomationRecords'> | null;

const statusOptions: (MessageAutomationStatus | 'all')[] = ['all', 'succeeded', 'failed', 'unknown', 'skipped', 'pending', 'planned', 'dry_run'];
const actionOptions: (MessageAutomationAction | 'all')[] = ['all', 'reply', 'table_record'];

function prettyPayload(value: string) {
  if (!value) return '';
  try {
    return JSON.stringify(JSON.parse(value) as unknown, null, 2);
  } catch {
    return value;
  }
}

export function AutomationHistoryDialog({ zh, client, onClose }: { zh: boolean; client: HistoryClient; onClose(): void }) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [status, setStatus] = useState<MessageAutomationStatus | 'all'>('all');
  const [action, setAction] = useState<MessageAutomationAction | 'all'>('all');
  const [result, setResult] = useState<MessageAutomationQueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController | null>(null);

  const statusLabels = zh
    ? { all: '全部状态', planned: '待执行', pending: '执行中', succeeded: '已成功', failed: '失败', unknown: '结果未知', skipped: '已跳过', dry_run: '演练记录' }
    : { all: 'All statuses', planned: 'Queued', pending: 'Running', succeeded: 'Succeeded', failed: 'Failed', unknown: 'Result unknown', skipped: 'Skipped', dry_run: 'Dry run' };
  const actionLabels = zh ? { all: '全部动作', reply: '自动回复', table_record: '写入钉钉表格' } : { all: 'All actions', reply: 'Auto reply', table_record: 'DingTalk table write' };

  useEffect(() => {
    if (!client) {
      setFailed(true);
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    void client
      .loadMessageAutomationRecords({ query: appliedQuery, status, action, limit: 100 }, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setResult(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [client, appliedQuery, status, action, reload]);

  useEffect(() => () => request.current?.abort(), []);

  function search() {
    if (query.trim() === appliedQuery) setReload((value) => value + 1);
    else setAppliedQuery(query.trim());
  }
  function reset() {
    setQuery('');
    setAppliedQuery('');
    setStatus('all');
    setAction('all');
  }

  return (
    <ModalPortal role="dialog" aria-labelledby={`${id}-title`} onDismiss={onClose}>
      <div className="astra-form-dialog astra-solid-form-surface ma-dialog ma-automation-history" data-modal-surface="dialog">
        <header>
          <h2 id={`${id}-title`}>{zh ? '自动化执行记录' : 'Automation history'}</h2>
          <Button className="astra-form-dialog-close" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </header>
        <div className="astra-form-fields ma-history-fields">
          <div className="ma-history-filters">
            <input
              type="search"
              maxLength={200}
              value={query}
              aria-label={zh ? '搜索执行记录' : 'Search records'}
              placeholder={zh ? '搜索发送人、消息、规则、表格、错误…' : 'Search sender, message, rule, table, error…'}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  search();
                }
              }}
            />
            <select value={status} aria-label={zh ? '按状态筛选' : 'Filter by status'} onChange={(event) => setStatus(event.target.value as MessageAutomationStatus | 'all')}>
              {statusOptions.map((value) => (
                <option key={value} value={value}>
                  {statusLabels[value]}
                </option>
              ))}
            </select>
            <select value={action} aria-label={zh ? '按动作筛选' : 'Filter by action'} onChange={(event) => setAction(event.target.value as MessageAutomationAction | 'all')}>
              {actionOptions.map((value) => (
                <option key={value} value={value}>
                  {actionLabels[value]}
                </option>
              ))}
            </select>
            <Button type="button" size="compact" variant="primary" disabled={!client || loading} onClick={search}>
              {zh ? '查询' : 'Search'}
            </Button>
            <Button type="button" size="compact" disabled={loading} onClick={() => setReload((value) => value + 1)} aria-label={zh ? '刷新' : 'Refresh'} title={zh ? '刷新' : 'Refresh'}>
              <ArrowsClockwiseIcon aria-hidden="true" />
            </Button>
            <Button type="button" size="compact" onClick={reset} disabled={loading}>
              {zh ? '重置' : 'Reset'}
            </Button>
          </div>
          <div className="ma-history-summary" role="status">
            {loading ? (zh ? '正在查询…' : 'Loading…') : result ? (zh ? `共 ${result.total} 条，显示最近 ${result.items.length} 条` : `${result.total} records, showing latest ${result.items.length}`) : ''}
          </div>
          {failed && (
            <p role="alert" className="ma-auto-rules-problem">
              {zh ? '读取执行记录失败，请检查消息监听状态后重试。' : 'Could not load execution records. Check listener status and retry.'}
            </p>
          )}
          {!failed && result && result.items.length === 0 && <p className="ma-hint">{zh ? '没有符合条件的执行记录。' : 'No matching execution records.'}</p>}
          <div className="ma-history-list">
            {result?.items.map((item) => (
              <div className="ma-history-item" key={item.id} data-status={item.status}>
                <div className="ma-history-head">
                  <time>{new Date(item.createdAt).toLocaleString(zh ? 'zh-CN' : 'en-GB', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
                  <span className="ma-history-rule">{item.ruleName || (zh ? '未命名自动化' : 'Unnamed automation')}</span>
                  <span className="ma-history-action">
                    {actionLabels[item.action]}
                    {item.action === 'table_record' && item.tableName ? ` · ${item.tableName}` : ''}
                  </span>
                  <span className="ma-history-status" data-status={item.status}>
                    {statusLabels[item.status]}
                  </span>
                </div>
                <div className="ma-history-message">
                  <strong>{item.sender || (zh ? '未知发送人' : 'Unknown sender')}</strong>
                  <span>{item.messageText || (zh ? '（无消息正文）' : '(no message text)')}</span>
                </div>
                {item.error && <div className="ma-history-error">{item.error}</div>}
                {(item.payload || item.result) && (
                  <details className="ma-history-details">
                    <summary>{zh ? '查看请求与结果' : 'Request and result'}</summary>
                    {item.payload && (
                      <div>
                        <span>{zh ? '请求内容' : 'Payload'}</span>
                        <pre>{prettyPayload(item.payload)}</pre>
                      </div>
                    )}
                    {item.result && (
                      <div>
                        <span>{zh ? '执行结果' : 'Result'}</span>
                        <pre>{prettyPayload(item.result)}</pre>
                      </div>
                    )}
                  </details>
                )}
              </div>
            ))}
          </div>
        </div>
        <footer>
          <Button type="button" onClick={onClose}>
            {zh ? '关闭' : 'Close'}
          </Button>
        </footer>
      </div>
    </ModalPortal>
  );
}
