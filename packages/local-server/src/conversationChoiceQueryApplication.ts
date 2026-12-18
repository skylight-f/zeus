import { codeBuddyNativeSessionPath, isAcpAgentKind } from '@astra/ai-runtime';
import { isAbsolute, relative, resolve } from 'node:path';
import { managedWorktreeContainer } from '@astra/git-core';
import { compareConversationWorkStartedDesc, conversationQueueIssue } from '@astra/shared';
import { parseModelRef } from '@astra/ai-runtime';
import {
  isInFlightSubmission,
  type ConversationAttentionKind,
  type ConversationRepository,
  type ConversationPlanActionRepository,
  type ConversationRuntimeRepository,
  type ConversationSnapshotV2Repository,
  type ConversationServerRequestRepository,
  type ConversationSubmissionRepository,
  type ConversationTurnRepository,
  type ProjectRepository,
  type TaskRepository,
  type TaskWorkspaceRepository,
  type AstraConversationRecord,
  type AstraConversationSubmissionRecord,
  type AstraTaskWorkspaceRecord,
} from '@astra/storage';
import { automationAgentContextFromRelation } from './automationAgentDynamicTools.js';

export type ProjectConversationAttentionState = 'idle' | 'running' | 'unread' | 'completed' | 'failed' | 'interrupted' | 'reply_required';

type ChoiceSubmission = ReturnType<ConversationSubmissionRepository['listQueueActivity']>[number];
type ChoiceTurn = ReturnType<ConversationTurnRepository['listCurrentActivity']>[number];

interface ConversationActivity {
  pendingPlanConversationIds: ReadonlySet<string>;
  pendingAsyncQuestionConversationIds: ReadonlySet<string>;
  pendingRequestKindByConversationId: ReadonlyMap<string, 'approval' | 'user_input'>;
  recoverableSubmissionsByConversationId: ReadonlyMap<string, readonly ChoiceSubmission[]>;
  runningTurnConversationIds: ReadonlySet<string>;
  latestPausedTurnsByConversationId: ReadonlyMap<string, ChoiceTurn>;
  /** 末轮停留在已中断的会话；侧栏与输入框共用这一可续跑状态。 */
  latestInterruptedTurnsByConversationId: ReadonlyMap<string, ChoiceTurn>;
  operationRunningConversationIds: ReadonlySet<string>;
}

/** 项目目录一次读取的逐会话元数据；非项目入口不带此对象，继续走原有单条查询。 */
interface ChoiceBatchMetadata {
  earliestSubmissions: ReadonlyMap<string, AstraConversationSubmissionRecord>;
  sourceConversationIds: ReadonlyMap<string, string>;
  activityAt: ReadonlyMap<string, string>;
  workStartedAt: ReadonlyMap<string, string | null>;
  conversationsWithMessages: ReadonlySet<string>;
}

export interface NativeConversationChoiceProjectionContext extends ConversationActivity {
  projectLocalPath: string | null;
  workspaceById: ReadonlyMap<string, AstraTaskWorkspaceRecord>;
  /** 列表批量读取时，未命中的会话没有交付冲突来源。 */
  deliveryConflictOrigins?: ReturnType<ConversationRepository['listDeliveryConflictOriginsByProject']>;
  /** 项目目录批量读取的逐会话元数据，仅 buildProjectGroups 使用。 */
  choiceBatch?: ChoiceBatchMetadata;
}

interface ConversationChoiceQueryPorts {
  /** 正文和异步问题状态复用持久历史 Repository，目录层只读取投影。 */
  snapshots: Pick<ConversationSnapshotV2Repository, 'searchContent' | 'searchUserMessages' | 'pendingAsyncQuestionConversationIds'>;
  projects: Pick<ProjectRepository, 'list' | 'listArchived' | 'getById'>;
  tasks: Pick<TaskRepository, 'getById' | 'listByProject' | 'summariesByIds'>;
  conversations: Pick<
    ConversationRepository,
    | 'getById'
    | 'getDeliveryConflictOrigin'
    | 'hasMessages'
    | 'listConversationIdsWithMessagesByProject'
    | 'listDeliveryConflictOriginsByProject'
    | 'listMeaningfulActivityByProject'
    | 'listRecordsByProject'
    | 'listRecordsByTask'
    | 'listUnarchivedRecords'
    | 'listWorkStartedAtByProject'
    | 'meaningfulActivityAt'
    | 'workStartedAt'
  >;
  plans: Pick<ConversationPlanActionRepository, 'pendingConversationIds'>;
  requests: Pick<ConversationServerRequestRepository, 'listPendingForDisplay'>;
  submissions: Pick<ConversationSubmissionRepository, 'getEarliestCreatedByConversation' | 'getSourceConversationId' | 'listEarliestByProject' | 'listQueueActivity' | 'listSourceConversationIdsByProject'>;
  turns: Pick<ConversationTurnRepository, 'listCurrentActivity' | 'listLatestInterruptedTurns'>;
  subagents?: Pick<ConversationRuntimeRepository, 'getSubagent'>;
  workspaces: Pick<TaskWorkspaceRepository, 'listByProject' | 'getById'>;
  codexNativeEnabled: boolean;
  readOnlyValidation: boolean;
}

