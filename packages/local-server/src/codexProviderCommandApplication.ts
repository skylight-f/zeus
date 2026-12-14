import { commandEnvelopeSchemaGeneration, userFacingErrorCause, type CommandEnvelope, type CommandScopeKind } from '@astra/shared';
import { currentDatabasePerformanceTraceId, type CommandDeliveryReceiptRecord, type CommandDeliveryRepository, type AstraDatabase } from '@astra/storage';
import { hashProviderCommandRequest, parseStoredProviderCommandEnvelope, providerCommandId, providerCommandIdempotencyKey } from './providerCommandIdentity.js';

export type CodexProviderCommandOperation =
  'thread_start' | 'thread_archive' | 'thread_unarchive' | 'thread_delete' | 'thread_compact' | 'turn_start' | 'turn_steer' | 'turn_interrupt' | 'goal_set' | 'goal_clear' | 'server_request_response';

interface ExecuteCodexProviderCommandBase<T> {
  operation: CodexProviderCommandOperation;
  commandKey: string;
  scope: { kind: CommandScopeKind; id: string };
  idempotencyKey: string;
  issuedAt: string;
  resourceId: string;
  requestIdentity: unknown;
  providerGenerationId: string | null;
  acceptedProviderGenerationId?(result: T): string | null;
  acceptedEvidence?(result: T): unknown;
  traceIdentity?: string | null;
  invoke(traceIdentity: string | null): Promise<T>;
  isExplicitRejection?(error: unknown): boolean;
  mutateBusinessState?(result: T): void;
}

export interface ExecuteCodexSessionCommandInput<T> extends ExecuteCodexProviderCommandBase<T> {
  nativeSessionId(result: T): string;
  /**
   * 子命令已经被 Provider 接纳、但父业务投影尚未来得及提交时，只允许按回执中的真实 session 身份做只读恢复。
   * 不提供恢复器的调用仍保持 fail-closed，绝不重新写出。
   */
  recoverAccepted?(nativeSessionId: string, receipt: CommandDeliveryReceiptRecord): Promise<T>;
}

export interface ExecuteCodexTurnCommandInput<T> extends ExecuteCodexProviderCommandBase<T> {
  nativeSessionId: string;
  nativeTurnId(result: T): string;
  /**
   * Provider 已接纳同一 turn 命令时，只允许沿账本中的精确 session/turn 身份继续只读核对。
   * 未提供恢复器的调用仍然失败关闭，绝不把账本回放变成再次写出。
   */
  recoverAccepted?(nativeSessionId: string, nativeTurnId: string, receipt: CommandDeliveryReceiptRecord): Promise<T>;
}

interface CodexProviderCommandPayload extends Record<string, unknown> {
  provider: 'codex';
  operation: CodexProviderCommandOperation;
  resourceId: string;
  requestSha256: string;
}

/** Codex thread/session 与 turn 写操作的统一 prepare → write marker → 四态回执边界。 */
export class CodexProviderCommandApplicationService {
  constructor(
    private readonly db: AstraDatabase,
    private readonly commandDeliveries: CommandDeliveryRepository,
    private readonly now: () => string,
  ) {}

  async executeSession<T>(input: ExecuteCodexSessionCommandInput<T>): Promise<T> {
    const attempt = this.prepare(input, 'provider_session');
    if (attempt.state === 'accepted_replay') {
      const nativeSessionId = requiredIdentity(attempt.receipt.nativeSessionId, 'nativeSessionId');
      if (!input.recoverAccepted) throw commandError('ASTRA_CODEX_PROVIDER_ACCEPTED_RECOVERY_REQUIRED', 'Codex Provider 子命令已接纳，但调用方没有提供只读恢复路径。');
      return input.recoverAccepted(nativeSessionId, attempt.receipt);
    }
    let writeStarted = false;
    try {
      this.commandDeliveries.markProviderWriteStarted({ outboxId: attempt.outboxId, occurredAt: this.now() });
      writeStarted = true;
      const result = await input.invoke(attempt.traceIdentity);
      const nativeSessionId = requiredIdentity(input.nativeSessionId(result), 'nativeSessionId');
      const providerGenerationId = input.acceptedProviderGenerationId?.(result) ?? input.providerGenerationId;
      this.db.durableTransactionSync(() => {
        input.mutateBusinessState?.(result);
        this.commandDeliveries.recordOutcomeInCurrentTransaction({
          outboxId: attempt.outboxId,
          outcome: 'accepted',
          providerId: 'codex',
          providerGenerationId,
          nativeSessionId,
          nativeTurnId: null,
          evidence: {
            source: 'codex_provider_command_application',
            operation: input.operation,
            traceIdentity: attempt.traceIdentity,
            resultIdentity: nativeSessionId,
            ...(input.acceptedEvidence ? { commandEvidence: input.acceptedEvidence(result) } : {}),
          },
          occurredAt: this.now(),
        });
      });
      return result;
    } catch (error) {
      this.recordFailure(attempt.outboxId, attempt.traceIdentity, input, error, writeStarted);
      throw error;
    }
  }

