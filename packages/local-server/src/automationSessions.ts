import { automationSessionId } from '@astra/storage';
import { createHash } from 'node:crypto';
import { temporaryWorkspaceId, parseAutomationWeekdays } from '@astra/shared';
import type { AutomationTaskRecord, ConversationRepository, AutomationTriggerConfig, AutomationTriggerKind, UpdateAutomationTaskInput } from '@astra/storage';
import type { BrowserAutomationToolCall, BrowserAutomationToolResult } from './browserAutomation.js';
import type { RegisterAutomationRoutesOptions } from './automationRoutes.js';
import { AutomationMutationApplication } from './automationMutationApplication.js';
import { computeNextRun } from './automationScheduler.js';

export type AutomationSessions = ReturnType<typeof createAutomationSessions>;
type Options = Pick<RegisterAutomationRoutesOptions, 'db' | 'tasks' | 'runs' | 'now' | 'kick' | 'ensureTemporaryWorkspace'> & {
  conversations: ConversationRepository;
  turns: import('@astra/storage').ConversationTurnRepository;
  requests: import('@astra/storage').ConversationServerRequestRepository;
  submissions: import('@astra/storage').ConversationSubmissionRepository;
  publish(type: string, payload: Record<string, unknown>): void;
  readOnly: boolean;
};

export function createAutomationSessions(options: Options) {
  const { tasks, conversations, db } = options;
  const application = new AutomationMutationApplication(db);
  function ensure(id: string, projectIds: string[]) {
    const task = tasks.getById(id);
    if (!task) throw new Error('ASTRA_AUTOMATION_CONFIG_NOT_FOUND: 自动化不存在。');
    const projectId = projectIds[0] ?? options.ensureTemporaryWorkspace('session:' + id).id;
    const conversationId = automationSessionId(id, projectId);
    const existing = conversations.getRecordById(conversationId);
    if (existing && (existing.originKind !== 'automation' || existing.projectId !== projectId)) throw new Error('ASTRA_AUTOMATION_SESSION_CONFLICT: 自动化会话归属不一致。');
    if (!existing) {
      conversations.create({ id: conversationId, projectId, title: task.name, originKind: 'automation', listingScope: 'automation_inbox', transportKind: 'codex_native', permissionMode: 'read-only' });
    } else if (existing.title !== task.name) {
      conversations.updateTitle(conversationId, task.name);
      db.afterCommit(() => options.publish('conversation.title.changed', { conversationId, title: task.name }));
    }
    return { projectId, conversationId, archived: existing?.archived ?? false };
  }

  function info(task: AutomationTaskRecord) {
    const { id, name, prompt, revision, status, triggerKind, triggerConfig, timezone, nextRunAt, permissionMode } = task;
    const projectIds = tasks.listTargets(id).map((t) => t.projectId);
    return {
      id,
      name,
      prompt,
      revision,
      status,
      triggerKind,
      triggerConfig,
      timezone,
      nextRunAt,
      permissionMode,
      action: task.action.kind,
      projectIds,
      conversationId: automationSessionId(id, projectIds[0] ?? temporaryWorkspaceId),
      runs: options.runs.listByAutomation(id, 10).map(({ scheduledAt, status, errorMessage, executionReferences }) => ({ scheduledAt, status, errorMessage, executionReferences })),
    };
  }

  async function invoke(input: BrowserAutomationToolCall): Promise<BrowserAutomationToolResult> {
    const conversation = conversations.getRecordById(input.conversationId);
    if (!conversation || conversation.archived) throw new Error('当前会话不可用。');
    const { projectId } = conversation;
    const bound =
      conversation.originKind === 'automation' ? tasks.list().find((task) => automationSessionId(task.id, projectId) === conversation.id && (tasks.listTargets(task.id)[0]?.projectId ?? temporaryWorkspaceId) === projectId) : undefined;
    const reply = (data: unknown): BrowserAutomationToolResult => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(data) }] });
    if (input.tool === 'automation_inspect') return reply(bound ? info(bound) : { bound: false, projectId });
    const create = input.tool === 'automation_create';
    if (options.readOnly || (!create && input.tool !== 'automation_update')) throw new Error('当前环境不允许此操作。');
    const args = input.arguments;
    // 规则和会话的授权彼此独立，自动提交不能替代用户消息修改自身。
    const turn = options.turns.getByProvider(input.threadId, input.turnId);
    const source = turn?.clientSubmissionId ? options.submissions.getById(turn.clientSubmissionId) : undefined;
    if (!turn || turn.conversationId !== conversation.id || !source || source.conversationId !== conversation.id || source.idempotencyKey.startsWith('automation:')) throw new Error('仅支持从当前用户消息创建或更新自动化。');
    const digest = changeDigest(input.tool, args);
    const approved = options.requests.listByConversation(conversation.id).some((request) => {
      if (request.turnId !== turn.id || request.requestKind !== 'command' || request.status !== 'resolved') return false;
      const proof = JSON.parse(request.payloadJson)?.automationChange;
      const response = JSON.parse(request.responseJson ?? 'null');
      return proof?.callId === input.callId && proof.digest === digest && response?.decision === 'accept' && !response.reviewer;
    });
    if (!approved) throw new Error('本次自动化变更尚未获得用户确认。');
    const key =
      'automation-chat:' +
      createHash('sha256')
        .update(JSON.stringify([conversation.id, input.turnId, input.callId]))
        .digest('hex');
    const result = application.execute({ method: 'POST', url: '/conversation/' + input.tool, key, body: args }, () => {
      const changes = parseChanges(args, create ? undefined : bound);
      let saved: AutomationTaskRecord;
      if (create) {
        if (!changes.name || !changes.prompt || !changes.triggerKind) throw new Error('请提供名称、完整指令和触发方式。');
        saved = tasks.create({ ...changes, name: changes.name, prompt: changes.prompt, projectIds: projectId === temporaryWorkspaceId ? [] : [projectId], permissionMode: 'read-only', action: { kind: 'conversation', employeeId: null } });
      } else {
        if (!bound || bound.migrationIssue) throw new Error('请打开目标自动化的专属会话，旧规则需先在自动化页核对。');
        if (args.expectedRevision !== bound.revision) throw new Error('配置已更改，请重新读取后核对。');
        if (args.status !== undefined && args.status !== 'active' && args.status !== 'paused') throw new Error('无效的自动化状态。');
        if (!Object.keys(changes).length && !args.status) throw new Error('请提供需要修改的字段。');
        const renew = bound.permissionMode === 'full-access' && Object.keys(changes).length > 0;
        if (renew && (args.renewFullAccess !== true || !tasks.hasFullAccessGrant(bound.id, bound.revision))) throw new Error('完全访问规则需明确确认本次修订的持续授权，已撤销的授权请在自动化页重新开启。');
        saved = Object.keys(changes).length ? tasks.update(bound.id, { ...changes, expectedRevision: bound.revision }) : bound;
        if (renew) tasks.setFullAccessGrant(saved.id, saved.revision, true);
        if (args.status) saved = tasks.setStatus(saved.id, args.status);
      }
      if (create || changes.triggerKind || changes.timezone || changes.triggerConfig || (args.status === 'active' && bound?.status === 'paused')) {
        const next = computeNextRun(saved, new Date(options.now()));
        if (saved.triggerKind === 'once' && !next) throw new Error('一次性自动化需要未来的执行时间。');
        tasks.setNextRun(saved.id, next);
      }
      ensure(
        saved.id,
        tasks.listTargets(saved.id).map((t) => t.projectId),
      );
      return { statusCode: 200, body: info(tasks.getById(saved.id)!) };
    });
    options.publish('automation.rule.changed', { conversationId: conversation.id });
    options.kick();
    return reply(result.body);
  }
  return { ensure, invoke };
}

