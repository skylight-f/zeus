/** 微信（ClawBot / iLink）远程连接服务：扫码接入、长轮询收消息、接入现有对话与任务桥接。 */
import { pushCode, pushState, wechatAutomationScope, type WechatAutomationOptions } from './wechatAutomation.js';
import { describeUserFacingError, formatTaskManagementStatusLabel, type UserFacingErrorLanguage } from '@astra/shared';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve } from 'node:path';
import {
  canonicalCommandInputJson,
  type CanonicalRequestUserInputQuestion,
  commandEnvelopeSchemaGeneration,
  type ImAgentPresetRef,
  imAttachmentLimits,
  type ImConnectionHealth,
  type ImConnectionSnapshot,
  type ImSettingsSnapshot,
  type ImTelegramConnectionLogEntry,
  type ImWechatLoginSessionSnapshot,
  parseCanonicalRequestUserInputQuestions,
} from '@astra/shared';
import {
  type DigitalEmployeeRecord,
  type ImConnectionRecord,
  ImRepository,
  type ImTrustedEndpointRecord,
  type AstraConversationPlanActionRecord,
  type AstraConversationServerRequestRecord,
  type AstraProjectRecord,
  type AstraTaskRecord,
} from '@astra/storage';
import type { SecretStore } from './securityCore.js';
import {
  createWechatClient,
  downloadWechatMedia,
  fetchWechatQrCode,
  pollWechatQrStatus,
  WECHAT_API_BASE_URL,
  WECHAT_CDN_BASE_URL,
  WechatApiRejectedError,
  type WechatClient,
  type WechatInboundMessage,
  type WechatMediaRef,
} from './wechatAdapter.js';
import {
  imError,
  stableIdentity,
  type ImConversationOutboundItem,
  type ImConversationOutboundResource,
  type ImDownloadedAttachment,
  type ImModelAgentKind,
  type ImModelOption,
  type ImTelegramBridgeOperations,
  type ImTelegramPresetSnapshot,
} from './imTelegramService.js';
import { telegramChildOperation, TelegramCommandApplication, telegramCommandTypes } from './telegramCommandApplication.js';

const interactionLifetimeMs = 10 * 60 * 1_000;
const onlinePollWindowMs = 90 * 1_000;
const synchronizationIntervalMs = 30_000;
const wechatLongMessageLimit = 3_000;
const wechatLoginLifetimeMs = 5 * 60 * 1_000;
const loginPollIntervalMs = 300;
const pollRetryDelayMs = 2_000;
const pollBackoffDelayMs = 30_000;
const wechatTaskPageSize = 8;

type WechatPendingTextAction =
  | { kind: 'approval'; conversationId: string; requestId: string; expectedRevision: number }
  | { kind: 'request_user_input'; conversationId: string; requestId: string; questionId: string; questionIndex: number }
  | { kind: 'plan_decision'; conversationId: string; planId: string; expectedRevision: number }
  | { kind: 'plan_refinement'; conversationId: string; planId: string; expectedRevision: number }
  | { kind: 'conversation_switch'; conversationIds: string[]; createdAt: number }
  | { kind: 'project_switch'; projectIds: string[]; createdAt: number }
  | { kind: 'model_switch'; modelRefs: string[]; createdAt: number };

interface ImInteractionDraft {
  requestId: string;
  answers: Record<string, string[]>;
}

interface WechatLoginSession {
  id: string;
  qrUrl: string;
  qrcode: string;
  apiBaseUrl: string;
  status: ImWechatLoginSessionSnapshot['status'];
  message: string | null;
  expiresAt: number;
  projectId: string;
  agentPreset: ImAgentPresetRef;
  modelRef: string | null;
  modelAgentKind: ImModelAgentKind | null;
  operationIdentity: string;
  createdAt: number;
  controller?: AbortController;
}

interface WechatParsedCommand {
  name: 'start' | 'help' | 'new' | 'conversations' | 'steer' | 'stop' | 'continue' | 'tasks' | 'task' | 'project' | 'model';
  rest: string;
}

export class ImWechatService {
  private pollingGeneration = 0;
  private pollingActive = false;
  private pollingController: AbortController | undefined;
  private activeConnectionId: string | undefined;
  private client: WechatClient | undefined;
  private synchronizationTimer: ReturnType<typeof setInterval> | undefined;
  private synchronizationInFlight = false;
  private synchronizationWakeTimer: ReturnType<typeof setTimeout> | undefined;
  private synchronizationRequested = false;
  private synchronizationRetryAt = 0;
  private synchronizeNow: (() => void) | undefined;
  private synchronizationJob: Promise<void> | undefined;
  private watchedConversationId: string | undefined;
  private watchedProjectId: string | undefined;
  private loginSession: WechatLoginSession | undefined;
  private loginGeneration = 0;
  private loginFinalizing = false;
  private readonly interactionDrafts = new Map<string, ImInteractionDraft>();
  private readonly pendingTextActions = new Map<string, WechatPendingTextAction>();
  private readonly chatDeliveryTails = new Map<string, Promise<void>>();

  constructor(
    private readonly options: {
      language?: () => UserFacingErrorLanguage;
      automations: WechatAutomationOptions;
      repository: ImRepository;
      secretStore: SecretStore;
      telegramCommands: TelegramCommandApplication;
      projects: { getById(id: string): AstraProjectRecord | undefined; list(): AstraProjectRecord[] };
      digitalEmployees: {
        getById(id: string): DigitalEmployeeRecord | undefined;
        listSelectableByProject(projectId: string): DigitalEmployeeRecord[];
        ensureProjectEmployee(projectId: string, employeeId: string): DigitalEmployeeRecord;
      };
      operations: ImTelegramBridgeOperations;
      conversationAttachmentRoot?: string;
      taskAttachmentRoot?: string;
      now(): Date;
      redactSensitiveText(value: string): { text: string };
      save(): Promise<void>;
      baseUrl?: string;
      cdnBaseUrl?: string;
      fetch?: typeof fetch;
    },
  ) {}

  private text(zh: string, en: string): string {
    return imText(this.options.language?.() ?? 'zh-CN', zh, en);
  }

  notifyChange(event?: import('./index.js').AstraRealtimeEvent): void {
    if (!this.synchronizeNow) return;
    if (event && !event.type.startsWith('automation.run.')) {
      if (!event.type.startsWith('conversation.') && !event.type.startsWith('task.') && !event.type.startsWith('codex.')) return;
      if (event.payload.projectId && event.payload.projectId !== this.watchedProjectId) return;
      if (event.payload.conversationId && event.payload.conversationId !== this.watchedConversationId) return;
    }
    this.synchronizationRequested = true;
    if (this.synchronizationWakeTimer || this.synchronizationInFlight) return;
    this.synchronizationWakeTimer = setTimeout(
      () => {
        this.synchronizationWakeTimer = undefined;
        this.synchronizeNow?.();
      },
      Math.max(200, this.synchronizationRetryAt - performance.now()),
    );
    this.synchronizationWakeTimer.unref?.();
  }

  async restore(): Promise<void> {
    const connection = this.options.repository.getConnectionByChannel('wechat');
    if (!connection) return;
    const token = await this.readToken(connection.id);
    if (!token) {
      this.options.repository.markChecked(connection.id, { now: this.nowIso(), error: '本机凭据中没有该微信连接的登录凭据。' });
      await this.options.save();
      return;
    }
    const state =
      this.options.repository.getWechatState(connection.id) ??
      this.options.repository.ensureWechatState({
        connectionId: connection.id,
        baseUrl: this.options.baseUrl ?? WECHAT_API_BASE_URL,
        cdnBaseUrl: this.options.cdnBaseUrl ?? WECHAT_CDN_BASE_URL,
        now: this.nowIso(),
      });
    await this.startPolling(connection, token, state.baseUrl, state.cdnBaseUrl);
  }

  async close(): Promise<void> {
    this.cancelLogin();
    await this.stopPolling();
    this.chatDeliveryTails.clear();
    this.pendingTextActions.clear();
    this.interactionDrafts.clear();
  }

  async settingsSnapshot(): Promise<Pick<ImSettingsSnapshot, 'connections'>> {
    return {
      connections: this.options.repository
        .listConnections()
        .filter((record) => record.channelId === 'wechat')
        .flatMap((record) => {
          const snapshot = this.toConnectionSnapshot(record);
          return snapshot ? [snapshot] : [];
        }),
    };
  }

  selectionOptions() {
    return this.options.projects.list().map(({ id, name }) => ({ id, name }));
  }

  modelOptions(projectId: string) {
    return this.options.operations.readModelOptions(projectId);
  }

  private async resolveModel(projectId: string, ref: string | null | undefined) {
    const { models, preferredModel } = await this.modelOptions(projectId);
    const model = models.find((item) => item.ref === (ref ?? preferredModel));
    if (ref && !model) throw imError('ASTRA_IM_MODEL_UNAVAILABLE', '所选模型已不可用，请刷新后重新选择。', 409);
    return { modelRef: model?.ref ?? null, modelAgentKind: model?.agentKind ?? null };
  }

  loginStatus(): { login: ImWechatLoginSessionSnapshot | null } {
    return { login: this.loginSession ? this.toLoginSnapshot(this.loginSession) : null };
  }

  async startLogin(input: { projectId: string; agentPreset: ImAgentPresetRef; modelRef?: string | null; operationIdentity: string }): Promise<ImWechatLoginSessionSnapshot> {
    if (this.options.repository.getConnectionByChannel('wechat')) throw imError('ASTRA_IM_CONNECTION_EXISTS', '微信已有接入；请先移除现有连接。', 409);
    const project = this.options.projects.getById(input.projectId);
    if (!project) throw imError('ASTRA_IM_PROJECT_NOT_FOUND', '所选 Astra 项目不存在或不可用。', 404);
    const agentPreset = this.bindPreset(project.id, input.agentPreset);
    const model = await this.resolveModel(project.id, input.modelRef);
    this.cancelLogin();
    let qr: { qrcode: string; qrUrl: string };
    try {
      qr = await fetchWechatQrCode({ baseUrl: this.options.baseUrl ?? WECHAT_API_BASE_URL, fetch: this.options.fetch });
    } catch (error) {
      throw imError('ASTRA_WECHAT_LOGIN_START_FAILED', `无法从微信获取登录二维码：${boundedError(error, this.options.redactSensitiveText)}`, 502);
    }
    const now = this.options.now();
    const session: WechatLoginSession = {
      id: `wechat_login_${randomBytes(12).toString('hex')}`,
      qrUrl: qr.qrUrl,
      qrcode: qr.qrcode,
      apiBaseUrl: this.options.baseUrl ?? WECHAT_API_BASE_URL,
      status: 'wait',
      message: null,
      expiresAt: now.getTime() + wechatLoginLifetimeMs,
      projectId: project.id,
      agentPreset,
      ...model,
      operationIdentity: input.operationIdentity,
      createdAt: now.getTime(),
      controller: new AbortController(),
    };
    this.loginSession = session;
    const generation = this.loginGeneration;
    void this.runLoginPolling(session, generation).catch(() => undefined);
    return this.toLoginSnapshot(session);
  }

  private cancelLogin(): void {
    this.loginGeneration += 1;
    this.loginFinalizing = false;
    const controller = this.loginSession?.controller;
    this.loginSession = undefined;
    controller?.abort();
  }

  private async runLoginPolling(session: WechatLoginSession, generation: number): Promise<void> {
    while (generation === this.loginGeneration && this.loginSession === session && !session.controller?.signal.aborted) {
      if (Date.now() >= session.expiresAt) {
        session.status = 'expired';
        session.message = this.text('二维码已过期，请重新生成。', 'The QR code expired. Generate a new one.');
        return;
      }
      let status;
      try {
        status = await pollWechatQrStatus({
          qrcode: session.qrcode,
          baseUrl: session.apiBaseUrl,
          fetch: this.options.fetch,
          signal: session.controller?.signal,
          timeoutMs: Math.min(35_000, Math.max(1_000, session.expiresAt - Date.now())),
        });
      } catch (error) {
        if (generation !== this.loginGeneration || this.loginSession !== session) return;
        if (error instanceof WechatApiRejectedError) {
          session.status = 'failed';
          session.message = boundedError(error, this.options.redactSensitiveText);
          return;
        }
        await abortableSleep(loginPollIntervalMs, session.controller?.signal);
        continue;
      }
      if (generation !== this.loginGeneration || this.loginSession !== session) return;
      if (status.status === 'wait') {
        await abortableSleep(loginPollIntervalMs, session.controller?.signal);
        continue;
      }
      if (status.status === 'scaned') {
        session.status = 'scaned';
        await abortableSleep(loginPollIntervalMs, session.controller?.signal);
        continue;
      }
      if (status.status === 'scaned_but_redirect') {
        if (status.redirectHost && /^[A-Za-z0-9.-]+(?::\d+)?$/u.test(status.redirectHost)) session.apiBaseUrl = `https://${status.redirectHost}`;
        continue;
      }
      if (status.status === 'expired') {
        session.status = 'expired';
        session.message = this.text('二维码已过期，请重新生成。', 'The QR code expired. Generate a new one.');
        return;
      }
      if (status.status === 'need_verifycode' || status.status === 'verify_code_blocked') {
        session.status = 'failed';
        session.message = this.text('需要在手机微信中完成安全验证，请重新生成二维码后再试。', 'Complete the security verification in WeChat, then generate a new QR code.');
        return;
      }
      if (status.status === 'binded_redirect') {
        session.status = 'failed';
        session.message = this.text('该微信已绑定其他机器人实例，请重新生成二维码后再试。', 'This WeChat account is already bound to another bot instance. Generate a new QR code.');
        return;
      }
      if (status.status === 'confirmed') {
        try {
          await this.finalizeLogin(session, status);
        } catch (error) {
          session.status = 'failed';
          session.message = boundedError(error, this.options.redactSensitiveText);
        }
        return;
      }
    }
  }

  private async finalizeLogin(session: WechatLoginSession, status: { botToken: string | null; ilinkBotId: string | null; baseUrl: string | null; ilinkUserId: string | null }): Promise<void> {
    if (this.loginFinalizing) return;
    if (!status.botToken || !status.ilinkBotId || !status.ilinkUserId) {
      session.status = 'failed';
      session.message = this.text('微信登录确认响应缺少机器人身份或用户身份，请重新扫码。', 'WeChat login confirmation omitted the bot or user identity. Scan again.');
      return;
    }
    if (this.options.repository.getConnectionByChannel('wechat')) throw imError('ASTRA_IM_CONNECTION_EXISTS', '微信已有接入；请先移除现有连接。', 409);
    this.loginFinalizing = true;
    try {
      const now = this.nowIso();
      const connectionId = stableIdentity('im_connection', session.operationIdentity);
      const baseUrl = status.baseUrl && /^https:\/\//u.test(status.baseUrl) ? status.baseUrl : (this.options.baseUrl ?? WECHAT_API_BASE_URL);
      await this.options.secretStore.setSecret(imWechatTokenAccount(connectionId), status.botToken);
      const created = this.options.repository.createConnection({
        id: connectionId,
        channelId: 'wechat',
        projectId: session.projectId,
        agentPreset: session.agentPreset,
        modelRef: session.modelRef,
        modelAgentKind: session.modelAgentKind,
        botId: status.ilinkBotId,
        botUsername: status.ilinkBotId,
        botDisplayName: this.text('微信机器人', 'WeChat bot'),
        now,
      });
      this.options.repository.activateTrustedEndpoint({
        connectionId: created.id,
        providerUserId: status.ilinkUserId,
        providerChatId: status.ilinkUserId,
        displayName: this.text('微信用户', 'WeChat user'),
        now,
      });
      this.options.repository.ensureWechatState({ connectionId: created.id, baseUrl, cdnBaseUrl: this.options.cdnBaseUrl ?? WECHAT_CDN_BASE_URL, now });
      this.options.repository.appendLog({ connectionId: created.id, level: 'info', event: 'connection.created', message: '已通过手机微信扫码确认，私聊可信端点已绑定。', now });
      await this.options.save();
      const connection = this.requireConnection(created.id);
      await this.startPolling(connection, status.botToken, baseUrl, this.options.cdnBaseUrl ?? WECHAT_CDN_BASE_URL);
      session.status = 'confirmed';
      session.message = this.text('微信已连接。', 'WeChat connected.');
    } catch (error) {
      if (error instanceof Error && !errorCode(error).startsWith('ASTRA_')) session.status = 'failed';
      throw error;
    } finally {
      this.loginFinalizing = false;
    }
  }

