import { createHash } from 'node:crypto';
import { parseCommandEnvelope, type CommandEnvelope } from '@astra/shared';

interface ProviderCommandPayload extends Record<string, unknown> {
  provider: string;
  operation: string;
  resourceId: string;
  requestSha256: string;
}

export function providerCommandId(provider: string, operation: string, scope: CommandEnvelope['scope'], commandKey: string): string {
  return `command_${provider}_${operation}_${hashProviderCommandRequest([scope.kind, scope.id, commandKey]).slice(0, 32)}`;
}

export function providerCommandIdempotencyKey(provider: string, operation: string, value: string): string {
  return `${provider}:${operation}:${sha256(value)}`;
}

export function hashProviderCommandRequest(value: unknown): string {
  return sha256(canonicalJson(value));
}

export function parseStoredProviderCommandEnvelope<T extends ProviderCommandPayload>(serialized: string, expected: CommandEnvelope<T>, identityConflict: () => Error): CommandEnvelope<T> {
  const parsed = parseCommandEnvelope<T>(JSON.parse(serialized) as unknown);
  if (
    parsed.commandId !== expected.commandId ||
    parsed.commandType !== expected.commandType ||
    parsed.scope.kind !== expected.scope.kind ||
    parsed.scope.id !== expected.scope.id ||
    parsed.idempotencyKey !== expected.idempotencyKey ||
    parsed.payload.provider !== expected.payload.provider ||
    parsed.payload.operation !== expected.payload.operation ||
    parsed.payload.resourceId !== expected.payload.resourceId ||
    parsed.payload.requestSha256 !== expected.payload.requestSha256
  ) {
    throw identityConflict();
  }
  return parsed;
}

/** 历史命令的哈希依赖这里的键排序和非 JSON 值处理方式。 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? JSON.stringify(String(value)) : encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(',')}}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
