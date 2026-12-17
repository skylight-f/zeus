import { createHash } from 'node:crypto';
import type {
  AutomationRunRepository,
  AutomationTaskRepository,
  ConversationRepository,
  ConversationSnapshotV2Repository,
  ConversationSubmissionRepository,
  ImRepository,
  ImConnectionRecord,
  ImTrustedEndpointRecord,
  WechatPushSource,
} from '@astra/storage';
import { automationConversationStatus } from './automationScheduler.js';

export interface WechatAutomationOptions {
  tasks: AutomationTaskRepository;
  runs: AutomationRunRepository;
  submissions: ConversationSubmissionRepository;
  conversations: ConversationRepository;
  snapshot: ConversationSnapshotV2Repository;
}

/** 一个微信端点的可见范围。规则授权绑定目标修订，切换项目后重新核对。 */
export function wechatAutomationScope(data: WechatAutomationOptions, store: ImRepository, connection: ImConnectionRecord) {
  const prefs = store.pushPreferences(connection.id);
  const global = prefs.rules.get('');
  const enabled = global?.enabled ?? true;
  const since = global?.since ?? prefs.since;
  function allowed(id: string, projectIds: string[], revisionId: string) {
    const outsideProject = projectIds.some((id) => id !== connection.projectId);
    const choice = prefs.rules.get(id);
    const authorized = prefs.rules.get(id + '@' + revisionId);
    return { outsideProject, enabled: choice?.enabled !== false && (!outsideProject || !!authorized?.enabled), since: choice?.since ?? since };
  }
  return {
    settings: () => ({
      enabled,
      rules: data.tasks.list().map((task) => {
        const revision = data.tasks.getRevision(task.currentRevisionId);
        const rule = allowed(task.id, revision?.projectIds ?? [], task.currentRevisionId);
        return { id: task.id, name: task.name, enabled: rule.enabled, outsideProject: rule.outsideProject };
      }),
    }),
    pending: (endpoint: ImTrustedEndpointRecord) => (enabled ? store.pendingPushes(endpoint.id, [since, endpoint.pairedAt].sort().at(-1)!) : []),
    resolve(runId: string, changed: string) {
      if (!enabled || changed < since) return;
      const run = data.runs.getById(runId);
      if (!run || !data.tasks.getById(run.automationId)) return;
      const revision = data.tasks.getRevision(run.automationRevisionId);
      if (!revision || revision.automationId !== run.automationId) return;
      const rule = allowed(run.automationId, [...revision.projectIds, ...run.projectIds], revision.id);
      if (!rule.enabled || changed < rule.since) return;
      const conversation = run.conversationId ? data.conversations.getRecordById(run.conversationId) : undefined;
      if (conversation && (conversation.archived || conversation.projectId !== run.projectId)) return;
      return { run, conversation, name: revision.snapshot.name };
    },
  };
}

export function pushCode(endpoint: string, source: Pick<WechatPushSource, 'operation' | 'runId'>, phase: string) {
  return createHash('sha256')
    .update(JSON.stringify([endpoint, source.runId, source.operation, phase]))
    .digest('hex')
    .slice(0, 10)
    .toUpperCase();
}

export function pushState(data: WechatAutomationOptions, store: ImRepository, scope: ReturnType<typeof wechatAutomationScope>, source: WechatPushSource) {
  const target = scope.resolve(source.runId, source.changed);
  if (!target) return;
  const { conversation, run } = target;
  const submission = source.submissionId ? data.submissions.getById(source.submissionId) : undefined;
  if (submission && submission.conversationId !== conversation?.id) return;
  if (source.operation && (!submission || !conversation)) return;
  const status = submission && conversation && (source.operation || run.status === 'running') ? automationConversationStatus(submission, conversation) : run.status;
  if (status === 'running' || status === 'queued' || status === 'dispatching') return;
  const turn = conversation && submission ? store.submissionTurn(conversation.id, submission.id) : undefined;
  return { ...target, turn, status, source } as const;
}
