import { parseConversationSystemMessage, type ConversationSystemMessageInput, type ConversationSystemMessage } from '@astra/shared';
import { assertContextCapacity, isManagedWorkspaceId } from '@astra/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasExactInputKeys, unexpectedInputKeys } from './conversationCommandInputKeys.js';
import type {
  ConversationCollaborationMode,
  ConversationGoalRepository,
  ConversationNextTurnSettings,
  ConversationPermissionMode,
  ConversationRepository,
  ProjectRepository,
  TaskRepository,
  AstraConversationGoalRecord,
  AstraConversationRecord,
  AstraConversationWithMessagesRecord,
  AstraTaskRecord,
} from '@astra/storage';
import {
  ConversationCommandApplication,
  ConversationCommandApplicationError,
  conversationCommandHttpError,
  conversationCommandTypes,
  type ConversationMutationRequest,
  type ParsedConversationMutation,
} from './conversationCommandApplication.js';
import type { ConversationDiskPurgePlan, ConversationDiskPurgeReport } from './conversationDiskCleanup.js';

type EmptyInput = Record<string, never>;
/** 只有明确确认后，归档才允许清理包含未提交内容的工作树。 */
type ConversationLifecycleInput = { confirmWorktreeCleanup?: boolean };

interface NextTurnSettingsInput {
  /** 容量只在下一轮应用。 */
  contextCapacityTokens?: unknown;
  model?: unknown;
  effort?: unknown;
  serviceTier?: unknown;
  permissionMode?: unknown;
  collaborationMode?: unknown;
}

interface PermissionModeInput {
  permissionMode?: unknown;
}

interface CollaborationModeInput {
  collaborationMode?: unknown;
}

interface GoalSetInput {
  objective?: unknown;
}

interface GoalClearInput {
  confirmUnfinished?: unknown;
}

interface AttentionAcknowledgeInput {
  expectedRevision?: unknown;
}

interface RenameInput {
  title?: unknown;
}

interface WorkItemAssignInput {
  workItemId?: unknown;
}

interface ProjectAssignInput {
  targetProjectId?: unknown;
}

interface GoalClearResult {
  cleared: boolean;
}

interface ConversationLifecycleResult {
  conversationId: string;
  archived: boolean;
  updatedAt: string;
}

interface ProviderThreadRestoreResult {
  conversationId: string;
  providerThreadId: string | null;
  providerState: string;
}

interface AppendConversationAuditInput {
  actorType: 'local_api';
  action: 'conversation.archived' | 'conversation.restored' | 'conversation.deleted';
  resourceType: 'conversation';
  resourceId: string;
  payload: { projectId: string; conversationId: string };
}

