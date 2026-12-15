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
  delivery?: MessageDelivery | null;
  sentReply?: string | null;
  sequence: number;
  createdAt: number;
  conversationId: string;
}
export interface MessageEdits {
  status: 'pending' | 'later' | 'done' | 'ignored';
  projectId: string;
  notes: string;
  draft: string;
  relatedIds: string[];
  libraryId: string;
}
export interface MessageThread extends MessageEntry, MessageEdits {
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

export type MessageDelivery = 'sent' | 'unknown' | 'sending';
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