  private toLoginSnapshot(session: WechatLoginSession): ImWechatLoginSessionSnapshot {
    return {
      id: session.id,
      qrUrl: session.qrUrl,
      status: session.status,
      expiresAt: new Date(session.expiresAt).toISOString(),
      remainingSeconds: Math.max(0, Math.floor((session.expiresAt - this.options.now().getTime()) / 1_000)),
      message: session.message,
    };
  }

  async check(connectionId: string): Promise<ImConnectionSnapshot> {
    const connection = this.requireConnection(connectionId);
    const token = await this.readToken(connection.id);
    if (!token) throw imError('ASTRA_IM_TOKEN_MISSING', '该连接的 Keychain 凭据已不存在，请移除后重新扫码接入。', 409);
    const state =
      this.options.repository.getWechatState(connection.id) ??
      this.options.repository.ensureWechatState({
        connectionId: connection.id,
        baseUrl: this.options.baseUrl ?? WECHAT_API_BASE_URL,
        cdnBaseUrl: this.options.cdnBaseUrl ?? WECHAT_CDN_BASE_URL,
        now: this.nowIso(),
      });
    const endpoint = this.options.repository.getTrustedEndpoint(connection.id);
    const client = createWechatClient({ token, baseUrl: state.baseUrl, cdnBaseUrl: state.cdnBaseUrl, fetch: this.options.fetch });
    try {
      const config = await client.config({ ilinkUserId: endpoint?.providerUserId ?? '', contextToken: state.contextToken });
      if (config.errcode === -14 || config.ret === -14) throw imError('ASTRA_WECHAT_SESSION_EXPIRED', '微信登录会话已失效，请在 Astra 桌面端移除后重新扫码接入。', 409);
      if (config.ret !== 0 || (config.errcode !== null && config.errcode !== 0)) {
        throw imError('ASTRA_WECHAT_TOKEN_INVALID', `微信凭据校验失败：${(config.errmsg ?? `ret=${config.ret} errcode=${config.errcode}`).slice(0, 200)}`, 409);
      }
      const updated = this.options.repository.markChecked(connection.id, { now: this.nowIso(), error: null });
      this.options.repository.appendLog({ connectionId: connection.id, level: 'info', event: 'connection.checked', message: '微信凭据校验成功。', now: this.nowIso() });
      await this.options.save();
      if (!this.pollingActive || this.activeConnectionId !== connection.id) await this.startPolling(updated, token, state.baseUrl, state.cdnBaseUrl);
      return this.requireSnapshot(updated);
    } catch (error) {
      const message = boundedError(error, this.options.redactSensitiveText);
      if (connection.state === 'active') this.options.repository.markChecked(connection.id, { now: this.nowIso(), error: message });
      this.options.repository.appendLog({ connectionId: connection.id, level: 'error', event: 'connection.check_failed', message, now: this.nowIso() });
      await this.options.save();
      throw error;
    }
  }

  async update(
    connectionId: string,
    input: { expectedRevision: number; projectId?: string; agentPreset?: ImAgentPresetRef; modelRef?: string | null; automationPush?: { ruleId?: string; enabled: boolean }; remoteApprovalEnabled?: boolean },
  ): Promise<ImConnectionSnapshot> {
    const connection = this.requireConnection(connectionId);
    const projectId = input.projectId ?? connection.projectId;
    const project = this.options.projects.getById(projectId);
    if (!project) throw imError('ASTRA_IM_PROJECT_NOT_FOUND', '所选 Astra 项目不存在或不可用。', 404);
    const projectChanged = projectId !== connection.projectId;
    const modelChanged = input.modelRef !== undefined;
    const model = modelChanged || projectChanged ? await this.resolveModel(projectId, input.modelRef) : undefined;
    const requestedPreset = input.agentPreset ?? (projectChanged ? ({ kind: 'astra_default', digitalEmployeeId: null } satisfies ImAgentPresetRef) : undefined);
    const agentPreset = requestedPreset ? this.bindPreset(projectId, requestedPreset) : undefined;
    const updated = this.options.repository.updateConnectionConfig(connectionId, {
      ...input,
      ...model,
      ...(projectId !== connection.projectId ? { projectId } : {}),
      ...(agentPreset ? { agentPreset } : {}),
      now: this.nowIso(),
    });
    if (!updated) throw imError('ASTRA_IM_CONNECTION_REVISION_CONFLICT', '连接配置已变化，请刷新后重试。', 409);
    if (projectChanged) {
      this.pendingTextActions.clear();
      this.interactionDrafts.clear();
      if (this.activeConnectionId === connectionId) {
        this.watchedProjectId = updated.projectId;
        this.watchedConversationId = undefined;
      }
    }
    this.options.repository.appendLog({
      connectionId,
      level: 'info',
      event: 'connection.updated',
      message: projectChanged
        ? '绑定项目已更新；已解除原会话绑定并重置默认智能体配置，将用于之后新建的会话和任务。'
        : input.automationPush
          ? '微信自动化结果推送设置已更新。'
          : modelChanged
            ? '微信会话默认模型已更新。'
            : input.remoteApprovalEnabled === true
              ? '用户已明确开启微信远程审批。'
              : input.remoteApprovalEnabled === false
                ? '微信远程审批已关闭。'
                : 'Agent Preset 已更新；只影响之后创建的会话和任务推送。',
      now: this.nowIso(),
    });
    await this.options.save();
    return this.requireSnapshot(updated);
  }

  async remove(connectionId: string): Promise<void> {
    this.requireConnection(connectionId);
    await this.stopPolling();
    if (this.loginSession) this.cancelLogin();
    await this.options.secretStore.deleteSecret(imWechatTokenAccount(connectionId));
    this.options.repository.removeConnection(connectionId, this.nowIso());
    this.pendingTextActions.clear();
    this.interactionDrafts.clear();
    await this.options.save();
  }

  logs(connectionId: string): ImTelegramConnectionLogEntry[] {
    this.requireConnection(connectionId);
    return this.options.repository.listLogs(connectionId).map(({ id, occurredAt, level, event, message }) => ({ id, occurredAt, level, event, message }));
  }

  private async stopPolling(): Promise<void> {
    this.pollingGeneration += 1;
    this.pollingActive = false;
    this.activeConnectionId = undefined;
    this.synchronizeNow = undefined;
    this.synchronizationRequested = false;
    clearTimeout(this.synchronizationWakeTimer);
    this.synchronizationWakeTimer = undefined;
    if (this.synchronizationTimer) clearInterval(this.synchronizationTimer);
    this.synchronizationTimer = undefined;
    const controller = this.pollingController;
    this.pollingController = undefined;
    controller?.abort();
    await this.synchronizationJob;
    this.client = undefined;
    this.watchedConversationId = undefined;
    this.watchedProjectId = undefined;
  }

  private async startPolling(connection: ImConnectionRecord, token: string, baseUrl: string, cdnBaseUrl: string): Promise<void> {
    const generation = ++this.pollingGeneration;
    this.synchronizeNow = undefined;
    clearTimeout(this.synchronizationWakeTimer);
    this.synchronizationWakeTimer = undefined;
    this.synchronizationRequested = false;
    if (this.synchronizationTimer) clearInterval(this.synchronizationTimer);
    this.synchronizationTimer = undefined;
    const previousController = this.pollingController;
    this.pollingController = undefined;
    previousController?.abort();
    await this.synchronizationJob;
    this.synchronizationRetryAt = 0;
    this.watchedProjectId = connection.projectId;
    const state =
      this.options.repository.getWechatState(connection.id) ??
      this.options.repository.ensureWechatState({
        connectionId: connection.id,
        baseUrl: baseUrl || WECHAT_API_BASE_URL,
        cdnBaseUrl: cdnBaseUrl || WECHAT_CDN_BASE_URL,
        now: this.nowIso(),
      });
    const client = createWechatClient({
      token,
      baseUrl: state.baseUrl || baseUrl || WECHAT_API_BASE_URL,
      cdnBaseUrl: state.cdnBaseUrl || cdnBaseUrl || WECHAT_CDN_BASE_URL,
      fetch: this.options.fetch,
    });
    this.client = client;
    this.activeConnectionId = connection.id;
    this.pollingActive = true;
    const controller = new AbortController();
    this.pollingController = controller;
    void this.runPollingLoop(generation, connection.id, client, state.syncBuf, controller.signal);
    const synchronize = (): void => {
      if (this.pollingGeneration !== generation) return;
      if (performance.now() < this.synchronizationRetryAt) {
        this.notifyChange();
        return;
      }
      if (this.synchronizationInFlight) {
        this.synchronizationRequested = true;
        return;
      }
      this.synchronizationRequested = false;
      this.synchronizationInFlight = true;
      this.synchronizationJob = this.synchronizeConnection(connection.id)
        .catch(async (error) => {
          this.synchronizationRetryAt = performance.now() + synchronizationIntervalMs;
          const message = boundedError(error, this.options.redactSensitiveText);
          this.options.repository.appendLog({ connectionId: connection.id, level: 'warning', event: 'synchronization.failed', message, now: this.nowIso() });
          const endpoint = this.options.repository.getTrustedEndpoint(connection.id);
          if (endpoint) {
            try {
              await this.sendTracked(
                connection,
                endpoint.providerChatId,
                this.text('无法将本次结果或附件发送到微信。请在 Astra 桌面端查看详情。', 'The result or attachment could not be sent to WeChat. See the details in the Astra desktop app.'),
                stableIdentity('im_synchronization_failure', `${connection.id}:${errorCode(error)}:${message}`),
              );
            } catch (deliveryError) {
              this.options.repository.appendLog({ connectionId: connection.id, level: 'error', event: 'synchronization.failure_notice_failed', message: boundedError(deliveryError, this.options.redactSensitiveText), now: this.nowIso() });
            }
          }
          await this.options.save();
        })
        .finally(() => {
          this.synchronizationInFlight = false;
          if (this.synchronizationRequested) this.notifyChange();
        });
    };
    this.synchronizeNow = synchronize;
    synchronize();
    this.synchronizationTimer = setInterval(synchronize, synchronizationIntervalMs);
    this.synchronizationTimer.unref?.();
  }

  private async runPollingLoop(generation: number, connectionId: string, client: WechatClient, initialSyncBuf: string, signal: AbortSignal): Promise<void> {
    let syncBuf = initialSyncBuf;
    let nextTimeoutMs = 35_000;
    let consecutiveFailures = 0;
    try {
      while (generation === this.pollingGeneration && !signal.aborted) {
        let result;
        try {
          result = await client.getUpdates({ syncBuf, signal, timeoutMs: nextTimeoutMs });
        } catch (error) {
          if (signal.aborted || (error instanceof Error && error.name === 'AbortError') || generation !== this.pollingGeneration) break;
          consecutiveFailures += 1;
          const message = boundedError(error, this.options.redactSensitiveText);
          this.options.repository.recordPoll(connectionId, { offset: 0, now: this.nowIso(), error: message });
          this.options.repository.appendLog({ connectionId, level: 'error', event: 'poll.failed', message, now: this.nowIso() });
          await this.options.save();
          await abortableSleep(consecutiveFailures >= 3 ? pollBackoffDelayMs : pollRetryDelayMs, signal).catch(() => undefined);
          if (consecutiveFailures >= 3) consecutiveFailures = 0;
          continue;
        }
        if (generation !== this.pollingGeneration || signal.aborted) break;
        const isApiError = result.ret !== 0 || (result.errcode !== null && result.errcode !== 0);
        if (isApiError) {
          if (result.errcode === -14 || result.ret === -14) {
            const message = this.text('微信登录会话已失效，请在 Astra 桌面端移除后重新扫码接入。', 'WeChat login session expired. Remove the connection in Astra and scan again.');
            this.options.repository.markReconfigurationRequired(connectionId, message, this.nowIso());
            this.options.repository.appendLog({ connectionId, level: 'error', event: 'token.invalid', message, now: this.nowIso() });
            await this.options.save();
            this.pollingActive = false;
            break;
          }
          consecutiveFailures += 1;
          const message = [result.ret ? `ret=${result.ret}` : '', result.errcode ? `errcode=${result.errcode}` : '', result.errmsg ?? ''].filter(Boolean).join(' ') || '微信接口返回错误。';
          this.options.repository.recordPoll(connectionId, { offset: 0, now: this.nowIso(), error: message });
          this.options.repository.appendLog({ connectionId, level: 'error', event: 'poll.failed', message, now: this.nowIso() });
          await this.options.save();
          await abortableSleep(consecutiveFailures >= 3 ? pollBackoffDelayMs : pollRetryDelayMs, signal).catch(() => undefined);
          if (consecutiveFailures >= 3) consecutiveFailures = 0;
          continue;
        }
        consecutiveFailures = 0;
        if (result.syncBuf !== null && result.syncBuf !== '') {
          syncBuf = result.syncBuf;
          this.options.repository.setWechatSyncBuf(connectionId, syncBuf, this.nowIso());
        }
        if (result.longPollingTimeoutMs !== null) nextTimeoutMs = result.longPollingTimeoutMs;
        this.options.repository.recordPoll(connectionId, { offset: 0, now: this.nowIso(), error: null });
        for (const message of result.messages) {
          if (generation !== this.pollingGeneration || signal.aborted) break;
          await this.handleInbound(connectionId, message);
        }
        if (result.messages.length > 0) {
          await this.options.save();
          this.notifyChange();
        }
      }
    } finally {
      if (generation === this.pollingGeneration) this.pollingActive = false;
    }
  }

  private async handleInbound(connectionId: string, message: WechatInboundMessage): Promise<void> {
    const connection = this.requireConnection(connectionId);
    if (message.messageType === 2) return;
    const updateIdentity =
      message.id ||
      stableIdentity(
        'wechat_message',
        `${message.clientId ?? ''}:${message.fromUserId}:${message.quotedText ?? ''}:${message.items.map((item) => `${item.kind}:${item.text ?? item.voiceText ?? item.media?.encryptQueryParam ?? ''}`).join('|')}`,
      );
    const operationIdentity = stableIdentity('im_inbound', `${connection.id}:${updateIdentity}`);
    if (!this.options.repository.reserveInbound({ connectionId, updateId: updateIdentity, operationIdentity, now: this.nowIso() })) return;
    try {
      if (message.groupId) throw imError('ASTRA_IM_PRIVATE_CHAT_REQUIRED', '微信只接受已绑定用户的一对一私聊。', 403);
      const endpoint = this.options.repository.getTrustedEndpoint(connection.id);
      if (!endpoint || endpoint.providerUserId !== message.fromUserId || endpoint.providerChatId !== message.fromUserId) {
        throw imError('ASTRA_IM_UNTRUSTED_ENDPOINT', '当前微信用户不是该连接的可信端点。', 403);
      }
      if (connection.state !== 'active') throw imError('ASTRA_IM_CONNECTION_RECONFIGURE_REQUIRED', '该连接需要在 Astra 桌面端重新配置。', 409);
      if (message.contextToken) {
        this.options.repository.setWechatContextToken(connection.id, message.contextToken, this.nowIso());
        await this.options.save();
      }
      await this.handleTrustedMessage(connection, endpoint, message, operationIdentity);
      this.options.repository.completeInbound({ connectionId, updateId: updateIdentity, now: this.nowIso() });
      await this.options.save();
    } catch (error) {
      const code = errorCode(error);
      const messageText = boundedError(error, this.options.redactSensitiveText);
      this.options.repository.completeInbound({ connectionId, updateId: updateIdentity, now: this.nowIso(), errorCode: code });
      this.options.repository.appendLog({ connectionId, level: 'warning', event: 'update.rejected', message: `${code}: ${messageText}`, now: this.nowIso() });
      await this.options.save();
      const endpoint = this.options.repository.getTrustedEndpoint(connectionId);
      if (endpoint && endpoint.providerUserId === message.fromUserId && this.client) {
        try {
          const contextToken = message.contextToken ?? this.options.repository.getWechatState(connectionId)?.contextToken ?? null;
          await this.client.sendText({ toUserId: message.fromUserId, text: userVisibleError(error, this.options.language?.() ?? 'zh-CN'), contextToken });
        } catch (deliveryError) {
          this.options.repository.appendLog({ connectionId, level: 'error', event: 'update.error_delivery_failed', message: boundedError(deliveryError, this.options.redactSensitiveText), now: this.nowIso() });
          await this.options.save();
        }
      }
    }
  }

