import { type CommandEnvelope } from '@astra/shared';
import { buildRendererCommandRequest, randomIdentity, type RendererCommandPayload } from '../../commandRequest.js';

export const imClientCommandTypes = {
  securityReset: 'security.reset',
  imWechatConnectionCreate: 'im.wechat.connection.create',
  imWechatConnectionCheck: 'im.wechat.connection.check',
  imWechatConnectionUpdate: 'im.wechat.connection.update',
  imWechatConnectionRemove: 'im.wechat.connection.remove',
} as const;

type ImClientCommandType = (typeof imClientCommandTypes)[keyof typeof imClientCommandTypes];

/** 每次用户意图只生成一次不可变正文；Local transport 的连接刷新会 byte-identical 重用该 Body。 */
export async function buildImCommandRequest<TInput extends object>(input: {
  commandType: ImClientCommandType;
  scopeId: string;
  operationPrefix: string;
  value: TInput;
}): Promise<{ command: CommandEnvelope<RendererCommandPayload>; input: TInput }> {
  const operationIdentity = `${input.operationPrefix}_${randomIdentity()}`;
  return buildRendererCommandRequest({
    commandType: input.commandType,
    // 历史线上常量：微信 IM 命令信封沿用该前缀与身份，不得改动。
    commandIdPrefix: 'command_telegram_',
    actorId: 'astra-desktop-telegram-settings',
    scopeKind: 'settings',
    scopeId: input.scopeId,
    operationIdentity,
    value: input.value,
  });
}
