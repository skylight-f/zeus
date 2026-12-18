import type {
  ReplyPreview,
  MessageContext,
  MessageHabits,
  InputSuggestionModelOption,
  MessageAiSettings,
  MessageAutoReplySettings,
  ExtractionTrial,
  ExtractedValues,
  MessageAutomationAction,
  MessageAutomationQueryResult,
  MessageAutomationStatus,
  DingTalkAiTableBase,
  DingTalkAiTableCatalog,
  MessageInput,
  MessageInbox,
  MessageAnalysis,
  MessageEdits,
  MessageHistory,
  MessageSourceSettings,
  MessageSourceSnapshot,
  DingTalkContact,
  DingTalkContactPage,
  DingTalkDepartment,
  DingTalkDepartmentMember,
  ContactSearchResult,
  MessageDraftImage,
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
  analyzeMessageThread(id: string, profile: string, lastSequence: number, quotedSequence?: number | null): Promise<{ accepted: true }>;
  setMessagePriority(id: string, profile: string, sequence: number, priority: MessageAnalysis['priority']): Promise<{ analysis: MessageAnalysis | null }>;
  configureMessageSource(input: MessageSourceSettings & { ai: MessageAiSettings }): Promise<MessageSourceSnapshot>;
  previewExtraction(input: ExtractionTrial, signal: AbortSignal): Promise<{ values: ExtractedValues; baseDate: string } | { error: string }>;
  loadMessageAutoReply(): Promise<MessageAutoReplySettings>;
  saveMessageAutoReply(input: MessageAutoReplySettings): Promise<MessageAutoReplySettings>;
  loadMessageAutomationRecords(input: { query?: string; status?: MessageAutomationStatus | 'all'; action?: MessageAutomationAction | 'all'; limit?: number }, signal?: AbortSignal): Promise<MessageAutomationQueryResult>;
  searchMessageAutoReplyBases(query: string, signal: AbortSignal): Promise<{ bases: DingTalkAiTableBase[] }>;
  loadMessageAutoReplyTables(baseId: string, signal: AbortSignal): Promise<{ catalog: DingTalkAiTableCatalog }>;
  loadMessageImage(id: string, sequence: number, index: number, signal: AbortSignal): Promise<{ dataUrl: string }>;
  recognizeMessageImage(id: string, sequence: number, index: number, signal: AbortSignal): Promise<{ recognizedText: string | null }>;
  loadDraftImage(id: string, imageId: string, signal: AbortSignal): Promise<{ dataUrl: string }>;
  addDraftImages(id: string, profile: string, images: Array<{ name: string; base64: string }>): Promise<{ images: MessageDraftImage[] }>;
  removeDraftImage(id: string, profile: string, imageId: string): Promise<{ images: MessageDraftImage[] }>;
  loadMessageHistory(id: string, before?: number): Promise<MessageHistory>;
  searchMessageContacts(query: string, profile: string, signal: AbortSignal): Promise<ContactSearchResult>;
  listMessageContactFriends(profile: string, cursor: string | undefined, signal: AbortSignal): Promise<DingTalkContactPage>;
  listMessageDepartments(profile: string, parentId: string, signal: AbortSignal): Promise<{ items: DingTalkDepartment[] }>;
  listMessageDepartmentMembers(profile: string, deptId: string, signal: AbortSignal): Promise<{ items: DingTalkDepartmentMember[] }>;
  resolveMessageContact(profile: string, userId: string, name: string, signal: AbortSignal): Promise<DingTalkContact | null>;
  resolveMessageRecipient(id: string, profile: string, sequence: number, signal: AbortSignal): Promise<DingTalkContact | null>;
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
    analyzeMessageThread: (id, profile, lastSequence, quotedSequence) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/analyze', jsonRequest('POST', { profile, lastSequence, quotedSequence: quotedSequence ?? null })),
    setMessagePriority: (id, profile, sequence, priority) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/priority', jsonRequest('POST', { profile, sequence, priority })),
    loadMessageInbox: () => transport.request(base),
    recoverMessages: (profile) => transport.request(base + '/recover', jsonRequest('POST', { profile })),
    loadMessageSource: () => transport.request(base + '/status'),
    configureMessageSource: (input) => transport.request(base + '/source', jsonRequest('PUT', input)),
    previewExtraction: (input, signal) => transport.request(base + '/extract-preview', { ...jsonRequest('POST', input), signal }),
    loadMessageAutoReply: () => transport.request(base + '/auto-reply'),
    saveMessageAutoReply: (input) => transport.request(base + '/auto-reply', jsonRequest('PUT', input)),
    loadMessageAutomationRecords: (input, signal) => {
      const params = new URLSearchParams();
      if (input.query?.trim()) params.set('query', input.query.trim());
      if (input.status && input.status !== 'all') params.set('status', input.status);
      if (input.action && input.action !== 'all') params.set('action', input.action);
      if (input.limit) params.set('limit', String(input.limit));
      const query = params.toString();
      return transport.request(base + '/automation-records' + (query ? '?' + query : ''), { ...(signal ? { signal } : {}) });
    },
    searchMessageAutoReplyBases: (query, signal) => transport.request(base + '/dingtalk-aitable/bases' + (query ? '?query=' + encodeURIComponent(query) : ''), { signal }),
    loadMessageAutoReplyTables: (baseId, signal) => transport.request(base + '/dingtalk-aitable/tables?baseId=' + encodeURIComponent(baseId), { signal }),
    loadMessageImage: (id, sequence, index, signal) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/image', { ...jsonRequest('POST', { sequence, index }), signal }),
    recognizeMessageImage: (id, sequence, index, signal) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/image', { ...jsonRequest('POST', { sequence, index, recognize: true }), signal }),
    loadDraftImage: (id, imageId, signal) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/draft-images/' + encodeURIComponent(imageId), { signal }),
    addDraftImages: (id, profile, images) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/draft-images', jsonRequest('POST', { profile, images })),
    removeDraftImage: (id, profile, imageId) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/draft-images/remove', jsonRequest('POST', { profile, imageId })),
    loadMessageHistory: (id, before) => transport.request(base + '/threads/' + encodeURIComponent(id) + (before ? '?before=' + before : '')),
    searchMessageContacts: (query, profile, signal) => transport.request(base + '/contacts?query=' + encodeURIComponent(query) + '&profile=' + encodeURIComponent(profile), { signal }),
    listMessageContactFriends: (profile, cursor, signal) => transport.request(base + '/contacts/friends?profile=' + encodeURIComponent(profile) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { signal }),
    listMessageDepartments: (profile, parentId, signal) => transport.request(base + '/contacts/departments?profile=' + encodeURIComponent(profile) + '&parent=' + encodeURIComponent(parentId), { signal }),
    listMessageDepartmentMembers: (profile, deptId, signal) => transport.request(base + '/contacts/department-members?profile=' + encodeURIComponent(profile) + '&dept=' + encodeURIComponent(deptId), { signal }),
    resolveMessageContact: (profile, userId, name, signal) => transport.request(base + '/contacts/resolve?profile=' + encodeURIComponent(profile) + '&userId=' + encodeURIComponent(userId) + '&name=' + encodeURIComponent(name), { signal }),
    resolveMessageRecipient: (id, profile, sequence, signal) => transport.request(base + '/threads/' + encodeURIComponent(id) + '/recipient?profile=' + encodeURIComponent(profile) + '&sequence=' + sequence, { signal }),
    createOutboundThread: (profile, contact, draft) => transport.request(base + '/threads/outbound', jsonRequest('POST', { profile, contact, draft })),
    addInboxMessage: (input) => transport.request(base + '/messages', jsonRequest('POST', input)),
    editMessageThread: (id, profile, lastSequence, patch) => transport.request(base + '/threads/' + encodeURIComponent(id), jsonRequest('PATCH', { profile, lastSequence, patch })),
  };
}
