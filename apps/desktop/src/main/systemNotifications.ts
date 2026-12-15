import { formatTaskDeadline, type TaskReminder } from '@astra/shared';
import { describeUserFacingError, type UserFacingErrorLanguage } from '@astra/shared';

export interface AstraRealtimeEvent {
  type: string;
  payload?: Record<string, unknown>;
}

export interface AstraSystemNotificationPayload {
  messageThreadId?: string;
  /** 任务提醒点击使用任务身份或打开汇总列表。 */
  taskId?: string;
  reminderId?: string;
  taskReminders?: boolean;
  title: string;
  body: string;
  projectId?: string;
  conversationId?: string;
}

export interface AstraSystemNotificationSocket {
  addEventListener(type: 'message', listener: (event: { data: string }) => void): void;
  close(): void;
}

export interface CreateSystemNotificationBridgeOptions {
  /** 启动及恢复时补读耐久系统投递队列。 */
  loadTaskReminders?: () => Promise<{ ids: string[]; first: TaskReminder | null }>;
  /** 系统展示成功或前台抑制后确认这批身份。 */
  acknowledgeTaskReminders?: (ids: string[]) => Promise<void>;

  baseUrl: string;
  apiToken: string;
  openWebSocket: (url: string, protocol: string) => AstraSystemNotificationSocket;
  showNotification: (payload: AstraSystemNotificationPayload) => void;
  shouldNotify?: () => boolean;
  /** 每次通知读取当前应用语言，启动阶段默认中文。 */
  language?: () => UserFacingErrorLanguage;
  onError?: (error: unknown) => void;
}

export interface SystemNotificationBridge {
  close(): void;
}

/**
 * 将本地事件总线里的真实领域事件转换为 macOS 系统通知文案；未映射事件返回 null，避免制造噪音或假通知。
 */
