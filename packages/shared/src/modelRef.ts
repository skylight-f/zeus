/** 按持久化模型引用还原连接和模型，保留模型 ID 中原有的冒号等字符。 */
export function parseModelRef(value: string): { sourceId: string; modelId: string } | null {
  const boundary = value.indexOf(':');
  if (boundary <= 0 || boundary >= value.length - 1) return null;
  try {
    const sourceId = decodeURIComponent(value.slice(0, boundary));
    const modelId = decodeURIComponent(value.slice(boundary + 1));
    return sourceId && modelId ? { sourceId, modelId } : null;
  } catch {
    return null;
  }
}

/** CodeBuddy 同名的限免与积分模型有独立的 ACP 身份。 */
export const codeBuddyFreeModelId = 'hy4flash-free';
export const codeBuddyCreditModelId = 'hy4flash';

/** 兼容仅开放限免模型时保存的通用 ACP 限额错误。 */
export function isCodeBuddyFreeQuotaError(code: unknown, message: unknown): boolean {
  return code === 'ASTRA_CODEBUDDY_FREE_QUOTA' || (code === 'ASTRA_AGY_QUOTA' && typeof message === 'string' && message.startsWith('CodeBuddy '));
}