/**
 * 会话选择、侧边栏注意力与历史列表是同一只读投影。这里集中拥有投影规则，
 * HTTP、Dashboard 和 Command response 只消费结果，不能分别猜测 Provider 运行态。
 */
export class ConversationChoiceQueryApplication {
  constructor(private readonly ports: ConversationChoiceQueryPorts) {}

  project(projectId: string) {
    return this.ports.projects.getById(projectId);
  }

  task(taskId: string) {
    return this.ports.tasks.getById(taskId);
  }

  /** 列表批量读取冲突来源，单条投影只查自己的归属。 */
  buildContext(projectId: string, batchDeliveryOrigins = false): NativeConversationChoiceProjectionContext {
    return {
      ...this.buildActivity([projectId]),
      projectLocalPath: this.ports.projects.getById(projectId)?.localPath ?? null,
      workspaceById: new Map(this.ports.workspaces.listByProject(projectId).map((workspace) => [workspace.id, workspace])),
      ...(batchDeliveryOrigins ? { deliveryConflictOrigins: this.ports.conversations.listDeliveryConflictOriginsByProject(projectId) } : {}),
    };
  }

  /** 项目目录一次读取全部逐会话元数据，避免每条会话重复发起单条查询。 */
  private buildBatchContext(projectId: string): NativeConversationChoiceProjectionContext {
    return {
      ...this.buildContext(projectId, true),
      choiceBatch: {
        earliestSubmissions: this.ports.submissions.listEarliestByProject(projectId),
        sourceConversationIds: this.ports.submissions.listSourceConversationIdsByProject(projectId),
        activityAt: this.ports.conversations.listMeaningfulActivityByProject(projectId),
        workStartedAt: this.ports.conversations.listWorkStartedAtByProject(projectId),
        conversationsWithMessages: this.ports.conversations.listConversationIdsWithMessagesByProject(projectId),
      },
    };
  }

  /** 项目汇总和单行共用同一批待处理请求、活动轮次和队列，避免连接状态冒充任务。 */
  private buildActivity(projectIds: readonly string[]): ConversationActivity {
    const pendingRequestKindByConversationId = new Map<string, 'approval' | 'user_input'>();
    for (const request of this.ports.requests.listPendingForDisplay()) {
      if (!pendingRequestKindByConversationId.has(request.conversationId)) {
        pendingRequestKindByConversationId.set(request.conversationId, request.requestKind === 'request_user_input' ? 'user_input' : 'approval');
      }
    }
    const recoverableSubmissionsByConversationId = new Map<string, ChoiceSubmission[]>();
    for (const submission of this.ports.submissions.listQueueActivity()) {
      const entries = recoverableSubmissionsByConversationId.get(submission.conversationId) ?? [];
      entries.push(submission);
      recoverableSubmissionsByConversationId.set(submission.conversationId, entries);
    }
    const runningTurnConversationIds = new Set<string>();
    const latestPausedTurnsByConversationId = new Map<string, ChoiceTurn>();
    for (const turn of this.ports.turns.listCurrentActivity()) {
      if (turn.status === 'paused') latestPausedTurnsByConversationId.set(turn.conversationId, turn);
      else runningTurnConversationIds.add(turn.conversationId);
    }
    const latestInterruptedTurnsByConversationId = new Map<string, ChoiceTurn>();
    for (const turn of this.ports.turns.listLatestInterruptedTurns(projectIds)) {
      const submissions = recoverableSubmissionsByConversationId.get(turn.conversationId) ?? [];
      // 与输入框的续跑入口一致：仍有排队、暂停或执行中的提交时不算等待恢复。
      if (submissions.some((submission) => ['queued', 'paused', 'dispatching', 'active'].includes(submission.status))) continue;
      latestInterruptedTurnsByConversationId.set(turn.conversationId, turn);
    }
    const runningConversationIds = new Set(runningTurnConversationIds);
    for (const [id, submissions] of recoverableSubmissionsByConversationId) {
      if (submissions.some(isInFlightSubmission)) runningConversationIds.add(id);
    }
    const operationRunningConversationIds = new Set<string>();
    for (const id of runningConversationIds) {
      const owner = this.operationOwner(id);
      if (owner) operationRunningConversationIds.add(owner);
    }
    return {
      pendingPlanConversationIds: this.ports.plans.pendingConversationIds(),
      pendingAsyncQuestionConversationIds: this.ports.snapshots.pendingAsyncQuestionConversationIds(projectIds),
      pendingRequestKindByConversationId,
      recoverableSubmissionsByConversationId,
      runningTurnConversationIds,
      latestPausedTurnsByConversationId,
      latestInterruptedTurnsByConversationId,
      operationRunningConversationIds,
    };
  }