export function buildSystemNotificationFromRealtimeEvent(event: AstraRealtimeEvent, language: UserFacingErrorLanguage = 'zh-CN'): AstraSystemNotificationPayload | null {
  // 通知与桌面界面使用同一种语言。
  const zh = language === 'zh-CN';
  const payload = event.payload ?? {};
  if (event.type === 'message-assistant.notification') {
    const id = payload.threadId;
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return null;
    const sender = typeof payload.sender === 'string' ? payload.sender : '';
    const preview = typeof payload.preview === 'string' ? payload.preview : '';
    return {
      messageThreadId: id,
      title: [zh ? 'Astra · 消息助理' : 'Astra · Messages', sender].filter(Boolean).join(' · '),
      body: preview || (payload.suggested ? (zh ? '已生成回复建议，点击查看。' : 'A reply suggestion is ready.') : zh ? '有新的钉钉消息待处理。' : 'New DingTalk message.'),
    };
  }
  if (event.type === 'task.created') {
    return {
      title: zh ? 'Astra 新任务' : 'Astra new task',
      body: joinNotificationParts(readString(payload.title, zh ? '新任务' : 'New task'), readString(payload.projectId)),
    };
  }
  if (event.type === 'task.status.changed') {
    const title = taskStatusNotificationTitle(readString(payload.to), language);
    if (!title) return null;
    return {
      title,
      body: joinNotificationParts(readString(payload.title, zh ? '新任务' : 'New task'), readString(payload.projectId)),
    };
  }
  if (event.type === 'runtime.confirmation.created' || event.type === 'git.confirmation.created') {
    return {
      title: zh ? 'Astra 等待你的授权' : 'Astra needs your approval',
      body: joinNotificationParts(zh ? '请打开 Astra 查看请求的操作和影响。' : 'Open Astra to review the requested action and its effects.'),
    };
  }
  if (event.type === 'security.confirmation.approved') {
    return {
      title: zh ? 'Astra 操作已获允许' : 'Astra action approved',
      body: joinNotificationParts(zh ? '请打开 Astra 查看操作进展。' : 'Open Astra to check the action’s progress.'),
    };
  }
  if (event.type === 'security.confirmation.rejected') {
    return {
      title: zh ? 'Astra 操作已被拒绝' : 'Astra action declined',
      body: joinNotificationParts(zh ? '请打开 Astra 查看操作进展。' : 'Open Astra to check the action’s progress.'),
    };
  }
  if (event.type === 'project.scan.completed') {
    return {
      title: zh ? 'Astra 项目扫描完成' : 'Astra project scan complete',
      body: joinNotificationParts(readString(payload.projectName, zh ? '项目' : 'Project'), formatCount(payload.nodeCount, zh ? '个项目内容' : 'items'), formatCount(payload.edgeCount, zh ? '个关联' : 'relationships')),
    };
  }
  if (event.type === 'project.scan.failed') {
    return {
      title: zh ? 'Astra 无法完成项目扫描' : 'Astra project scan failed',
      body: joinNotificationParts(readString(payload.projectName, zh ? '项目' : 'Project'), describeUserFacingError(payload.error, language).message),
    };
  }
  if (event.type === 'runtime.session.ended') {
    if (isConversationToolProcessSession(readString(payload.sessionId))) return null;
    return {
      title: zh ? 'Astra 运行已结束' : 'Astra run ended',
      body: joinNotificationParts(readString(payload.sessionId), readString(payload.taskId)),
    };
  }
  if (event.type === 'runtime.session.error') {
    return {
      title: zh ? 'Astra 运行出错' : 'Astra run failed',
      body: joinNotificationParts(readString(payload.sessionId), describeUserFacingError(payload.error, language).message),
    };
  }
  if (event.type === 'conversation.attention.changed') {
    return conversationNotification(payload, zh ? 'Astra 有新回复' : 'Astra has a new reply', zh ? 'AI 已回复，请打开对话查看。' : 'The AI has replied. Open the conversation to read it.');
  }
  if (event.type === 'conversation.request.created') {
    if (payload.notificationEligible === false) return null;
    const userInput = readString(payload.requestKind) === 'request_user_input';
    return conversationNotification(
      payload,
      userInput ? (zh ? 'Astra 等待你的回答' : 'Astra needs your answer') : zh ? 'Astra 等待你的授权' : 'Astra needs your approval',
      userInput ? (zh ? '请打开对话回答问题。' : 'Open the conversation to answer the question.') : zh ? '请打开对话允许或拒绝 AI 的操作请求。' : 'Open the conversation to approve or decline the AI’s action request.',
    );
  }
  if (event.type === 'conversation.turn.completed') {
    if (payload.notificationEligible !== true) return null;
    const status = readString(payload.status);
    if (status === 'failed' && payload.severity === 'warning') {
      return conversationNotification(
        payload,
        zh ? 'Astra 模型请求出错' : 'Astra model request failed',
        zh ? 'AI 服务未能完成回复，请打开对话查看原因。' : 'The AI service could not finish its response. Open the conversation to see the cause.',
      );
    }
    if (status === 'failed') return conversationNotification(payload, zh ? 'Astra 对话处理失败' : 'Astra conversation failed', zh ? '这次处理失败，请打开对话查看原因。' : 'This request failed. Open the conversation to see the cause.');
    if (status === 'interrupted') return conversationNotification(payload, zh ? 'Astra 已停止处理' : 'Astra stopped processing', zh ? '当前处理已停止。' : 'The current work has stopped.');
    if (status === 'completed') return conversationNotification(payload, zh ? 'Astra 已完成处理' : 'Astra finished processing', zh ? '请打开对话查看结果。' : 'Open the conversation to view the result.');
  }
  if (event.type === 'conversation.goal.updated') {
    if (payload.notificationEligible !== true) return null;
    const goal = isRecord(payload.goal) ? payload.goal : {};
    const status = readString(goal.status);
    if (status === 'complete') return conversationNotification(payload, zh ? 'Astra 目标已完成' : 'Astra goal complete', zh ? '目标已完成，自动执行已停止。' : 'The goal is complete and automatic work has stopped.');
    if (status === 'blocked')
      return conversationNotification(
        payload,
        zh ? 'Astra 目标需要你处理' : 'Astra goal needs attention',
        zh ? '目标暂时无法继续，请打开对话查看需要你处理的问题。' : 'Work toward the goal cannot continue. Open the conversation to see what needs your attention.',
      );
    if (status === 'usageLimited')
      return conversationNotification(payload, zh ? 'Astra 目标因用量限制暂停' : 'Astra goal paused by usage limit', zh ? '账户用量已达上限，目标已暂停。' : 'The account usage limit was reached, so work toward the goal is paused.');
    if (status === 'budgetLimited')
      return conversationNotification(
        payload,
        zh ? 'Astra 目标已达到设定用量' : 'Astra goal reached its usage budget',
        zh ? '已达到此目标设定的用量上限（Token），自动执行已暂停。' : 'The goal’s token budget was reached, so automatic work is paused.',
      );
  }
  return null;
}

