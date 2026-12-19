import {
  type AiCliAdapterDescriptor,
  type AiRuntimeSession,
  buildAiRuntimePrompt,
  businessProcessEnvironment,
  createAiRuntimeSessionManager,
  createNonCodexAiCliAdapterInvocation,
  expandCliSearchPath,
  listAiCliAdapters,
  type NonCodexAiCliAdapterId,
} from '@astra/ai-runtime';
import { createDefaultProjectConfig, normalizeProjectConfig, type ProjectConfigSnapshot } from './projectCore.js';
import { buildAutoUpdatePolicy, detectReleaseReadiness, readReleaseUpdateStatus, type ReleaseUpdateArtifactArch, type ReleaseUpdateStatus } from './releaseCore.js';
import { getSecretPresenceLabel, type SecretStore } from './securityCore.js';
import { isTaskAttachmentField, type TaskAttachmentField } from '@astra/shared';
import {
  CommandArtifactRepository,
  CommandDefinitionRepository,
  CommandRunRepository,
  ConversationRepository,
  ProjectRepository,
  RuntimeSessionRepository,
  SettingRepository,
  TaskEventRepository,
  TaskRepository,
  type AstraConversationWithMessagesRecord,
  type AstraProjectRecord,
  type AstraTaskRecord,
} from '@astra/storage';
import { type FastifyInstance, type FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, parse } from 'node:path';
import { ConversationChoiceQueryApplication } from './conversationChoiceQueryApplication.js';
import type { ProjectDatabaseSecretSnapshot, ReleaseStatusSnapshot } from './index.js';
import { projectConfigSettingsPrefix } from './localServerSettingsNormalization.js';
import { type WritableNonCodexLegacyConversationContext } from './nonCodexLegacyRuntime.js';
import { sanitizeRuntimeFileName } from './runtimeLogRetention.js';
import {
  assertPersistedRuntimeProcessIdentity,
  discoverPersistedRuntimeProcessTargetByIdentity,
  inspectPersistedRuntimeProcessIdentity,
  isSafeRuntimeProcessId,
  resolvePersistedRuntimeProcessTarget,
  signalPersistedRuntimeProcessTarget,
  waitForPersistedRuntimeProcessTargetExit,
} from './runtimeProcessIdentity.js';
import { type RuntimeSettingsSnapshot, toAiRuntimeLogEntry, toAiRuntimeSession } from './runtimeQueryApplication.js';
import { historicalTaskAttachmentField } from './taskAttachmentLifecycle.js';

export { inspectReadOnlyValidationManifest, verifyReadOnlyValidationDescriptor, type ReadOnlyValidationApplicationIdentity } from './readOnlyValidation.js';
// 拆分期间保留结构化工厂依赖，后续按领域端口继续收窄。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LocalServerSupportOperationDependencies = Record<string, any> & {
  aiRuntimeManager: ReturnType<typeof createAiRuntimeSessionManager>;
  commandArtifacts: CommandArtifactRepository;
  commandDefinitions: CommandDefinitionRepository;
  commandRuns: CommandRunRepository;
  conversationChoiceQueries: ConversationChoiceQueryApplication;
  conversations: ConversationRepository;
  isNativeApiRecord(value: unknown): value is Record<string, unknown>;
  now(): Date;
  platformMutableState: {
    runtimeSettings: RuntimeSettingsSnapshot;
  };
  projects: ProjectRepository;
  runtimeSessions: RuntimeSessionRepository;
  secretStore: SecretStore;
  server: FastifyInstance;
  settings: SettingRepository;
  taskEvents: TaskEventRepository;
  tasks: TaskRepository;
};