/** 只注册本批 Conversation 配置与生命周期命令；消息、队列、interrupt 等边界不在此模块。 */
export function registerConversationCommandRoutes(options: {
  server: FastifyInstance;
  application: ConversationCommandApplication;
  projects: Pick<ProjectRepository, 'getById'>;
  tasks: Pick<TaskRepository, 'getById'>;
  conversations: Pick<
    ConversationRepository,
    | 'getById'
    | 'getRecordById'
    | 'getNextTurnSettings'
    | 'setSessionFileEditGrant'
    | 'updateNextTurnSettings'
    | 'updatePermissionMode'
    | 'updateCollaborationMode'
    | 'acknowledgeAttention'
    | 'archive'
    | 'restore'
    | 'deleteConversation'
    | 'updateTitle'
    | 'updateWorkItemId'
    | 'updateProjectId'
  >;
  /** 在命令事务内写系统消息与耐久事件。 */
  saveSystemMessage(conversationId: string, input: ConversationSystemMessageInput): ConversationSystemMessage;
  goals: Pick<ConversationGoalRepository, 'get' | 'listEvents'>;
  codex: {
    readGoal(input: { conversationId: string }): Promise<AstraConversationGoalRecord | null>;
    setGoal(input: { conversationId: string; objective: string }): Promise<AstraConversationGoalRecord>;
    pauseGoal(input: { conversationId: string }): Promise<AstraConversationGoalRecord>;
    resumeGoal(input: { conversationId: string }): Promise<AstraConversationGoalRecord>;
    clearGoal(input: { conversationId: string }): Promise<GoalClearResult>;
    restoreArchivedConversation(input: { conversationId: string; beforeExternalWrite?: () => void }): Promise<unknown>;
  };
  /** 在具体执行器的实际外部动作前记录写出。 */
  archiveNativeConversation(conversation: AstraConversationRecord, beforeExternalWrite?: () => void): Promise<void>;
  /** Provider 归档前完成目录检查，归档确认后执行同一清理计划。 */
  prepareConversationArchive(conversation: AstraConversationRecord, confirmed: boolean): Promise<(beforeExternalWrite?: () => void) => Promise<void>>;
  /** 删除前归档 Provider 线程；本地记录由路由在资源清理完成后删除。 */
  deleteNativeConversationForDeletion(conversation: AstraConversationRecord, beforeExternalWrite?: () => void, operationIdentity?: string): Promise<void>;
  /** 会话本地存储清理：删除前收集计划，DB 删除后尽力删除文件。 */
  diskCleanup: {
    plan(input: { conversation: AstraConversationRecord }): ConversationDiskPurgePlan;
    apply(input: { plan: ConversationDiskPurgePlan }): Promise<ConversationDiskPurgeReport>;
  };
  /** 纯本地恢复不记录外部写出。 */
  restoreNativeConversation(conversation: AstraConversationRecord, beforeExternalWrite?: () => void): Promise<void>;
  /** 会话改属其他项目后清理旧项目绑定的插件和运行上下文。 */
  forgetConversationProjectContext?(conversation: AstraConversationWithMessagesRecord): Promise<void>;
  /** 模型变更前校验会话已冻结预算，不修改任何持久状态。 */
  validateContextCapacity(conversation: AstraConversationRecord, model: string | null): Promise<void>;
  isConversationIdle(conversation: AstraConversationRecord): boolean;
  isTaskTerminal(task: AstraTaskRecord): boolean;
  goalCapability(conversation: AstraConversationRecord): unknown;
  toConversationChoice(conversation: AstraConversationWithMessagesRecord): unknown;
  toConversationHistoryItem(conversation: AstraConversationWithMessagesRecord): unknown;
  appendAuditLog(input: AppendConversationAuditInput): void;
  publishNativeEvent(type: string, payload: Record<string, unknown>): void;
  sendNativeError(reply: FastifyReply, error: unknown): unknown;
}): void {
  const { server, application } = options;
  const sendRouteError = (reply: FastifyReply, error: unknown): unknown => {
    const commandError = conversationCommandHttpError(error);
    if (commandError) return reply.code(commandError.statusCode).send(commandError.payload);
    if (error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string' && typeof (error as { statusCode?: unknown }).statusCode === 'number') {
      return reply.code((error as { statusCode: number }).statusCode).send({
        error: (error as { code: string }).code,
        message: error instanceof Error ? error.message : String(error),
        ...((error as { code: string }).code === 'ASTRA_CONVERSATION_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED'
          ? {
              dirtyWorkspaceCount: (error as { dirtyWorkspaceCount?: number }).dirtyWorkspaceCount ?? 0,
              activeConversationCount: 0,
              activeRuntimeSessionCount: (error as { activeRuntimeSessionCount?: number }).activeRuntimeSessionCount ?? 0,
            }
          : {}),
      });
    }
    return options.sendNativeError(reply, error);
  };

  // 系统消息沿用公开命令接纳和幂等回执，不直接调用 Provider。
  server.post('/api/projects/:projectId/conversations/:conversationId/system-messages', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<ConversationSystemMessageInput> }>, reply) => {
    try {
      /** 命令身份和会话归属都在任何写入之前校验。 */
      const parsed = parseCommand(request, conversationCommandTypes.systemMessageSave);
      requireNativeConversation(request.params, true);
      /** 诊断仅接受有界系统消息字段。 */
      let input: ConversationSystemMessageInput;
      try {
        input = parseConversationSystemMessage(parsed.input);
      } catch {
        return reply.code(400).send({ error: 'ASTRA_SYSTEM_MESSAGE_INVALID', message: '系统消息内容或关联身份无效。' });
      }
      return application.executeCore({
        parsed,
        destinationId: 'conversation-system-message-application',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => options.saveSystemMessage(request.params.conversationId, input),
      }).result;
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.patch('/api/projects/:projectId/conversations/:conversationId/next-turn-settings', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<NextTurnSettingsInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.nextTurnSettingsUpdate);
      assertExpectedRevision(parsed, null);
      assertOnlyInputKeys(parsed.input, ['model', 'effort', 'serviceTier', 'permissionMode', 'collaborationMode', 'contextCapacityTokens'], parsed.command.commandType);
      const settings = parseNextTurnSettings(parsed.input);
      await options.validateContextCapacity({ ...requireNativeConversation(request.params, true), ...(settings.contextCapacityTokens !== undefined ? { contextCapacityTokens: settings.contextCapacityTokens } : {}) }, settings.model);
      const mutation = application.executeCore({
        parsed,
        destinationId: 'conversation-settings-application',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => {
          const conversation = requireNativeConversation(request.params, true);
          const previous = options.conversations.getNextTurnSettings(conversation.id);
          const previousPermissionMode = previous?.permissionMode ?? conversation.permissionMode;
          if (previousPermissionMode !== settings.permissionMode) options.conversations.setSessionFileEditGrant(conversation.id, conversation.projectId, false);
          options.conversations.updateNextTurnSettings(conversation.id, settings);
          if (previous?.model !== settings.model) options.publishNativeEvent('conversation.next_turn_settings.changed', { conversationId: conversation.id, projectId: conversation.projectId });
          return settings;
        },
      });
      return mutation.result;
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.patch('/api/projects/:projectId/conversations/:conversationId/permission-mode', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<PermissionModeInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.permissionModeUpdate);
      assertExpectedRevision(parsed, null);
      assertExactInputKeys(parsed.input, ['permissionMode'], parsed.command.commandType);
      const permissionMode = parsePermissionMode(parsed.input.permissionMode);
      application.executeCore({
        parsed,
        destinationId: 'conversation-settings-application',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => {
          const conversation = requireNativeConversation(request.params, false);
          if (!options.isConversationIdle(conversation)) throw routeError('ASTRA_NATIVE_PERMISSION_MODE_IN_PROGRESS', 'Conversation permission mode can change only while the conversation is idle.', 409);
          if (conversation.permissionMode !== permissionMode) options.conversations.setSessionFileEditGrant(conversation.id, conversation.projectId, false);
          options.conversations.updatePermissionMode(conversation.id, permissionMode);
          return { acknowledged: true as const, permissionMode };
        },
      });
      return reply.code(204).send();
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.patch('/api/projects/:projectId/conversations/:conversationId/collaboration-mode', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<CollaborationModeInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.collaborationModeUpdate);
      assertExpectedRevision(parsed, null);
      assertExactInputKeys(parsed.input, ['collaborationMode'], parsed.command.commandType);
      const collaborationMode = parseCollaborationMode(parsed.input.collaborationMode);
      application.executeCore({
        parsed,
        destinationId: 'conversation-settings-application',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => {
          const conversation = requireNativeConversation(request.params, false);
          options.conversations.updateCollaborationMode(conversation.id, collaborationMode);
          options.publishNativeEvent('conversation.collaboration_mode.changed', { conversationId: conversation.id, collaborationMode });
          return { acknowledged: true as const, collaborationMode };
        },
      });
      return reply.code(204).send();
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.put('/api/projects/:projectId/conversations/:conversationId/goal', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<GoalSetInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.goalSet);
      assertExpectedRevision(parsed, null);
      assertExactInputKeys(parsed.input, ['objective'], parsed.command.commandType);
      const objective = parseGoalObjective(parsed.input.objective);
      const conversation = requireNativeConversation(request.params, false);
      const executed = await application.executeExternal({
        parsed,
        destinationId: 'conversation-provider-goal',
        resourceId: conversation.id,
        invoke: () => options.codex.setGoal({ conversationId: conversation.id, objective }),
      });
      return goalResponse(conversation, executed.result);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  for (const action of ['pause', 'resume'] as const) {
    server.post(`/api/projects/:projectId/conversations/:conversationId/goal/${action}`, async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<EmptyInput> }>, reply) => {
      try {
        const parsed = parseCommand(request, action === 'pause' ? conversationCommandTypes.goalPause : conversationCommandTypes.goalResume);
        assertExpectedRevision(parsed, null);
        assertExactInputKeys(parsed.input, [], parsed.command.commandType);
        const conversation = requireNativeConversation(request.params, false);
        const executed = await application.executeExternal({
          parsed,
          destinationId: 'conversation-provider-goal',
          resourceId: conversation.id,
          invoke: () => (action === 'pause' ? options.codex.pauseGoal({ conversationId: conversation.id }) : options.codex.resumeGoal({ conversationId: conversation.id })),
        });
        return goalResponse(conversation, executed.result);
      } catch (error) {
        return sendRouteError(reply, error);
      }
    });
  }

  server.delete('/api/projects/:projectId/conversations/:conversationId/goal', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<GoalClearInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.goalClear);
      assertExpectedRevision(parsed, null);
      assertExactInputKeys(parsed.input, ['confirmUnfinished'], parsed.command.commandType);
      if (typeof parsed.input.confirmUnfinished !== 'boolean') throw routeError('ASTRA_CONVERSATION_COMMAND_INVALID', 'confirmUnfinished must be a boolean.', 400);
      const conversation = requireNativeConversation(request.params, false);
      const executed = await application.executeExternal({
        parsed,
        destinationId: 'conversation-provider-goal',
        resourceId: conversation.id,
        beforeWrite: async () => {
          const current = await options.codex.readGoal({ conversationId: conversation.id });
          if (current && current.status !== 'complete' && parsed.input.confirmUnfinished !== true) {
            throw routeError('ASTRA_CODEX_GOAL_CLEAR_CONFIRMATION_REQUIRED', '清除未完成目标前必须确认。', 409);
          }
        },
        invoke: () => options.codex.clearGoal({ conversationId: conversation.id }),
      });
      return { ...executed.result, goal: null, timeline: options.goals.listEvents(conversation.id), capability: options.goalCapability(conversation) };
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.put('/api/projects/:projectId/conversations/:conversationId/attention-acknowledgement', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<AttentionAcknowledgeInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.attentionAcknowledge);
      assertExactInputKeys(parsed.input, ['expectedRevision'], parsed.command.commandType);
      const expectedRevision = parsed.input.expectedRevision;
      if (!Number.isSafeInteger(expectedRevision) || (expectedRevision as number) < 0) throw routeError('ASTRA_INVALID_ATTENTION_REVISION', 'expectedRevision must be a non-negative safe integer.', 400);
      assertExpectedRevision(parsed, expectedRevision as number);
      const mutation = application.executeCore({
        parsed,
        destinationId: 'conversation-attention-application',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => {
          const conversation = requireNativeConversation(request.params, false);
          const result = options.conversations.acknowledgeAttention(conversation.id, expectedRevision as number);
          if (result.acknowledged) {
            options.publishNativeEvent('conversation.attention.acknowledged', {
              conversationId: conversation.id,
              attentionRevision: result.conversation.attentionRevision,
            });
          }
          return { acknowledged: result.acknowledged, attentionRevision: result.conversation.attentionRevision };
        },
      });
      const current = options.conversations.getById(request.params.conversationId);
      if (!current) throw notFound('ASTRA_NATIVE_CONVERSATION_NOT_FOUND', 'Native conversation not found');
      return { acknowledged: mutation.result.acknowledged, conversation: options.toConversationChoice(current) };
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.put('/api/projects/:projectId/conversations/:conversationId/rename', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<RenameInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.rename);
      assertExactInputKeys(parsed.input, ['title'], parsed.command.commandType);
      const title = parseRenameTitle(parsed.input.title);
      application.executeCore({
        parsed,
        destinationId: 'conversation-rename-application',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => {
          const conversation = requireNativeConversation(request.params, false);
          options.conversations.updateTitle(conversation.id, title);
          options.publishNativeEvent('conversation.title.changed', { conversationId: conversation.id, title });
          return { conversationId: conversation.id, title };
        },
      });
      const current = options.conversations.getById(request.params.conversationId);
      if (!current) throw notFound('ASTRA_NATIVE_CONVERSATION_NOT_FOUND', 'Native conversation not found');
      return options.toConversationChoice(current);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.put('/api/projects/:projectId/conversations/:conversationId/work-item', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<WorkItemAssignInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.workItemAssign);
      assertExactInputKeys(parsed.input, ['workItemId'], parsed.command.commandType);
      const workItemId = parsed.input.workItemId;
      if (workItemId !== null && (typeof workItemId !== 'string' || !workItemId.trim())) {
        throw routeError('ASTRA_WORK_ITEM_ASSIGNMENT_INVALID', 'workItemId must be a work item id or null.', 400);
      }
      const normalizedWorkItemId = workItemId === null ? null : (workItemId as string).trim();
      if (normalizedWorkItemId) {
        const workItem = options.tasks.getById(normalizedWorkItemId, { includeArchived: false });
        if (!workItem) {
          throw routeError('ASTRA_WORK_ITEM_ASSIGNMENT_INVALID', 'Target work item does not exist.', 400);
        }
      }
      application.executeCore({
        parsed,
        destinationId: 'conversation-work-item-assignment',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => {
          const conversation = requireNativeConversation(request.params, false);
          options.conversations.updateWorkItemId(conversation.id, normalizedWorkItemId);
          return { conversationId: conversation.id, workItemId: normalizedWorkItemId };
        },
      });
      const current = options.conversations.getById(request.params.conversationId);
      if (!current) throw notFound('ASTRA_NATIVE_CONVERSATION_NOT_FOUND', 'Native conversation not found');
      return options.toConversationChoice(current);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.put('/api/projects/:projectId/conversations/:conversationId/project', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<ProjectAssignInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.projectAssign);
      assertExactInputKeys(parsed.input, ['targetProjectId'], parsed.command.commandType);
      const targetProjectId = parsed.input.targetProjectId;
      if (typeof targetProjectId !== 'string' || !targetProjectId.trim()) {
        throw routeError('ASTRA_CONVERSATION_PROJECT_INVALID', 'targetProjectId must be a project id.', 400);
      }
      const normalizedTargetProjectId = targetProjectId.trim();
      const targetProject = options.projects.getById(normalizedTargetProjectId);
      if (!targetProject || isManagedWorkspaceId(normalizedTargetProjectId)) {
        throw routeError('ASTRA_CONVERSATION_PROJECT_INVALID', 'Target project does not exist.', 400);
      }
      const previous = requireNativeConversation(request.params, false);
      application.executeCore({
        parsed,
        destinationId: 'conversation-project-assignment',
        resourceId: request.params.conversationId,
        mutateBusinessState: () => {
          const conversation = requireNativeConversation(request.params, false);
          if (!options.isConversationIdle(conversation)) throw routeError('ASTRA_CONVERSATION_PROJECT_IN_PROGRESS', 'Conversation project can change only while the conversation is idle.', 409);
          if (conversation.workspaceId || conversation.environmentId) {
            throw routeError('ASTRA_CONVERSATION_PROJECT_WORKTREE_UNSUPPORTED', 'Conversations bound to a task workspace cannot switch projects.', 409);
          }
          options.conversations.updateProjectId(conversation.id, normalizedTargetProjectId);
          return { conversationId: conversation.id, previousProjectId: conversation.projectId, projectId: normalizedTargetProjectId, previousWorkItemId: conversation.workItemId };
        },
      });
      const current = options.conversations.getById(request.params.conversationId);
      if (!current) throw notFound('ASTRA_NATIVE_CONVERSATION_NOT_FOUND', 'Native conversation not found');
      if (previous.projectId !== current.projectId) await options.forgetConversationProjectContext?.(current);
      options.publishNativeEvent('conversation.project.changed', {
        conversationId: current.id,
        projectId: current.projectId,
        previousProjectId: previous.projectId,
        previousWorkItemId: previous.workItemId,
      });
      return options.toConversationChoice(current);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/provider-thread/restore', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<EmptyInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.providerThreadRestore);
      assertExpectedRevision(parsed, null);
      assertExactInputKeys(parsed.input, [], parsed.command.commandType);
      const conversation = requireNativeConversation(request.params, false);
      await application.executeExternal({
        parsed,
        destinationId: 'conversation-provider-thread',
        resourceId: conversation.id,
        beforeWrite: async () => assertTaskCanRestore(conversation),
        manualExternalWriteStart: true,
        invoke: async (beforeExternalWrite): Promise<ProviderThreadRestoreResult> => {
          await options.codex.restoreArchivedConversation({ conversationId: conversation.id, beforeExternalWrite });
          const restored = options.conversations.getRecordById(conversation.id);
          if (!restored) throw notFound('ASTRA_NATIVE_CONVERSATION_NOT_FOUND', 'Native conversation not found');
          return { conversationId: restored.id, providerThreadId: restored.providerThreadId, providerState: restored.providerState };
        },
        mutateAcceptedBusinessState: (restored) => {
          options.publishNativeEvent('conversation.thread.changed', { ...restored });
          options.publishNativeEvent('conversation.queue.changed', { conversationId: restored.conversationId });
        },
      });
      return reply.code(204).send();
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/archive', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<ConversationLifecycleInput> }>, reply) => {
    return executeLifecycle(request, reply, 'archive');
  });

  server.post('/api/projects/:projectId/conversations/:conversationId/restore', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<EmptyInput> }>, reply) => {
    return executeLifecycle(request, reply, 'restore');
  });

  /** 彻底删除会话：命令回执模式与归档一致，但成功后会话记录不再存在。 */
  server.post('/api/projects/:projectId/conversations/:conversationId/delete', async (request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<ConversationLifecycleInput> }>, reply) => {
    try {
      const parsed = parseCommand(request, conversationCommandTypes.delete);
      assertExpectedRevision(parsed, null);
      assertOnlyInputKeys(parsed.input, ['confirmWorktreeCleanup'], parsed.command.commandType);
      if (parsed.input.confirmWorktreeCleanup !== undefined && typeof parsed.input.confirmWorktreeCleanup !== 'boolean') throw routeError('ASTRA_CONVERSATION_COMMAND_INVALID', 'confirmWorktreeCleanup must be a boolean.', 400);
      requireProject(request.params.projectId);
      /**
       * 会话身份检查延迟到 beforeWrite：已接纳的命令重放时会话已删除，
       * executeExternal 走 accepted_replay 分支直接返回原回执，不再要求记录存在。
       */
      let taskId: string | null = null;
      /** 清理计划只在本次命令接纳时创建，重试重新检查目录与共享使用者。 */
      let cleanup: ((beforeExternalWrite?: () => void) => Promise<void>) | undefined;
      /** 磁盘清理计划在 Provider/DB 删除前收集，删除后执行。 */
      let purgePlan: ConversationDiskPurgePlan | undefined;
      await application.executeExternal({
        parsed,
        destinationId: 'conversation-delete-application',
        resourceId: request.params.conversationId,
        manualExternalWriteStart: true,
        beforeWrite: async () => {
          requireProject(request.params.projectId);
          const current = requireConversation(request.params);
          taskId = current.workItemId;
          /** 本地存储引用扫描必须在会话行与 Provider 会话仍存在时完成。 */
          purgePlan = options.diskCleanup.plan({ conversation: current });
          cleanup = await options.prepareConversationArchive(current, parsed.input.confirmWorktreeCleanup === true);
        },
        invoke: async (beforeExternalWrite) => {
          const current = requireConversation(request.params);
          /** 先归档 Provider、清理工作树和待发消息，全部成功后才删除本地记录。 */
          await options.deleteNativeConversationForDeletion(current, beforeExternalWrite, parsed.operationIdentity);
          await cleanup?.(beforeExternalWrite);
          options.conversations.deleteConversation(current.id);
          /** 磁盘清理尽力而为：失败只写入审计，不撤销已完成的会话删除。 */
          let diskCleanup: (Pick<ConversationDiskPurgeReport, 'artifactObjectsDeleted' | 'changeSetsRemoved' | 'attachmentDirectoriesRemoved' | 'skillSnapshotsRemoved' | 'failures'> & { auditPath?: string }) | undefined;
          if (purgePlan) {
            try {
              const report = await options.diskCleanup.apply({ plan: purgePlan });
              diskCleanup = {
                artifactObjectsDeleted: report.artifactObjectsDeleted,
                changeSetsRemoved: report.changeSetsRemoved,
                attachmentDirectoriesRemoved: report.attachmentDirectoriesRemoved,
                skillSnapshotsRemoved: report.skillSnapshotsRemoved,
                failures: report.failures,
                auditPath: report.auditPath,
              };
            } catch (error) {
              diskCleanup = {
                artifactObjectsDeleted: 0,
                changeSetsRemoved: 0,
                attachmentDirectoriesRemoved: 0,
                skillSnapshotsRemoved: [],
                failures: [{ category: 'apply', path: '', message: error instanceof Error ? error.message : String(error) }],
              };
            }
          }
          return { conversationId: current.id, deleted: true, diskCleanup };
        },
        isExplicitRejection: isConversationLifecycleExplicitRejection,
        mutateAcceptedBusinessState: (accepted) => {
          options.publishNativeEvent('conversation.deleted', {
            conversationId: accepted.conversationId,
            projectId: request.params.projectId,
            taskId,
          });
          appendLifecycleAudit('delete', request.params.projectId, accepted.conversationId);
        },
      });
      return reply.code(204).send();
    } catch (error) {
      return sendRouteError(reply, error);
    }
  });

  async function executeLifecycle(request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<ConversationLifecycleInput> }>, reply: FastifyReply, action: 'archive' | 'restore') {
    try {
      const parsed = parseCommand(request, action === 'archive' ? conversationCommandTypes.archive : conversationCommandTypes.restore);
      assertExpectedRevision(parsed, null);
      assertOnlyInputKeys(parsed.input, action === 'archive' ? ['confirmWorktreeCleanup'] : [], parsed.command.commandType);
      if (parsed.input.confirmWorktreeCleanup !== undefined && typeof parsed.input.confirmWorktreeCleanup !== 'boolean') throw routeError('ASTRA_CONVERSATION_COMMAND_INVALID', 'confirmWorktreeCleanup must be a boolean.', 400);
      requireProject(request.params.projectId);
      const conversation = requireConversation(request.params);
      let result: ConversationLifecycleResult;
      if (conversation.transportKind === 'codex_native' || action === 'archive') {
        /** 清理计划只在本次命令接纳时创建，重试重新检查目录与共享使用者。 */
        let cleanup: ((beforeExternalWrite?: () => void) => Promise<void>) | undefined;
        const executed = await application.executeExternal({
          parsed,
          destinationId: 'conversation-provider-lifecycle',
          resourceId: conversation.id,
          manualExternalWriteStart: true,
          beforeWrite: async () => {
            requireProject(request.params.projectId);
            const current = requireConversation(request.params);
            if (action === 'restore') assertTaskCanRestore(current);
            else cleanup = await options.prepareConversationArchive(current, parsed.input.confirmWorktreeCleanup === true);
          },
          invoke: async (beforeExternalWrite) => {
            const current = requireConversation(request.params);
            if (action === 'archive') {
              if (current.transportKind === 'codex_native') await options.archiveNativeConversation(current, beforeExternalWrite);
              else options.conversations.archive(current.id);
              await cleanup?.(beforeExternalWrite);
            } else await options.restoreNativeConversation(current, beforeExternalWrite);
            return lifecycleResult(requireConversation(request.params));
          },
          isExplicitRejection: isConversationLifecycleExplicitRejection,
          mutateAcceptedBusinessState: (accepted) => appendLifecycleAudit(action, request.params.projectId, accepted.conversationId),
        });
        result = executed.result;
      } else {
        const executed = application.executeCore({
          parsed,
          destinationId: 'conversation-lifecycle-application',
          resourceId: conversation.id,
          mutateBusinessState: () => {
            requireProject(request.params.projectId);
            const current = requireConversation(request.params);
            if (action === 'restore') assertTaskCanRestore(current);
            options.conversations.restore(current.id);
            appendLifecycleAudit(action, request.params.projectId, current.id);
            return lifecycleResult(requireConversation(request.params));
          },
        });
        result = executed.result;
      }
      const projected = options.conversations.getById(result.conversationId);
      if (!projected) throw notFound('ASTRA_CONVERSATION_NOT_FOUND', 'Conversation not found');
      return options.toConversationHistoryItem(projected);
    } catch (error) {
      return sendRouteError(reply, error);
    }
  }

  function isConversationLifecycleExplicitRejection(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const candidate = error as { code?: unknown; dispatchDisposition?: unknown };
    return candidate.code === 'ASTRA_NATIVE_CONVERSATION_IN_PROGRESS' || candidate.code === 'ASTRA_CODEX_THREAD_WRITER_BUSY' || candidate.dispatchDisposition === 'runtime_rejected';
  }

  function parseCommand<TInput extends object>(request: FastifyRequest<{ Params: ConversationParams; Body: ConversationMutationRequest<TInput> }>, commandType: (typeof conversationCommandTypes)[keyof typeof conversationCommandTypes]) {
    return application.parse<TInput>({ value: request.body, commandType, conversationId: request.params.conversationId });
  }

  function requireProject(projectId: string) {
    const project = options.projects.getById(projectId);
    if (!project) throw notFound('ASTRA_PROJECT_NOT_FOUND', 'Project not found');
    return project;
  }

  function requireConversation(params: ConversationParams): AstraConversationRecord {
    const conversation = options.conversations.getRecordById(params.conversationId);
    if (!conversation || conversation.projectId !== params.projectId) throw notFound('ASTRA_CONVERSATION_NOT_FOUND', 'Conversation not found');
    return conversation;
  }

  function requireNativeConversation(params: ConversationParams, useRecord: boolean): AstraConversationRecord {
    const conversation = useRecord ? options.conversations.getRecordById(params.conversationId) : options.conversations.getById(params.conversationId);
    if (!conversation || conversation.projectId !== params.projectId || conversation.transportKind !== 'codex_native') {
      throw notFound('ASTRA_NATIVE_CONVERSATION_NOT_FOUND', 'Native conversation not found');
    }
    return conversation;
  }

  function assertTaskCanRestore(conversation: AstraConversationRecord): void {
    // 未归档产品会话仅恢复 Provider 内部状态时，不要求重新打开任务。
    if (!conversation.archived || !conversation.workItemId) return;
    const task = options.tasks.getById(conversation.workItemId);
    if (task && options.isTaskTerminal(task)) {
      throw routeError('ASTRA_TASK_REOPEN_REQUIRED', 'This task is completed or cancelled. Reopen the task and restore this conversation in the same action.', 409);
    }
  }

  function goalResponse(conversation: AstraConversationRecord, goal: AstraConversationGoalRecord) {
    return { goal, timeline: options.goals.listEvents(conversation.id), capability: options.goalCapability(conversation) };
  }

  function appendLifecycleAudit(action: 'archive' | 'restore' | 'delete', projectId: string, conversationId: string): void {
    options.appendAuditLog({
      actorType: 'local_api',
      action: action === 'archive' ? 'conversation.archived' : action === 'restore' ? 'conversation.restored' : 'conversation.deleted',
      resourceType: 'conversation',
      resourceId: conversationId,
      payload: { projectId, conversationId },
    });
  }
}