/**
 * 订阅 Astra 本地事件流并触发系统通知；只接受本地服务 URL 和 API token，不接触任何业务密钥。
 */
export function createSystemNotificationBridge(options: CreateSystemNotificationBridgeOptions): SystemNotificationBridge {
  const url = `${options.baseUrl.replace(/^http/u, 'ws')}/api/events`;
  const socket = options.openWebSocket(url, buildAstraWebSocketProtocol(options.apiToken));
  /** 本地连接生命周期结束后，迟到结果不再展示。 */
  let closed = false;
  /** 同一进程内确认请求重试不会重复弹出已展示的通知。 */
  const shownReminders = new Set<string>();
  /** 运行中的读取合并事件和定时唤醒。 */
  let checkingReminders = false;
  /** 先从持久队列读取，再展示摘要，最后确认准确通知身份。 */
  async function checkTaskReminders(): Promise<void> {
    if (closed || checkingReminders || !options.loadTaskReminders || !options.acknowledgeTaskReminders) return;
    checkingReminders = true;
    try {
      /** 即使启动时 WebSocket 尚未连接，也能补齐之前的提醒。 */
      const batch = await options.loadTaskReminders();
      if (closed || !batch.ids.length) return;
      /** 展示成功但确认失败的身份只重试确认。 */
      const newIds = batch.ids.filter((id) => !shownReminders.has(id));
      if (newIds.length && (!options.shouldNotify || options.shouldNotify())) {
        /** 单条直接打开任务，多条只打开通知分类。 */
        const item = newIds.length === 1 && batch.ids.length === 1 ? batch.first : null;
        /** 文案在投递时读取当前语言。 */
        const zh = options.language?.() !== 'en-US';
        options.showNotification({
          title: zh ? 'Astra 任务提醒' : 'Astra task reminder',
          body: item ? `${item.title} · ${formatTaskDeadline(item.deadline)}` : zh ? `有 ${newIds.length} 条任务提醒，请打开 Astra 查看。` : `${newIds.length} task reminders. Open Astra to review them.`,
          taskReminders: true,
          ...(item ? { taskId: item.taskId, projectId: item.projectId, reminderId: item.id } : {}),
        });
      }
      for (const id of batch.ids) shownReminders.add(id);
      // 确认按批提交，服务端即使重放也不会确认后来生成的修订。
      for (let offset = 0; offset < batch.ids.length; offset += 1000) await options.acknowledgeTaskReminders(batch.ids.slice(offset, offset + 1000));
      for (const id of batch.ids) shownReminders.delete(id);
    } catch (error) {
      options.onError?.(error);
    } finally {
      checkingReminders = false;
    }
  }
  /** 不依赖 Renderer 活跃或事件历史，系统恢复后自动补读。 */
  const reminderTimer = options.loadTaskReminders ? setInterval(() => void checkTaskReminders(), 15000) : undefined;
  reminderTimer?.unref?.();
  void checkTaskReminders();
  const notifiedOrdinaryTurns = new Set<string>();
  const deliveredKeys = new Set<string>();
  socket.addEventListener('message', (message) => {
    try {
      const event = JSON.parse(message.data) as AstraRealtimeEvent;
      if (event.type === 'task.reminders.changed') void checkTaskReminders();
      if (options.shouldNotify && !options.shouldNotify()) return;
      const notificationKey = conversationNotificationKey(event);
      if (notificationKey?.suppressBecauseOrdinary && notifiedOrdinaryTurns.has(notificationKey.turnKey)) return;
      if (notificationKey && deliveredKeys.has(notificationKey.key)) return;
      const notification = buildSystemNotificationFromRealtimeEvent(event, options.language?.());
      if (notification) {
        if (notificationKey) {
          deliveredKeys.add(notificationKey.key);
          if (notificationKey.ordinary) notifiedOrdinaryTurns.add(notificationKey.turnKey);
        }
        options.showNotification(notification);
      }
    } catch (error) {
      options.onError?.(error);
    }
  });
  return {
    close() {
      closed = true;
      clearInterval(reminderTimer);
      socket.close();
    },
  };
}