  listProjectChoices(projectId: string) {
    const context = this.buildContext(projectId, true);
    return this.listProjectHistory(projectId)
      .map((conversation) => this.toChoice(conversation, context))
      .sort(compareConversationWorkStartedDesc);
  }

  listTaskChoices(taskId: string, projectId: string) {
    const context = this.buildContext(projectId, true);
    return this.toTaskSnapshot(
      taskId,
      projectId,
      this.listTaskHistory(taskId, projectId).map((conversation) => this.toChoice(conversation, context)),
    );
  }

  buildProjectGroups(projectId: string) {
    // 项目侧边栏仍只展示未归档普通会话；任务详情必须同时取得全部归档历史。
    const records = [...this.ports.conversations.listRecordsByProject(projectId), ...this.ports.conversations.listRecordsByProject(projectId, { archived: true })];
    const context = this.buildBatchContext(projectId);
    const projectChoices: ReturnType<ConversationChoiceQueryApplication['toChoice']>[] = [];
    const taskChoices = new Map<string, ReturnType<ConversationChoiceQueryApplication['toChoice']>[]>();
    for (const conversation of records) {
      if (conversation.workItemId === null) {
        if (this.isVisibleProjectConversation(conversation, context)) projectChoices.push(this.toChoice(conversation, context));
        continue;
      }
      if (!this.isMeaningfulTaskHistoryItem(conversation, context)) continue;
      const choices = taskChoices.get(conversation.workItemId) ?? [];
      choices.push(this.toChoice(conversation, context));
      taskChoices.set(conversation.workItemId, choices);
    }
    const sortedProjectChoices = projectChoices.sort(compareConversationWorkStartedDesc);
    /** 会话可以关联其他项目的工作项，任务摘要与所属项目必须按工作项本身读取。 */
    const taskSummaries = this.ports.tasks.summariesByIds(null, [...taskChoices.keys()]);
    const taskProjectById = new Map(taskSummaries.map((task) => [task.id, task.projectId]));
    return {
      projectId,
      projectChoices: { projectId, choices: sortedProjectChoices, items: sortedProjectChoices },
      tasks: taskSummaries,
      taskChoicesByTaskId: Object.fromEntries([...taskChoices].map(([taskId, choices]) => [taskId, this.toTaskSnapshot(taskId, taskProjectById.get(taskId) ?? projectId, choices)])),
    };
  }

  /** 归档列表按项目复用运行态投影上下文，避免随归档会话数量重复扫描全局队列。 */
  listArchivedChoices() {
    const choices: ReturnType<ConversationChoiceQueryApplication['toChoice']>[] = [];
    for (const project of [...this.ports.projects.list(), ...this.ports.projects.listArchived()]) {
      const history = this.ports.conversations
        .listRecordsByProject(project.id, { archived: true })
        .filter((conversation) => (conversation.workItemId !== null ? this.isMeaningfulTaskHistoryItem(conversation) : this.isProjectHistoryItem(conversation)));
      if (history.length === 0) continue;
      const context = this.buildContext(project.id, true);
      choices.push(...history.map((conversation) => this.toChoice(conversation, context)));
    }
    return choices.sort(compareConversationWorkStartedDesc);
  }