  private async handleProjectCommand(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, command: WechatParsedCommand, operationIdentity: string): Promise<void> {
    const projects = this.options.projects.list();
    if (command.rest) {
      const index = Number(command.rest);
      const project = Number.isSafeInteger(index) ? projects[index - 1] : undefined;
      if (!project) throw imError('ASTRA_IM_PROJECT_CHOICE_INVALID', '请回复项目列表中的序号，或发送 /project 查看列表。', 400);
      await this.switchProject(connection, endpoint, project, operationIdentity);
      return;
    }
    if (projects.length === 0) {
      await this.sendTracked(connection, endpoint.providerChatId, this.text('当前没有可切换的项目。', 'No projects are available to switch to.'), `${operationIdentity}:project-list-empty`);
      return;
    }
    this.pendingTextActions.set(endpoint.id, { kind: 'project_switch', projectIds: projects.map((project) => project.id), createdAt: Date.now() });
    const current = this.options.projects.getById(connection.projectId)?.name ?? connection.projectId;
    const lines = projects.map((project, index) => `${index + 1}. ${project.name}${project.id === connection.projectId ? this.text('（当前）', ' (current)') : ''}`);
    await this.sendTracked(
      connection,
      endpoint.providerChatId,
      [
        this.text(`当前绑定项目：${current}`, `Bound project: ${current}`),
        '',
        this.text('请回复序号切换项目。切换后会解除当前会话绑定并重置智能体配置：', 'Reply with a number to switch projects. This clears the current conversation binding and resets agent settings:'),
        ...lines,
      ].join('\n'),
      `${operationIdentity}:project-list`,
    );
  }

  private async switchProject(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, project: { id: string; name: string }, operationIdentity: string): Promise<void> {
    if (project.id === connection.projectId) {
      await this.sendTracked(connection, endpoint.providerChatId, this.text(`当前已经绑定项目「${project.name}」。`, `Already bound to project “${project.name}”.`), `${operationIdentity}:project-unchanged`);
      return;
    }
    await this.update(connection.id, { expectedRevision: connection.revision, projectId: project.id });
    this.pendingTextActions.clear();
    await this.sendTracked(
      connection,
      endpoint.providerChatId,
      this.text(
        `已切换到项目「${project.name}」。当前会话绑定已解除，智能体配置已重置为 Astra 默认配置。发送消息即可开始新对话。`,
        `Switched to project “${project.name}”. The current conversation binding was cleared and agent settings were reset to Astra defaults. Send a message to start a new conversation.`,
      ),
      `${operationIdentity}:project-switched`,
    );
  }

  private async handleModelCommand(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, command: WechatParsedCommand, operationIdentity: string): Promise<void> {
    const options = await this.options.operations.readModelOptions(connection.projectId);
    const models = options.models;
    const defaultModel = options.preferredModel ? (models.find((model) => model.ref === options.preferredModel) ?? null) : null;
    if (command.rest) {
      const value = command.rest.trim();
      if (value.toLowerCase() === 'default' || value === '默认') {
        await this.switchModel(connection, endpoint, defaultModel, operationIdentity, true);
        return;
      }
      const index = Number(value);
      const model = Number.isSafeInteger(index) ? models[index - 1] : models.find((candidate) => candidate.ref === value || candidate.name.toLowerCase() === value.toLowerCase());
      if (!model) throw imError('ASTRA_IM_MODEL_CHOICE_INVALID', '请回复模型列表中的序号，或发送 /model 查看可用模型。', 400);
      await this.switchModel(connection, endpoint, model, operationIdentity, false);
      return;
    }
    if (models.length === 0) {
      await this.sendTracked(connection, endpoint.providerChatId, this.text('当前项目没有可用模型。', 'No models are available for the current project.'), `${operationIdentity}:model-list-empty`);
      return;
    }
    this.pendingTextActions.set(endpoint.id, { kind: 'model_switch', modelRefs: models.map((model) => model.ref), createdAt: Date.now() });
    const current = connection.modelRef ? (models.find((model) => model.ref === connection.modelRef)?.name ?? connection.modelRef) : (defaultModel?.name ?? this.text('Astra 默认模型', 'Astra default model'));
    const lines = models.map((model, index) => {
      const marker = model.ref === connection.modelRef ? this.text('（当前）', ' (current)') : !connection.modelRef && model.ref === defaultModel?.ref ? this.text('（默认）', ' (default)') : '';
      return `${index + 1}. ${this.modelLabel(model)}${marker}`;
    });
    await this.sendTracked(
      connection,
      endpoint.providerChatId,
      [
        this.text(`当前模型：${current}`, `Current model: ${current}`),
        '',
        this.text('请回复序号切换模型；发送 /model default 恢复默认模型：', 'Reply with a number to switch models; send /model default to restore the default model:'),
        ...lines,
      ].join('\n'),
      `${operationIdentity}:model-list`,
    );
  }

  private async switchModel(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, model: ImModelOption | null, operationIdentity: string, restoreDefault: boolean): Promise<void> {
    await this.update(connection.id, { expectedRevision: connection.revision, modelRef: model?.ref ?? null });
    this.pendingTextActions.delete(endpoint.id);
    const label = model ? this.modelLabel(model) : this.text('Astra 默认模型', 'Astra default model');
    await this.sendTracked(
      connection,
      endpoint.providerChatId,
      restoreDefault
        ? this.text(`已恢复默认模型「${label}」。之后新建的对话、任务和当前对话的下一条消息都会使用该模型。`, `Restored the default model “${label}”. New conversations, tasks, and the next message in the current conversation will use it.`)
        : this.text(`已切换模型为「${label}」。之后新建的对话、任务和当前对话的下一条消息都会使用该模型。`, `Switched to model “${label}”. New conversations, tasks, and the next message in the current conversation will use it.`),
      `${operationIdentity}:model-selected`,
    );
  }

  private modelLabel(model: ImModelOption): string {
    return model.sourceName && model.sourceName !== model.name ? `${model.name} · ${model.sourceName}` : model.name;
  }

  private async handleTrustedMessage(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, message: WechatInboundMessage, operationIdentity: string): Promise<void> {
    const plain = inboundText(message)
      .trim()
      .match(/^\/chat\s+([\s\S]+)$/iu);
    if (plain) message = { ...message, items: [{ kind: 'text', text: plain[1]!, voiceText: null, media: null }] };
    const text = inboundText(message);
    if (!plain && (await this.replyToAutomation(connection, endpoint, message, text.trim(), operationIdentity))) return;
    const command = plain ? null : parseImCommand(text);
    const pending = this.pendingTextActions.get(endpoint.id) ?? this.recoverPendingTextAction(connection, endpoint);
    if (command && pending) {
      this.clearPendingAction(connection, endpoint, pending);
    }
    if (!command && pending) {
      if ((pending.kind === 'conversation_switch' || pending.kind === 'project_switch' || pending.kind === 'model_switch') && !/^\d+$/u.test(text.trim())) {
        this.pendingTextActions.delete(endpoint.id);
      } else {
        await this.handlePendingTextAction(connection, endpoint, message, pending, operationIdentity);
        return;
      }
    }
    if (command?.name === 'start') {
      await this.sendTracked(connection, endpoint.providerChatId, this.startViewText(connection, endpoint), `${operationIdentity}:start`);
      return;
    }
    if (command?.name === 'help') {
      await this.sendTracked(connection, endpoint.providerChatId, helpText(this.options.language?.() ?? 'zh-CN'), `${operationIdentity}:help`);
      return;
    }
    if (command?.name === 'project') {
      await this.handleProjectCommand(connection, endpoint, command, operationIdentity);
      return;
    }
    if (command?.name === 'model') {
      await this.handleModelCommand(connection, endpoint, command, operationIdentity);
      return;
    }
    const preset = this.resolvePreset(connection);
    if (command?.name === 'new') {
      this.options.repository.clearBinding(connection.id, endpoint.id);
      if (!command.rest) {
        await this.sendTracked(connection, endpoint.providerChatId, this.text('已切换到新对话，请发送消息。', 'Switched to a new conversation. Send a message to begin.'), `${operationIdentity}:new`);
        return;
      }
      await this.startConversation(connection, endpoint, command.rest, message, preset, operationIdentity);
      return;
    }
    if (command?.name === 'conversations') {
      await this.sendConversationList(connection, endpoint, operationIdentity);
      return;
    }
    if (command?.name === 'steer') {
      if (!command.rest) throw imError('ASTRA_IM_COMMAND_INPUT_REQUIRED', '/steer 后需要输入要追加到当前轮次的内容。', 400);
      await this.continueConversation(connection, endpoint, command.rest, message, operationIdentity, 'steer_now');
      return;
    }
    if (command?.name === 'stop') {
      const binding = this.requireBinding(connection, endpoint);
      const stopped = await this.options.operations.interruptConversation({ projectId: connection.projectId, conversationId: binding.conversationId, operationIdentity });
      await this.sendTracked(
        connection,
        endpoint.providerChatId,
        stopped ? this.text('正在停止当前处理。', 'Stopping the current work.') : this.text('当前对话没有正在处理的请求。', 'This conversation has no active requests to stop.'),
        `${operationIdentity}:stop`,
      );
      return;
    }
    if (command?.name === 'continue') {
      const binding = this.requireBinding(connection, endpoint);
      const resumed = await this.options.operations.resumeConversation({ projectId: connection.projectId, conversationId: binding.conversationId, operationIdentity });
      await this.sendTracked(
        connection,
        endpoint.providerChatId,
        resumed ? this.text('正在检查并恢复对话。', 'Checking and restoring the conversation.') : this.text('当前对话没有需要恢复的消息。', 'This conversation has no messages that need recovery.'),
        `${operationIdentity}:continue`,
      );
      return;
    }
    if (command?.name === 'tasks' || command?.name === 'task') {
      await this.handleTaskCommand(connection, endpoint, message, command, preset, operationIdentity);
      return;
    }
    const content = text.trim();
    const hasMedia = message.items.some((item) => item.media !== null && item.kind !== 'voice');
    if (!content && !hasMedia) throw imError('ASTRA_IM_EMPTY_MESSAGE', '消息没有可处理的文字或附件。', 400);
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    if (binding) await this.continueConversation(connection, endpoint, content, message, operationIdentity, 'queue');
    else await this.startConversation(connection, endpoint, content, message, preset, operationIdentity);
  }