  async executeTurn<T>(input: ExecuteCodexTurnCommandInput<T>): Promise<T> {
    const attempt = this.prepare(input, 'provider_turn');
    if (attempt.state === 'accepted_replay') {
      const nativeSessionId = requiredIdentity(attempt.receipt.nativeSessionId, 'nativeSessionId');
      const nativeTurnId = requiredIdentity(attempt.receipt.nativeTurnId, 'nativeTurnId');
      if (!input.recoverAccepted) throw commandError('ASTRA_CODEX_PROVIDER_ACCEPTED_RECOVERY_REQUIRED', 'Codex Provider turn 已接纳，必须通过 turn 对账恢复，禁止重放。');
      return input.recoverAccepted(nativeSessionId, nativeTurnId, attempt.receipt);
    }
    let writeStarted = false;
    try {
      this.commandDeliveries.markProviderWriteStarted({ outboxId: attempt.outboxId, occurredAt: this.now() });
      writeStarted = true;
      const result = await input.invoke(attempt.traceIdentity);
      const nativeSessionId = requiredIdentity(input.nativeSessionId, 'nativeSessionId');
      const nativeTurnId = requiredIdentity(input.nativeTurnId(result), 'nativeTurnId');
      const providerGenerationId = input.acceptedProviderGenerationId?.(result) ?? input.providerGenerationId;
      this.db.durableTransactionSync(() => {
        input.mutateBusinessState?.(result);
        this.commandDeliveries.recordOutcomeInCurrentTransaction({
          outboxId: attempt.outboxId,
          outcome: 'accepted',
          providerId: 'codex',
          providerGenerationId,
          nativeSessionId,
          nativeTurnId,
          evidence: {
            source: 'codex_provider_command_application',
            operation: input.operation,
            traceIdentity: attempt.traceIdentity,
            resultIdentity: `${nativeSessionId}:${nativeTurnId}`,
            ...(input.acceptedEvidence ? { commandEvidence: input.acceptedEvidence(result) } : {}),
          },
          occurredAt: this.now(),
        });
      });
      return result;
    } catch (error) {
      this.recordFailure(attempt.outboxId, attempt.traceIdentity, input, error, writeStarted);
      throw error;
    }
  }

  private prepare(
    input: ExecuteCodexProviderCommandBase<unknown>,
    destinationKind: 'provider_session' | 'provider_turn',
  ): { state: 'prepared'; outboxId: string; traceIdentity: string | null } | { state: 'accepted_replay'; receipt: CommandDeliveryReceiptRecord } {
    const requestSha256 = hashProviderCommandRequest(input.requestIdentity);
    const traceIdentity = input.traceIdentity === undefined ? currentDatabasePerformanceTraceId() : input.traceIdentity;
    const commandId = providerCommandId('codex', input.operation, input.scope, input.commandKey);
    const freshEnvelope: CommandEnvelope<CodexProviderCommandPayload> = {
      schemaGeneration: commandEnvelopeSchemaGeneration,
      commandId,
      commandType: commandType(input.operation),
      actor: { kind: 'local_api', id: 'astra-local-server' },
      scope: input.scope,
      expectedRevision: null,
      idempotencyKey: providerCommandIdempotencyKey('codex', input.operation, input.idempotencyKey),
      issuedAt: input.issuedAt,
      traceIdentity,
      payload: { provider: 'codex', operation: input.operation, resourceId: input.resourceId, requestSha256 },
    };
    const existing = this.commandDeliveries.get(commandId);
    const envelope = existing
      ? parseStoredProviderCommandEnvelope(existing.inbox.envelopeJson, freshEnvelope, () => commandError('ASTRA_CODEX_PROVIDER_COMMAND_IDENTITY_CONFLICT', '既有 Codex Provider 命令与当前请求身份不一致，拒绝重放。'))
      : freshEnvelope;
    try {
      const prepared = this.commandDeliveries.acceptAndPrepare({
        envelope,
        requestSha256,
        destinationKind,
        destinationId: destinationKind === 'provider_session' ? 'codex:session' : 'codex:turn',
        resourceId: input.resourceId,
        occurredAt: this.now(),
      });
      return { state: 'prepared', outboxId: prepared.outbox.id, traceIdentity: envelope.traceIdentity ?? null };
    } catch (error) {
      if (readErrorCode(error) !== 'ASTRA_COMMAND_DELIVERY_REPLAY_BLOCKED') throw error;
      const latest = this.commandDeliveries.get(commandId)?.attempts.at(-1);
      if (latest?.outcome !== 'accepted' || !latest.receipt) throw error;
      return { state: 'accepted_replay', receipt: latest.receipt };
    }
  }

  private recordFailure(outboxId: string, traceIdentity: string | null, input: ExecuteCodexProviderCommandBase<unknown>, error: unknown, writeStarted: boolean): void {
    const outcome = input.isExplicitRejection?.(error) === true ? 'explicitly_rejected' : writeStarted ? 'outcome_unknown_after_write' : 'failed_before_write';
    try {
      this.commandDeliveries.recordOutcome({
        outboxId,
        outcome,
        providerId: 'codex',
        providerGenerationId: input.providerGenerationId,
        evidence: { source: 'codex_provider_command_application', operation: input.operation, traceIdentity, result: outcome, error: serializeError(error) },
        occurredAt: this.now(),
      });
    } catch (receiptError) {
      if (readErrorCode(receiptError) !== 'ASTRA_COMMAND_DELIVERY_RECEIPT_CONFLICT') throw new AggregateError([error, receiptError], 'Codex Provider 操作与失败回执同时未能收口。');
    }
  }
}

function commandType(operation: CodexProviderCommandOperation): string {
  return `provider.codex.${operation.replaceAll('_', '.')}`;
}

function requiredIdentity(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) throw commandError('ASTRA_CODEX_PROVIDER_IDENTITY_MISSING', `Codex Provider accepted 缺少 ${field}。`);
  return value;
}

function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) return { code: readErrorCode(error), name: error.name, ...userFacingErrorCause(error) };
  return { code: null, name: typeof error, message: String(error) };
}

function readErrorCode(error: unknown): string | null {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null;
}

function commandError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}