  toChoice(conversation: AstraConversationRecord, context: NativeConversationChoiceProjectionContext = this.buildContext(conversation.projectId)) {
    const state = this.projectState(conversation, context);
    const summary = this.toSummary(conversation, context);
    // 运行轮次使用已下发的模型。下轮选择只影响后续执行，不覆盖当前轮次。
    const active = context.runningTurnConversationIds.has(conversation.id) || context.recoverableSubmissionsByConversationId.get(conversation.id)?.some((submission) => submission.status === 'active');
    const nextModel = !active && !conversation.archived && conversation.transportKind === 'codex_native' ? parseJsonObject(conversation.nextTurnSettingsJson).model : undefined;
    const selected = typeof nextModel === 'string' && nextModel.trim() ? nextModel.trim() : null;
    const reference = parseModelRef(selected ?? (!summary.model.sourceId ? (summary.model.id ?? '') : ''));
    const agent = conversation.agentKind ?? conversation.providerId;
    const sourceId = summary.model.sourceId ?? (agent === 'codex' || agent === 'copilot' || isAcpAgentKind(agent) ? agent : null);
    return {
      ...summary,
      /** 当前列表展示身份独立于可供恢复使用的历史模型。 */
      displayModel: { sourceId: reference?.sourceId ?? sourceId, id: reference?.modelId ?? selected ?? summary.model.id },
      /** 单条会话刷新与完整目录共用持久化的列表范围。 */
      listingScope: conversation.listingScope,
      listRuntimeState: state.runtimeState,
      operationAgentRunning: context.operationRunningConversationIds.has(conversation.id),
      taskRunStatus: state.taskRunStatus,
      // 正式数据库副本中的原生会话只允许历史投影；列表本身就必须显式禁用恢复。
      // failed 只表示最近轮次失败；用户明确续发时仍由 Coordinator 核对 Provider 安全边界，closed 才永久不可续接。
      resumable: !this.ports.readOnlyValidation && conversation.transportKind === 'codex_native' && !conversation.archived && conversation.providerState !== 'closed',
      readOnly: this.ports.readOnlyValidation || conversation.transportKind === 'legacy_cli',
    };
  }

  attentionByProject(projectIds: readonly string[]): Record<string, ProjectConversationAttentionState> {
    const context = this.buildActivity(projectIds);
    const states = new Map<string, ProjectConversationAttentionState>(projectIds.map((projectId) => [projectId, 'idle']));
    for (const conversation of this.ports.conversations.listUnarchivedRecords(projectIds)) {
      if (!this.isProjectHistoryItem(conversation)) continue;
      const { taskRunStatus } = this.projectState(conversation, context);
      const replyRequired = taskRunStatus === 'waiting_user' || taskRunStatus === 'waiting_approval';
      const legacyRuntimeRunning = conversation.transportKind === 'legacy_cli' && (conversation.status === 'starting' || conversation.status === 'running');
      const running = taskRunStatus === 'running' || legacyRuntimeRunning;
      if (replyRequired) {
        states.set(conversation.projectId, 'reply_required');
      } else if (states.get(conversation.projectId) !== 'reply_required' && conversation.attentionUnread) {
        const attentionState = toAttentionState(conversation.attentionKind);
        if (attentionPriority(attentionState) > attentionPriority(states.get(conversation.projectId) ?? 'idle')) states.set(conversation.projectId, attentionState);
      } else if (running && states.get(conversation.projectId) === 'idle') {
        states.set(conversation.projectId, 'running');
      }
    }
    return Object.fromEntries(states);
  }

  unreadCountByProject(projectIds: readonly string[]): Record<string, number> {
    const counts = new Map<string, number>(projectIds.map((projectId) => [projectId, 0]));
    for (const conversation of this.ports.conversations.listUnarchivedRecords(projectIds)) {
      if (!conversation.attentionUnread || !this.isProjectHistoryItem(conversation)) continue;
      counts.set(conversation.projectId, (counts.get(conversation.projectId) ?? 0) + 1);
    }
    return Object.fromEntries(counts);
  }

  /** 内部操作代理将用户可见的结果交回此会话。 */
  private operationOwner(conversationId: string): string | undefined {
    return automationAgentContextFromRelation(this.ports.subagents?.getSubagent(conversationId))?.ownerConversationId;
  }