  private clearPendingAction(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, pending: WechatPendingTextAction): void {
    this.pendingTextActions.delete(endpoint.id);
    if (pending.kind === 'approval' || pending.kind === 'request_user_input') {
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: pending.requestId, now: this.nowIso() });
    } else if (pending.kind === 'plan_decision' || pending.kind === 'plan_refinement') {
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: pending.planId, now: this.nowIso() });
    }
  }

  private recoverPendingTextAction(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord): WechatPendingTextAction | undefined {
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    if (!binding) return undefined;
    const approval = this.options.repository.findLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso(), actionPrefix: 'approval.await_decision' });
    if (approval?.targetKind === 'server_request' && approval.expectedRevision !== null) {
      const request = this.options.operations.getPendingRequest({ projectId: connection.projectId, conversationId: binding.conversationId, requestId: approval.targetId });
      if (request && interactionRevision(request.createdAt) === approval.expectedRevision) {
        const recovered: WechatPendingTextAction = { kind: 'approval', conversationId: binding.conversationId, requestId: approval.targetId, expectedRevision: approval.expectedRevision };
        this.pendingTextActions.set(endpoint.id, recovered);
        return recovered;
      }
    }
    const rui = this.options.repository.findLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso(), actionPrefix: 'rui.await_reply.' });
    if (rui?.targetKind === 'server_request' && rui.expectedRevision !== null) {
      const request = this.options.operations.getPendingRequest({ projectId: connection.projectId, conversationId: binding.conversationId, requestId: rui.targetId });
      const questionIndex = Number(approvalActionQuestionIndex(rui.actionKind));
      const parsed = request?.requestKind === 'request_user_input' && !request.containsSecret ? parseCanonicalRequestUserInputQuestions(parseJsonRecord(request.payloadJson)) : null;
      if (request && parsed?.ok && Number.isSafeInteger(questionIndex) && parsed.questions[questionIndex] && !parsed.questions[questionIndex]!.isSecret) {
        const recovered: WechatPendingTextAction = {
          kind: 'request_user_input',
          conversationId: binding.conversationId,
          requestId: request.id,
          questionId: parsed.questions[questionIndex]!.id,
          questionIndex,
        };
        this.pendingTextActions.set(endpoint.id, recovered);
        return recovered;
      }
    }
    const planDecision = this.options.repository.findLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso(), actionPrefix: 'plan.await_decision' });
    if (planDecision?.targetKind === 'plan_action' && planDecision.expectedRevision !== null) {
      const plan = this.options.operations.getPlan({ projectId: connection.projectId, conversationId: binding.conversationId, requestId: planDecision.targetId });
      if (plan?.status === 'pending' && interactionRevision(plan.updatedAt) === planDecision.expectedRevision) {
        const recovered: WechatPendingTextAction = { kind: 'plan_decision', conversationId: binding.conversationId, planId: plan.id, expectedRevision: planDecision.expectedRevision };
        this.pendingTextActions.set(endpoint.id, recovered);
        return recovered;
      }
    }
    const planRefine = this.options.repository.findLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso(), actionPrefix: 'plan.await_refinement' });
    if (planRefine?.targetKind === 'plan_action' && planRefine.expectedRevision !== null) {
      const plan = this.options.operations.getPlan({ projectId: connection.projectId, conversationId: binding.conversationId, requestId: planRefine.targetId });
      if (plan?.status === 'pending' && interactionRevision(plan.updatedAt) === planRefine.expectedRevision) {
        const recovered: WechatPendingTextAction = { kind: 'plan_refinement', conversationId: binding.conversationId, planId: plan.id, expectedRevision: planRefine.expectedRevision };
        this.pendingTextActions.set(endpoint.id, recovered);
        return recovered;
      }
    }
    return undefined;
  }

  private async handlePendingTextAction(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, message: WechatInboundMessage, pending: WechatPendingTextAction, operationIdentity: string, automation = false): Promise<void> {
    const text = inboundText(message).trim();
    if (pending.kind === 'conversation_switch') {
      if (Date.now() - pending.createdAt > interactionLifetimeMs) {
        this.pendingTextActions.delete(endpoint.id);
        throw imError('ASTRA_IM_CONVERSATION_LIST_EXPIRED', '对话列表已过期，请重新发送 /conversations。', 409);
      }
      const index = Number(text);
      const conversationId = Number.isSafeInteger(index) ? pending.conversationIds[index - 1] : undefined;
      if (!conversationId) throw imError('ASTRA_IM_CONVERSATION_CHOICE_INVALID', '请回复列表中的序号。', 400);
      const conversation = this.options.operations.listConversations(connection.projectId).find((item) => item.id === conversationId && item.projectId === connection.projectId && !item.archived);
      if (!conversation) throw imError('ASTRA_IM_CONVERSATION_UNAVAILABLE', '目标会话已不可用。', 409);
      if (this.options.repository.getDeliveryCursor(connection.id, conversation.id) === 0) {
        const latestSequence = this.options.operations.latestConversationOutputSequence({ projectId: connection.projectId, conversationId: conversation.id });
        if (latestSequence) this.options.repository.setDeliveryCursor(connection.id, conversation.id, latestSequence, this.nowIso());
      }
      this.options.repository.setBinding({ connectionId: connection.id, endpointId: endpoint.id, conversationId: conversation.id, taskId: conversation.workItemId, now: this.nowIso() });
      this.pendingTextActions.delete(endpoint.id);
      await this.sendTracked(connection, endpoint.providerChatId, this.text(`已切换到“${conversation.title}”。`, `Switched to “${conversation.title}”.`), `${operationIdentity}:switched`);
      return;
    }
    if (pending.kind === 'project_switch') {
      if (Date.now() - pending.createdAt > interactionLifetimeMs) {
        this.pendingTextActions.delete(endpoint.id);
        throw imError('ASTRA_IM_PROJECT_LIST_EXPIRED', '项目列表已过期，请重新发送 /project。', 409);
      }
      const index = Number(text);
      const projectId = Number.isSafeInteger(index) ? pending.projectIds[index - 1] : undefined;
      const project = projectId ? this.options.projects.getById(projectId) : undefined;
      if (!project) throw imError('ASTRA_IM_PROJECT_CHOICE_INVALID', '请回复项目列表中的序号。', 400);
      this.pendingTextActions.delete(endpoint.id);
      await this.switchProject(connection, endpoint, project, operationIdentity);
      return;
    }
    if (pending.kind === 'model_switch') {
      if (Date.now() - pending.createdAt > interactionLifetimeMs) {
        this.pendingTextActions.delete(endpoint.id);
        throw imError('ASTRA_IM_MODEL_LIST_EXPIRED', '模型列表已过期，请重新发送 /model。', 409);
      }
      const index = Number(text);
      const modelRef = Number.isSafeInteger(index) ? pending.modelRefs[index - 1] : undefined;
      if (!modelRef) throw imError('ASTRA_IM_MODEL_CHOICE_INVALID', '请回复模型列表中的序号。', 400);
      this.pendingTextActions.delete(endpoint.id);
      const options = await this.options.operations.readModelOptions(connection.projectId);
      const model = options.models.find((candidate) => candidate.ref === modelRef);
      if (!model) throw imError('ASTRA_IM_MODEL_UNAVAILABLE', '目标模型已不可用，请重新发送 /model。', 409);
      await this.switchModel(connection, endpoint, model, operationIdentity, false);
      return;
    }
    if (!text) throw imError('ASTRA_IM_INTERACTION_TEXT_REQUIRED', '该交互需要非空文本输入。', 400);
    if (pending.kind === 'approval') {
      const request = this.options.operations.getPendingRequest({ projectId: connection.projectId, conversationId: pending.conversationId, requestId: pending.requestId });
      if (!request || request.status !== 'pending' || interactionRevision(request.createdAt) !== pending.expectedRevision) {
        if (!automation) this.pendingTextActions.delete(endpoint.id);
        throw imError('ASTRA_IM_REQUEST_STALE', '请求已过期、已处理或 revision 已变化。', 409);
      }
      if (!connection.remoteApprovalEnabled) throw imError('ASTRA_IM_REMOTE_APPROVAL_DISABLED', '远程审批已经关闭。', 403);
      const decision = parseApprovalDecision(text);
      if (!decision) throw imError('ASTRA_IM_APPROVAL_REPLY_INVALID', '请回复「允许」或「拒绝」。', 400);
      if (decision === 'accept' && request.requestKind !== 'command' && request.requestKind !== 'file') throw imError('ASTRA_IM_APPROVAL_FAIL_CLOSED', '该类型请求只能在微信拒绝，批准请回桌面端。', 403);
      if (decision === 'accept' && !approvalDecisionAdvertised(parseJsonRecord(request.payloadJson), 'accept')) throw imError('ASTRA_IM_APPROVAL_NOT_ADVERTISED', 'Provider 未声明可用的一次性批准能力。', 409);
      const response =
        request.requestKind === 'permissions'
          ? { type: 'permissions', permissions: {}, scope: 'turn' }
          : request.requestKind === 'mcp'
            ? { type: 'MCP', action: 'decline', content: null, _meta: null }
            : { type: request.requestKind, decision };
      await this.options.operations.respondToRequest({ projectId: connection.projectId, conversationId: request.conversationId, requestId: request.id, response, operationIdentity });
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
      if (!automation) this.pendingTextActions.delete(endpoint.id);
      await this.sendTracked(
        connection,
        endpoint.providerChatId,
        decision === 'accept' ? this.text('已允许这次操作。', 'This action is approved once.') : this.text('已拒绝这次操作。', 'This action was declined.'),
        `${operationIdentity}:approval`,
      );
      return;
    }
    if (pending.kind === 'request_user_input') {
      const request = this.options.operations.getPendingRequest({ projectId: connection.projectId, conversationId: pending.conversationId, requestId: pending.requestId });
      if (!request || request.status !== 'pending') {
        if (!automation) this.pendingTextActions.delete(endpoint.id);
        throw imError('ASTRA_IM_REQUEST_STALE', '请求已过期或已处理。', 409);
      }
      if (request.requestKind !== 'request_user_input' || request.containsSecret) throw imError('ASTRA_IM_REQUEST_STALE', '该输入请求不能通过微信回答。', 409);
      const parsed = parseCanonicalRequestUserInputQuestions(parseJsonRecord(request.payloadJson));
      if (!parsed.ok) throw imError('ASTRA_IM_REQUEST_INVALID', '输入请求结构已变化，请回到桌面端处理。', 409);
      const question = parsed.questions[pending.questionIndex];
      if (!question || question.id !== pending.questionId || question.isSecret) throw imError('ASTRA_IM_REQUEST_STALE', '目标问题已变化或包含敏感信息。', 409);
      const answer = parseQuestionAnswer(question, text);
      const draftKey = interactionDraftKey(connection.id, endpoint.id, request.id);
      const draft = this.interactionDrafts.get(draftKey) ?? { requestId: request.id, answers: {} };
      draft.answers[question.id] = answer;
      this.interactionDrafts.set(draftKey, draft);
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
      if (!automation) this.pendingTextActions.delete(endpoint.id);
      const nextIndex = parsed.questions.findIndex((candidate) => !draft.answers[candidate.id]?.length);
      if (nextIndex < 0) await this.submitRequestUserInput(connection, endpoint, request, draft, automation);
      else if (!automation) await this.sendRequestQuestion(connection, endpoint, request, parsed.questions, nextIndex, draft, interactionRevision(request.createdAt));
      return;
    }
    if (pending.kind === 'plan_decision') {
      const plan = this.options.operations.getPlan({ projectId: connection.projectId, conversationId: pending.conversationId, requestId: pending.planId });
      if (!plan || plan.status !== 'pending' || interactionRevision(plan.updatedAt) !== pending.expectedRevision) {
        this.pendingTextActions.delete(endpoint.id);
        throw imError('ASTRA_IM_PLAN_STALE', '计划实施请求已过期、已处理或 revision 已变化。', 409);
      }
      const decision = parsePlanDecision(text);
      if (!decision) throw imError('ASTRA_IM_PLAN_REPLY_INVALID', '请回复 1 实施计划、2 提出修改或 3 暂不实施。', 400);
      if (decision === 'refine') {
        this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: plan.id, now: this.nowIso() });
        this.createCapability(connection, endpoint, 'plan.await_refinement', 'plan_action', plan.id, interactionRevision(plan.updatedAt));
        this.pendingTextActions.set(endpoint.id, { kind: 'plan_refinement', conversationId: pending.conversationId, planId: plan.id, expectedRevision: interactionRevision(plan.updatedAt) });
        await this.sendTracked(connection, endpoint.providerChatId, this.text('请直接回复要修改的内容。', 'Reply with the changes you would like.'), `${operationIdentity}:plan-refine-prompt`);
        return;
      }
      await this.options.operations.respondToPlan({ projectId: connection.projectId, conversationId: plan.conversationId, requestId: plan.id, action: decision, operationIdentity });
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: plan.id, now: this.nowIso() });
      this.pendingTextActions.delete(endpoint.id);
      await this.sendTracked(
        connection,
        endpoint.providerChatId,
        decision === 'implement' ? this.text('已开始实施计划。', 'Implementing the plan.') : this.text('已暂不实施该计划。', 'The plan will not be implemented yet.'),
        `${operationIdentity}:plan-decision`,
      );
      return;
    }
    if (pending.kind === 'plan_refinement') {
      const plan = this.options.operations.getPlan({ projectId: connection.projectId, conversationId: pending.conversationId, requestId: pending.planId });
      if (!plan || plan.status !== 'pending' || interactionRevision(plan.updatedAt) !== pending.expectedRevision) {
        this.pendingTextActions.delete(endpoint.id);
        throw imError('ASTRA_IM_PLAN_STALE', '计划实施请求已过期、已处理或 revision 已变化。', 409);
      }
      await this.options.operations.respondToPlan({ projectId: connection.projectId, conversationId: plan.conversationId, requestId: plan.id, action: 'refine', feedback: text, operationIdentity });
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: plan.id, now: this.nowIso() });
      this.pendingTextActions.delete(endpoint.id);
      await this.sendTracked(connection, endpoint.providerChatId, this.text('修改意见已发送。', 'Requested changes sent.'), `${operationIdentity}:plan-refine`);
    }
  }

  private async startConversation(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, content: string, message: WechatInboundMessage, preset: ImTelegramPresetSnapshot, operationIdentity: string): Promise<void> {
    const project = this.options.projects.getById(connection.projectId);
    if (!project) throw imError('ASTRA_IM_PROJECT_NOT_FOUND', '绑定项目已经不存在。', 409);
    const attachments = await this.downloadAttachments(connection, message, operationIdentity);
    const result = await this.options.operations.createProjectConversation({ project, content: applyPresetPrompt(preset, content), attachments, preset, operationIdentity });
    this.options.repository.setBinding({ connectionId: connection.id, endpointId: endpoint.id, conversationId: result.conversationId, now: this.nowIso() });
    await this.sendTracked(
      connection,
      endpoint.providerChatId,
      this.text('AI 将在新对话中处理你的消息，结果会发送到这里。', 'The AI will process your message in a new conversation and send the result here.'),
      `${operationIdentity}:accepted`,
    );
  }

  private async continueConversation(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, content: string, message: WechatInboundMessage, operationIdentity: string, delivery: 'queue' | 'steer_now'): Promise<void> {
    const binding = this.requireBinding(connection, endpoint);
    const conversation = this.options.operations.listConversations(connection.projectId).find((item) => item.id === binding.conversationId);
    if (!conversation || conversation.projectId !== connection.projectId || conversation.archived) {
      this.options.repository.clearBinding(connection.id, endpoint.id);
      throw imError('ASTRA_IM_CONVERSATION_UNAVAILABLE', '当前绑定会话已不可用；已清除绑定，请重新发送消息创建会话。', 409);
    }
    const attachments = await this.downloadAttachments(connection, message, operationIdentity);
    await this.options.operations.sendConversationMessage({
      projectId: connection.projectId,
      conversationId: conversation.id,
      content,
      attachments,
      delivery,
      ...(delivery === 'queue' && connection.modelRef ? { model: connection.modelRef } : {}),
      operationIdentity,
    });
    await this.sendTracked(
      connection,
      endpoint.providerChatId,
      delivery === 'steer_now' ? this.text('已将补充内容发送给正在处理的 AI。', 'Additional instructions sent to the AI working on the current request.') : this.text('消息正在等待处理。', 'The message is waiting to be processed.'),
      `${operationIdentity}:accepted`,
    );
  }

  private async sendConversationList(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, operationIdentity: string): Promise<void> {
    const currentConversationId = this.options.repository.getBinding(connection.id, endpoint.id)?.conversationId;
    const conversations = this.options.operations
      .listConversations(connection.projectId)
      .filter((conversation) => !conversation.archived)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, 8);
    if (conversations.length === 0) {
      await this.sendTracked(connection, endpoint.providerChatId, this.text('此项目还没有对话，发送消息即可开始。', 'This project has no conversations yet. Send a message to start one.'), `${operationIdentity}:empty`);
      return;
    }
    this.pendingTextActions.set(endpoint.id, { kind: 'conversation_switch', conversationIds: conversations.map((conversation) => conversation.id), createdAt: Date.now() });
    const lines = conversations.map((conversation, index) => {
      const title = compactConversationTitle(this.options.language?.() ?? 'zh-CN', conversation.title);
      const kind = conversation.workItemId ? this.text('任务', 'Task') : this.text('项目', 'Project');
      return `${index + 1}. ${conversation.id === currentConversationId ? this.text('当前 · ', 'Current · ') : ''}${title} · ${kind}`;
    });
    await this.sendTracked(connection, endpoint.providerChatId, [this.text('选择要继续的对话，回复序号即可：', 'Select a conversation to continue by replying with its number:'), '', ...lines].join('\n'), `${operationIdentity}:list`);
  }

  private startViewText(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, notice?: string): string {
    const projectName = this.options.projects.getById(connection.projectId)?.name ?? connection.projectId;
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    const conversation = binding ? this.options.operations.listConversations(connection.projectId).find((candidate) => candidate.id === binding.conversationId && !candidate.archived) : undefined;
    const currentTask = conversation?.workItemId ? this.options.operations.getTask(conversation.workItemId) : undefined;
    return [
      ...(notice ? [`✓ ${notice}`, ''] : []),
      this.text('Astra 已连接', 'Astra connected'),
      this.text(`项目：${projectName}`, `Project: ${projectName}`),
      this.text(`当前对话：${conversation?.title ?? '尚未开始'}`, `Current conversation: ${conversation?.title ?? 'Not started'}`),
      ...(currentTask ? [this.text(`当前任务：${currentTask.taskCode} · ${currentTask.title}`, `Current task: ${currentTask.taskCode} · ${currentTask.title}`)] : []),
      '',
      conversation ? this.text('发送消息即可继续当前对话。', 'Send a message to continue this conversation.') : this.text('发送消息即可开始新对话。', 'Send a message to start a new conversation.'),
      this.text('发送 /help 查看可用命令。', 'Send /help to see the available commands.'),
    ].join('\n');
  }

  /** 只有已送达且仍对应原问题的消息才能接受直接回复。 */
  private automationMessages(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, promptsOnly = false) {
    const { automations, repository, operations } = this.options;
    const scope = wechatAutomationScope(automations, repository, connection);
    const messages = [];
    for (const source of scope.pending(endpoint)) {
      const state = pushState(automations, repository, scope, source);
      if (!state) continue;
      const { run, conversation, turn, status, name } = state;
      const entry = (phase: string, body: string, action?: WechatPendingTextAction) => {
        const code = pushCode(endpoint.id, source, phase);
        return { source, code, phase, name, body, action, conversation, sent: repository.pushReceipt(endpoint.id, code), status };
      };
      if (status !== 'waiting_input') {
        if (promptsOnly) continue;
        const phase = source.operation ? 'finished' : status;
        if (repository.pushReceipt(endpoint.id, pushCode(endpoint.id, source, phase))) continue;
        const answer = status === 'succeeded' && conversation && turn ? automations.snapshot.readAutomationReply(conversation.id, turn.id) : '';
        messages.push(entry(phase, answer || (!source.operation && run.errorMessage) || '请在 Astra 查看执行详情。'));
        continue;
      }
      if (!conversation) continue;
      const conversationId = conversation.id;
      const requests = operations.listPendingRequests({ projectId: conversation.projectId, conversationId }).filter((r) => turn && r.turnId && (r.turnId === turn.id || r.turnId === turn.provider));
      if (!requests.length) messages.push(entry('paused', '请在 Astra 查看并恢复本轮执行。'));
      for (const request of requests) {
        const key = 'request:' + request.id + ':' + request.createdAt;
        const payload = parseJsonRecord(request.payloadJson);
        if (request.containsSecret || (request.expiresAt && request.expiresAt <= this.nowIso())) {
          messages.push(entry(key, '请求涉及敏感信息或已过期，请在 Astra 处理。'));
        } else if (request.requestKind === 'request_user_input') {
          const parsed = parseCanonicalRequestUserInputQuestions(payload);
          if (!parsed.ok || parsed.questions.some((q) => q.isSecret)) {
            messages.push(entry(key, '这个问题需要在 Astra 中回答。'));
            continue;
          }
          const draft = this.interactionDrafts.get(interactionDraftKey(connection.id, endpoint.id, request.id));
          const questionIndex = parsed.questions.findIndex((q) => !draft?.answers[q.id]?.length);
          const q = parsed.questions[questionIndex];
          if (!q) continue;
          const body = [q.header, q.question, ...(q.options ?? []).map((opt, i) => `${i + 1}. ${opt.label} ${opt.description ?? ''}`), q.multiple ? '可回复多个序号，用逗号分隔。' : ''].filter(Boolean).join('\n');
          messages.push(entry(key + ':' + questionIndex, body, { kind: 'request_user_input', conversationId, requestId: request.id, questionIndex, questionId: q.id }));
        } else if (connection.remoteApprovalEnabled) {
          const allow = (request.requestKind === 'command' || request.requestKind === 'file') && approvalDecisionAdvertised(payload, 'accept');
          messages.push(
            entry(key + ':approval', approvalDetail(request.requestKind, payload, this.options.redactSensitiveText) + (allow ? '\n回复「允许」批准一次或「拒绝」。' : '\n仅支持回复「拒绝」。'), {
              kind: 'approval',
              conversationId,
              requestId: request.id,
              expectedRevision: interactionRevision(request.createdAt),
            }),
          );
        } else messages.push(entry(key, '远程审批未开启，请在 Astra 处理。'));
      }
    }
    return messages;
  }

  private async pushAutomations(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord) {
    const { repository } = this.options;
    const labels: Record<string, string> = { succeeded: '已完成', failed: '执行失败', cancelled: '已取消', blocked: '执行受阻', outcome_unknown: '结果未知', awaiting_review: '待验收', waiting_input: '等待回复' };
    for (const msg of this.automationMessages(connection, endpoint)) {
      if (msg.sent) continue;
      const { source, code, phase, conversation } = msg;
      const current = repository.getConnection(connection.id);
      if (!current || current.state !== 'active' || current.revision !== connection.revision || repository.getTrustedEndpoint(connection.id)?.id !== endpoint.id) return;
      const replyable = msg.action || (conversation && ['succeeded', 'failed'].includes(msg.status));
      const time = new Date(source.changed).toLocaleString(this.options.language?.() ?? 'zh-CN', { dateStyle: 'short', timeStyle: 'short' });
      const header = `【自动化 #${code}】${this.options.redactSensitiveText(msg.name).text} · ${labels[msg.status]}\n${time}`;
      const hint = replyable ? `\n引用本消息或回复 #${code} 指令` : '';
      const body = this.options.redactSensitiveText(msg.body).text;
      const text = header + '\n' + body + hint;
      const identity = stableIdentity('wechat_automation', endpoint.id + ':' + code);
      const long = [...text].length > wechatLongMessageLimit;
      await this.sendTracked(connection, endpoint.providerChatId, long ? takeCodePoints(header + '\n' + body, 2600) + '…\n完整内容请在 Astra 查看。' + hint : text, identity);
      // 文本已送达即可回复，附件失败不应阻断后续运行。
      repository.recordPush(endpoint.id, code, source.runId, source.operation, phase, this.nowIso());
      await this.options.save();
      if (long && conversation && msg.status === 'succeeded' && repository.getConnection(connection.id)?.revision === connection.revision) {
        const path = await this.materializeLongReply(connection, conversation.id, { id: code, text: body, sequence: 0, resources: [], resourceFailures: 0 });
        await this.sendTrackedFile(connection, endpoint.providerChatId, { id: code, displayName: 'astra-' + code + '.md', mime: 'text/markdown', localPath: path }, identity + ':file');
      }
    }
  }

  private async replyToAutomation(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, message: WechatInboundMessage, text: string, operation: string) {
    const quote = message.quotedText?.match(/【自动化 #([A-F0-9]{10})】/iu)?.[1];
    const prefix = text.match(/^#([A-F0-9]{10})(?:\s+|$)/iu);
    const code = (quote ?? prefix?.[1])?.toUpperCase();
    const content = text.slice(prefix?.[0].length ?? 0).trim();
    const { repository, automations, operations } = this.options;
    const stale = () => imError('ASTRA_IM_AUTOMATION_STALE', '这条自动化消息已失效或无法继续，请查看最新推送。', 409);
    if (quote && prefix && code !== prefix[1]?.toUpperCase()) throw stale();
    if (!code) {
      if (message.quotedText?.includes('【自动化') || /^#[a-f0-9]{6,}/iu.test(text)) throw stale();
      if (text.startsWith('/') || message.quotedText || !content) return false;
    }
    const prompts = this.automationMessages(connection, endpoint, true).filter((m) => m.sent && m.action);
    if (!code && !prompts.length) return false;
    if (!code && (this.pendingTextActions.has(endpoint.id) || this.recoverPendingTextAction(connection, endpoint))) {
      await this.sendTracked(connection, endpoint.providerChatId, '普通对话和自动化都有待处理的交互。请使用「#编号 答案」回答自动化，或用「/chat 答案」回复普通对话。', operation + ':choose');
      return true;
    }
    if (!code && prompts.length > 1) {
      await this.sendTracked(
        connection,
        endpoint.providerChatId,
        '请引用待回答的消息，或用「#编号 答案」指定自动化：\n' + prompts.map((p) => '#' + p.code + ' ' + this.options.redactSensitiveText(p.name).text).join('\n'),
        operation + ':choose',
      );
      return true;
    }
    if (!content || message.items.some((item) => item.media && item.kind !== 'voice')) throw imError('ASTRA_IM_AUTOMATION_TEXT', '请用文字回复自动化消息。', 400);
    const prompt = code ? prompts.find((m) => m.code === code) : prompts[0];
    if (prompt?.action && prompt.conversation) {
      const reply = { ...message, items: [{ kind: 'text' as const, text: content, voiceText: null, media: null }] };
      await this.handlePendingTextAction({ ...connection, projectId: prompt.conversation.projectId }, endpoint, reply, prompt.action, operation, true);
      this.notifyChange();
      return true;
    }
    const receipt = code && repository.pushReceipt(endpoint.id, code);
    if (!receipt || !['finished', 'succeeded', 'failed'].includes(receipt.phase)) throw stale();
    const target = wechatAutomationScope(automations, repository, connection).resolve(receipt.runId, receipt.sentAt);
    if (!target?.conversation || (!receipt.operation && target.run.status !== receipt.phase)) throw stale();
    const { conversation, run } = target;
    const latest = repository.latestSubmission(conversation.id);
    if (!latest || (receipt.operation ? latest.operation !== receipt.operation : latest.id !== run.submissionId) || operations.listPendingRequests({ projectId: conversation.projectId, conversationId: conversation.id }).length)
      throw stale();
    repository.watchFollowup(endpoint.id, operation, run.id, this.nowIso());
    await this.options.save();
    const current = repository.getConnection(connection.id);
    if (current?.state !== 'active' || current.revision !== connection.revision || repository.getTrustedEndpoint(connection.id)?.id !== endpoint.id || repository.latestSubmission(conversation.id)?.id !== latest.id) throw stale();
    await operations.sendConversationMessage({ projectId: conversation.projectId, conversationId: conversation.id, content, attachments: [], delivery: 'queue', operationIdentity: operation });
    this.notifyChange();
    return true;
  }
  private async synchronizeConnection(connectionId: string): Promise<void> {
    const connection = this.requireConnection(connectionId);
    if (connection.state !== 'active') return;
    const endpoint = this.options.repository.getTrustedEndpoint(connection.id);
    if (!endpoint) return;
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    this.watchedConversationId = binding?.conversationId;
    if (binding) {
      const conversation = this.options.operations.listConversations(connection.projectId).find((candidate) => candidate.id === binding.conversationId);
      if (conversation && conversation.projectId === connection.projectId && !conversation.archived) {
        await this.synchronizeConversationOutput(connection, endpoint, binding.conversationId);
        await this.synchronizeConversationInteractions(connection, endpoint, binding.conversationId);
      }
    }
    const subscribedTaskIds = new Set(
      this.options.repository
        .listDeliveryCursorIdentities(connection.id, 'task:')
        .filter((identity) => identity.startsWith('task:'))
        .map((identity) => identity.slice('task:'.length))
        .filter(Boolean),
    );
    if (binding?.taskId) subscribedTaskIds.add(binding.taskId);
    for (const taskId of subscribedTaskIds) await this.synchronizeTaskNotifications(connection, endpoint, taskId);
    await this.pushAutomations(connection, endpoint);
  }

  private async synchronizeTaskNotifications(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, taskId: string): Promise<void> {
    const cursorIdentity = `task:${taskId}`;
    const cursor = this.options.repository.getDeliveryCursor(connection.id, cursorIdentity);
    const notifications = this.options.operations.readTaskNotifications({ projectId: connection.projectId, taskId, afterSequence: cursor });
    for (const notification of notifications.sort((left, right) => left.sequence - right.sequence)) {
      if (isUserVisibleTaskNotification(notification.eventType)) {
        await this.sendTracked(
          connection,
          endpoint.providerChatId,
          this.text(`任务状态：${notification.title}`, `Task status: ${notification.title}`),
          stableIdentity('im_task_notification', `${connection.id}:${taskId}:${notification.sequence}`),
        );
      }
      this.options.repository.setDeliveryCursor(connection.id, cursorIdentity, notification.sequence, this.nowIso());
      await this.options.save();
    }
  }

  private async synchronizeConversationOutput(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, conversationId: string): Promise<void> {
    const chatId = endpoint.providerChatId;
    const cursor = this.options.repository.getDeliveryCursor(connection.id, conversationId);
    const items = await this.options.operations.readConversationOutput({ projectId: connection.projectId, conversationId, afterSequence: cursor });
    const generation = this.pollingGeneration;
    for (const item of items.sort((left, right) => left.sequence - right.sequence)) {
      if (generation !== this.pollingGeneration) return;
      const baseIdentity = stableIdentity('im_delivery', `${connection.id}:${conversationId}:${item.sequence}`);
      if (item.text.trim()) {
        if ([...item.text].length <= wechatLongMessageLimit) {
          await this.sendTracked(connection, chatId, item.text, `${baseIdentity}:text`);
        } else {
          const summary = this.text(`${takeCodePoints(item.text, 2_400)}\n\n完整回复见随附的 Markdown 文件。`, `${takeCodePoints(item.text, 2_400)}\n\nThe full response is in the attached Markdown file.`);
          await this.sendTracked(connection, chatId, summary, `${baseIdentity}:summary`);
          const markdownPath = await this.materializeLongReply(connection, conversationId, item);
          await this.sendTrackedFile(connection, chatId, { id: `${item.id}:full`, displayName: `astra-reply-${item.sequence}.md`, mime: 'text/markdown', localPath: markdownPath }, `${baseIdentity}:markdown`);
        }
      }
      for (const resource of item.resources) {
        await this.sendTrackedFile(connection, chatId, resource, `${baseIdentity}:resource:${resource.id}`);
      }
      if (item.resourceFailures > 0) {
        await this.sendTracked(
          connection,
          chatId,
          this.text(
            `${item.resourceFailures} 个附件因文件校验、访问权限或大小限制无法发送。请在 Astra 桌面端查看详情。`,
            `${item.resourceFailures} attachments could not be sent because of file validation, access permissions, or size limits. See the details in the Astra desktop app.`,
          ),
          `${baseIdentity}:resource-failures`,
        );
      }
      this.options.repository.setDeliveryCursor(connection.id, conversationId, item.sequence, this.nowIso());
      await this.options.save();
    }
    if (items.length > 0) this.notifyChange();
  }

  private async synchronizeConversationInteractions(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, conversationId: string): Promise<void> {
    for (const request of this.options.operations.listPendingRequests({ projectId: connection.projectId, conversationId })) {
      await this.synchronizeServerRequest(connection, endpoint, request);
    }
    const plan = this.options.operations.getPendingPlan({ projectId: connection.projectId, conversationId });
    if (plan) await this.synchronizePlanRequest(connection, endpoint, plan);
  }

  private async synchronizeServerRequest(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, request: AstraConversationServerRequestRecord): Promise<void> {
    const expectedRevision = interactionRevision(request.createdAt);
    const draftKey = interactionDraftKey(connection.id, endpoint.id, request.id);
    const pending = this.pendingTextActions.get(endpoint.id);
    if (pending?.kind === 'request_user_input' && pending.requestId === request.id) return;
    if (pending?.kind === 'approval' && pending.requestId === request.id) return;
    if (request.requestKind === 'request_user_input') {
      const payload = parseJsonRecord(request.payloadJson);
      const parsed = parseCanonicalRequestUserInputQuestions(payload);
      if (!parsed.ok) {
        await this.sendDesktopOnlyNotice(connection, endpoint, request, this.text('微信无法显示这个问题。请在 Astra 桌面端回答。', 'This question cannot be displayed in WeChat. Answer it in the Astra desktop app.'), expectedRevision);
        return;
      }
      if (request.containsSecret || parsed.questions.some((question) => question.isSecret)) {
        await this.sendDesktopOnlyNotice(
          connection,
          endpoint,
          request,
          this.text('这个问题涉及敏感信息，请在 Astra 桌面端回答，不要发送到微信。', 'This question involves sensitive information. Answer it in the Astra desktop app instead of sending it to WeChat.'),
          expectedRevision,
        );
        return;
      }
      const draft = this.interactionDrafts.get(draftKey) ?? { requestId: request.id, answers: {} };
      this.interactionDrafts.set(draftKey, draft);
      const nextQuestionIndex = parsed.questions.findIndex((question) => !draft.answers[question.id]?.length);
      if (nextQuestionIndex < 0) {
        await this.submitRequestUserInput(connection, endpoint, request, draft);
        return;
      }
      if (this.options.repository.hasLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() })) return;
      await this.sendRequestQuestion(connection, endpoint, request, parsed.questions, nextQuestionIndex, draft, expectedRevision);
      return;
    }
    if (this.options.repository.hasLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() })) return;
    if (!connection.remoteApprovalEnabled) {
      await this.sendDesktopOnlyNotice(connection, endpoint, request, this.text('尚未开启远程授权，请在 Astra 桌面端处理此请求。', 'Remote approvals are disabled. Handle this request in the Astra desktop app.'), expectedRevision);
      return;
    }
    const payload = parseJsonRecord(request.payloadJson);
    const detail = approvalDetail(request.requestKind, payload, this.options.redactSensitiveText);
    const canAllow = (request.requestKind === 'command' || request.requestKind === 'file') && approvalDecisionAdvertised(payload, 'accept');
    const limitation =
      request.requestKind === 'permissions' || request.requestKind === 'mcp'
        ? this.text('\n微信暂不支持允许这种请求，若要允许请在 Astra 桌面端处理。', '\nWeChat cannot approve this request type. Use the Astra desktop app to approve it.')
        : '';
    const choices = canAllow ? this.text('\n\n回复「允许」批准一次，或回复「拒绝」拒绝。', '\n\nReply “allow” to approve once, or “deny” to decline.') : this.text('\n\n回复「拒绝」拒绝。', '\n\nReply “deny” to decline.');
    const prompt = this.text(`Astra 等待你允许或拒绝以下操作：\n${detail}${limitation}${choices}`, `Astra is waiting for you to approve or decline this action:\n${detail}${limitation}${choices}`);
    await this.sendTracked(connection, endpoint.providerChatId, prompt, stableIdentity('im_interaction_notice', `${request.id}:${prompt}`));
    this.createCapability(connection, endpoint, 'approval.await_decision', 'server_request', request.id, expectedRevision);
    this.pendingTextActions.set(endpoint.id, { kind: 'approval', conversationId: request.conversationId, requestId: request.id, expectedRevision });
    await this.options.save();
  }

  private async sendRequestQuestion(
    connection: ImConnectionRecord,
    endpoint: ImTrustedEndpointRecord,
    request: AstraConversationServerRequestRecord,
    questions: CanonicalRequestUserInputQuestion[],
    questionIndex: number,
    draft: ImInteractionDraft,
    expectedRevision: number,
  ): Promise<void> {
    const question = questions[questionIndex]!;
    const lines = [`${questionIndex + 1}/${questions.length} · ${question.header}`, question.question];
    const options = question.options;
    if (options === null) {
      lines.push('', this.text('请直接回复你的答案。', 'Reply with your answer.'));
    } else {
      options.forEach((option, optionIndex) => {
        const mark = draft.answers[question.id]?.includes(option.label) ? '✓ ' : '';
        lines.push(`${optionIndex + 1}. ${mark}${option.label}${option.description ? ` — ${option.description}` : ''}`);
      });
      lines.push('', question.multiple ? this.text('请回复选项序号，可回复多个序号并用逗号分隔。', 'Reply with the option numbers, separated by commas.') : this.text('请回复选项序号。', 'Reply with the option number.'));
      if (question.isOther) lines.push(this.text('也可以直接回复文字作为其他答案。', 'You can also reply with text as another answer.'));
    }
    const prompt = lines.join('\n');
    await this.sendTracked(connection, endpoint.providerChatId, prompt, stableIdentity('im_rui_prompt', `${request.id}:${questionIndex}:${[...(draft.answers[question.id] ?? [])].sort().join('|')}:${prompt}`));
    this.createCapability(connection, endpoint, `rui.await_reply.${questionIndex}`, 'server_request', request.id, expectedRevision);
    this.pendingTextActions.set(endpoint.id, { kind: 'request_user_input', conversationId: request.conversationId, requestId: request.id, questionId: question.id, questionIndex });
    await this.options.save();
  }

  private async sendDesktopOnlyNotice(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, request: AstraConversationServerRequestRecord, reason: string, expectedRevision: number): Promise<void> {
    if (this.options.repository.hasLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() })) return;
    await this.sendTracked(connection, endpoint.providerChatId, this.text(`Astra 需要你处理一个请求。${reason}`, `Astra needs your attention on a request. ${reason}`), stableIdentity('im_desktop_notice', request.id));
    this.createCapability(connection, endpoint, 'notice.desktop_only', 'server_request', request.id, expectedRevision, 7 * 24 * 60 * 60 * 1_000);
    await this.options.save();
  }

  private async synchronizePlanRequest(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, plan: AstraConversationPlanActionRecord): Promise<void> {
    const pending = this.pendingTextActions.get(endpoint.id);
    if (pending?.kind === 'plan_refinement' && pending.planId === plan.id) return;
    if (pending?.kind === 'plan_decision' && pending.planId === plan.id) return;
    if (this.options.repository.hasLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: plan.id, now: this.nowIso() })) return;
    const expectedRevision = interactionRevision(plan.updatedAt);
    const prompt = [
      this.text('AI 已完成计划，请选择：', 'The AI has prepared a plan. Choose:'),
      this.text('回复 1 实施计划', 'Reply 1 to implement the plan'),
      this.text('回复 2 提出修改', 'Reply 2 to request changes'),
      this.text('回复 3 暂不实施', 'Reply 3 to not implement yet'),
    ].join('\n');
    await this.sendTracked(connection, endpoint.providerChatId, prompt, stableIdentity('im_plan_prompt', `${plan.id}:${prompt}`));
    this.createCapability(connection, endpoint, 'plan.await_decision', 'plan_action', plan.id, expectedRevision);
    this.pendingTextActions.set(endpoint.id, { kind: 'plan_decision', conversationId: plan.conversationId, planId: plan.id, expectedRevision });
    await this.options.save();
  }

  private async submitRequestUserInput(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, request: AstraConversationServerRequestRecord, draft: ImInteractionDraft, automation = false): Promise<void> {
    await this.options.operations.respondToRequest({
      projectId: connection.projectId,
      conversationId: request.conversationId,
      requestId: request.id,
      response: { type: 'userInput', answers: Object.fromEntries(Object.entries(draft.answers).map(([id, answers]) => [id, { answers }])) },
      operationIdentity: stableIdentity('im_request_response', `${connection.id}:${request.id}:${JSON.stringify(draft.answers)}`),
    });
    this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
    this.interactionDrafts.delete(interactionDraftKey(connection.id, endpoint.id, request.id));
    if (!automation) this.pendingTextActions.delete(endpoint.id);
    await this.sendTracked(connection, endpoint.providerChatId, this.text('回答已发送。', 'Answer sent.'), stableIdentity('im_request_response_ack', request.id));
  }

  private async materializeLongReply(connection: ImConnectionRecord, conversationId: string, item: ImConversationOutboundItem): Promise<string> {
    const configuredRoot = this.options.conversationAttachmentRoot;
    if (!configuredRoot) throw imError('ASTRA_IM_CONVERSATION_ATTACHMENT_ROOT_UNAVAILABLE', '会话附件授权根不可用，已阻止生成长回复附件。', 503);
    const allowedRoot = resolve(configuredRoot);
    const directory = resolve(allowedRoot, 'im-outbound', connection.id, conversationId);
    if (!isPathInside(directory, allowedRoot)) throw imError('ASTRA_IM_ATTACHMENT_PATH_INVALID', '长回复附件路径不在授权根内。', 500);
    await mkdir(directory, { recursive: true });
    const realAllowedRoot = await realpath(allowedRoot);
    const realDirectory = await realpath(directory);
    if (!isPathInside(realDirectory, realAllowedRoot)) throw imError('ASTRA_IM_ATTACHMENT_PATH_INVALID', '长回复目录解析到授权根之外。', 500);
    const path = resolve(realDirectory, `${String(item.sequence).padStart(12, '0')}-${item.id.replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 48)}.md`);
    if (!isPathInside(path, realDirectory)) throw imError('ASTRA_IM_ATTACHMENT_PATH_INVALID', '长回复附件路径身份无效。', 500);
    try {
      await writeFile(path, item.text, { flag: 'wx' });
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
      if ((await readFile(path, 'utf8')) !== item.text) throw imError('ASTRA_IM_LONG_REPLY_INTEGRITY_FAILED', '已有长回复附件与当前 Snapshot V2 正文不一致。', 409);
    }
    const realFile = await realpath(path);
    if (!isPathInside(realFile, realAllowedRoot) || !(await stat(realFile)).isFile()) throw imError('ASTRA_IM_LONG_REPLY_INTEGRITY_FAILED', '长回复附件未通过真实路径或文件身份校验。', 409);
    return realFile;
  }

  private async sendTracked(connection: ImConnectionRecord, chatId: string, text: string, operationIdentity: string): Promise<void> {
    await this.withChatDelivery(chatId, async () => {
      const sender = this.client;
      if (!sender) throw imError('ASTRA_IM_SENDER_UNAVAILABLE', '微信发送器当前不可用。', 503);
      const input = {
        chatIdentitySha256: createHash('sha256').update(chatId).digest('hex'),
        messageSha256: createHash('sha256').update(text).digest('hex'),
        kind: 'text',
      };
      const request = internalWechatCommandRequest({ commandType: telegramCommandTypes.imWechatMessageSend, scopeId: `im.connection.${connection.id}`, operationIdentity, input });
      const parsed = this.options.telegramCommands.parse<typeof input>({ value: request, commandType: telegramCommandTypes.imWechatMessageSend, scopeId: `im.connection.${connection.id}` });
      await this.options.telegramCommands.executeExternal({
        parsed,
        destinationId: 'wechat-send-message',
        resourceId: connection.id,
        children: [telegramChildOperation(parsed.operationIdentity, 'send_message')],
        invoke: async () => {
          const contextToken = this.options.repository.getWechatState(connection.id)?.contextToken ?? null;
          const sent = await sender.sendText({ toUserId: chatId, text, contextToken });
          return { messageId: sent.messageId || null };
        },
      });
    });
  }

  private async sendTrackedFile(connection: ImConnectionRecord, chatId: string, resource: ImConversationOutboundResource, operationIdentity: string): Promise<void> {
    await this.withChatDelivery(chatId, async () => {
      const sender = this.client;
      if (!sender) throw imError('ASTRA_IM_SENDER_UNAVAILABLE', '微信发送器当前不可用。', 503);
      const input = {
        chatIdentitySha256: createHash('sha256').update(chatId).digest('hex'),
        resourceIdentitySha256: createHash('sha256').update(`${resource.id}\0${resource.localPath}`).digest('hex'),
        kind: 'file',
      };
      const request = internalWechatCommandRequest({ commandType: telegramCommandTypes.imWechatMessageSend, scopeId: `im.connection.${connection.id}`, operationIdentity, input });
      const parsed = this.options.telegramCommands.parse<typeof input>({ value: request, commandType: telegramCommandTypes.imWechatMessageSend, scopeId: `im.connection.${connection.id}` });
      await this.options.telegramCommands.executeExternal({
        parsed,
        destinationId: 'wechat-send-file',
        resourceId: connection.id,
        children: [telegramChildOperation(parsed.operationIdentity, 'send_file')],
        invoke: async () => {
          const contextToken = this.options.repository.getWechatState(connection.id)?.contextToken ?? null;
          const sent = await sender.sendMedia({ toUserId: chatId, contextToken, localPath: resource.localPath, displayName: resource.displayName, mime: resource.mime });
          return { messageId: sent.messageId || null };
        },
      });
    });
  }

  private withChatDelivery<T>(chatId: string, deliver: () => Promise<T>): Promise<T> {
    const previous = this.chatDeliveryTails.get(chatId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(deliver);
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.chatDeliveryTails.set(chatId, tail);
    void tail.finally(() => {
      if (this.chatDeliveryTails.get(chatId) === tail) this.chatDeliveryTails.delete(chatId);
    });
    return current;
  }

  private async handleTaskCommand(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, message: WechatInboundMessage, command: WechatParsedCommand, preset: ImTelegramPresetSnapshot, operationIdentity: string): Promise<void> {
    const args = command.rest.split(/\s+/u).filter(Boolean);
    const action = command.name === 'tasks' ? 'list' : (args.shift() ?? '').toLowerCase();
    if (!action) {
      await this.sendTracked(connection, endpoint.providerChatId, taskHelpText(this.options.language?.() ?? 'zh-CN'), `${operationIdentity}:task-help`);
      return;
    }
    const tasks = this.options.operations.listTasks(connection.projectId);
    if (action === 'list') {
      const rawPage = args.shift();
      if (args.length > 0) throw imError('ASTRA_IM_TASK_PAGE_INVALID', '用法：/tasks [页码]', 400);
      const page = parseTaskPage(rawPage);
      await this.sendTracked(connection, endpoint.providerChatId, this.taskListText(connection, page), `${operationIdentity}:tasks`);
      return;
    }
    if (action === 'create') {
      const title = args.join(' ').trim();
      if (!title) throw imError('ASTRA_IM_TASK_TITLE_REQUIRED', '用法：/task create <标题>', 400);
      const attachments = await this.downloadAttachments(connection, message, operationIdentity, 'task');
      const task = await this.options.operations.createTask({ projectId: connection.projectId, title, attachments, operationIdentity });
      await this.sendTracked(connection, endpoint.providerChatId, this.taskDetailText(connection, task, this.text('任务已创建。', 'Task created.')), `${operationIdentity}:task-created`);
      return;
    }
    if (!['show', 'detail', 'edit', 'status', 'push-current', 'push', 'run', 'pause', 'continue', 'cancel'].includes(action)) {
      throw imError('ASTRA_IM_TASK_COMMAND_UNSUPPORTED', '不支持该任务命令。发送 /task 查看用法。', 400);
    }
    const taskRef = args.shift();
    const task = tasks.find((candidate) => candidate.id === taskRef || candidate.taskCode.toLowerCase() === taskRef?.toLowerCase());
    if (!task) throw imError('ASTRA_IM_TASK_NOT_FOUND', '未在绑定项目中找到该任务。', 404);
    if (action === 'show' || action === 'detail') {
      await this.sendTracked(connection, endpoint.providerChatId, this.taskDetailText(connection, task), `${operationIdentity}:task-detail`);
      return;
    }
    if (action === 'edit') {
      const field = args.shift();
      if (field !== 'title' && field !== 'description') throw imError('ASTRA_IM_TASK_EDIT_FIELD_INVALID', '用法：/task edit <任务> title|description <内容>', 400);
      const value = args.join(' ').trim();
      if (!value) throw imError('ASTRA_IM_TASK_EDIT_VALUE_REQUIRED', '任务编辑内容不能为空。', 400);
      const attachments = await this.downloadAttachments(connection, message, operationIdentity, 'task');
      const updated = await this.options.operations.updateTask({ task, field, value, attachments, operationIdentity });
      await this.sendTracked(connection, endpoint.providerChatId, this.text(`已更新 ${updated.taskCode}。`, `Updated ${updated.taskCode}.`), `${operationIdentity}:task-updated`);
      return;
    }
    if (action === 'status') {
      const managementStatus = args.shift();
      if (!managementStatus) throw imError('ASTRA_IM_TASK_STATUS_REQUIRED', '用法：/task status <任务> <项目状态>', 400);
      const updated = await this.options.operations.updateTaskStatus({ task, managementStatus, operationIdentity });
      await this.sendTracked(
        connection,
        endpoint.providerChatId,
        this.text(`${updated.taskCode} 已更新为${this.taskStatusLabel(connection.projectId, updated.managementStatus)}。`, `${updated.taskCode} updated to ${this.taskStatusLabel(connection.projectId, updated.managementStatus)}.`),
        `${operationIdentity}:task-status`,
      );
      return;
    }
    if (action === 'push-current') {
      const content = args.join(' ').trim() || `请处理任务 ${task.taskCode}：${task.title}`;
      await this.pushTaskToCurrentConversation(connection, endpoint, task, operationIdentity, content);
      await this.sendTracked(connection, endpoint.providerChatId, this.text(`已把 ${task.taskCode} 发送到当前对话。`, `Sent ${task.taskCode} to the current conversation.`), `${operationIdentity}:task-pushed-current`);
      return;
    }
    if (action === 'push') {
      const content = args.join(' ').trim() || `请处理任务 ${task.taskCode}：${task.title}`;
      await this.pushTaskToNewConversation(connection, endpoint, task, preset, operationIdentity, content);
      await this.sendTracked(
        connection,
        endpoint.providerChatId,
        this.text(`已把 ${task.taskCode} 发送到新对话，后续消息将在此继续。`, `Sent ${task.taskCode} to a new conversation. Future messages will continue there.`),
        `${operationIdentity}:task-pushed`,
      );
      return;
    }
    if (action === 'run' || action === 'pause' || action === 'continue' || action === 'cancel') {
      const updated = await this.options.operations.controlTask({ task, action, operationIdentity });
      await this.sendTracked(
        connection,
        endpoint.providerChatId,
        this.text(
          `${updated.taskCode} 运行状态：${formatTaskRuntimeStatus(this.options.language?.() ?? 'zh-CN', updated.status)}`,
          `${updated.taskCode} run status: ${formatTaskRuntimeStatus(this.options.language?.() ?? 'zh-CN', updated.status)}`,
        ),
        `${operationIdentity}:task-control`,
      );
    }
  }

  private taskListText(connection: ImConnectionRecord, page: number): string {
    const statuses = this.options.operations.listTaskManagementStatuses(connection.projectId);
    const terminal = new Set(statuses.filter((status) => status.terminal).map((status) => status.id));
    const tasks = this.options.operations
      .listTasks(connection.projectId)
      .filter((task) => !terminal.has(task.managementStatus))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    if (tasks.length === 0) return this.text('此项目没有未完成任务。', 'This project has no unfinished tasks.');
    const totalPages = Math.max(1, Math.ceil(tasks.length / wechatTaskPageSize));
    if (page > totalPages) throw imError('ASTRA_IM_TASK_PAGE_OUT_OF_RANGE', `页码超出范围，共 ${totalPages} 页。`, 400);
    const slice = tasks.slice((page - 1) * wechatTaskPageSize, page * wechatTaskPageSize);
    const lines = slice.map((task, index) => `${(page - 1) * wechatTaskPageSize + index + 1}. ${task.taskCode} · ${compactTaskTitle(task.title)} · ${this.taskStatusLabel(connection.projectId, task.managementStatus)}`);
    return [
      this.text(`未完成任务（第 ${page}/${totalPages} 页，共 ${tasks.length} 个）`, `Unfinished tasks (page ${page}/${totalPages}, ${tasks.length} total)`),
      '',
      ...lines,
      '',
      this.text('发送 /task show <任务编号> 查看详情，/task push <任务编号> 发送到新对话。', 'Send /task show <code> for details or /task push <code> to send it to a new conversation.'),
      ...(page < totalPages ? [this.text(`发送 /tasks ${page + 1} 查看下一页。`, `Send /tasks ${page + 1} to see the next page.`)] : []),
    ].join('\n');
  }

  private taskDetailText(connection: ImConnectionRecord, task: AstraTaskRecord, notice?: string): string {
    return [
      ...(notice ? [`✓ ${notice}`, ''] : []),
      `${task.taskCode} · ${task.title}`,
      this.text(`任务状态：${this.taskStatusLabel(connection.projectId, task.managementStatus)}`, `Task status: ${this.taskStatusLabel(connection.projectId, task.managementStatus)}`),
      this.text(`运行状态：${formatTaskRuntimeStatus(this.options.language?.() ?? 'zh-CN', task.status)}`, `Run status: ${formatTaskRuntimeStatus(this.options.language?.() ?? 'zh-CN', task.status)}`),
      this.text(`类型 / 优先级：${task.taskType} / ${task.priority}`, `Type / priority: ${task.taskType} / ${task.priority}`),
      task.description ? this.text(`描述：${task.description}`, `Description: ${task.description}`) : this.text('描述：未填写', 'Description: not provided'),
      '',
      this.text('可用命令：/task edit、/task status、/task push、/task run|pause|continue|cancel。', 'Available: /task edit, /task status, /task push, /task run|pause|continue|cancel.'),
    ].join('\n');
  }

  private taskStatusLabel(projectId: string, statusId: string): string {
    const language = this.options.language?.() ?? 'zh-CN';
    const status = this.options.operations.listTaskManagementStatuses(projectId).find((candidate) => candidate.id === statusId);
    return status ? taskManagementStatusLabel(language, status) : formatTaskManagementStatus(language, statusId);
  }

  private async pushTaskToCurrentConversation(
    connection: ImConnectionRecord,
    endpoint: ImTrustedEndpointRecord,
    task: AstraTaskRecord,
    operationIdentity: string,
    content = `请处理任务 ${task.taskCode}：${task.title}`,
  ): Promise<AstraTaskRecord> {
    const current = this.options.repository.getBinding(connection.id, endpoint.id);
    const conversation = current ? this.options.operations.listConversations(connection.projectId).find((candidate) => candidate.id === current.conversationId && !candidate.archived) : undefined;
    if (!conversation) throw imError('ASTRA_IM_CONVERSATION_UNAVAILABLE', '当前没有可用的绑定会话。请先推送到新会话，或用 /conversations 选择历史会话。', 409);
    if (conversation.workItemId !== task.id) throw imError('ASTRA_IM_TASK_CONVERSATION_MISMATCH', '当前会话不属于该任务。请使用 /task push 发送到新对话。', 409);
    return this.pushTaskToExistingConversation(connection, endpoint, task, conversation.id, operationIdentity, content);
  }

  private async pushTaskToExistingConversation(
    connection: ImConnectionRecord,
    endpoint: ImTrustedEndpointRecord,
    task: AstraTaskRecord,
    conversationId: string,
    operationIdentity: string,
    content = `请处理任务 ${task.taskCode}：${task.title}`,
  ): Promise<AstraTaskRecord> {
    const conversation = this.options.operations
      .listConversations(connection.projectId)
      .find((candidate) => candidate.id === conversationId && candidate.projectId === connection.projectId && candidate.workItemId === task.id && !candidate.archived);
    if (!conversation) throw imError('ASTRA_IM_TASK_CONVERSATION_UNAVAILABLE', '所选会话已不可用或不属于该任务。', 409);
    await this.options.operations.sendConversationMessage({
      projectId: connection.projectId,
      conversationId: conversation.id,
      content,
      attachments: this.options.operations.readTaskAttachments(task),
      delivery: 'queue',
      ...(connection.modelRef ? { model: connection.modelRef } : {}),
      operationIdentity,
    });
    const latestTaskEvent = this.options.operations.readTaskNotifications({ projectId: connection.projectId, taskId: task.id, afterSequence: 0 }).at(-1);
    this.options.repository.setDeliveryCursor(connection.id, `task:${task.id}`, latestTaskEvent?.sequence ?? 0, this.nowIso());
    this.options.repository.setBinding({ connectionId: connection.id, endpointId: endpoint.id, conversationId: conversation.id, taskId: conversation.workItemId, now: this.nowIso() });
    return this.options.operations.getTask(task.id) ?? task;
  }

  private async pushTaskToNewConversation(
    connection: ImConnectionRecord,
    endpoint: ImTrustedEndpointRecord,
    task: AstraTaskRecord,
    preset: ImTelegramPresetSnapshot,
    operationIdentity: string,
    content = `请处理任务 ${task.taskCode}：${task.title}`,
  ): Promise<AstraTaskRecord> {
    const pushed = await this.options.operations.pushTask({ task, content: applyPresetPrompt(preset, content), preset, operationIdentity });
    const latestTaskEvent = this.options.operations.readTaskNotifications({ projectId: connection.projectId, taskId: task.id, afterSequence: 0 }).at(-1);
    this.options.repository.setDeliveryCursor(connection.id, `task:${task.id}`, latestTaskEvent?.sequence ?? 0, this.nowIso());
    this.options.repository.setBinding({ connectionId: connection.id, endpointId: endpoint.id, conversationId: pushed.conversationId, taskId: task.id, now: this.nowIso() });
    return this.options.operations.getTask(task.id) ?? task;
  }

  private async downloadAttachments(connection: ImConnectionRecord, message: WechatInboundMessage, operationIdentity: string, purpose: 'conversation' | 'task' = 'conversation'): Promise<ImDownloadedAttachment[]> {
    const mediaItems = message.items.filter((item): item is { kind: WechatMediaRef['kind']; media: WechatMediaRef; text: null; voiceText: null } => item.media !== null && item.kind !== 'voice');
    if (mediaItems.length > imAttachmentLimits.maximumFilesPerIntent) throw imError('ASTRA_IM_ATTACHMENT_COUNT_EXCEEDED', `单次最多接收 ${imAttachmentLimits.maximumFilesPerIntent} 个附件。`, 413);
    if (mediaItems.reduce((sum, item) => sum + (item.media.fileSize ?? 0), 0) > imAttachmentLimits.maximumIntentBytes) throw imError('ASTRA_IM_ATTACHMENT_TOTAL_EXCEEDED', '单次附件总量不能超过 100 MiB。', 413);
    if (mediaItems.length === 0) return [];
    const configuredRoot = purpose === 'task' ? this.options.taskAttachmentRoot : this.options.conversationAttachmentRoot;
    if (!configuredRoot) throw imError('ASTRA_IM_ATTACHMENT_ROOT_UNAVAILABLE', 'Astra 附件授权根不可用，已阻止接收微信附件。', 503);
    const state = this.options.repository.getWechatState(connection.id);
    const cdnBaseUrl = state?.cdnBaseUrl || this.options.cdnBaseUrl || WECHAT_CDN_BASE_URL;
    const allowedRoot = resolve(configuredRoot);
    const intentRoot = resolve(allowedRoot, 'im-inbound', connection.id, stableIdentity('intent', operationIdentity));
    if (!isPathInside(intentRoot, allowedRoot)) throw imError('ASTRA_IM_ATTACHMENT_PATH_INVALID', '附件存储路径不在 Astra 授权根内。', 500);
    await mkdir(intentRoot, { recursive: true });
    const realAllowedRoot = await realpath(allowedRoot);
    const realIntentRoot = await realpath(intentRoot);
    if (!isPathInside(realIntentRoot, realAllowedRoot)) throw imError('ASTRA_IM_ATTACHMENT_PATH_INVALID', '附件目录解析到 Astra 授权根之外。', 500);
    const downloaded: ImDownloadedAttachment[] = [];
    let total = 0;
    for (let index = 0; index < mediaItems.length; index += 1) {
      const item = mediaItems[index]!;
      if (item.media.fileSize !== null && item.media.fileSize > imAttachmentLimits.maximumFileBytes) throw imError('ASTRA_IM_ATTACHMENT_TOO_LARGE', '单文件不能超过 20 MiB。', 413);
      const bytes = await downloadWechatMedia({ media: item.media, cdnBaseUrl, maximumBytes: imAttachmentLimits.maximumFileBytes, fetch: this.options.fetch });
      total += bytes.byteLength;
      if (total > imAttachmentLimits.maximumIntentBytes) throw imError('ASTRA_IM_ATTACHMENT_TOTAL_EXCEEDED', '单次附件总量不能超过 100 MiB。', 413);
      const identity = item.media.fullUrl ?? item.media.encryptQueryParam ?? `${message.id}:${index}`;
      const mime = sniffWechatMime(bytes, item.kind, item.media.fileName);
      const safeName = safeWechatAttachmentName(item.kind, item.media.fileName, stableIdentity('file', identity).slice(-12), mime);
      const localPath = resolve(realIntentRoot, safeName);
      if (!isPathInside(localPath, realIntentRoot)) throw imError('ASTRA_IM_ATTACHMENT_PATH_INVALID', '附件文件名未通过路径身份校验。', 400);
      try {
        await writeFile(localPath, bytes, { flag: 'wx' });
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
        const existing = await readFile(localPath);
        if (!sameBytes(existing, bytes)) throw imError('ASTRA_IM_ATTACHMENT_INTEGRITY_FAILED', '恢复中的附件与已下载文件身份不一致。', 409);
      }
      const realFile = await realpath(localPath);
      const fileStat = await stat(realFile);
      if (!isPathInside(realFile, realAllowedRoot) || !fileStat.isFile() || fileStat.size !== bytes.byteLength) throw imError('ASTRA_IM_ATTACHMENT_INTEGRITY_FAILED', '附件未通过真实路径、类型或实际大小校验。', 409);
      downloaded.push({ name: safeName, mime, size: bytes.byteLength, localPath: realFile });
    }
    return downloaded;
  }

  private bindPreset(projectId: string, ref: ImAgentPresetRef): ImAgentPresetRef {
    if (ref.kind === 'astra_default') return ref;
    let employee: DigitalEmployeeRecord;
    try {
      employee = this.options.digitalEmployees.ensureProjectEmployee(projectId, ref.digitalEmployeeId);
    } catch (error) {
      if (errorCode(error) === 'ASTRA_DIGITAL_EMPLOYEE_GLOBAL_UNAVAILABLE') {
        throw imError('ASTRA_IM_AGENT_PRESET_UNAVAILABLE', '所选数字员工不可用或不属于该项目，请在 Astra 桌面端重新选择。', 409);
      }
      throw error;
    }
    if (!employee.enabled || employee.projectId !== projectId) {
      throw imError('ASTRA_IM_AGENT_PRESET_UNAVAILABLE', '绑定的数字员工已停用、删除或不属于该项目，请在 Astra 桌面端重新选择。', 409);
    }
    return { kind: 'digital_employee', digitalEmployeeId: employee.id };
  }

  private resolvePreset(connection: ImConnectionRecord): ImTelegramPresetSnapshot {
    const ref = connection.agentPreset;
    const preset: ImTelegramPresetSnapshot = {
      ref,
      name: this.text('使用 Astra 默认配置', 'Use Astra defaults'),
      agentKind: isImModelAgentKind(connection.modelAgentKind) ? connection.modelAgentKind : 'codex',
      model: connection.modelRef,
      reasoningEffort: null,
      permissionMode: 'auto',
      workMode: 'default',
      prompt: '',
      skillId: null,
      pluginReferences: [],
    };
    if (ref.kind === 'astra_default') return preset;
    const employee = this.options.digitalEmployees.getById(ref.digitalEmployeeId);
    if (!employee || employee.projectId !== connection.projectId || !employee.enabled) {
      this.options.repository.markPresetUnavailable(connection.id, this.nowIso());
      throw imError('ASTRA_IM_AGENT_PRESET_UNAVAILABLE', '绑定的数字员工已停用、删除或不属于该项目，请在 Astra 桌面端重新选择。', 409);
    }
    return { ...preset, name: employee.name, prompt: employee.prompt };
  }

  private toConnectionSnapshot(record: ImConnectionRecord): ImConnectionSnapshot | null {
    const project = this.options.projects.getById(record.projectId);
    if (!project) return null;
    let presetName = this.text('使用 Astra 默认配置', 'Use Astra defaults');
    if (record.agentPreset.kind === 'digital_employee') presetName = this.options.digitalEmployees.getById(record.agentPreset.digitalEmployeeId)?.name ?? this.text('数字员工不可用', 'Digital employee unavailable');
    const endpoint = this.options.repository.getTrustedEndpoint(record.id);
    return {
      id: record.id,
      channelId: 'wechat',
      projectId: project.id,
      projectName: project.name,
      agentPreset: record.agentPreset,
      agentPresetName: presetName,
      modelRef: record.modelRef,
      automationPush: wechatAutomationScope(this.options.automations, this.options.repository, record).settings(),
      remoteApprovalEnabled: record.remoteApprovalEnabled,
      state: record.state,
      bot: { idMasked: maskProviderId(record.botId), username: record.botUsername, displayName: record.botDisplayName },
      trustedEndpoint: endpoint
        ? { id: endpoint.id, providerUserIdMasked: maskProviderId(endpoint.providerUserId), providerChatIdMasked: maskProviderId(endpoint.providerChatId), displayName: endpoint.displayName, pairedAt: endpoint.pairedAt }
        : null,
      health: this.health(record),
      revision: record.revision,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private health(record: ImConnectionRecord): ImConnectionHealth {
    const polling = this.pollingActive && this.activeConnectionId === record.id;
    const tokenValidated = Boolean(record.tokenValidatedAt);
    const recent = Boolean(record.lastSuccessfulPollAt && this.options.now().getTime() - Date.parse(record.lastSuccessfulPollAt) <= onlinePollWindowMs);
    const online = record.state === 'active' && tokenValidated && polling && recent;
    const reason =
      record.state === 'reconfiguration_required'
        ? (record.lastError ?? this.text('微信连接需要重新扫码接入。', 'The WeChat connection must be reconnected by scanning again.'))
        : online
          ? this.text('微信连接正常，最近 90 秒内收到过服务响应。', 'The WeChat connection is active and the service responded within the last 90 seconds.')
          : !tokenValidated
            ? this.text('微信登录凭据尚未验证。', 'The WeChat login credential has not been verified.')
            : !polling
              ? this.text('尚未开始接收微信消息。', 'Astra is not receiving WeChat messages yet.')
              : this.text('最近 90 秒未收到微信的响应。', 'WeChat has not responded in the last 90 seconds.');
    return { online, tokenValidated, polling, lastCheckedAt: record.lastCheckedAt, lastSuccessfulPollAt: record.lastSuccessfulPollAt, lastError: record.lastError, reason };
  }

  private createCapability(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, actionKind: string, targetKind: string, targetId: string, expectedRevision: number | null, lifetimeMs = interactionLifetimeMs): void {
    const token = randomBytes(24).toString('base64url');
    const now = this.options.now();
    this.options.repository.createActionCapability({
      connectionId: connection.id,
      endpointId: endpoint.id,
      tokenHash: hashSecret(token),
      actionKind,
      targetKind,
      targetId,
      expectedRevision,
      expiresAt: new Date(now.getTime() + lifetimeMs).toISOString(),
      now: now.toISOString(),
    });
  }

  private requireConnection(id: string): ImConnectionRecord {
    const connection = this.options.repository.getConnection(id);
    if (!connection) throw imError('ASTRA_IM_CONNECTION_NOT_FOUND', 'IM 连接不存在。', 404);
    return connection;
  }

  private requireSnapshot(connection: ImConnectionRecord): ImConnectionSnapshot {
    const snapshot = this.toConnectionSnapshot(connection);
    if (!snapshot) throw imError('ASTRA_IM_PROJECT_NOT_FOUND', '绑定项目不存在。', 409);
    return snapshot;
  }

  private requireBinding(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord) {
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    if (!binding) throw imError('ASTRA_IM_CONVERSATION_NOT_SELECTED', '当前没有绑定会话。发送普通消息创建新会话，或用 /conversations 选择历史会话。', 409);
    return binding;
  }

  private readToken(connectionId: string): Promise<string | undefined> {
    return this.options.secretStore.getSecret(imWechatTokenAccount(connectionId));
  }

  private nowIso(): string {
    return this.options.now().toISOString();
  }
}

export function imWechatTokenAccount(connectionId: string): string {
  return `im.connection.${connectionId}.wechat.bottoken`;
}

export function internalWechatCommandRequest<TInput extends object>(input: { commandType: (typeof telegramCommandTypes)[keyof typeof telegramCommandTypes]; scopeId: string; operationIdentity: string; input: TInput }) {
  const inputSha256 = createHash('sha256').update(canonicalCommandInputJson(input.input)).digest('hex');
  const commandId = stableIdentity('command_im_wechat', `${input.commandType}:${input.operationIdentity}`);
  return {
    command: {
      schemaGeneration: commandEnvelopeSchemaGeneration,
      commandId,
      commandType: input.commandType,
      actor: { kind: 'system' as const, id: 'wechat-im-bridge' },
      scope: { kind: 'settings' as const, id: input.scopeId },
      expectedRevision: null,
      idempotencyKey: `${input.commandType}:${input.operationIdentity}`,
      issuedAt: '2000-01-01T00:00:00.000Z',
      payload: { operationIdentity: input.operationIdentity, inputSha256 },
    },
    input: input.input,
  };
}

function inboundText(message: WechatInboundMessage): string {
  const parts: string[] = [];
  for (const item of message.items) {
    if (item.kind === 'text' && item.text) parts.push(item.text);
    else if (item.kind === 'voice' && item.voiceText) parts.push(item.voiceText);
  }
  return parts.join('\n');
}

function parseImCommand(text: string): WechatParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const [raw = '', ...parts] = trimmed.split(/\s+/u);
  const name = raw.slice(1).split('@')[0]?.toLowerCase();
  if (!name || !['start', 'help', 'new', 'conversations', 'steer', 'stop', 'continue', 'tasks', 'task', 'project', 'model'].includes(name)) throw imError('ASTRA_IM_COMMAND_UNSUPPORTED', '未知 IM 命令。发送 /help 查看可用命令。', 400);
  return { name: name as WechatParsedCommand['name'], rest: parts.join(' ').trim() };
}

function helpText(language: UserFacingErrorLanguage): string {
  return [
    imText(language, 'Astra 微信助手帮助', 'Astra WeChat bot help'),
    '',
    imText(language, '直接发送文字、图片或文件即可与 AI 对话；回复会发送到这个聊天。', 'Send text, images, or files to chat with the AI. Replies are sent back here.'),
    '',
    imText(language, '对话', 'Conversations'),
    imText(language, '/start — 查看连接和当前对话', '/start — Show the connection and current conversation'),
    imText(language, '/new [消息] — 开始新对话', '/new [message] — Start a new conversation'),
    imText(language, '/conversations — 切换项目对话', '/conversations — Switch project conversations'),
    imText(language, '/project [序号] — 查看或切换绑定项目', '/project [number] — Show or switch the bound project'),
    imText(language, '/model [序号|default] — 查看或切换模型', '/model [number|default] — Show or switch the model'),
    imText(language, '/steer <消息> — 补充当前请求', '/steer <message> — Add instructions to the current request'),
    imText(language, '/stop — 停止当前处理', '/stop — Stop the current work'),
    imText(language, '/continue — 检查并恢复当前对话', '/continue — Check and restore the current conversation'),
    '',
    imText(language, '自动化', 'Automations'),
    imText(language, '引用自动化消息或发送「#编号 指令」继续执行。只有一个待回答问题时可直接回复。', 'Quote an automation message or send #code and instructions. Reply directly to a single pending question.'),
    '',
    imText(language, '任务', 'Tasks'),
    imText(language, '/tasks [页码] — 查看未完成任务', '/tasks [page] — Browse unfinished tasks'),
    imText(language, '/task — 查看任务命令', '/task — Show task commands'),
  ].join('\n');
}

function taskHelpText(language: UserFacingErrorLanguage): string {
  return [
    imText(language, '任务命令', 'Task commands'),
    imText(language, '/tasks [页码] — 查看未完成任务', '/tasks [page] — Browse unfinished tasks'),
    imText(language, '/task show <任务>', '/task show <task>'),
    imText(language, '/task create <标题>', '/task create <title>'),
    imText(language, '/task edit <任务> title|description <内容>', '/task edit <task> title|description <content>'),
    imText(language, '/task status <任务> <项目状态>', '/task status <task> <project-status>'),
    imText(language, '/task push <任务> [说明] — 发送到新对话', '/task push <task> [instructions] — Send to a new conversation'),
    imText(language, '/task push-current <任务> [说明] — 继续当前任务对话', '/task push-current <task> [instructions] — Continue the current task conversation'),
    imText(language, '/task run|pause|continue|cancel <任务>', '/task run|pause|continue|cancel <task>'),
  ].join('\n');
}

function parseTaskPage(value: string | undefined): number {
  if (!value) return 1;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function compactTaskTitle(value: string, maxLength = 36): string {
  const chars = [...value.trim()];
  return chars.length <= maxLength ? chars.join('') : `${chars.slice(0, maxLength - 1).join('')}…`;
}

function compactConversationTitle(language: UserFacingErrorLanguage, value: string): string {
  return compactTaskTitle(value.trim() || imText(language, '未命名对话', 'Untitled conversation'), 24);
}

function taskManagementStatusLabel(language: UserFacingErrorLanguage, status: { id: string; label: string | null }): string {
  return status.label?.trim() || formatTaskManagementStatusLabel({ id: status.id, label: null }, language === 'zh-CN' ? 'zh-CN' : 'en-US');
}

function formatTaskManagementStatus(language: UserFacingErrorLanguage, status: string): string {
  return formatTaskManagementStatusLabel({ id: status, label: null }, language === 'zh-CN' ? 'zh-CN' : 'en-US');
}

function formatTaskRuntimeStatus(language: UserFacingErrorLanguage, status: AstraTaskRecord['status']): string {
  const labels: Record<AstraTaskRecord['status'], [string, string]> = {
    draft: ['草稿', 'Draft'],
    ready: ['待开始', 'Ready'],
    running: ['运行中', 'Running'],
    paused: ['已暂停', 'Paused'],
    waiting_confirmation: ['等待确认', 'Waiting for confirmation'],
    completed: ['已完成', 'Completed'],
    failed: ['失败', 'Failed'],
    cancelled: ['已取消', 'Cancelled'],
  };
  const label = labels[status] ?? [status, status];
  return imText(language, label[0], label[1]);
}

function applyPresetPrompt(preset: ImTelegramPresetSnapshot, content: string): string {
  if (!preset.prompt.trim()) return content;
  return ['<agent-preset>', `名称：${preset.name}`, preset.prompt.trim(), '</agent-preset>', '', content].join('\n');
}

function parseApprovalDecision(text: string): 'accept' | 'decline' | null {
  const normalized = text.trim().toLowerCase();
  if (['允许', '允许一次', '同意', '批准', 'allow', 'allow once', 'approve', 'yes', '1'].includes(normalized)) return 'accept';
  if (['拒绝', '不允许', '不同意', 'deny', 'decline', 'no', '2'].includes(normalized)) return 'decline';
  return null;
}

function parsePlanDecision(text: string): 'implement' | 'refine' | 'dismiss' | null {
  const normalized = text.trim().toLowerCase();
  if (['1', '实施', '实施计划', 'implement', 'yes'].includes(normalized)) return 'implement';
  if (['2', '修改', '提出修改', 'refine', 'changes', 'change'].includes(normalized)) return 'refine';
  if (['3', '暂不实施', 'dismiss', 'no'].includes(normalized)) return 'dismiss';
  return null;
}

function parseQuestionAnswer(question: CanonicalRequestUserInputQuestion, text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) throw imError('ASTRA_IM_ANSWER_REQUIRED', '答案不能为空。', 400);
  if (question.options === null) return [trimmed];
  const tokens = trimmed.split(/[\s,，、]+/u).filter(Boolean);
  const selected: string[] = [];
  let mapped = tokens.length > 0;
  for (const token of tokens) {
    const optionIndex = Number(token);
    if (Number.isSafeInteger(optionIndex) && optionIndex >= 1 && optionIndex <= question.options.length) {
      selected.push(question.options[optionIndex - 1]!.label);
      continue;
    }
    const byLabel = question.options.find((option) => option.label.toLowerCase() === token.toLowerCase());
    if (byLabel) {
      selected.push(byLabel.label);
      continue;
    }
    mapped = false;
    break;
  }
  if (!mapped) {
    if (question.isOther) return [trimmed];
    throw imError('ASTRA_IM_ANSWER_CHOICE_INVALID', `请回复 1 到 ${question.options.length} 之间的选项序号。`, 400);
  }
  const unique = [...new Set(selected)];
  if (!question.multiple && unique.length > 1) throw imError('ASTRA_IM_ANSWER_CHOICE_INVALID', '此题只能选择一个选项。', 400);
  return unique;
}

function approvalActionQuestionIndex(actionKind: string): string {
  return actionKind.slice('rui.await_reply.'.length);
}

function approvalDecisionAdvertised(payload: Record<string, unknown>, decision: 'accept' | 'decline'): boolean {
  const advertised = Array.isArray(payload.availableDecisions)
    ? payload.availableDecisions.flatMap((entry) => {
        if (typeof entry === 'string') return [entry];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
        const record = entry as Record<string, unknown>;
        return [record.decision, record.id, record.value, record.name].filter((value): value is string => typeof value === 'string');
      })
    : [];
  return advertised.includes(decision);
}

function approvalDetail(requestKind: string, payload: Record<string, unknown>, redactor: (value: string) => { text: string }): string {
  const selected = ['command', 'cwd', 'path', 'reason', 'title'].flatMap((key) => (typeof payload[key] === 'string' ? [`${key}: ${String(payload[key])}`] : []));
  const raw = selected.length ? selected.join('\n') : `${requestKind} 请求 ${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 12)}`;
  return redactor(raw).text.slice(0, 1_500);
}

function interactionRevision(value: string): number {
  return Number.parseInt(createHash('sha256').update(value).digest('hex').slice(0, 12), 16);
}

function interactionDraftKey(connectionId: string, endpointId: string, requestId: string): string {
  return `${connectionId}\0${endpointId}\0${requestId}`;
}

function parseJsonRecord(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function hashSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function maskProviderId(value: string): string {
  const compact = value.replace(/\s+/gu, '');
  if (compact.length <= 8) return `${compact.slice(0, 2)}…${compact.slice(-2)}`;
  return `${compact.slice(0, 4)}…${compact.slice(-4)}`;
}

function safeWechatAttachmentName(kind: WechatMediaRef['kind'], originalName: string | null, identitySuffix: string, mime: string): string {
  const supplied = originalName
    ? [...basename(originalName)]
        .map((character) => (character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || character === '/' || character === '\\' || character === ':' ? '_' : character))
        .join('')
        .trim()
    : '';
  const suppliedExtension = extname(supplied).slice(0, 16);
  const extension = suppliedExtension || extensionForMime(mime);
  const stem = supplied ? supplied.slice(0, Math.max(1, supplied.length - suppliedExtension.length)).slice(0, 80) : `${kind}-${identitySuffix}`;
  return `${identitySuffix}-${stem || kind}${extension}`;
}

function extensionForMime(mime: string): string {
  const map: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
    'text/plain': '.txt',
    'text/markdown': '.md',
    'application/zip': '.zip',
    'video/mp4': '.mp4',
    'audio/silk': '.silk',
  };
  return map[mime] ?? '.bin';
}

function sniffWechatMime(bytes: Uint8Array, kind: WechatMediaRef['kind'], fileName: string | null): string {
  const starts = (...prefix: number[]) => prefix.every((value, index) => bytes[index] === value);
  const jpeg = starts(0xff, 0xd8, 0xff);
  const png = starts(0x89, 0x50, 0x4e, 0x47);
  const gif = bytes.length >= 6 && String.fromCharCode(...bytes.slice(0, 4)) === 'GIF8';
  const webp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
  if (jpeg) return 'image/jpeg';
  if (png) return 'image/png';
  if (gif) return 'image/gif';
  if (webp) return 'image/webp';
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 12)).includes('ftyp')) return 'video/mp4';
  if (bytes.length < 4_096 && !bytes.some((byte) => byte === 0)) return 'text/plain';
  const extension = fileName ? extname(fileName).toLowerCase() : '';
  if (extension === '.png') return 'image/png';
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg';
  if (extension === '.gif') return 'image/gif';
  if (extension === '.pdf') return 'application/pdf';
  if (extension === '.md') return 'text/markdown';
  if (extension === '.zip') return 'application/zip';
  if (kind === 'image') return 'image/jpeg';
  if (kind === 'video') return 'video/mp4';
  if (kind === 'voice') return 'audio/silk';
  return 'application/octet-stream';
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

