import type { CodexBootstrapAdditionalContext } from '@astra/shared';
import type {
  ConversationExecutionRepository,
  ConversationExecutionSnapshotRecord,
  ConversationRepository,
  ConversationSubmissionRepository,
  ConversationTurnRepository,
  AstraConversationSubmissionRecord,
  AstraConversationTurnRecord,
  AstraConversationWithMessagesRecord,
} from '@astra/storage';
import type { ConversationDispatchContext } from './codexNativeConversationContracts.js';
import { readCodexAdditionalContext } from './codexNativeContextProtocol.js';
import { coordinatorError, isRecord, parseJsonRecord, permissionModeFromValue } from './codexNativeConversationPolicy.js';
import type { AstraConversationPluginRuntime } from './astraConversationPluginRuntime.js';

/** 读取提交的执行目录和资源；续接时用原执行快照覆盖已冻结的模型与权限。 */
export function contextFromPersistedSubmission(submission: AstraConversationSubmissionRecord, conversation: AstraConversationWithMessagesRecord | undefined, frozen?: ConversationExecutionSnapshotRecord): ConversationDispatchContext {
  const parsed = parseJsonRecord(submission.inputJson);
  /** 历史上下文仍保存本轮的目录和资源范围。 */
  const persisted = isRecord(parsed.context) ? parsed.context : {};
  /** 快照中的空档位和空服务层级也有含义，避免继承旧上下文的值。 */
  const context = frozen
    ? {
        ...persisted,
        model: frozen.modelId,
        modelSourceId: frozen.connectionId ?? frozen.runtimeKind,
        effort: frozen.effort,
        serviceTier: frozen.serviceTier,
        permissionMode: frozen.permissionMode,
        workMode: frozen.collaborationMode,
      }
    : persisted;
  const additionalContext = readCodexAdditionalContext(context.additionalContext);
  return {
    contextCapacityTokens: conversation?.contextCapacityTokens ?? null,
    /** 当前会话归属优先于历史提交，跨项目移动后新派发必须使用新项目身份。 */
    projectId: requiredString(conversation?.projectId ?? (typeof context.projectId === 'string' && context.projectId ? context.projectId : undefined), 'submission projectId'),
    projectLocalPath: requiredString(context.projectLocalPath, 'submission projectLocalPath'),
    taskId: typeof context.taskId === 'string' ? context.taskId : null,
    ...(context.executionWorkspaceMode === 'direct' || context.executionWorkspaceMode === 'worktree' ? { executionWorkspaceMode: context.executionWorkspaceMode } : {}),
    model: requiredString(context.model, 'submission model'),
    modelSourceId: typeof context.modelSourceId === 'string' ? context.modelSourceId : (conversation?.modelSourceId ?? null),
    ...(typeof context.effort === 'string' ? { effort: context.effort } : {}),
    ...(Object.prototype.hasOwnProperty.call(context, 'serviceTier') && (context.serviceTier === null || typeof context.serviceTier === 'string') ? { serviceTier: context.serviceTier } : {}),
    allowCodeChanges: context.allowCodeChanges === true,
    allowTests: context.allowTests === true,
    allowGitCommit: context.allowGitCommit === true,
    permissionMode: conversation?.originKind === 'automation' ? 'full-access' : permissionModeFromValue(context.permissionMode, context.allowCodeChanges === true ? 'auto' : 'read-only'),
    ...(Array.isArray(context.allowedAttachmentRoots) && context.allowedAttachmentRoots.every((root) => typeof root === 'string') ? { allowedAttachmentRoots: context.allowedAttachmentRoots } : {}),
    ...(Array.isArray(context.writableRoots) && context.writableRoots.every((root) => typeof root === 'string') ? { writableRoots: context.writableRoots } : {}),
    workMode: context.workMode === 'plan' || context.workMode === 'default' ? context.workMode : 'default',
    ...(context.applyLegacyTaskGuards === false ? { applyLegacyTaskGuards: false } : {}),
    ...(context.ephemeral === true ? { ephemeral: true } : {}),
    ...(additionalContext ? { additionalContext } : {}),
    ...(isRecord(context.operationContext) ? { operationContext: context.operationContext } : {}),
    ...(context.holdDispatch === true ? { holdDispatch: true } : {}),
  };
}