  listTaskHistory(taskId: string, projectId: string): AstraConversationRecord[] {
    return [...this.ports.conversations.listRecordsByTask(taskId), ...this.ports.conversations.listRecordsByTask(taskId, { archived: true })]
      .filter((conversation) => conversation.projectId === projectId && this.isMeaningfulTaskHistoryItem(conversation))
      .sort(compareConversationStageUpdatedDesc);
  }

  private listProjectHistory(projectId: string): AstraConversationRecord[] {
    return this.ports.conversations
      .listRecordsByProject(projectId)
      .filter((conversation) => this.isVisibleProjectConversation(conversation))
      .sort(compareConversationStageUpdatedDesc);
  }

  /** 正文搜索沿用目录的可见性与归档边界，不暴露内部协作会话。 */
  searchContent(projectId: string, query: string): { conversationIds: string[]; skipped: boolean } {
    return this.ports.snapshots.searchContent(this.searchableConversationIds(projectId), query);
  }

  /** 只按用户发言检索当前项目，结果含命中会话与关键词周围摘录。 */
  searchUserMessages(projectId: string, query: string): { matches: Array<{ conversationId: string; preview: string }>; skipped: boolean } {
    return this.ports.snapshots.searchUserMessages(this.searchableConversationIds(projectId), query);
  }

  /** 两类正文搜索共用目录的可见性与归档边界，不暴露内部协作会话。 */
  private searchableConversationIds(projectId: string): string[] {
    return this.ports.conversations
      .listRecordsByProject(projectId)
      .filter((conversation) => (conversation.workItemId === null ? this.isVisibleProjectConversation(conversation) : this.isMeaningfulTaskHistoryItem(conversation)))
      .map((conversation) => conversation.id);
  }

  /** 有批量目录时优先用已读取的最早提交，单条入口仍走原仓储查询。 */
  private earliestSubmission(conversation: Pick<AstraConversationRecord, 'id'>, context?: NativeConversationChoiceProjectionContext): AstraConversationSubmissionRecord | undefined {
    const batch = context?.choiceBatch;
    if (batch) return batch.earliestSubmissions.get(conversation.id);
    return this.ports.submissions.getEarliestCreatedByConversation(conversation.id);
  }

  private hasMessages(conversation: Pick<AstraConversationRecord, 'id'>, context?: NativeConversationChoiceProjectionContext): boolean {
    const batch = context?.choiceBatch;
    if (batch) return batch.conversationsWithMessages.has(conversation.id);
    return this.ports.conversations.hasMessages(conversation.id);
  }

  private isVisibleProjectConversation(conversation: AstraConversationRecord, context?: NativeConversationChoiceProjectionContext): boolean {
    return !conversation.archived && this.isProjectHistoryItem(conversation, context);
  }

  private isProjectHistoryItem(conversation: AstraConversationRecord, context?: NativeConversationChoiceProjectionContext): boolean {
    return conversation.workItemId !== null || !this.isEphemeral(conversation, context);
  }

  /**
   * 用户主动归档的会话必须始终保留恢复入口，即使它在首次外发前取消了提交。
   * 只有未归档、Provider 从未绑定且首次提交已被取消/删除的原生壳才不进入任务历史。
   */
  private isMeaningfulTaskHistoryItem(conversation: AstraConversationRecord, context?: NativeConversationChoiceProjectionContext): boolean {
    if (conversation.archived) return true;
    if (conversation.transportKind !== 'codex_native' || conversation.providerThreadId?.trim()) return true;
    const firstSubmission = this.earliestSubmission(conversation, context);
    return this.hasMessages(conversation, context) || Boolean(firstSubmission && firstSubmission.status !== 'cancelled' && firstSubmission.status !== 'deleted');
  }

  private isEphemeral(conversation: Pick<AstraConversationRecord, 'id'>, context?: NativeConversationChoiceProjectionContext): boolean {
    const firstSubmission = this.earliestSubmission(conversation, context);
    const submissionContext = firstSubmission ? parseJsonObject(firstSubmission.inputJson).context : undefined;
    return isRecord(submissionContext) && submissionContext.ephemeral === true;
  }

  private toTaskSnapshot(taskId: string, projectId: string, choices: ReturnType<ConversationChoiceQueryApplication['toChoice']>[]) {
    const sortedChoices = [...choices].sort(compareConversationWorkStartedDesc);
    return { taskId, projectId, hasHistory: sortedChoices.length > 0, requiresChoice: sortedChoices.length > 0, choices: sortedChoices, items: sortedChoices };
  }

