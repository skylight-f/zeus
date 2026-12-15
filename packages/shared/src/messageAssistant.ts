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
  origin: 'manual' | 'dingtalk';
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
export interface ReplyPreview {
  token: string;
  account: string;
  conversationId: string;
  sender: string;
  group: string;
  draft: string;
  sequence: number;
  expiresAt: number;
}