export function contextFromPersistedConversation(input: {
  conversation: AstraConversationWithMessagesRecord;
  submissions: AstraConversationSubmissionRecord[];
  turns: AstraConversationTurnRecord[];
  execution: Pick<ConversationExecutionRepository, 'currentSegment' | 'getExecutionSnapshot'>;
}): ConversationDispatchContext {
  const activeTurn = [...input.turns].reverse().find((turn) => turn.status === 'running' || turn.status === 'waiting' || turn.status === 'dispatching');
  const submission =
    (activeTurn ? input.submissions.find((candidate) => candidate.id === activeTurn.clientSubmissionId) : undefined) ??
    [...input.submissions].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)).at(-1);
  if (!submission) {
    // 从官方 Codex 发现的会话已有执行快照，第一条 Astra 消息尚未生成提交。
    const { conversation, execution } = input;
    const segment = execution.currentSegment(conversation.id);
    const snapshot = segment?.executionSnapshotId ? execution.getExecutionSnapshot(segment.executionSnapshotId) : undefined;
    const workspace = parseJsonRecord(snapshot?.workspaceIdentityJson ?? '{}');
    if (
      segment?.runtimeKind !== 'codex' ||
      !segment.nativeSessionId ||
      segment.nativeSessionId !== conversation.providerThreadId ||
      snapshot?.runtimeKind !== 'codex' ||
      snapshot.conversationId !== conversation.id ||
      workspace.projectId !== conversation.projectId ||
      workspace.taskId !== null ||
      workspace.workspaceId !== null ||
      workspace.environmentId !== null ||
      typeof workspace.executionRoot !== 'string' ||
      !workspace.executionRoot
    ) {
      throw coordinatorError('ASTRA_NATIVE_CONTEXT_UNAVAILABLE', 'Native conversation dispatch context is unavailable.');
    }
    return {
      contextCapacityTokens: conversation.contextCapacityTokens,
      projectId: conversation.projectId,
      projectLocalPath: workspace.executionRoot,
      taskId: null,
      executionWorkspaceMode: 'direct',
      model: snapshot.modelId,
      modelSourceId: snapshot.connectionId ?? snapshot.runtimeKind,
      ...(snapshot.effort ? { effort: snapshot.effort } : {}),
      serviceTier: snapshot.serviceTier,
      allowCodeChanges: false,
      allowTests: false,
      allowGitCommit: false,
      permissionMode: conversation.permissionMode,
      workMode: conversation.collaborationMode,
      applyLegacyTaskGuards: false,
    };
  }
  return {
    ...contextFromPersistedSubmission(submission, input.conversation),
    permissionMode: input.conversation.permissionMode,
    workMode: input.conversation.collaborationMode,
  };
}

export async function prepareRecoveredCodexPlugins(input: {
  plugins?: AstraConversationPluginRuntime;
  conversationIds: Iterable<string>;
  conversations: ConversationRepository;
  submissions: ConversationSubmissionRepository;
  turns: ConversationTurnRepository;
  execution: Pick<ConversationExecutionRepository, 'currentSegment' | 'getExecutionSnapshot'>;
  contexts: Map<string, ConversationDispatchContext>;
}): Promise<void> {
  if (!input.plugins) return;
  for (const conversationId of input.conversationIds) {
    const conversation = input.conversations.getById(conversationId);
    if (!conversation) continue;
    const context =
      input.contexts.get(conversationId) ??
      contextFromPersistedConversation({ conversation, submissions: input.submissions.listByConversation(conversationId), turns: input.turns.listByConversation(conversationId), execution: input.execution });
    input.contexts.set(conversationId, context);
    await input.plugins.prepare({ conversationId, projectId: context.projectId, cwd: context.projectLocalPath, model: context.model, source: 'resume' });
  }
}

export async function emitPluginCompactionHook(input: {
  plugins?: AstraConversationPluginRuntime;
  event: 'PreCompact' | 'PostCompact';
  conversationId: string;
  cwd: string;
  model: string;
  turnId?: string | null;
}): Promise<CodexBootstrapAdditionalContext | undefined> {
  if (!input.plugins) return undefined;
  const result = await input.plugins.emitHook({
    event: input.event,
    conversationId: input.conversationId,
    cwd: input.cwd,
    model: input.model,
    turnId: input.turnId,
    payload: { trigger: 'auto' },
  });
  if (!result.continue) throw coordinatorError('ASTRA_PLUGIN_HOOK_COMPACTION_BLOCKED', result.stopReasons.join('\n') || 'Plugin Hook 已阻断上下文压缩。');
  if (input.event !== 'PostCompact') return undefined;
  const sessionStart = await input.plugins.emitHook({
    event: 'SessionStart',
    conversationId: input.conversationId,
    cwd: input.cwd,
    model: input.model,
    turnId: input.turnId,
    payload: { source: 'compact' },
  });
  if (!sessionStart.continue) throw coordinatorError('ASTRA_PLUGIN_HOOK_COMPACTION_BLOCKED', sessionStart.stopReasons.join('\n') || 'Plugin SessionStart Hook 已停止压缩后的模型续接。');
  const value = [...sessionStart.systemMessages, ...sessionStart.additionalContext].filter(Boolean).join('\n');
  return value ? { astra_plugin_compact_hook_context: { kind: 'application', value } } : undefined;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw coordinatorError('ASTRA_NATIVE_PERSISTED_STATE_INVALID', `Missing ${label}.`);
  return value;
}