  toSummary(conversation: AstraConversationRecord, context: NativeConversationChoiceProjectionContext = this.buildContext(conversation.projectId)) {
    const batch = context.choiceBatch;
    const pendingRequestKind = context.pendingRequestKindByConversationId.get(conversation.id) ?? null;
    const firstSubmission = this.earliestSubmission(conversation, context);
    const execution = firstSubmission ? parseJsonObject(firstSubmission.inputJson).context : undefined;
    const projectPath = context.projectLocalPath;
    const workspace = conversation.workspaceId ? (context.workspaceById.get(conversation.workspaceId) ?? this.ports.workspaces.getById(conversation.workspaceId)) : undefined;
    const executionPath = isRecord(execution) && typeof execution.projectLocalPath === 'string' ? execution.projectLocalPath : (workspace?.worktreePath ?? projectPath ?? null);
    const nativeSessionPath =
      conversation.nativeSessionPath ?? conversation.providerThreadPath ?? (conversation.agentKind === 'codebuddy' ? codeBuddyNativeSessionPath(executionPath, conversation.nativeSessionId ?? conversation.providerThreadId) : null);
    const relativeWorktreePath = projectPath && executionPath ? relative(managedWorktreeContainer(projectPath, executionPath), resolve(executionPath)) : null;
    const managedWorktree = relativeWorktreePath !== null && relativeWorktreePath !== '' && relativeWorktreePath !== '..' && !relativeWorktreePath.startsWith('../') && !isAbsolute(relativeWorktreePath);
    const workspaceMode: 'direct' | 'worktree' | null =
      isRecord(execution) && (execution.executionWorkspaceMode === 'direct' || execution.executionWorkspaceMode === 'worktree')
        ? execution.executionWorkspaceMode
        : conversation.workspaceId || conversation.environmentId || managedWorktree
          ? 'worktree'
          : projectPath && executionPath && resolve(projectPath) === resolve(executionPath)
            ? 'direct'
            : null;

    /** 同一投影只读取一次交付关联，任务和交付入口使用同一来源。 */
    const deliveryOrigin = context.deliveryConflictOrigins ? context.deliveryConflictOrigins.get(conversation.id) : this.ports.conversations.getDeliveryConflictOrigin(conversation.id);
    return {
      id: conversation.id,
      sourceConversationId: batch ? (batch.sourceConversationIds.get(conversation.id) ?? null) : this.ports.submissions.getSourceConversationId(conversation.id),
      workspaceMode,
      executionPath,
      /** 列表与创建回执共用持久创建身份，使提前到达的真实会话归入同一次推送。 */
      creationOperationIdentity: firstSubmission?.idempotencyKey ?? null,
      projectId: conversation.projectId,
      workItemId: conversation.workItemId ?? deliveryOrigin?.taskId ?? null,
      /** 交付按钮和快捷键返回原运行，不从冲突隔离目录另建交付。 */
      deliverySourceConversationId: deliveryOrigin?.conversationId ?? null,
      workspaceId: conversation.workspaceId,
      environmentId: conversation.environmentId,
      workspace: conversation.workspaceId ? (context.workspaceById.get(conversation.workspaceId) ?? this.ports.workspaces.getById(conversation.workspaceId) ?? null) : null,
      title: conversation.title,
      summary: conversation.summary,
      status: conversation.status,
      stage: conversation.stage,
      stageUpdatedAt: conversation.stageUpdatedAt,
      transportKind: conversation.transportKind,
      providerId: conversation.providerId,
      providerThreadId: conversation.providerThreadId,
      contextCapacityTokens: conversation.contextCapacityTokens,
      providerModel: conversation.providerModel,
      providerState: conversation.providerState,
      legacySourceConversationId: conversation.legacySourceConversationId,
      permissionMode: conversation.permissionMode,
      collaborationMode: conversation.collaborationMode,
      hasUnreadAttention: conversation.attentionUnread,
      hasPendingAsyncQuestion: context.pendingAsyncQuestionConversationIds.has(conversation.id),
      attentionKind: conversation.attentionKind,
      attentionRevision: conversation.attentionRevision,
      attentionTurnId: conversation.attentionTurnId,
      attentionUpdatedAt: conversation.attentionUpdatedAt,
      pendingRequestKind,
      provider: { id: conversation.providerId, threadId: conversation.providerThreadId, model: conversation.providerModel, state: conversation.providerState },
      agent: {
        kind: conversation.agentKind,
        transport: conversation.agentTransport,
        supportStatus:
          conversation.agentKind === 'codex' && this.ports.codexNativeEnabled ? 'verified' : conversation.agentKind === 'pi' || conversation.agentKind === 'copilot' || isAcpAgentKind(conversation.agentKind) ? 'experimental' : 'unavailable',
        capabilitySnapshotId: conversation.capabilitySnapshotId,
      },
      model: { sourceId: conversation.modelSourceId, id: conversation.modelId ?? conversation.providerModel },
      nativeSession: { id: conversation.nativeSessionId ?? conversation.providerThreadId, path: nativeSessionPath },
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      activityAt: batch?.activityAt.get(conversation.id) ?? this.ports.conversations.meaningfulActivityAt(conversation.id),
      /** 项目与会话导航共用发起时间，后台状态和历史补齐不推进排序。 */
      workStartedAt: batch ? (batch.workStartedAt.get(conversation.id) ?? null) : this.ports.conversations.workStartedAt(conversation.id),
      archived: conversation.archived,
    };
  }

