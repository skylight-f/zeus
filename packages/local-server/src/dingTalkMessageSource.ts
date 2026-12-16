import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { isIgnoredDingTalkServiceConversation, type MessageInput, type MessageSourceSettings, type MessageSourceState } from '@astra/shared';
import { findDingTalkCli } from './dingTalkCalendarSource.js';
import { restartDwsEventBusForConsumer, stopStaleDwsEventBus } from './dingTalkEventBus.js';
import { readDingTalkSelfIds } from './dingTalkSelf.js';

const directEvent = 'user_im_message_receive_o2o_all';
const mentionEvent = 'user_im_message_receive_at';
const string = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export interface IncomingMessage {
  input: MessageInput;
  senderId: string;
  conversationId: string;
  originalId?: string;
  messageId: string;
  createdAt: number;
  /** 发送人是当前账号自己：该消息属于用户已发出的消息，不是来信。 */
  outgoing?: boolean;
}

export function parseDingTalkEvent(event: Record<string, unknown>, settings: MessageSourceSettings, selfIds: readonly string[] = []): IncomingMessage | null {
  const direct = event.type === directEvent;
  if (direct ? !settings.direct : event.type !== mentionEvent || !settings.mentions) return null;
  const senderId = string(event.sender_open_dingtalk_id);
  const conversationId = string(event.conversation_id);
  const messageId = string(event.message_id) || string(event.event_id);
  if (!conversationId || !messageId || (!senderId && !direct)) throw new Error('消息身份不完整');
  const sender = string(event.sender);
  const content = string(event.content);
  const group = direct ? '' : string(event.conversation_title) || string(event.group_name) || '群聊';
  if (isIgnoredDingTalkServiceConversation(sender) || (!direct && isIgnoredDingTalkServiceConversation(group))) return null;
  if (settings.skipBots && (event.is_robot === true || event.sender_type === 'robot' || event.sender_type === 'system')) return null;
  if (!direct && !settings.mentionAll && (event.at_all === true || /^@(所有人|全体成员|all)(?:\s|$)/i.test(content))) return null;
  const timestamp = Number(event.event_time || event.timestamp) || Date.parse(string(event.create_time));
  const text = content || (Array.isArray(event.forward_messages) && event.forward_messages.length ? '[合并转发]' : '[非文本消息]');
  return {
    input: { kind: direct ? 'direct' : 'mention', sender: sender || '钉钉用户', group, text },
    senderId: senderId || 'direct:' + conversationId,
    conversationId,
    originalId: string(event.message_id),
    messageId,
    createdAt: Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : Date.now(),
    ...(senderId && selfIds.includes(senderId) ? { outgoing: true } : {}),
  };
}

/** 订阅回执只代表本地消费者就绪。上游 Stream 的状态由 transport 事件和真实消息更新。 */
export class DingTalkMessageSource {
  private current: ChildProcessWithoutNullStreams | null = null;
  private retry?: ReturnType<typeof setTimeout>;
  private closing: Promise<void> = Promise.resolve();
  private generation = 0;
  private state: MessageSourceState = 'off';
  private selfIdsByProfile = new Map<string, Promise<string[]>>();

  constructor(
    private readonly handlers: {
      receive(profile: string, message: IncomingMessage): void;
      changed(state: MessageSourceState): void;
      canListen(): boolean;
    },
  ) {}

  private update(state: MessageSourceState) {
    if (this.state === state) return;
    this.state = state;
    this.handlers.changed(state);
  }