export function createLocalServerSupportOperations(dependencies: LocalServerSupportOperationDependencies) {
  const {
    NON_CODEX_LEGACY_HISTORY_LIMIT,
    aiRuntimeManager,
    appendAuditLog,
    conversations,
    db,
    isNativeApiRecord,
    moveTaskTowardRunning,
    nativeApiError,
    now,
    options,
    parseTaskSourceContext,
    platformMutableState,
    projectRoot,
    publishRuntimeSessionEvent,
    readManagedCodexStandalone,
    recordTaskEvent,
    releaseEnvironment,
    releaseUpdateManifestUrl,
    resolveRegisteredRuntimeAdapter,
    runtimeSessions,
    secretStore,
    settings,
    tasks,
  } = dependencies;
  function getProjectDatabasePasswordSecretKey(projectId: string): { key: string; connectionName: string } | null {
    const connectionName = readProjectConfig(projectId).database.connectionName?.trim();
    if (!connectionName) return null;
    // Secret key 包含项目和连接名，避免不同项目的同名连接互相覆盖；连接名经过文件名同款清洗，不写入密码值。
    return {
      key: `project.${projectId}.database.${sanitizeRuntimeFileName(connectionName)}.password`,
      connectionName,
    };
  }

  async function readProjectDatabaseSecretSnapshot(projectId: string): Promise<ProjectDatabaseSecretSnapshot> {
    const secretKey = getProjectDatabasePasswordSecretKey(projectId);
    if (!secretKey)
      return {
        connectionName: null,
        password: getSecretPresenceLabel(undefined),
      };
    return {
      connectionName: secretKey.connectionName,
      password: getSecretPresenceLabel(await secretStore.getSecret(secretKey.key)),
    };
  }

  function readProjectConfig(projectId: string): ProjectConfigSnapshot {
    const fallback = createDefaultProjectConfig(projectId);
    const stored = settings.getJson<ProjectConfigSnapshot>(projectConfigSettingsPrefix + projectId);
    return normalizeProjectConfig(projectId, stored, fallback) ?? fallback;
  }

  function buildRuntimeProcessEnv(): NodeJS.ProcessEnv {
    const shellEnv: NodeJS.ProcessEnv = platformMutableState.runtimeSettings.shell.path
      ? {
          SHELL: platformMutableState.runtimeSettings.shell.path,
          ASTRA_SHELL_LOGIN: platformMutableState.runtimeSettings.shell.login ? '1' : '0',
        }
      : { ASTRA_SHELL_LOGIN: platformMutableState.runtimeSettings.shell.login ? '1' : '0' };
    const mergedEnv = businessProcessEnvironment({
      ...process.env,
      ...platformMutableState.runtimeSettings.terminalEnv,
      ASTRA_RUNTIME_TIMEOUT_SECONDS: String(platformMutableState.runtimeSettings.executionTimeoutSeconds),
      ASTRA_CODEX_COMMAND_PATH: readManagedCodexStandalone().commandPath ?? '',
      ...shellEnv,
    });
    return {
      ...mergedEnv,
      PATH: expandCliSearchPath(mergedEnv.PATH),
    };
  }

  function markRuntimeSessionConversationsInactive(session: Pick<AiRuntimeSession, 'id' | 'status' | 'endedAt' | 'exitCode'>): void {
    if (session.status === 'running') return;
    const summary = formatRuntimeSessionConversationSummary(session);
    for (const conversation of conversations.listRecordsBySessionId(session.id)) {
      if (conversation.status === session.status && conversation.summary === summary) continue;
      conversations.updateRuntimeState(conversation.id, {
        status: session.status,
        summary,
      });
    }
  }

  function formatRuntimeSessionConversationSummary(session: Pick<AiRuntimeSession, 'id' | 'status' | 'endedAt' | 'exitCode'>): string {
    const suffix = session.endedAt ? ` · ${session.endedAt}` : '';
    switch (session.status) {
      case 'exited':
        return `Runtime 会话 ${session.id} 已退出${typeof session.exitCode === 'number' ? `，exitCode=${session.exitCode}` : ''}${suffix}`;
      case 'failed':
        return `Runtime 会话 ${session.id} 已失败${suffix}`;
      case 'stopped':
        return `Runtime 会话 ${session.id} 已停止${suffix}`;
      case 'orphan_detected':
        return `Runtime 会话 ${session.id} 已变为孤儿进程，请续接或终止${suffix}`;
      case 'lost':
        return `Runtime 会话 ${session.id} 已丢失，请续接新 Runtime${suffix}`;
      default:
        return `Runtime 会话 ${session.id} 状态：${session.status}${suffix}`;
    }
  }

  function persistRuntimeConversationSummary(sessionId: string): void {
    const page = runtimeSessions.searchLogs(sessionId, {
      tail: true,
      limit: 2_000,
      byteBudget: 4 * 1024 * 1024,
    });
    const logs = page.items.map(toAiRuntimeLogEntry).filter((log) => log.stream === 'stdout' || log.stream === 'stderr');
    for (const conversation of conversations.listRecordsBySessionId(sessionId)) {
      if (!conversation.workItemId) continue;
      for (const stream of ['stdout', 'stderr'] as const) {
        const streamLogs = logs.filter((log) => log.stream === stream);
        if (streamLogs.length === 0) continue;
        conversations.appendMessage({
          conversationId: conversation.id,
          role: stream === 'stdout' ? 'assistant' : 'system',
          content: streamLogs.map((log) => log.text).join(''),
          source: stream === 'stdout' ? 'runtime_stdout_summary' : 'runtime_stderr_summary',
          metadata: {
            sessionId,
            stream,
            runtimeSummary: true,
            logsTruncated: page.truncated,
            logCount: streamLogs.length,
          },
          createdAt: streamLogs.at(-1)?.createdAt ?? new Date().toISOString(),
          providerThreadId: sessionId,
          providerItemId: `${sessionId}-runtime-${stream}-summary`,
        });
      }
      if (page.truncated) {
        conversations.appendMessage({
          conversationId: conversation.id,
          role: 'system',
          content: 'Runtime 输出超过会话展示上限，仅保存最近约 4MB 摘要；完整历史请查看 Runtime 日志。',
          source: 'runtime_log_projection',
          metadata: { sessionId, runtimeSummary: true, logsTruncated: true },
          createdAt: logs.at(-1)?.createdAt ?? new Date().toISOString(),
          providerThreadId: sessionId,
          providerItemId: `${sessionId}-runtime-projection-summary`,
        });
      }
    }
  }

  async function stopPersistedOrphanRuntimeSession(sessionId: string): Promise<AiRuntimeSession | null> {
    const existing = runtimeSessions.getById(sessionId);
    if (!existing || existing.status !== 'orphan_detected') return null;
    if (!isSafeRuntimeProcessId(existing.pid) || existing.pid === process.pid || existing.pid === process.ppid) {
      throw new Error(`Runtime 孤儿会话 ${sessionId} 缺少可安全终止的进程标识，已保留 orphan_detected 状态。`);
    }

    const target = resolvePersistedRuntimeProcessTarget(existing.pid);
    if (target) {
      assertPersistedRuntimeProcessIdentity(target, existing.processIdentityToken, sessionId);
      try {
        signalPersistedRuntimeProcessTarget(target, 'SIGTERM');
      } catch (error) {
        throw new Error(`Runtime 孤儿进程树 ${existing.pid} 无法接收 SIGTERM，已保留 orphan_detected 状态：${error instanceof Error ? error.message : String(error)}`);
      }
      let exited = await waitForPersistedRuntimeProcessTargetExit(target, 5_000);
      if (!exited) {
        // TERM 等待期间原进程树可能退出且相同 PGID 被复用；强杀前必须重新核验随机出生身份。
        assertPersistedRuntimeProcessIdentity(target, existing.processIdentityToken, sessionId);
        try {
          signalPersistedRuntimeProcessTarget(target, 'SIGKILL');
        } catch (error) {
          throw new Error(`Runtime 孤儿进程树 ${existing.pid} 无法接收 SIGKILL，已保留 orphan_detected 状态：${error instanceof Error ? error.message : String(error)}`);
        }
        exited = await waitForPersistedRuntimeProcessTargetExit(target, 5_000);
      }
      if (!exited) {
        assertPersistedRuntimeProcessIdentity(target, existing.processIdentityToken, sessionId);
        throw new Error(`Runtime 孤儿进程树 ${existing.pid} 在强制终止后仍存活，已保留 orphan_detected 状态。`);
      }
    }

    const stopped = runtimeSessions.updateStatus(sessionId, {
      status: 'stopped',
      exitCode: existing.exitCode,
      endedAt: new Date().toISOString(),
      pid: existing.pid,
    });
    runtimeSessions.appendLog({
      id: `${sessionId}-orphan-stop-${randomUUID()}`,
      sessionId,
      stream: 'system',
      text: `已确认终止 orphan_detected Runtime 会话进程树 PID ${existing.pid}`,
      createdAt: new Date().toISOString(),
    });
    appendAuditLog({
      actorType: 'local_api',
      action: 'runtime.session.stopped',
      resourceType: 'runtime_session',
      resourceId: stopped.id,
      payload: {
        sessionId: stopped.id,
        projectId: stopped.projectId,
        taskId: stopped.taskId,
        status: stopped.status,
        pid: existing.pid,
        source: 'orphan_detected',
      },
    });
    const session = toAiRuntimeSession(stopped);
    markRuntimeSessionConversationsInactive(session);
    publishRuntimeSessionEvent('runtime.session.stopped', session, {
      source: 'orphan_detected',
    });
    return session;
  }

  async function recoverPersistedRuntimeSessions(): Promise<void> {
    let changed = false;
    for (const session of runtimeSessions.listUnfinishedForRecovery()) {
      const pid = session.pid;
      const hasPersistedProcessId = isSafeRuntimeProcessId(pid);
      const discovery = hasPersistedProcessId ? null : discoverPersistedRuntimeProcessTargetByIdentity(session.processIdentityToken);
      const target = hasPersistedProcessId ? resolvePersistedRuntimeProcessTarget(pid) : discovery?.target;
      const recoveredPid = target?.pid ?? pid;
      const identity = target ? inspectPersistedRuntimeProcessIdentity(target, session.processIdentityToken) : null;
      // 只要同 PGID 仍存在就保留 orphan；PID 从未落盘时也不能仅凭 token 扫描未命中断言进程不存在。
      const status = target || !hasPersistedProcessId ? 'orphan_detected' : 'lost';
      const message =
        status === 'lost'
          ? 'Runtime 会话恢复状态：lost，原进程树不存在，已保留已收集日志。'
          : identity === 'verified'
            ? discovery?.state === 'found'
              ? 'Runtime 会话恢复状态：orphan_detected，已通过持久身份找回 spawn 后未及时落盘的进程组，请重新附着或终止。'
              : 'Runtime 会话恢复状态：orphan_detected，原进程树仍存在且身份已核验，请重新附着或终止。'
            : identity === 'mismatch'
              ? 'Runtime 会话恢复状态：orphan_detected，同 PGID 仍存在但身份 token 未命中；可能是环境已被清理或 PID 复用，为避免误杀，停止操作将保持 fail-closed。'
              : !hasPersistedProcessId
                ? 'Runtime 会话恢复状态：orphan_detected，spawn 后 PID 未完整落盘且未能找回唯一进程组；为避免漏掉后台进程或误杀，停止操作将保持 fail-closed。'
                : 'Runtime 会话恢复状态：orphan_detected，原进程树可能仍存在但缺少可核验身份；为避免误杀，停止操作将保持 fail-closed。';
      const wasHidden = session.archived || session.deletedAt !== null;
      const pidRecovered = recoveredPid !== pid;
      if (session.status === status && !wasHidden && !pidRecovered) continue;
      let recovered = runtimeSessions.updateStatus(session.id, {
        status,
        exitCode: session.exitCode,
        endedAt: status === 'orphan_detected' ? session.endedAt : new Date().toISOString(),
        pid: recoveredPid,
      });
      if (status === 'orphan_detected' && wasHidden) recovered = runtimeSessions.restoreForRecovery(session.id);
      markRuntimeSessionConversationsInactive(toAiRuntimeSession(recovered));
      runtimeSessions.appendLog({
        id: `${session.id}-recovery-${randomUUID()}`,
        sessionId: session.id,
        stream: 'system',
        text: message,
        createdAt: new Date().toISOString(),
      });
      if (session.taskId) {
        // App 重启后的会话恢复状态同步写入任务时间线，方便用户从任务详情追溯真实运行态。
        recordTaskEvent({
          taskId: session.taskId,
          eventType: 'runtime.session.recovered',
          title: 'Runtime 会话恢复状态',
          payload: {
            sessionId: session.id,
            from: session.status,
            to: recovered.status,
            pid: recoveredPid ?? null,
            message,
          },
        });
      }
      appendAuditLog({
        actorType: 'local_api',
        action: 'runtime.session.recovered',
        resourceType: 'runtime_session',
        resourceId: session.id,
        payload: {
          sessionId: session.id,
          from: session.status,
          to: recovered.status,
          pid: recoveredPid ?? null,
          identity,
          discovery: discovery?.state ?? null,
          restoredVisibility: status === 'orphan_detected' && wasHidden,
        },
      });
      changed = true;
    }
    if (changed) await db.save();
  }

  function buildReleaseStatusSnapshot(): ReleaseStatusSnapshot {
    const signingConfigured = Boolean(releaseEnvironment.CSC_LINK && releaseEnvironment.CSC_KEY_PASSWORD);
    const notarizationConfigured = Boolean(releaseEnvironment.APPLE_ID && releaseEnvironment.APPLE_APP_SPECIFIC_PASSWORD && releaseEnvironment.APPLE_TEAM_ID);
    const caskPath = `${projectRoot}/Casks/astra.rb`;
    const workflowPath = `${projectRoot}/.github/workflows/release.yml`;
    const configuredCurrentVersion = typeof options.currentAppVersion === 'function' ? options.currentAppVersion().trim() : options.currentAppVersion?.trim();
    const currentVersion = configuredCurrentVersion || readProjectVersion(projectRoot);
    const versionChangelogPath = `releases/v${currentVersion}.md`;
    const changelogPath = existsSync(`${projectRoot}/${versionChangelogPath}`) ? versionChangelogPath : '';
    const readiness = detectReleaseReadiness({
      hasAppleCertificate: signingConfigured,
      hasNotaryCredentials: notarizationConfigured,
    });
    const releaseWorkflowConfigured = existsSync(workflowPath);
    const autoUpdate = buildAutoUpdatePolicy({
      currentVersion,
      channel: 'manual',
      hasReleaseWorkflow: releaseWorkflowConfigured,
      hasSignedAndNotarizedArtifacts: readiness.canSign && readiness.canNotarize,
      changelogPath,
    });
    return {
      signing: {
        configured: signingConfigured,
        label: signingConfigured ? '签名证书已配置' : '等待 Apple 签名证书',
      },
      notarization: {
        configured: notarizationConfigured,
        label: notarizationConfigured ? '公证凭据已配置' : '等待 Apple 公证凭据',
      },
      homebrewCask: {
        configured: existsSync(caskPath),
        label: existsSync(caskPath) ? '已检测到 Casks/astra.rb' : '等待 Homebrew cask 文件',
      },
      releaseWorkflow: {
        configured: releaseWorkflowConfigured,
        label: releaseWorkflowConfigured ? '已检测到 GitHub Release workflow' : '等待 GitHub Release workflow',
      },
      readiness,
      autoUpdate,
    };
  }

  /** 独立 Core 沿用 Node 网络，清单校验与桌面原生检查共用同一实现。 */
  async function buildReleaseUpdateStatus(): Promise<ReleaseUpdateStatus> {
    /** 运行宿主提供当前应用版本，开发环境才读取项目版本。 */
    const configuredCurrentVersion = typeof options.currentAppVersion === 'function' ? options.currentAppVersion().trim() : options.currentAppVersion?.trim();
    return readReleaseUpdateStatus({
      distribution: options.distribution,
      currentVersion: configuredCurrentVersion || readProjectVersion(projectRoot),
      manifestUrl: releaseUpdateManifestUrl,
      // Core 启动时已为 fetch 配置统一出口，手动重定向仍由清单读取器校验。
      request: fetch,
      platformArch: resolveReleaseUpdateArch(),
      platform: process.platform === 'win32' ? 'win32' : 'darwin',
      executionHostProtocolVersion: options.executionHost?.protocolVersion ?? 2,
      checkedAt: now().toISOString(),
      allowUntrustedTest: Boolean(options.allowUntrustedReleaseUpdateTest),
    });
  }

  function resolveReleaseUpdateArch(): ReleaseUpdateArtifactArch {
    return process.arch === 'x64' ? 'x64' : 'arm64';
  }

  function readProjectVersion(root: string): string {
    try {
      const value = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown };
      return typeof value.version === 'string' && value.version.trim() ? value.version.trim() : '0.0.0';
    } catch {
      return '0.0.0';
    }
  }

  function hasControlCharacter(value: string): boolean {
    return Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
  }

  function isAuthorizedRealtimeRequest(request: FastifyRequest): boolean {
    if (request.headers.authorization === `Bearer ${options.apiToken}`) return true;
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.searchParams.get('token') === options.apiToken) return true;
    const protocol = request.headers['sec-websocket-protocol'];
    const protocols = Array.isArray(protocol) ? protocol : typeof protocol === 'string' ? protocol.split(',').map((item) => item.trim()) : [];
    return protocols.includes(`astra-token.${toBase64Url(options.apiToken)}`);
  }

  function toBase64Url(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64url');
  }

  function isRuntimeAdapterId(value: unknown): value is AiCliAdapterDescriptor['id'] {
    return listAiCliAdapters().some((adapter) => adapter.id === value);
  }

  function createTaskRuntimePrompt(task: AstraTaskRecord, descriptionSupplement?: string): string {
    return buildAiRuntimePrompt({
      taskTitle: task.title,
      taskType: task.taskType,
      taskDescription: task.description,
      defectCurrentState: task.defectCurrentState,
      defectExpectedOutcome: task.defectExpectedOutcome,
      defectReproductionSteps: task.defectReproductionSteps,
      optimizationCurrentState: task.optimizationCurrentState,
      optimizationExpectedOutcome: task.optimizationExpectedOutcome,
      supplementalInfo: descriptionSupplement,
    });
  }

  function taskPushContentAttachmentFields(taskType: AstraTaskRecord['taskType']): ReadonlySet<TaskAttachmentField> {
    return new Set<TaskAttachmentField>(
      taskType === 'defect'
        ? (['defectCurrentState', 'defectExpectedOutcome', 'defectReproductionSteps'] as const)
        : taskType === 'optimization'
          ? (['optimizationCurrentState', 'optimizationExpectedOutcome'] as const)
          : (['description'] as const),
    );
  }

  function getNonCodexTaskAttachmentsUnsupportedMessage(adapterId: NonCodexAiCliAdapterId, task: AstraTaskRecord): string | null {
    const sourceContext = parseTaskSourceContext(task);
    const contentFields = taskPushContentAttachmentFields(task.taskType);
    const hasTaskPushAttachments =
      Array.isArray(sourceContext.attachments) &&
      sourceContext.attachments.some((attachment: unknown) => {
        const candidate = isNativeApiRecord(attachment) ? attachment : {};
        const field = isTaskAttachmentField(candidate.field) ? candidate.field : historicalTaskAttachmentField(task.taskType);
        return contentFields.has(field);
      });
    return hasTaskPushAttachments ? `Runtime adapter ${adapterId} 不支持任务附件，未启动会话。` : null;
  }

  function assertNonCodexTaskAttachmentsSupported(adapterId: NonCodexAiCliAdapterId, task: AstraTaskRecord): void {
    const unsupportedMessage = getNonCodexTaskAttachmentsUnsupportedMessage(adapterId, task);
    if (unsupportedMessage) throw nativeApiError('ASTRA_NON_CODEX_TASK_ATTACHMENTS_UNSUPPORTED', unsupportedMessage);
  }

  function resolveExistingRuntimeSessionAdapter(command: string): AiCliAdapterDescriptor | null {
    const registered = resolveRegisteredRuntimeAdapter(command);
    if (registered) return registered;
    const adapters = listAiCliAdapters();
    const candidates = new Map<AiCliAdapterDescriptor['id'], AiCliAdapterDescriptor>();
    for (const adapter of adapters) {
      if (platformMutableState.runtimeSettings.adapterCliPaths[adapter.id]?.trim() === command) candidates.set(adapter.id, adapter);
      if (
        isAbsolute(command) &&
        parse(command)
          .base.toLowerCase()
          .replace(/\.(?:exe|cmd|bat|com)$/u, '') === adapter.command
      )
        candidates.set(adapter.id, adapter);
    }
    return candidates.size === 1 ? (candidates.values().next().value ?? null) : null;
  }

  function createNonCodexTaskRuntimeInvocation(adapterId: NonCodexAiCliAdapterId, project: AstraProjectRecord, task: AstraTaskRecord, instruction?: string, prompt = createTaskRuntimePrompt(task, instruction), commandPathOverride?: string) {
    assertNonCodexTaskAttachmentsSupported(adapterId, task);
    // 项目级默认模型已移除；非 Codex 适配直接沿用全局 Runtime 模型。
    return createNonCodexAiCliAdapterInvocation(adapterId, prompt, {
      model: platformMutableState.runtimeSettings.adapterModels[adapterId],
      defaultArgs: platformMutableState.runtimeSettings.adapterDefaultArgs[adapterId] ?? [],
      commandPath: commandPathOverride ?? platformMutableState.runtimeSettings.adapterCliPaths[adapterId],
    });
  }

  function buildNonCodexLegacyContinuationPrompt(context: WritableNonCodexLegacyConversationContext, task: AstraTaskRecord): string {
    const recentHistory = context.conversation.messages
      // 产品诊断不进入模型上下文，包括未来恢复的历史会话。
      .filter((message) => message.source !== 'astra_system')
      .slice(-NON_CODEX_LEGACY_HISTORY_LIMIT)
      .map((message) => `[${message.role}/${message.source}/${message.createdAt}]\n${message.content}`)
      .join('\n\n');
    return createTaskRuntimePrompt(
      task,
      [
        `继续执行 legacy CLI 会话 ${context.conversation.id}。`,
        '已有 legacy CLI Runtime 已退出、丢失或不可写时，这是自动续接的新 Runtime；不要新建任务，不要丢失上文。',
        '优先处理最后一条 user_followup；只能基于真实仓库、真实日志、真实错误输出行动。',
        '已有会话消息：',
        recentHistory || '暂无已有消息。',
      ].join('\n'),
    );
  }

  type NonCodexLiveSessionResolution = { type: 'writable'; session: AiRuntimeSession } | { type: 'missing-or-stopped' } | { type: 'mismatch'; reason: string };

  function resolveNonCodexLiveSession(project: AstraProjectRecord, context: WritableNonCodexLegacyConversationContext): NonCodexLiveSessionResolution {
    const sessionId = context.conversation.sessionId;
    if (!sessionId) return { type: 'missing-or-stopped' };
    const session = aiRuntimeManager.getSession(sessionId);
    if (!session || session.status !== 'running') return { type: 'missing-or-stopped' };
    if (session.projectId !== project.id) {
      return { type: 'mismatch', reason: `Legacy Runtime project identity mismatch for session ${session.id}.` };
    }
    if (context.conversation.workItemId && session.taskId !== context.conversation.workItemId) {
      return { type: 'mismatch', reason: `Legacy Runtime task identity mismatch for session ${session.id}.` };
    }
    if (context.recordedCommand !== null) {
      if (session.command !== context.recordedCommand) {
        return { type: 'mismatch', reason: `Legacy Runtime command identity mismatch for session ${session.id}.` };
      }
      return { type: 'writable', session };
    }
    if (!isCompatibleNonCodexLegacySessionCommand(context.adapterId, session.command)) {
      return { type: 'mismatch', reason: `Legacy Runtime adapter identity mismatch for session ${session.id}.` };
    }
    return { type: 'writable', session };
  }

  function isCompatibleNonCodexLegacySessionCommand(adapterId: NonCodexAiCliAdapterId, command: string): boolean {
    const canonicalCommand: Record<NonCodexAiCliAdapterId, string> = { claude: 'claude', gemini: 'gemini', generic: 'sh' };
    const canonical = canonicalCommand[adapterId];
    const configured = platformMutableState.runtimeSettings.adapterCliPaths[adapterId]?.trim();
    if (command === canonical || (configured && command === configured)) return true;
    const commandBasename = parse(command).base;
    if (new Set(['codex', 'claude', 'gemini', 'sh']).has(commandBasename) && commandBasename !== canonical) return false;
    return isAbsolute(command) && commandBasename === canonical;
  }

  function shouldReconnectTaskConversationRuntime(message: string): boolean {
    return message.includes('AI Runtime session not found') || message.includes('不支持输入') || message.includes('not found') || message.includes('not running');
  }

  async function reconnectNonCodexLegacyConversationRuntime(
    project: AstraProjectRecord,
    context: WritableNonCodexLegacyConversationContext,
    previousSessionId: string,
  ): Promise<{ runtimeSession: AiRuntimeSession; conversation: AstraConversationWithMessagesRecord } | { runtimeError: { message: string } }> {
    const conversation = context.conversation;
    if (!conversation.workItemId) {
      return { runtimeError: { message: '当前对话未绑定任务，无法自动续接 Runtime。' } };
    }
    const task = tasks.getById(conversation.workItemId);
    if (!task || task.projectId !== project.id) {
      return { runtimeError: { message: `Conversation task not found: ${conversation.workItemId}` } };
    }
    assertNonCodexTaskAttachmentsSupported(context.adapterId, task);
    const runningTask = moveTaskTowardRunning(task.id, 'task.runtime.reconnect');
    const latestConversation = conversations.getById(conversation.id) ?? conversation;
    const latestContext: WritableNonCodexLegacyConversationContext = { ...context, conversation: latestConversation };
    const prompt = buildNonCodexLegacyContinuationPrompt(latestContext, runningTask);
    const invocation = createNonCodexTaskRuntimeInvocation(context.adapterId, project, runningTask, undefined, prompt, context.recordedCommand ?? undefined);
    try {
      const session = await aiRuntimeManager.startSession({
        projectId: project.id,
        taskId: runningTask.id,
        command: invocation.command,
        args: invocation.args,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        cwd: project.localPath,
        env: buildRuntimeProcessEnv(),
      });
      conversations.appendMessage({
        conversationId: conversation.id,
        role: 'system',
        content: `Runtime 已自动续接：${session.id}`,
        source: 'task_runtime_reconnected',
        metadata: {
          projectId: project.id,
          taskId: runningTask.id,
          previousSessionId,
          sessionId: session.id,
          adapterId: invocation.adapterId,
          adapterCommand: invocation.command,
        },
        createdAt: new Date().toISOString(),
      });
      const runningConversation = conversations.updateRuntimeState(conversation.id, {
        sessionId: session.id,
        status: 'running',
        summary: `Runtime 会话 ${session.id}`,
      });
      recordTaskEvent({
        taskId: runningTask.id,
        eventType: 'task.runtime.reconnect',
        title: '任务已自动续接 Runtime',
        payload: {
          runtimeSessionId: session.id,
          previousSessionId,
          conversationId: runningConversation.id,
          projectId: project.id,
          adapterId: invocation.adapterId,
          argCount: invocation.args.length,
        },
      });
      appendAuditLog({
        actorType: 'local_api',
        action: 'runtime.session.reconnected',
        resourceType: 'runtime_session',
        resourceId: session.id,
        payload: {
          sessionId: session.id,
          previousSessionId,
          projectId: project.id,
          taskId: runningTask.id,
          conversationId: runningConversation.id,
          command: session.command,
          cwd: session.cwd,
          source: 'conversation.message',
        },
      });
      publishRuntimeSessionEvent('runtime.session.created', session, {
        source: 'task.runtime.reconnect',
        previousSessionId,
        conversationId: runningConversation.id,
      });
      return { runtimeSession: session, conversation: runningConversation };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { runtimeError: { message } };
    }
  }

  function createTaskRuntimeConversation(adapterId: NonCodexAiCliAdapterId, adapterCommand: string, project: AstraProjectRecord, task: AstraTaskRecord, prompt: string, eventType: string): AstraConversationWithMessagesRecord {
    const createdAt = new Date().toISOString();
    const conversation = conversations.create({
      projectId: project.id,
      workItemId: task.id,
      title: `任务会话：${task.title.slice(0, 48)}`,
      summary: (task.description || prompt).slice(0, 240),
      status: 'starting',
      providerId: adapterId,
    });
    conversations.appendMessage({
      conversationId: conversation.id,
      role: 'user',
      content: prompt,
      source: 'task_prompt',
      metadata: {
        projectId: project.id,
        taskId: task.id,
        eventType,
        adapterId,
        adapterCommand,
      },
      createdAt,
    });
    const withMessages = conversations.getById(conversation.id);
    if (!withMessages) {
      throw new Error(`Astra conversation not found: ${conversation.id}`);
    }
    return withMessages;
  }

  return {
    getProjectDatabasePasswordSecretKey,
    readProjectDatabaseSecretSnapshot,
    readProjectConfig,
    buildRuntimeProcessEnv,
    markRuntimeSessionConversationsInactive,
    formatRuntimeSessionConversationSummary,
    persistRuntimeConversationSummary,
    stopPersistedOrphanRuntimeSession,
    recoverPersistedRuntimeSessions,
    buildReleaseStatusSnapshot,
    buildReleaseUpdateStatus,
    resolveReleaseUpdateArch,
    readProjectVersion,
    hasControlCharacter,
    isAuthorizedRealtimeRequest,
    toBase64Url,
    isRuntimeAdapterId,
    createTaskRuntimePrompt,
    taskPushContentAttachmentFields,
    getNonCodexTaskAttachmentsUnsupportedMessage,
    assertNonCodexTaskAttachmentsSupported,
    resolveExistingRuntimeSessionAdapter,
    createNonCodexTaskRuntimeInvocation,
    buildNonCodexLegacyContinuationPrompt,
    resolveNonCodexLiveSession,
    isCompatibleNonCodexLegacySessionCommand,
    shouldReconnectTaskConversationRuntime,
    reconnectNonCodexLegacyConversationRuntime,
    createTaskRuntimeConversation,
  };
}
