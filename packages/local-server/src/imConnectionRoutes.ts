import type { ImAgentPresetRef } from '@astra/shared';
import type { FastifyReply, FastifyRequest, FastifyInstance } from 'fastify';
import { imChannels, stableIdentity } from './imTelegramService.js';
import { ImWechatService } from './imWechatService.js';
import { telegramChildOperation, TelegramCommandApplication, telegramCommandHttpError, telegramCommandTypes, type TelegramCommandRequest } from './telegramCommandApplication.js';

interface CreateWechatConnectionInput {
  projectId?: unknown;
  agentPreset?: unknown;
  modelRef?: unknown;
}

interface UpdateConnectionInput {
  expectedRevision?: unknown;
  projectId?: unknown;
  agentPreset?: unknown;
  modelRef?: unknown;
  automationPush?: { ruleId?: unknown; enabled?: unknown };
  remoteApprovalEnabled?: unknown;
}

type EmptyInput = Record<string, never>;
type ConnectionParams = { connectionId: string };

export function registerImConnectionRoutes(options: { server: FastifyInstance; application: TelegramCommandApplication; wechatService: ImWechatService; redactSensitiveText(value: string): { text: string } }): void {
  const { server, application, wechatService } = options;

  server.get('/api/im/settings', async () => {
    const wechat = await wechatService.settingsSnapshot();
    return { channels: imChannels, connections: wechat.connections };
  });
  server.get('/api/im/options', async () => wechatService.selectionOptions());

  server.get('/api/im/wechat/models', async (request: FastifyRequest<{ Querystring: { projectId?: unknown } }>, reply) => {
    try {
      return await wechatService.modelOptions(requiredIdentity(request.query.projectId, 'projectId'));
    } catch (error) {
      return sendError(reply, error, options.redactSensitiveText);
    }
  });

  server.post('/api/im/wechat/connections', async (request: FastifyRequest<{ Body: TelegramCommandRequest<CreateWechatConnectionInput> }>, reply) => {
    try {
      const parsed = application.parse<CreateWechatConnectionInput>({ value: request.body, commandType: telegramCommandTypes.imWechatConnectionCreate, scopeId: 'im.wechat.connections' });
      assertOnlyKeys(parsed.input, ['agentPreset', 'modelRef', 'projectId']);
      const projectId = requiredIdentity(parsed.input.projectId, 'projectId');
      const modelRef = parsed.input.modelRef == null ? parsed.input.modelRef : requiredIdentity(parsed.input.modelRef, 'modelRef');
      const agentPreset = parseAgentPreset(parsed.input.agentPreset);
      const execution = await application.executeExternal({
        parsed,
        destinationId: 'im-wechat-connection-create',
        resourceId: stableIdentity('im_wechat_login', parsed.operationIdentity),
        children: [telegramChildOperation(parsed.operationIdentity, 'wechat_qrcode_fetch')],
        invoke: () => wechatService.startLogin({ projectId, agentPreset, modelRef, operationIdentity: parsed.operationIdentity }),
      });
      return reply.code(201).send(execution.result);
    } catch (error) {
      return sendError(reply, error, options.redactSensitiveText);
    }
  });

  server.get('/api/im/wechat/login', async () => wechatService.loginStatus());

  server.post('/api/im/wechat/connections/:connectionId/check', async (request: FastifyRequest<{ Params: ConnectionParams; Body: TelegramCommandRequest<EmptyInput> }>, reply) => {
    try {
      const parsed = application.parse<EmptyInput>({ value: request.body, commandType: telegramCommandTypes.imWechatConnectionCheck, scopeId: `im.connection.${request.params.connectionId}` });
      assertExactKeys(parsed.input, []);
      const execution = await application.executeExternal({
        parsed,
        destinationId: 'im-wechat-connection-check',
        resourceId: request.params.connectionId,
        children: [telegramChildOperation(parsed.operationIdentity, 'wechat_token_check'), telegramChildOperation(parsed.operationIdentity, 'health_update')],
        invoke: () => wechatService.check(request.params.connectionId),
      });
      return execution.result;
    } catch (error) {
      return sendError(reply, error, options.redactSensitiveText);
    }
  });

  server.patch('/api/im/wechat/connections/:connectionId', async (request: FastifyRequest<{ Params: ConnectionParams; Body: TelegramCommandRequest<UpdateConnectionInput> }>, reply) => {
    try {
      const parsed = application.parse<UpdateConnectionInput>({ value: request.body, commandType: telegramCommandTypes.imWechatConnectionUpdate, scopeId: `im.connection.${request.params.connectionId}` });
      assertOnlyKeys(parsed.input, ['agentPreset', 'modelRef', 'expectedRevision', 'projectId', 'remoteApprovalEnabled', 'automationPush']);
      const expectedRevision = requiredRevision(parsed.input.expectedRevision);
      const projectId = parsed.input.projectId === undefined ? undefined : requiredIdentity(parsed.input.projectId, 'projectId');
      const modelRef = parsed.input.modelRef == null ? parsed.input.modelRef : requiredIdentity(parsed.input.modelRef, 'modelRef');
      const agentPreset = parsed.input.agentPreset === undefined ? undefined : parseAgentPreset(parsed.input.agentPreset);
      const remoteApprovalEnabled = parsed.input.remoteApprovalEnabled === undefined ? undefined : requiredBoolean(parsed.input.remoteApprovalEnabled, 'remoteApprovalEnabled');
      const push = parsed.input.automationPush;
      if (push !== undefined) {
        if (!push || typeof push !== 'object' || Array.isArray(push)) throw routeError('ASTRA_IM_INVALID_PUSH', '推送配置无效。', 400);
        assertOnlyKeys(push, ['ruleId', 'enabled']);
      }
      const automationPush = push ? { enabled: requiredBoolean(push.enabled, 'enabled'), ...(push.ruleId === undefined ? {} : { ruleId: requiredIdentity(push.ruleId, 'ruleId') }) } : undefined;
      if (!automationPush && !projectId && !agentPreset && modelRef === undefined && remoteApprovalEnabled === undefined) throw routeError('ASTRA_IM_CONNECTION_UPDATE_EMPTY', '没有可更新的连接配置。', 400);
      const execution = await application.executeExternal({
        parsed,
        destinationId: 'im-wechat-connection-update',
        resourceId: request.params.connectionId,
        children: [telegramChildOperation(parsed.operationIdentity, 'connection_config_update')],
        invoke: () =>
          wechatService.update(request.params.connectionId, {
            expectedRevision,
            modelRef,
            ...(projectId ? { projectId } : {}),
            ...(agentPreset ? { agentPreset } : {}),
            ...(automationPush ? { automationPush } : {}),
            ...(remoteApprovalEnabled === undefined ? {} : { remoteApprovalEnabled }),
          }),
      });
      return execution.result;
    } catch (error) {
      return sendError(reply, error, options.redactSensitiveText);
    }
  });

  server.delete('/api/im/wechat/connections/:connectionId', async (request: FastifyRequest<{ Params: ConnectionParams; Body: TelegramCommandRequest<EmptyInput> }>, reply) => {
    try {
      const parsed = application.parse<EmptyInput>({ value: request.body, commandType: telegramCommandTypes.imWechatConnectionRemove, scopeId: `im.connection.${request.params.connectionId}` });
      assertExactKeys(parsed.input, []);
      const execution = await application.executeExternal({
        parsed,
        destinationId: 'im-wechat-connection-remove',
        resourceId: request.params.connectionId,
        children: [telegramChildOperation(parsed.operationIdentity, 'wechat_poller_stop'), telegramChildOperation(parsed.operationIdentity, 'keychain_token_delete'), telegramChildOperation(parsed.operationIdentity, 'connection_remove')],
        invoke: async () => {
          await wechatService.remove(request.params.connectionId);
          return { removed: true, connectionId: request.params.connectionId };
        },
      });
      return execution.result;
    } catch (error) {
      return sendError(reply, error, options.redactSensitiveText);
    }
  });

  server.get('/api/im/wechat/connections/:connectionId/logs', async (request: FastifyRequest<{ Params: ConnectionParams }>, reply) => {
    try {
      return wechatService.logs(request.params.connectionId);
    } catch (error) {
      return sendError(reply, error, options.redactSensitiveText);
    }
  });
}