  async configure(settings: MessageSourceSettings | null) {
    const generation = ++this.generation;
    clearTimeout(this.retry);
    const previous = this.current;
    this.current = null;
    this.update(settings?.listening ? 'connecting' : 'off');
    if (previous)
      this.closing = new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(deadline);
          resolve();
        };
        const deadline = setTimeout(finish, 10000);
        previous.once('close', finish);
        previous.stdin.end();
        previous.kill('SIGTERM');
      });
    await this.closing;
    if (generation === this.generation && settings?.listening) this.start(settings, 0);
  }

  private start(settings: MessageSourceSettings, attempt: number) {
    const cli = findDingTalkCli();
    if (!cli || !this.handlers.canListen()) {
      this.update('unavailable');
      return;
    }
    const keys = [...(settings.direct ? [directEvent] : []), ...(settings.mentions ? [mentionEvent] : [])];
    if (!keys.length) {
      this.update('off');
      return;
    }
    const generation = this.generation;
    const profile = settings.profile;
    void Promise.all([stopStaleDwsEventBus(profile), this.resolveSelfIds(profile, cli)])
      .then(([, selfIds]) => {
        if (generation !== this.generation || this.current || !this.handlers.canListen()) return;
        if (!selfIds.length) {
          this.update('unavailable');
          return;
        }
        this.spawnConsumer(cli, keys, settings, attempt, selfIds);
      })
      .catch(() => {
        if (generation === this.generation && !this.current) this.update('unavailable');
      });
  }

  private resolveSelfIds(profile: string, cli: string) {
    let pending = this.selfIdsByProfile.get(profile);
    if (!pending) {
      pending = readDingTalkSelfIds(cli, profile).catch((error) => {
        this.selfIdsByProfile.delete(profile);
        throw error;
      });
      this.selfIdsByProfile.set(profile, pending);
    }
    return pending;
  }

  private spawnConsumer(cli: string, keys: string[], settings: MessageSourceSettings, attempt: number, selfIds: readonly string[]) {
    const child = spawn(cli, ['--profile', settings.profile, 'event', 'consume', ...keys, '--flatten', '--format', 'ndjson'], { cwd: homedir(), windowsHide: true, stdio: 'pipe' });
    this.current = child;
    child.stdin.on('error', () => {});
    const events = createInterface({ input: child.stdout });
    const diagnostic = createInterface({ input: child.stderr });
    let ready = false;
    let failed = false;
    let connection: MessageSourceState = 'subscribed';
    let retryAttempt = attempt;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const timeout = setTimeout(() => {
      if (this.current === child && !ready) child.kill('SIGTERM');
    }, 60000);
    const buffered: string[] = [];
    const clearWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = undefined;
    };
    /** 长期重连通常是总线仍在使用旧宿主的回环代理，主动重启总线以刷新环境。 */
    const armWatchdog = () => {
      if (watchdog || !ready || failed || connection !== 'reconnecting' || this.current !== child) return;
      watchdog = setTimeout(() => {
        watchdog = undefined;
        if (this.current !== child || failed || !ready || connection !== 'reconnecting') return;
        void restartDwsEventBusForConsumer(settings.profile, child.pid ?? 0);
      }, 20000);
      watchdog.unref();
    };
    const markConnected = () => {
      connection = 'connected';
      retryAttempt = 0;
      clearWatchdog();
    };
    function transport(line: string) {
      if (!line.startsWith('[event] transport ')) return;
      try {
        const payload = JSON.parse(line.slice('[event] transport '.length)) as { state?: string };
        if (payload.state === 'connected') connection = 'connected';
        if (payload.state === 'reconnecting' || payload.state === 'disconnected') connection = 'reconnecting';
      } catch {
        /* 未识别的诊断不改变连接状态。 */
      }
    }
    const receive = (line: string) => {
      if (this.current !== child || failed || !line.trim()) return;
      if (!ready) {
        if (buffered.length >= 100) {
          failed = true;
          this.update('unavailable');
          child.kill('SIGTERM');
          return;
        }
        buffered.push(line);
        return;
      }
      let message: IncomingMessage | null;
      try {
        message = parseDingTalkEvent(JSON.parse(line) as Record<string, unknown>, settings, selfIds);
      } catch {
        this.update('invalid_event');
        return;
      }
      if (!message) return;
      try {
        if (!this.handlers.canListen()) throw new Error('存储不可写');
        this.handlers.receive(settings.profile, message);
        markConnected();
        this.update(connection);
      } catch {
        failed = true;
        this.update('storage_error');
        child.kill('SIGTERM');
      }
    };
    events.on('line', receive);
    diagnostic.on('line', (line) => {
      if (this.current !== child || failed) return;
      if (line.startsWith('[event] transport ')) {
        transport(line);
        if (ready) {
          if (connection === 'connected') markConnected();
          else if (connection === 'reconnecting') armWatchdog();
          this.update(connection);
        }
      }
      if (!line.startsWith('[event] ready ')) return;
      clearTimeout(timeout);
      ready = true;
      if (connection === 'reconnecting') armWatchdog();
      this.update(connection);
      for (const raw of buffered.splice(0)) receive(raw);
    });
    child.once('error', () => {
      if (this.current === child) this.update('unavailable');
    });
    child.once('close', () => {
      clearTimeout(timeout);
      clearWatchdog();
      events.close();
      diagnostic.close();
      if (this.current !== child) return;
      this.current = null;
      if (failed) return;
      // 建联前的权限或订阅保护错误交给用户处理，已建立的流意外退出后有限重建。
      if (!ready || retryAttempt >= 2) {
        this.update('unavailable');
        return;
      }
      this.update('reconnecting');
      this.retry = setTimeout(() => this.start(settings, retryAttempt + 1), 15000 * (retryAttempt + 1));
    });
  }
}