interface ConversationParams {
  projectId: string;
  conversationId: string;
}

function parseNextTurnSettings(input: NextTurnSettingsInput): ConversationNextTurnSettings {
  if (input.contextCapacityTokens !== undefined) assertContextCapacity(input.contextCapacityTokens);
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  const effort = input.effort === undefined ? undefined : typeof input.effort === 'string' ? input.effort.trim() : null;
  const hasServiceTier = Object.prototype.hasOwnProperty.call(input, 'serviceTier');
  const serviceTier = input.serviceTier;
  if (!model || effort === null || effort === '' || (hasServiceTier && serviceTier !== null && (typeof serviceTier !== 'string' || !serviceTier.trim()))) {
    throw routeError('ASTRA_INVALID_CONVERSATION_SETTINGS', 'Next turn model, reasoning effort, or service tier is invalid.', 400);
  }
  return {
    ...(input.contextCapacityTokens !== undefined ? { contextCapacityTokens: input.contextCapacityTokens as number | null } : {}),
    model,
    ...(effort ? { effort } : {}),
    ...(hasServiceTier ? { serviceTier: serviceTier === null ? null : (serviceTier as string).trim() } : {}),
    permissionMode: parsePermissionMode(input.permissionMode),
    collaborationMode: parseCollaborationMode(input.collaborationMode),
  };
}

