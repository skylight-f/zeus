import type {
  ReplyPreview,
  MessageContext,
  MessageHabits,
  InputSuggestionModelOption,
  MessageAiSettings,
  MessageAutoReplySettings,
  MessageInput,
  MessageInbox,
  MessageEdits,
  MessageHistory,
  MessageSourceSettings,
  MessageSourceSnapshot,
  DingTalkContact,
  ContactSearchResult,
} from '@astra/shared';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';

export interface MessageAssistantApiClient {
  loadMessageContext(id: string, signal: AbortSignal): Promise<MessageContext>;
  previewReply(id: string, profile: string, lastSequence: number, draft: string, targetSequence?: number | null): Promise<ReplyPreview>;
  recordLocalReply(id: string, profile: string, lastSequence: number, draft: string): Promise<{ delivery: 'local' }>;
  sendReply(id: string, token: string): Promise<{ delivery: 'sent' | 'unknown' }>;
  learnReply(id: string, profile: string, lastSequence: number, draft: string): Promise<MessageHabits>;
  clearReplyHabits(profile: string): Promise<MessageHabits>;
  loadMessageModels(refresh: boolean, signal: AbortSignal): Promise<{ items: InputSuggestionModelOption[]; warning: string; codexLoginRequired?: boolean }>;
  loadMessageInbox(): Promise<MessageInbox>;
  recoverMessages(profile: string): Promise<MessageSourceSnapshot>;
  loadMessageSource(): Promise<MessageSourceSnapshot>;
  analyzeMessageThread(id: string, profile: string, lastSequence: number): Promise<{ accepted: true }>;
  configureMessageSource(input: MessageSourceSettings & { ai: MessageAiSettings }): Promise<MessageSourceSnapshot>;
  loadMessageAutoReply(): Promise<MessageAutoReplySettings>;
  saveMessageAutoReply(input: MessageAutoReplySettings): Promise<MessageAutoReplySettings>;
  loadMessageImage(id: string, sequence: number, index: number, signal: AbortSignal): Promise<{ dataUrl: string }>;
  recognizeMessageImage(id: string, sequence: number, index: number, signal: AbortSignal): Promise<{ recognizedText: string | null }>;
  loadMessageHistory(id: string, before?: number): Promise<MessageHistory>;
  searchMessageContacts(query: string, profile: string, signal: AbortSignal): Promise<ContactSearchResult>;
  createOutboundThread(profile: string, contact: DingTalkContact, draft?: string): Promise<{ id: string }>;
  addInboxMessage(input: MessageInput & { id: string; profile: string }): Promise<{ id: string }>;
  editMessageThread(id: string, profile: string, lastSequence: number, patch: Partial<MessageEdits> | null): Promise<{ updated: true }>;
}

export function createMessageAssistantApiClient(transport: LocalApiTransport): MessageAssistantApiClient {
  const base = '/api/message-assistant';
  return {
    loadMessageContext: (id, signal) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/context', { signal }),
    previewReply: (id, profile, lastSequence, draft, targetSequence) =>
      transport.request(base + '/threads/' + encodeURIComponent(id) + '/preview', jsonRequest('POST', { profile, lastSequence, draft, targetSequence: targetSequence ?? null })),
    recordLocalReply: (id, profile, lastSequence, draft) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/local-reply', jsonRequest('POST', { profile, lastSequence, draft })),
    sendReply: (id, token) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/send', jsonRequest('POST', { token, confirmed: true })),
    learnReply: (id, profile, lastSequence, draft) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/learn', jsonRequest('POST', { profile, lastSequence, draft })),
    clearReplyHabits: (profile) => transport.request(base + '/habits/clear', jsonRequest('POST', { profile })),
    loadMessageModels: (refresh, signal) => transport.request(base + '/models' + (refresh ? '?refresh=1' : ''), { signal }),
    analyzeMessageThread: (id, profile, lastSequence) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/analyze', jsonRequest('POST', { profile, lastSequence })),
    loadMessageInbox: () => transport.request(base),
    recoverMessages: (profile) => transport.request(base + '/recover', jsonRequest('POST', { profile })),
    loadMessageSource: () => transport.request(base + '/status'),
    configureMessageSource: (input) => transport.request(base + '/source', jsonRequest('PUT', input)),
    loadMessageAutoReply: () => transport.request(base + '/auto-reply'),
    saveMessageAutoReply: (input) => transport.request(base + '/auto-reply', jsonRequest('PUT', input)),
    loadMessageImage: (id, sequence, index, signal) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/image', { ...jsonRequest('POST', { sequence, index }), signal }),
    recognizeMessageImage: (id, sequence, index, signal) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/image', { ...jsonRequest('POST', { sequence, index, recognize: true }), signal }),
    loadMessageHistory: (id, before) => transport.request(base + '/threads/' + encodeURIComponent(id) + (before ? '?before=' + before : '')),
    searchMessageContacts: (query, profile, signal) => transport.request(base + '/contacts?query=' + encodeURIComponent(query) + '&profile=' + encodeURIComponent(profile), { signal }),
    createOutboundThread: (profile, contact, draft) => transport.request(base + '/threads/outbound', jsonRequest('POST', { profile, contact, draft })),
    addInboxMessage: (input) => transport.request(base + '/messages', jsonRequest('POST', input)),
    editMessageThread: (id, profile, lastSequence, patch) => transport.request(base + '/threads/' + encodeURIComponent(id), jsonRequest('PATCH', { profile, lastSequence, patch })),
  };
}
