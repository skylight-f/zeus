import type { PersonalScheduleAccount } from './personalSchedule.js';

export interface MessageSourceSettings {
  profile: string;
  listening: boolean;
  direct: boolean;
  mentions: boolean;
  skipBots: boolean;
  mentionAll: boolean;
}

export type MessageSourceState = 'off' | 'connecting' | 'subscribed' | 'connected' | 'reconnecting' | 'unavailable' | 'storage_error' | 'invalid_event';

/** 实时事件可能缺少群名；旧版本还会把截断的会话 ID 拼成占位名，界面和后台都按缺失处理。 */
export function isPlaceholderGroupName(value: string) {
  const name = value.trim();
  return !name || name === '群聊' || name.startsWith('群聊 · ');
}
export interface MessageSourceSnapshot {
  ai: MessageAiSettings;
  habits: MessageHabits;
  settings: MessageSourceSettings;
  account: PersonalScheduleAccount | null;
  state: MessageSourceState;
  pending: number;
  recovery: 'idle' | 'running' | 'complete' | 'partial' | 'failed';
  recovered: number;
  lastCheck: number | null;
}

export interface MessageInput {
  sender: string;
  kind: 'direct' | 'mention';
  group: string;
  text: string;
}
export interface MessageEntry extends MessageInput {
  /** 图片按原始位置穿插在文本片段中。资源身份只由后台按消息序号解析。 */
  imageParts?: string[];
  delivery?: MessageDelivery | null;
  sequence: number;
  createdAt: number;
  conversationId: string;
  /** 时间线区分手动录入、钉钉来信与主动发起的会话；仅钉钉来信可指定引用目标。 */
  origin?: 'manual' | 'dingtalk' | 'outbound';
}

/** 从钉钉通讯录搜索到的联系人；openDingTalkId 是当前登录用户视角下的真实收件人身份。 */
export interface DingTalkContact {
  name: string;
  nick?: string;
  userId: string;
  openDingTalkId: string;
  title?: string;
  corp?: string;
}
export interface ContactSearchResult {
  items: DingTalkContact[];
}
export type MessageReplyStyle = Pick<MessageAiSettings, 'style' | 'instruction'>;

/** 联系人只覆盖模型与措辞，自动分析、资料和提醒权限由账号统一控制。 */
export function resolveMessageReplySettings(global: MessageAiSettings, contact: Pick<MessageEdits, 'replyModel' | 'replyStyle'>): MessageAiSettings {
  return {
    ...global,
    model: contact.replyModel || global.model,
    style: contact.replyStyle?.style ?? global.style,
    instruction: contact.replyStyle?.instruction ?? global.instruction,
  };
}

export interface MessageEdits {
  replyModel: string;
  replyStyle: MessageReplyStyle | null;
  status: 'pending' | 'later' | 'done' | 'ignored';
  projectId: string;
  notes: string;
  draft: string;
  relatedIds: string[];
  libraryId: string;
}
export interface MessageThread extends MessageEntry, MessageEdits {
  /** 最新来信仍是回复目标。若其后有回复，收件箱显示最后一条回复。 */
  sentReply: string | null;
  repliedAt: number | null;
  canReply: boolean;
  analysis: MessageAnalysis | null;
  analysisState?: MessageAnalysisState;
  id: string;
  origin: 'manual' | 'dingtalk' | 'outbound';
  count: number;
  lastSequence: number;
  hasDirect: boolean;
  hasMention: boolean;
}
export interface MessageInbox extends MessageSourceSnapshot {
  libraries: { id: string; name: string }[];
  threads: MessageThread[];
}
export interface MessageHistory {
  entries: MessageEntry[];
  more: boolean;
}

export interface MessageAnalysis {
  model: string;
  sources?: string[];
  intent: string;
  verify: string;
  reply: string;
  priority: 'important' | 'normal' | 'ignore';
}
export interface MessageAiSettings {
  linkThreads: boolean;
  sourceCode: boolean;
  knowledge: boolean;
  learnStyle: boolean;
  automatic: boolean;
  model: string;
  style: string;
  instruction: string;
  mergeSeconds: string;
  alerts: 'all' | 'important' | 'off';
  hideContent: boolean;
  quiet: boolean;
  quietFrom: string;
  quietTo: string;
}
export const defaultMessageAiSettings: MessageAiSettings = {
  linkThreads: false,
  sourceCode: false,
  knowledge: false,
  learnStyle: false,
  automatic: false,
  model: '',
  style: 'brief',
  instruction: '',
  mergeSeconds: '10',
  alerts: 'off',
  hideContent: true,
  quiet: false,
  quietFrom: '22:00',
  quietTo: '08:00',
};
export type MessageAnalysisState = 'waiting' | 'working' | 'failed' | 'idle';

export type MessageDelivery = 'sent' | 'unknown' | 'sending' | 'local';
export interface MessageHabits {
  count: number;
  summary: string;
}
export interface MessageEvidence {
  label: string;
  excerpt: string;
}
export interface MessageContext {
  evidence: MessageEvidence[];
  notices: string[];
  suggestions: string[];
}
/** 用户在时间线中选中的引用目标；未选中时按直接发送给联系人处理。 */
export interface ReplyTarget {
  sequence: number;
  sender: string;
  text: string;
}
export interface ReplyPreview {
  token: string;
  account: string;
  conversationId: string;
  sender: string;
  group: string;
  draft: string;
  sequence: number;
  expiresAt: number;
  /** quote 引用选中的来信；direct 不引用，直接发给联系人或群。 */
  mode: 'quote' | 'direct';
  /** quote 模式下被引用来信的本地序号，供确认发送时复核。 */
  quotedSequence?: number;
}