function parsePermissionMode(value: unknown): ConversationPermissionMode {
  if (value === 'read-only' || value === 'auto' || value === 'auto-review' || value === 'full-access') return value;
  throw routeError('ASTRA_INVALID_PERMISSION_MODE', 'permissionMode must be read-only, auto, auto-review, or full-access.', 400);
}

function parseCollaborationMode(value: unknown): ConversationCollaborationMode {
  if (value === 'default' || value === 'plan') return value;
  throw routeError('ASTRA_INVALID_COLLABORATION_MODE', 'collaborationMode must be default or plan.', 400);
}

function parseGoalObjective(value: unknown): string {
  if (typeof value !== 'string') throw routeError('ASTRA_CODEX_GOAL_OBJECTIVE_INVALID', '目标必须是文本。', 400);
  const objective = value.trim();
  if (!objective || [...objective].length > 4_000) throw routeError('ASTRA_CODEX_GOAL_OBJECTIVE_INVALID', '目标必须为 1 到 4000 个字符。', 400);
  return objective;
}

function parseRenameTitle(value: unknown): string {
  if (typeof value !== 'string') throw routeError('ASTRA_CONVERSATION_RENAME_INVALID', '标题必须是文本。', 400);
  const title = value.trim();
  if (!title || [...title].length > 500) throw routeError('ASTRA_CONVERSATION_RENAME_INVALID', '标题必须为 1 到 500 个字符。', 400);
  return title;
}