function isPathInside(candidate: string, root: string): boolean {
  const relativePath = relative(resolve(root), resolve(candidate));
  return Boolean(relativePath) && !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

function takeCodePoints(value: string, maximum: number): string {
  const chars = [...value];
  return chars.length <= maximum ? value : `${chars.slice(0, maximum).join('')}…`;
}

function isUserVisibleTaskNotification(eventType: string): boolean {
  return ['task.started', 'task.completed', 'task.failed', 'task.cancelled', 'task.waiting_confirmation', 'task.status_changed'].includes(eventType);
}

function boundedError(error: unknown, redactor: (value: string) => { text: string }): string {
  return redactor(error instanceof Error ? error.message : String(error)).text.slice(0, 2_048);
}

function isImModelAgentKind(value: string | null | undefined): value is ImModelAgentKind {
  return value === 'codex' || value === 'pi' || value === 'copilot' || value === 'antigravity' || value === 'codebuddy' || value === 'doubao';
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string' ? String((error as { code: string }).code).slice(0, 128) : 'ASTRA_IM_UPDATE_FAILED';
}

function userVisibleError(error: unknown, language: UserFacingErrorLanguage): string {
  return describeUserFacingError(error, language).message;
}

function imText(language: UserFacingErrorLanguage, zh: string, en: string): string {
  return language === 'zh-CN' ? zh : en;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const timer = setTimeout(resolvePromise, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