// 模型只能改白名单内的业务字段，不能传入项目、会话、授权或执行身份。
function parseChanges(args: Record<string, unknown>, current?: AutomationTaskRecord) {
  const changes: Omit<UpdateAutomationTaskInput, 'expectedRevision'> = {};
  const allowed: Record<string, string[]> = { daily: ['localTime'], weekly: ['localTime', 'weekdays'], interval: ['everyMinutes'], once: ['at'], rrule: ['rrule'], manual: [], event: [] };
  const kind = (args.triggerKind ?? current?.triggerKind) as AutomationTriggerKind;
  if (typeof kind !== 'string' || !Object.hasOwn(allowed, kind) || (kind === 'event' && current?.triggerKind !== 'event')) throw new Error('请指定有效的触发方式。');
  const fields = allowed[kind]!;
  for (const key of Object.keys(args)) {
    if (!['name', 'prompt', 'timezone', 'triggerKind', ...(current ? ['expectedRevision', 'status', 'renewFullAccess'] : []), ...fields].includes(key)) throw new Error('自动化字段与触发方式不匹配。');
    if (key === 'name' || key === 'prompt' || key === 'timezone') {
      const value = args[key];
      if (typeof value !== 'string' || !value.trim()) throw new Error('名称、指令或时区不能为空。');
      changes[key] = value.trim();
    }
  }
  if (kind !== current?.triggerKind || fields.some((key) => args[key] !== undefined)) {
    const config: AutomationTriggerConfig = kind === current?.triggerKind ? { ...current.triggerConfig } : {};
    for (const key of fields) {
      if (args[key] !== undefined) Object.assign(config, { [key]: args[key] });
      if (!Object.hasOwn(config, key)) throw new Error('缺少排程字段 ' + key);
    }
    if (kind === 'weekly') parseAutomationWeekdays(config.weekdays);
    if (kind === 'interval' && (!Number.isSafeInteger(config.everyMinutes) || Number(config.everyMinutes) < 1)) throw new Error('分钟数必须是正整数。');
    if ((kind === 'weekly' || kind === 'daily') && typeof config.localTime !== 'string') throw new Error('请指定当地执行时间。');
    changes.triggerKind = kind;
    changes.triggerConfig = config;
  }
  return changes;
}

// 会话配置操作必须经用户核对，审批不会授予会话额外文件权限。
function changeDigest(tool: string, args: Record<string, unknown>) {
  return createHash('sha256')
    .update(JSON.stringify([tool, args]))
    .digest('hex');
}
export function automationChangeApproval(callId: string, tool: string, args: Record<string, unknown>) {
  return {
    automationChange: { callId, digest: changeDigest(tool, args) },
    command: args.renewFullAccess === true ? '修改自动化并授权新修订持续使用完全访问权限（含项目任务的本地 Git 提交）' : tool === 'automation_create' ? '创建自动化（当前项目，默认只读）' : '修改当前会话的自动化',
    reason: '请核对本次规则变更。此次确认不代表批准具体业务方案。\n' + JSON.stringify(args, null, 2),
  };
}