function lifecycleResult(conversation: AstraConversationRecord): ConversationLifecycleResult {
  return { conversationId: conversation.id, archived: conversation.archived, updatedAt: conversation.updatedAt };
}

function assertExpectedRevision(parsed: ParsedConversationMutation<object>, expected: number | null): void {
  if (parsed.command.expectedRevision !== expected) {
    throw new ConversationCommandApplicationError('ASTRA_CONVERSATION_COMMAND_INVALID', `Command expectedRevision must be ${expected === null ? 'null' : expected}.`, 409);
  }
}

function assertExactInputKeys(value: object, expected: readonly string[], commandType: string): void {
  const normalizedExpected = [...expected].sort();
  if (hasExactInputKeys(value, normalizedExpected)) return;
  throw routeError('ASTRA_CONVERSATION_COMMAND_INVALID', `${commandType} input must contain exactly: ${normalizedExpected.join(', ')}.`, 400);
}

function assertOnlyInputKeys(value: object, allowed: readonly string[], commandType: string): void {
  const unexpected = unexpectedInputKeys(value, allowed);
  if (unexpected.length > 0) throw routeError('ASTRA_CONVERSATION_COMMAND_INVALID', `${commandType} input contains unsupported fields: ${unexpected.sort().join(', ')}.`, 400);
}

function notFound(code: string, message: string): Error & { code: string; statusCode: number } {
  return routeError(code, message, 404);
}

function routeError(code: string, message: string, statusCode: number): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), { code, statusCode });
}
