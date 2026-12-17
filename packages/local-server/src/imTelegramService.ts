/**
 * 历史命名：本文件现仅保留 IM 桥接层的通用类型与工具，供微信 IM 复用。
 * Telegram 服务已移除；保留文件名与导出名是为了不改动微信 IM 已落库的命令标识与错误码。
 */
import { createHash } from 'node:crypto';
import type { ImAgentPresetRef, ImSettingsSnapshot, InputSuggestionModelOption } from '@astra/shared';
import type { AstraConversationPlanActionRecord, AstraConversationRecord, AstraConversationServerRequestRecord, AstraProjectRecord, AstraTaskRecord } from '@astra/storage';

export const imChannels: ImSettingsSnapshot['channels'] = [
  { id: 'wechat', name: '微信', availability: 'available' },
  { id: 'feishu', name: '飞书', availability: 'unsupported' },
  { id: 'dingtalk', name: '钉钉', availability: 'unsupported' },
  { id: 'wecom', name: '企业微信', availability: 'unsupported' },
  { id: 'qq', name: 'QQ', availability: 'unsupported' },
  { id: 'slack', name: 'Slack', availability: 'unsupported' },
  { id: 'discord', name: 'Discord', availability: 'unsupported' },
  { id: 'whatsapp', name: 'WhatsApp', availability: 'unsupported' },
  { id: 'ai_office', name: 'AI Office', availability: 'unsupported' },
];

interface ImTaskManagementStatusOption {
  id: string;
  label: string | null;
  terminal: boolean;
}

export type ImModelAgentKind = 'codex' | 'pi' | 'copilot' | 'antigravity' | 'codebuddy' | 'doubao';

/** 携带会话目录身份，供设置页复用同一套模型选择器与供应商图标。 */
export interface ImModelOption extends InputSuggestionModelOption {
  ref: string;
  name: string;
  agentKind: ImModelAgentKind;
}

export interface ImTelegramPresetSnapshot {
  ref: ImAgentPresetRef;
  name: string;
  agentKind: ImModelAgentKind;
  model: string | null;
  reasoningEffort: string | null;
  permissionMode: 'read-only' | 'auto' | 'auto-review' | 'full-access';
  workMode: 'default' | 'plan';
  prompt: string;
  skillId: string | null;
  pluginReferences: Array<{ kind: 'skill'; id: string }>;
}

export interface ImDownloadedAttachment {
  name: string;
  mime: string;
  size: number;
  localPath: string;
}

export interface ImConversationOutboundResource {
  id: string;
  displayName: string;
  mime: string;
  localPath: string;
}

export interface ImConversationOutboundItem {
  id: string;
  sequence: number;
  text: string;
  resources: ImConversationOutboundResource[];
  resourceFailures: number;
}

export interface ImTaskNotification {
  sequence: number;
  eventType: string;
  title: string;
  createdAt: string;
}

export interface ImTelegramBridgeOperations {
  listConversations(projectId: string): AstraConversationRecord[];
  readModelOptions(projectId: string): Promise<{ preferredModel: string | null; models: ImModelOption[] }>;
  createProjectConversation(input: { project: AstraProjectRecord; content: string; attachments: ImDownloadedAttachment[]; preset: ImTelegramPresetSnapshot; operationIdentity: string }): Promise<{ conversationId: string }>;
  sendConversationMessage(input: { projectId: string; conversationId: string; content: string; attachments: ImDownloadedAttachment[]; delivery: 'queue' | 'steer_now'; model?: string; operationIdentity: string }): Promise<void>;
  interruptConversation(input: { projectId: string; conversationId: string; operationIdentity: string }): Promise<boolean>;
  resumeConversation(input: { projectId: string; conversationId: string; operationIdentity: string }): Promise<boolean>;
  /** 绑定已有对话时读取边界，禁止为跳过历史而展开全部正文。 */
  latestConversationOutputSequence(input: { projectId: string; conversationId: string }): number;
  readConversationOutput(input: { projectId: string; conversationId: string; afterSequence: number }): Promise<ImConversationOutboundItem[]>;
  listPendingRequests(input: { projectId: string; conversationId: string }): AstraConversationServerRequestRecord[];
  getPendingRequest(input: { projectId: string; conversationId: string; requestId: string }): AstraConversationServerRequestRecord | undefined;
  respondToRequest(input: { projectId: string; conversationId: string; requestId: string; response: Record<string, unknown>; operationIdentity: string }): Promise<void>;
  getPendingPlan(input: { projectId: string; conversationId: string }): AstraConversationPlanActionRecord | undefined;
  getPlan(input: { projectId: string; conversationId: string; requestId: string }): AstraConversationPlanActionRecord | undefined;
  respondToPlan(input: { projectId: string; conversationId: string; requestId: string; action: 'implement' | 'refine' | 'dismiss'; feedback?: string; operationIdentity: string }): Promise<void>;
  readTaskNotifications(input: { projectId: string; taskId: string; afterSequence: number }): ImTaskNotification[];
  readTaskAttachments(task: AstraTaskRecord): ImDownloadedAttachment[];
  listTasks(projectId: string): AstraTaskRecord[];
  listTaskManagementStatuses(projectId: string): ImTaskManagementStatusOption[];
  taskRuntimeConversationChoiceRequired(task: AstraTaskRecord): boolean;
  getTask(taskId: string): AstraTaskRecord | undefined;
  createTask(input: { projectId: string; title: string; attachments: ImDownloadedAttachment[]; operationIdentity: string }): Promise<AstraTaskRecord>;
  updateTask(input: { task: AstraTaskRecord; field: 'title' | 'description'; value: string; attachments: ImDownloadedAttachment[]; operationIdentity: string }): Promise<AstraTaskRecord>;
  updateTaskStatus(input: { task: AstraTaskRecord; managementStatus: string; operationIdentity: string }): Promise<AstraTaskRecord>;
  controlTask(input: { task: AstraTaskRecord; action: 'run' | 'pause' | 'continue' | 'cancel'; operationIdentity: string }): Promise<AstraTaskRecord>;
  pushTask(input: { task: AstraTaskRecord; content: string; preset: ImTelegramPresetSnapshot; operationIdentity: string }): Promise<{ conversationId: string }>;
}

export function stableIdentity(prefix: string, input: string): string {
  return `${prefix}_${createHash('sha256').update(input).digest('hex').slice(0, 40)}`;
}

export function imError(code: string, userMessage: string, statusCode: number): Error & { code: string; userMessage: string; statusCode: number } {
  return Object.assign(new Error(userMessage), { code, userMessage, statusCode });
}