function parseAgentPreset(value: unknown): ImAgentPresetRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw routeError('ASTRA_IM_AGENT_PRESET_INVALID', 'Agent Preset 无效。', 400);
  const record = value as Record<string, unknown>;
  assertExactKeys(record, ['digitalEmployeeId', 'kind']);
  if (record.kind === 'astra_default' && record.digitalEmployeeId === null) return { kind: 'astra_default', digitalEmployeeId: null };
  if (record.kind === 'digital_employee' && typeof record.digitalEmployeeId === 'string' && record.digitalEmployeeId.trim()) return { kind: 'digital_employee', digitalEmployeeId: record.digitalEmployeeId.trim() };
  throw routeError('ASTRA_IM_AGENT_PRESET_INVALID', 'Agent Preset 无效。', 400);
}

function assertExactKeys(value: object, allowed: readonly string[]): void {
  const actual = Object.keys(value).sort();
  const expected = [...allowed].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw routeError('ASTRA_IM_COMMAND_INPUT_INVALID', 'IM 命令字段不完整或包含额外字段。', 400);
}

function assertOnlyKeys(value: object, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw routeError('ASTRA_IM_COMMAND_INPUT_INVALID', 'IM 命令包含额外字段。', 400);
}

function requiredIdentity(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value || value.length > 256) throw routeError('ASTRA_IM_COMMAND_INPUT_INVALID', `${field} 无效。`, 400);
  return value;
}

function requiredRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw routeError('ASTRA_IM_COMMAND_INPUT_INVALID', 'expectedRevision 无效。', 400);
  return value as number;
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw routeError('ASTRA_IM_COMMAND_INPUT_INVALID', `${field} 必须是布尔值。`, 400);
  return value;
}

function sendError(reply: FastifyReply, error: unknown, redactor: (value: string) => { text: string }): unknown {
  const mapped = telegramCommandHttpError(error);
  if (mapped) return reply.code(mapped.statusCode).send(mapped.payload);
  const statusCode = typeof error === 'object' && error !== null && typeof (error as { statusCode?: unknown }).statusCode === 'number' ? Number((error as { statusCode: number }).statusCode) : 500;
  const code = typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string' ? String((error as { code: string }).code).slice(0, 128) : 'ASTRA_IM_COMMAND_FAILED';
  const message = redactor(error instanceof Error ? error.message : String(error)).text.slice(0, 2_048);
  return reply.code(statusCode).send({ error: code, message });
}

function routeError(code: string, message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { code, statusCode });
}
