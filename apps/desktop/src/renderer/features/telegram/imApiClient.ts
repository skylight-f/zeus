import type { InputSuggestionModelOption } from '@astra/shared';
import type {
  CreateWechatImConnectionInput,
  ImConnectionSnapshot,
  ImProjectSelectionOption,
  ImSettingsSnapshot,
  ImTelegramConnectionLogEntry,
  ImWechatLoginSessionSnapshot,
  SecurityResetResult,
  UpdateTelegramImConnectionInput,
} from './imContracts.js';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';
import { buildImCommandRequest, imClientCommandTypes } from './imCommandClient.js';

export interface ImApiClient {
  loadImSettings: () => Promise<ImSettingsSnapshot>;
  loadWechatModels: (projectId: string) => Promise<{ preferredModel: string | null; models: Array<InputSuggestionModelOption & { ref: string; name: string }> }>;
  loadImOptions: () => Promise<ImProjectSelectionOption[]>;
  createWechatImConnection: (input: CreateWechatImConnectionInput) => Promise<ImWechatLoginSessionSnapshot>;
  loadWechatImLogin: () => Promise<{ login: ImWechatLoginSessionSnapshot | null }>;
  checkWechatImConnection: (connectionId: string) => Promise<ImConnectionSnapshot>;
  updateWechatImConnection: (connectionId: string, input: UpdateTelegramImConnectionInput) => Promise<ImConnectionSnapshot>;
  removeWechatImConnection: (connectionId: string) => Promise<{ removed: boolean; connectionId: string }>;
  loadWechatImConnectionLogs: (connectionId: string) => Promise<ImTelegramConnectionLogEntry[]>;
  resetSecurity: () => Promise<SecurityResetResult>;
}

export function createImApiClient(transport: LocalApiTransport): ImApiClient {
  const command = async <TInput extends object, TResult>(input: {
    commandType: Parameters<typeof buildImCommandRequest>[0]['commandType'];
    scopeId: string;
    operationPrefix: string;
    value: TInput;
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
  }): Promise<TResult> => {
    const body = await buildImCommandRequest(input);
    return transport.request<TResult>(input.path, jsonRequest(input.method, body));
  };

  return {
    loadImSettings: () => transport.request('/api/im/settings'),
    loadWechatModels: (projectId) => transport.request(`/api/im/wechat/models?projectId=${encodeURIComponent(projectId)}`),
    loadImOptions: () => transport.request('/api/im/options'),
    createWechatImConnection: (value) =>
      command({ commandType: imClientCommandTypes.imWechatConnectionCreate, scopeId: 'im.wechat.connections', operationPrefix: 'im_wechat_connection_create', value, method: 'POST', path: '/api/im/wechat/connections' }),
    loadWechatImLogin: () => transport.request('/api/im/wechat/login'),
    checkWechatImConnection: (connectionId) =>
      command({
        commandType: imClientCommandTypes.imWechatConnectionCheck,
        scopeId: `im.connection.${connectionId}`,
        operationPrefix: 'im_wechat_connection_check',
        value: {},
        method: 'POST',
        path: `/api/im/wechat/connections/${encodeURIComponent(connectionId)}/check`,
      }),
    updateWechatImConnection: (connectionId, value) =>
      command({
        commandType: imClientCommandTypes.imWechatConnectionUpdate,
        scopeId: `im.connection.${connectionId}`,
        operationPrefix: 'im_wechat_connection_update',
        value,
        method: 'PATCH',
        path: `/api/im/wechat/connections/${encodeURIComponent(connectionId)}`,
      }),
    removeWechatImConnection: (connectionId) =>
      command({
        commandType: imClientCommandTypes.imWechatConnectionRemove,
        scopeId: `im.connection.${connectionId}`,
        operationPrefix: 'im_wechat_connection_remove',
        value: {},
        method: 'DELETE',
        path: `/api/im/wechat/connections/${encodeURIComponent(connectionId)}`,
      }),
    loadWechatImConnectionLogs: (connectionId) => transport.request(`/api/im/wechat/connections/${encodeURIComponent(connectionId)}/logs`),
    resetSecurity: () => command({ commandType: imClientCommandTypes.securityReset, scopeId: 'security.reset', operationPrefix: 'security_reset', value: {}, method: 'POST', path: '/api/security/reset' }),
  };
}
