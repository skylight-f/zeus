import { useEffect, useState } from 'react';
import type { AutomationApiClient, AutomationConversation } from './automationApiClient.js';
import type { AutomationRunStatus } from './automationContracts.js';
import type { DigitalTeamProgressSubscription } from '../digital-teams/TaskDigitalTeamProgress.js';
import { Button } from '../../ui/Button.js';
import './automationConversation.css';

const statuses: Record<AutomationRunStatus | 'waiting_input', [string, string]> = {
  waiting_input: ['等待处理', 'Needs your input'],
  queued: ['排队中', 'Queued'],
  dispatching: ['派发中', 'Dispatching'],
  running: ['执行中', 'Running'],
  awaiting_review: ['待验收', 'Awaiting review'],
  succeeded: ['已完成', 'Completed'],
  failed: ['失败', 'Failed'],
  blocked: ['受阻', 'Blocked'],
  cancelled: ['已取消', 'Cancelled'],
  outcome_unknown: ['结果未知', 'Unknown outcome'],
};

// 轮次正文留在原生会话。员工和团队运行从同一入口跳到本次实际接纳的工作。
export function AutomationConversationHeader({
  conversationId,
  client,
  language,
  subscribe,
  onOpenTask,
  onOpenHistory,
}: {
  conversationId: string;
  client: Pick<AutomationApiClient, 'loadAutomationConversation'>;
  language: 'zh-CN' | 'en-US';
  subscribe?: DigitalTeamProgressSubscription;
  onOpenTask(id: string): void;
  onOpenHistory(projectId: string, conversationId: string): Promise<void>;
}) {
  const [rule, setRule] = useState<AutomationConversation | null>();
  const [stale, setStale] = useState(false);
  const zh = language === 'zh-CN';
  useEffect(() => {
    let version = 0;
    async function refresh() {
      const current = ++version;
      try {
        const result = await client.loadAutomationConversation(conversationId);
        if (current === version) {
          setRule(result);
          setStale(false);
        }
      } catch {
        if (current === version) setStale(true);
      }
    }
    void refresh();
    const stop = subscribe?.(
      (event) => {
        if (event.type.startsWith('automation.')) void refresh();
      },
      (state) => {
        if (state === 'connected') void refresh();
      },
    );
    return () => {
      version++;
      stop?.();
    };
  }, [conversationId, client, subscribe]);
  if (!rule) return stale ? <div role="status">{zh ? '无法读取自动化状态' : 'Automation unavailable'}</div> : null;
  const formatter = new Intl.DateTimeFormat(language, { timeZone: rule.timezone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const schedule = rule.status === 'paused' ? (zh ? '已暂停' : 'Paused') : rule.nextRunAt ? (zh ? '下次执行 ' : 'Next run ') + formatter.format(new Date(rule.nextRunAt)) + ' · ' + rule.timezone : zh ? '暂无下次计划' : 'No upcoming run';
  return (
    <details className="automation-conversation-header">
      <summary>
        {zh ? '自动化' : 'Automation'} · {rule.name} · {stale ? (zh ? '状态待刷新' : 'Status unavailable') : schedule}
      </summary>
      <div className="automation-conversation-body">
        <p>{rule.prompt}</p>
        <small>{zh ? '在下方输入修改要求，例如“改为每周五 17:30 执行”。' : 'Ask below to change this rule, for example “Run every Friday at 17:30”.'}</small>
        {rule.legacyConversations?.map((legacy) => (
          <div className="automation-session-run" key={legacy.conversationId}>
            <Button onClick={() => onOpenHistory(legacy.projectId, legacy.conversationId)}>
              {zh ? '查看历史会话' : 'Open previous conversation'} · {legacy.name}
            </Button>
          </div>
        ))}
        <h4>{zh ? '最近运行' : 'Recent runs'}</h4>
        {!rule.runs.length ? (
          <small>{zh ? '尚未执行' : 'No runs yet'}</small>
        ) : (
          rule.runs.map((run) => (
            <div className="automation-session-run" key={run.id}>
              <time dateTime={run.scheduledAt}>{formatter.format(new Date(run.scheduledAt))}</time>
              <span>{statuses[run.status][zh ? 0 : 1]}</span>
              {run.taskIds.map((id, index) => (
                <Button key={id} onClick={() => onOpenTask(id)}>
                  {(zh ? '查看任务' : 'Open task') + (run.taskIds.length > 1 ? ' ' + (index + 1) : '')}
                </Button>
              ))}
              {run.errorMessage ? <small>{run.errorMessage}</small> : null}
            </div>
          ))
        )}
      </div>
    </details>
  );
}
