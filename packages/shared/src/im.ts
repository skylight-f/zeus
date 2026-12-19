/** 渠道目录；微信具有可用适配器，Telegram 保留仅为兼容历史数据，其余条目仅用于统一入口展示。 */
export const imChannelIds = ['wechat', 'feishu', 'dingtalk', 'wecom', 'qq', 'slack', 'discord', 'whatsapp', 'ai_office'] as const;
export type ImChannelId = (typeof imChannelIds)[number];

export type ImChannelAvailability = 'available' | 'unsupported';
export type ImConnectionState = 'pending_pairing' | 'active' | 'reconfiguration_required' | 'disabled';
export type ImAgentPresetRef = { kind: 'astra_default'; digitalEmployeeId: null } | { kind: 'digital_employee'; digitalEmployeeId: string };

export interface ImChannelSnapshot {
  id: ImChannelId;
  name: string;
  availability: ImChannelAvailability;
}

export interface ImTrustedEndpointSnapshot {
  id: string;
  providerUserIdMasked: string;
  providerChatIdMasked: string;
  displayName: string | null;
  pairedAt: string;
}

export interface ImConnectionHealth {
  online: boolean;
  tokenValidated: boolean;
  polling: boolean;
  lastCheckedAt: string | null;
  lastSuccessfulPollAt: string | null;
  lastError: string | null;
  reason: string;
}

export interface ImConnectionSnapshot {
  id: string;
  channelId: 'telegram' | 'wechat';
  projectId: string;
  projectName: string;
  agentPreset: ImAgentPresetRef;
  agentPresetName: string;
  modelRef: string | null;
  automationPush?: { enabled: boolean; rules: { id: string; name: string; enabled: boolean; outsideProject: boolean }[] };
  remoteApprovalEnabled: boolean;
  state: ImConnectionState;
  bot: { idMasked: string; username: string; displayName: string };
  trustedEndpoint: ImTrustedEndpointSnapshot | null;
  health: ImConnectionHealth;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ImPairingSessionSnapshot {
  id: string;
  connectionId: string;
  deepLink: string;
  qrCodeDataUrl: string | null;
  expiresAt: string;
  remainingSeconds: number;
  consumed: boolean;
}

export interface ImTelegramConnectionLogEntry {
  id: string;
  occurredAt: string;
  level: 'info' | 'warning' | 'error';
  event: string;
  message: string;
}

export interface ImSettingsSnapshot {
  channels: ImChannelSnapshot[];
  connections: ImConnectionSnapshot[];
}

export interface UpdateTelegramImConnectionInput {
  expectedRevision: number;
  projectId?: string;
  agentPreset?: ImAgentPresetRef;
  modelRef?: string | null;
  automationPush?: { ruleId?: string; enabled: boolean };
  remoteApprovalEnabled?: boolean;
}

export interface ImWechatLoginSessionSnapshot {
  id: string;
  qrUrl: string;
  status: 'wait' | 'scaned' | 'confirmed' | 'expired' | 'failed';
  expiresAt: string;
  remainingSeconds: number;
  message: string | null;
}

export interface CreateWechatImConnectionInput {
  modelRef?: string | null;
  projectId: string;
  agentPreset: ImAgentPresetRef;
}

export const imAttachmentLimits = Object.freeze({
  maximumFileBytes: 20 * 1024 * 1024,
  maximumFilesPerIntent: 10,
  maximumIntentBytes: 100 * 1024 * 1024,
  mediaGroupQuietWindowMs: 1_500,
});