  private projectState(conversation: AstraConversationRecord, context: ConversationActivity) {
    if (conversation.transportKind !== 'codex_native') return { runtimeState: 'legacy_readonly' as const, taskRunStatus: 'legacy_readonly' as const };
    const idle = { runtimeState: 'ready', taskRunStatus: 'idle' } as const;
    if (conversation.archived || conversation.providerState === 'closed' || conversation.providerState === 'archived') return idle;
    const { id } = conversation;
    const pendingRequestKind = context.pendingRequestKindByConversationId.get(id);
    if (pendingRequestKind === 'approval') return { runtimeState: 'pending_approval' as const, taskRunStatus: 'waiting_approval' as const };
    if (pendingRequestKind === 'user_input' || context.pendingPlanConversationIds.has(id) || context.pendingAsyncQuestionConversationIds.has(id)) {
      return { runtimeState: 'pending_user_input' as const, taskRunStatus: 'waiting_user' as const };
    }
    const submissions = context.recoverableSubmissionsByConversationId.get(id) ?? [];
    if (context.runningTurnConversationIds.has(id) || submissions.some((submission) => submission.status === 'dispatching' || submission.status === 'active')) {
      return { runtimeState: 'streaming' as const, taskRunStatus: 'running' as const };
    }
    const latestTurn = context.latestPausedTurnsByConversationId.get(id) ?? context.latestInterruptedTurnsByConversationId.get(id);
    const issue = conversationQueueIssue(submissions, latestTurn);
    if (issue === 'error') return { runtimeState: 'error' as const, taskRunStatus: 'failed' as const };
    if (issue === 'paused') return { runtimeState: 'paused' as const, taskRunStatus: 'paused' as const };
    if (submissions.some((submission) => submission.status === 'queued')) return { runtimeState: 'queued' as const, taskRunStatus: 'running' as const };
    if (context.operationRunningConversationIds.has(id)) return { runtimeState: 'streaming' as const, taskRunStatus: 'running' as const };
    if (conversation.providerState === 'failed' || conversation.status === 'failed' || conversation.status === 'error') return { runtimeState: 'error' as const, taskRunStatus: 'failed' as const };
    return idle;
  }
}

export function compareConversationStageUpdatedDesc(left: Pick<AstraConversationRecord, 'id' | 'stageUpdatedAt' | 'createdAt'>, right: Pick<AstraConversationRecord, 'id' | 'stageUpdatedAt' | 'createdAt'>): number {
  return right.stageUpdatedAt.localeCompare(left.stageUpdatedAt) || right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id);
}

function toAttentionState(kind: ConversationAttentionKind): ProjectConversationAttentionState {
  return kind === 'none' ? 'unread' : kind;
}

function attentionPriority(state: ProjectConversationAttentionState): number {
  if (state === 'reply_required') return 6;
  if (state === 'failed' || state === 'interrupted') return 5;
  if (state === 'completed') return 4;
  if (state === 'unread') return 3;
  if (state === 'running') return 2;
  return 1;
}

function parseJsonObject(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