function conversationNotification(payload: Record<string, unknown>, title: string, fallbackBody: string): AstraSystemNotificationPayload {
  return {
    title,
    body: joinNotificationParts(readString(payload.conversationTitle), fallbackBody),
    ...(typeof payload.projectId === 'string' ? { projectId: payload.projectId } : {}),
    ...(typeof payload.conversationId === 'string' ? { conversationId: payload.conversationId } : {}),
  };
}

function conversationNotificationKey(event: AstraRealtimeEvent): { key: string; turnKey: string; ordinary: boolean; suppressBecauseOrdinary: boolean } | null {
  const payload = event.payload ?? {};
  const conversationId = readString(payload.conversationId);
  if (!conversationId) return null;
  const turnId = readString(payload.turnId, readString(payload.providerTurnId, 'conversation'));
  const turnKey = `${conversationId}:${turnId}`;
  if (event.type === 'conversation.attention.changed') return { key: `ordinary:${turnKey}`, turnKey, ordinary: true, suppressBecauseOrdinary: false };
  if (event.type === 'conversation.request.created') {
    if (payload.notificationEligible === false) return null;
    const requestId = readString(payload.requestId, turnId);
    return { key: `request:${conversationId}:${requestId}`, turnKey, ordinary: false, suppressBecauseOrdinary: false };
  }
  if (event.type === 'conversation.turn.completed') {
    const status = readString(payload.status);
    return { key: `terminal:${turnKey}:${status}`, turnKey, ordinary: false, suppressBecauseOrdinary: status === 'completed' };
  }
  if (event.type === 'conversation.goal.updated') {
    if (payload.notificationEligible !== true) return null;
    const goal = isRecord(payload.goal) ? payload.goal : {};
    const updatedAt = typeof goal.providerUpdatedAt === 'number' ? goal.providerUpdatedAt : readString(payload.updatedAt, 'current');
    return { key: `goal:${conversationId}:${readString(goal.status)}:${String(updatedAt)}`, turnKey, ordinary: false, suppressBecauseOrdinary: false };
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildAstraWebSocketProtocol(apiToken: string): string {
  return `astra-token.${Buffer.from(apiToken, 'utf8').toString('base64url')}`;
}

function taskStatusNotificationTitle(status: string, language: UserFacingErrorLanguage): string | null {
  const zh = language === 'zh-CN';
  const titles: Record<string, string> = {
    running: zh ? 'Astra 任务已开始' : 'Astra task started',
    waiting_confirmation: zh ? 'Astra 任务等待确认' : 'Astra task needs confirmation',
    completed: zh ? 'Astra 任务已完成' : 'Astra task complete',
    failed: zh ? 'Astra 任务失败' : 'Astra task failed',
    canceled: zh ? 'Astra 任务已取消' : 'Astra task cancelled',
  };
  return titles[status] ?? null;
}

function readString(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

/** Pi 会话为 bash/进程工具启动的受管命令进程不需要“运行已结束”系统通知；身份前缀由 conversationToolProcesses 生成。 */
function isConversationToolProcessSession(sessionId: string): boolean {
  return sessionId.startsWith('conversation_process_');
}

function formatCount(value: unknown, label: string): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value} ${label}` : '';
}

function joinNotificationParts(...parts: string[]): string {
  return parts.filter(Boolean).join(' · ');
}
