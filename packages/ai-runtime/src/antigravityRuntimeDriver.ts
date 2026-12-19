import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { codeBuddyCreditModelId, codeBuddyFreeModelId, tokenUsageFields } from '@astra/shared';
import type {
  AcceptedAgentRun,
  AgentDescriptor,
  AgentImageInput,
  AgentRuntimeEvent,
  AgentRuntimeHealthSnapshot,
  AgentRuntimeProbe,
  AgentSessionIdentity,
  AgentSessionSnapshot,
  AgentTurnUsage,
  InterruptAgentRunInput,
  OpenAgentSessionInput,
  ReadAgentSessionInput,
  RespondAgentInteractionInput,
  ResumeAgentSessionInput,
  StartAgentRunInput,
  SupervisedAgentRuntimeDriver,
} from './agentRuntimeContracts.js';
import type { AgentRuntimeRegistration } from './agentRuntimeRegistry.js';
import { installManagedAntigravity, readManagedAntigravity, type AntigravityInstallProgress } from './antigravityInstallation.js';
import { installManagedCodeBuddy, readManagedCodeBuddy, type CodeBuddyInstallProgress } from './codeBuddyInstallation.js';
import { installManagedDoubao, readManagedDoubao, type DoubaoInstallProgress } from './doubaoInstallation.js';
import { cleanupDoubaoAccountHome, doubaoAccountKey, parseDoubaoAuthStatusOutput, prepareDoubaoAccountHome, promoteDoubaoAccountHome, readDoubaoAccountStore, saveDoubaoAccountStore, type DoubaoAccountStore } from './doubaoAccounts.js';
import {
  cleanupCodeBuddyAccountFiles,
  codeBuddyAccountAuthPath,
  defaultCodeBuddyAccountId,
  prepareCodeBuddyAccountDirectory,
  promoteCodeBuddyAccountAuthFile,
  readCodeBuddyAccountStore,
  sanitizeCodeBuddyUserInfo,
  saveCodeBuddyAccountStore,
  type CodeBuddyAccountStore,
  type CodeBuddyStoredAccount,
  type CodeBuddyUserInfo,
} from './codeBuddyAccounts.js';
import { acpPermissionOptions, acpQuestionContent, acpQuestions, acpRecord as record, acpToolProgress, mergeAcpTool, readAcpTool, type AntigravityInteraction } from './antigravityAcpInteractions.js';
export type { AntigravityInteraction } from './antigravityAcpInteractions.js';
import { resolveCliSearchPath } from './cliSearchPath.js';
import { CodexJsonLineDecoder as JsonLineDecoder, type CodexWireId as RpcId, type CodexWireMessage as RpcMessage } from './codexAppServerProtocol.js';
import { businessProcessEnvironment, findExecutable, resolveExecutableInvocation } from './commandExecution.js';
import type { PiSdkRuntimeDriver, PiAstraToolRequest } from './piSdkRuntimeDriver.js';
import type { AcpMcpToolBinding, AcpMcpToolProvider } from './acpNativeTools.js';

/** agy 返回的模型身份，Astra 使用该身份发送模型选择。 */
export interface AntigravityModel {
  id: string;
  name: string;
  /** CLI 声明的积分倍率，不能当作单次请求总费用。 */
  creditRate?: string;
  /** 按型号读取 CLI 的明确声明，不能从积分倍率或名称推断。 */
  supportsImages?: boolean;
  /** 当前型号选中后，agy 返回的原生 thought_level 值。 */
  supportedReasoningEfforts?: string[];
  /** 探测会话切换至该型号后，agy 选定的档位。 */
  defaultReasoningEffort?: string | null;
}

/** 浏览器授权和模型目录的公开状态，凭据始终留在 agy。 */
export interface AntigravityAccountCatalog {
  status: 'idle' | 'checking' | 'missing_cli' | 'installing' | 'sign_in_required' | 'signing_in' | 'verification_required' | 'ready' | 'unavailable';
  models: AntigravityModel[];
  /** 扫码登录流程当前展示的二维码图片，仅内存保存。 */
  qrImageDataUrl?: string;
  /** 验证地址仅在用户点击验证时单独读取。 */
  verificationAvailable?: boolean;
  /** 仅在准备受管 CLI 时公开具体阶段。 */
  installation?: AntigravityInstallProgress | CodeBuddyInstallProgress | DoubaoInstallProgress;
  /** 受管 CLI 的完整路径：未加入系统 PATH 时，指引用户用完整命令完成登录。 */
  managedExecutable?: string;
  /** CodeBuddy 当前激活账号的非敏感身份。 */
  account?: CodeBuddyAccountIdentity;
  /** CodeBuddy 已保存的可切换账号列表。 */
  accounts?: CodeBuddySavedAccount[];
  /** CodeBuddy CLI 声明的登录方式。 */
  loginMethods?: CodeBuddyLoginMethod[];
  /** 下次自动登录优先采用的登录方式。 */
  loginMethod?: string;
  message?: string;
}

/** CodeBuddy 当前账号身份，仅包含界面需要的非敏感字段。 */
export interface CodeBuddyAccountIdentity {
  id: string;
  name: string;
  authType?: string;
  enterpriseName?: string;
}

/** 设置页用于快速切换的已保存账号。 */
export interface CodeBuddySavedAccount extends CodeBuddyAccountIdentity {
  active?: boolean;
}

/** CodeBuddy CLI 在 ACP initialize 中声明的登录方式。 */
export interface CodeBuddyLoginMethod {
  id: string;
  name: string;
  description?: string;
}

/** 能力目录和用量共用 Antigravity 的运行身份。 */
const acpRuntimeIdentities = {
  antigravity: { kind: 'antigravity', displayName: 'Google Antigravity', transport: 'rpc' },
  codebuddy: { kind: 'codebuddy', displayName: 'CodeBuddy', transport: 'rpc' },
  doubao: { kind: 'doubao', displayName: '豆包', transport: 'rpc' },
} as const;

type AcpAgentKind = keyof typeof acpRuntimeIdentities;

/** 共享 ACP 驱动中的所有用户可见提示都使用当前运行时的真实名称。 */
function acpDisplayName(kind: AcpAgentKind): string {
  return acpRuntimeIdentities[kind].displayName;
}

/** 能力目录反映现有账号状态和已知的 Token 预检限制。 */
function describeAcpRuntime(kind: AcpAgentKind, available: boolean): AgentDescriptor {
  return {
    ...acpRuntimeIdentities[kind],
    supportStatus: available ? 'experimental' : 'unavailable',
    visibleToUsers: available,
    capabilities: {},
    preflightTokenCount: { state: 'unavailable', exact: false, source: null, checkedAt: null, reason: `${acpRuntimeIdentities[kind].displayName} ACP 未报告精确的预检 Token 数。` },
  };
}

/** 注册 Antigravity 时只读 ACP 维护的账号状态，未构造驱动时也保留供应商名称。 */
export function createAntigravityRuntimeRegistration(readAccount: () => AntigravityAccountCatalog | undefined, kind: AcpAgentKind = 'antigravity'): AgentRuntimeRegistration {
  /** 账号完成验证并返回模型目录后会进入 ready。 */
  const isActive = () => readAccount()?.status === 'ready';
  return {
    kind,
    readDescriptor: () => describeAcpRuntime(kind, isActive()),
    readUsageProvider: () => ({ name: acpRuntimeIdentities[kind].displayName, kind: 'subscription', active: isActive() }),
  };
}

/** 由 Astra 提供的规则真源目录和账号目录变更通知。 */
export interface AntigravityRuntimeOptions {
  /** 固定的 Astra 规则真源目录，凭据和 CLI 个人配置沿用原生存储。 */
  agentRulesDirectory: string;
  /** 选择对应的官方 ACP 入口。 */
  kind?: AcpAgentKind;
  /** 正式宿主允许在已初始化的官方桌面端目录创建新会话。 */
  shareDesktopHistory?: boolean;
  /** 账号探测确认目录变化后再通知选择器失效。 */
  onAccountCatalogChanged(): void;
  /** Core 签发的会话级 MCP 工具端点；未提供时不向官方 CLI 声明额外工具。 */
  nativeToolProvider?: AcpMcpToolProvider;
}

type AcpConnectionKey = string;
const probeConnectionKey = 'antigravity-cli';
const codeBuddyCancelTimeoutMs = 5_000;
/** CodeBuddy 每个会话独占 ACP 进程；空闲超过该时长后回收，续聊时按原生历史恢复。 */
const codeBuddyIdleSessionTimeoutMs = 5 * 60_000;
/** 账号目录检查后短暂复用探测进程，实际会话独立管理。 */
const accountProbeIdleTimeoutMs = 60_000;

/** 按运行时类型读取 Astra 受管 CLI，两种供应商共用数据根下的独立目录。 */
function readManagedCli(kind: AcpAgentKind, dataRoot: string): string | null {
  if (kind === 'doubao') return readManagedDoubao(dataRoot);
  return kind === 'codebuddy' ? readManagedCodeBuddy(dataRoot) : readManagedAntigravity(dataRoot);
}

/** 与一条官方 ACP 请求对应的回执。 */
interface PendingRpc {
  resolve(result: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Antigravity ACP 按换行传输 JSON-RPC，复用已有的有界帧解码。 */
class AcpConnection {
  /** 使不同 agy 子进程发出的会话事件可区分。 */
  readonly generationId = randomUUID();
  /** 未收到响应的请求由本进程持有。 */
  private readonly pending = new Map<RpcId, PendingRpc>();
  /** 与子进程 stdout 绑定的帧解码器。 */
  private readonly decoder = new JsonLineDecoder();
  /** JSON-RPC 请求 ID 在同一进程内递增。 */
  private nextId = 0;
  /** 终止后拒绝新写入。 */
  private closed = false;
  /** 该连接初始化时官方 CLI 声明的认证方式。 */
  authMethods: unknown[] = [];

  /** 建立子进程读写边界，stderr 可能包含 OAuth 信息，直接消费且不保存。 */
  constructor(
    readonly historyStore: AcpConnectionKey,
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly diagnosticPath: string | null,
    private readonly provider: AcpAgentKind,
    onMessage: (connection: AcpConnection, message: RpcMessage) => void,
    private readonly onClose: (connection: AcpConnection, error: Error) => void,
  ) {
    child.stderr.resume();
    child.stdout.on('data', (chunk: Buffer) => {
      for (const frame of this.decoder.push(chunk)) {
        if (this.closed) break;
        if (frame.type === 'protocol_error') {
          this.close(agyError('ASTRA_AGY_PROTOCOL', `${acpDisplayName(this.provider)} CLI 返回了无法读取的 ACP 消息。`));
          break;
        }
        if ('method' in frame.message) {
          onMessage(this, frame.message);
          continue;
        }
        const reply = this.pending.get(frame.message.id);
        if (!reply) continue;
        this.pending.delete(frame.message.id);
        if (reply.timer) clearTimeout(reply.timer);
        if (frame.message.error) reply.reject(agyRpcError(frame.message.error, this.provider));
        else reply.resolve(frame.message.result);
      }
    });
    child.stdin.on('error', () => this.close());
    child.on('error', () => this.close());
    child.on('close', () => this.close());
  }

  /** 活跃的本地 CLI 进程。 */
  get pid(): number | null {
    return this.child.pid ?? null;
  }

  /** 是否还有未收到回执的 ACP 请求；空闲回收前必须等它们收口。 */
  get hasPendingRequests(): boolean {
    return this.pending.size > 0;
  }

  /** 从当前 CLI 进程的私有诊断读取 Google 账号挑战。 */
  readVerification(): Promise<{ url: string | null } | null> {
    return this.diagnosticPath ? readAntigravityVerification(this.diagnosticPath) : Promise.resolve(null);
  }

  /** 登录有独立的等待区间。轮次由用户停止，不对正常长轮次设置硬超时。 */
  request(method: string, params: object, timeoutMs: number | null = 15_000): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs === null ? null : setTimeout(() => this.close(agyError('ASTRA_AGY_TIMEOUT', `${acpDisplayName(this.provider)} CLI 未及时响应。`)), timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ id, method, params });
      } catch (error) {
        this.close();
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /** 向 CLI 写入一条 ACP 消息，可通过回调确认此帧写入。 */
  write(message: object, onWritten?: (error?: Error | null) => void): void {
    if (this.closed || !this.child.stdin.writable) throw agyError('ASTRA_AGY_EXIT', `${acpDisplayName(this.provider)} CLI 已断开。`);
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n', onWritten);
  }

  /** 等待标准输入确认本帧已写入，管道断开不能当作已交付。 */
  reply(message: object): Promise<void> {
    return new Promise((resolve, reject) => {
      this.write(message, (error) => (error ? reject(error) : resolve()));
    });
  }

  /** 退出或取消登录时收敛当前连接，避免旧回执污染新进程。 */
  close(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    const failure = error ?? agyError('ASTRA_AGY_EXIT', `${acpDisplayName(this.provider)} CLI 已断开。`);
    for (const item of this.pending.values()) {
      if (item.timer) clearTimeout(item.timer);
      item.reject(failure);
    }
    this.pending.clear();
    this.onClose(this, failure);
    if (this.child.exitCode === null) this.child.kill();
  }
}

/** 本地会话的 ACP 配置与当前轮次。 */
interface SessionBinding {
  identity: AgentSessionIdentity;
  connection: AcpConnection;
  config: Record<string, unknown>;
  /** 该原生会话专属的 Astra 原生工具 MCP 接入，关闭或重载时必须释放令牌。 */
  toolBinding?: AcpMcpToolBinding;
  /** 已收口的轮次仍可能收到后台工具的最终结果。 */
  unfinished: Map<string, { runId: string; call: Record<string, unknown> }>;
  /** 空闲回收定时器；仅 CodeBuddy 会话独占进程使用。 */
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** 正在等待用户响应或工具结果的 ACP 交互数量，期间禁止回收。 */
  pendingInteractions: number;
  /** 已进入 startRun 但尚未接纳轮次，期间禁止回收。 */
  starting: boolean;
  run?: {
    id: string;
    text: string;
    /** CLI 用普通消息发送验证提示，等供应商诊断确认后再判定用途。 */
    verificationNotice: string | null;
    messageId: string;
    abort: AbortController;
    cancellation?: Promise<void>;
    completeCancellation?: () => void;
    /** 包含已完成调用，重复终态和迟到的增量沿用同一身份。 */
    tools: Map<string, Record<string, unknown>>;
    /** 当前连续的原生思考摘要与其过程身份。 */
    thought?: { id: string; text: string };
    /** 请求处理失败须与用户选择拒绝区分。 */
    interactionError?: Error;
    /** prompt 结果才提供整轮 Token，用量更新单独报告上下文占用。 */
    usage?: unknown;
    modelId?: string;
    codeBuddyUsage?: Map<string, Record<string, unknown>>;
    stopReason?: string;
    contextUsed?: number;
    contextSize?: number;
  };
}

/** Astra 接受的 Google 账号授权方式。 */
const googleLoginMethod = 'oauth-personal';

/** agy 在选中模型后返回的独立思考档位配置。 */
const thoughtLevelConfig = 'thought_level';

/** agy 在 ACP 正文中返回的账号验证提示。 */
const verificationNotice = '⚠ Verification Required';

/** 将官方 ACP 会话接入 Astra 已有的持久派发和审批。 */
export class AntigravityRuntimeDriver implements PiSdkRuntimeDriver, SupervisedAgentRuntimeDriver {
  /** 持久会话和模型目录共用的 Provider 身份。 */
  readonly kind: AcpAgentKind;
  /** ACP 返回整轮用量，工具之间的消息块不代表独立请求。 */
  readonly usageGranularity = 'turn' as const;
  /** ID 由 agy 分配，不在 Astra 重建。 */
  private readonly sessions = new Map<string, SessionBinding>();
  /** 原生事件仅投影到绑定本运行时的宿主。 */
  private readonly listeners = new Set<(event: AgentRuntimeEvent) => void>();
  /** 未授权时模型目录为空。 */
  private catalog: AntigravityAccountCatalog = { status: 'idle', models: [] };
  /** Google 生成的验证链接，仅保存在当前 Core 内存。 */
  private verificationUrl: string | null = null;
  /** 账号和旧会话仍能使用 CLI 目录，桌面端会话使用独立的 ACP 连接。 */
  private readonly connections = new Map<AcpConnectionKey, AcpConnection>();
  private readonly connecting = new Map<AcpConnectionKey, Promise<AcpConnection>>();
  private probeIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly loadingSessions = new Map<string, Promise<AgentSessionIdentity>>();
  /** 初始化协商的认证方式。 */
  private authMethods: unknown[] = [];
  /** 账号检查和登录不能并发创建探测会话。 */
  private accountOperation: Promise<AntigravityAccountCatalog> | null = null;
  /** 取消登录时同时停止正在进行的程序下载。 */
  private installationAbort: AbortController | null = null;
  /** 已断开的登录流程不能写入后续目录。 */
  private accountRevision = 0;
  /** 只有已选择官方个人 Google 账号的连接才读取缓存凭据。 */
  private googleAccountSelected = false;
  /** Core 终止后不再创建 agy 进程。 */
  private disposed = false;
  /** CodeBuddy 账号档案保存在 Astra 数据根，默认账号沿用本机全局登录。 */
  private codeBuddyAccounts: CodeBuddyAccountStore = { activeId: defaultCodeBuddyAccountId, accounts: [] };
  /** 正在进行的 CodeBuddy 登录目标，用于取消或失败时恢复原账号。 */
  private codeBuddyLogin: { accountId: string; newAccount: boolean; methodId?: string; previousCatalog: AntigravityAccountCatalog } | null = null;
  /** 豆包扫码登录进程与二维码状态，取消或完成时清理。 */
  private doubaoLogin: { child: ChildProcess; qrPath: string | null; cancelled: boolean } | null = null;
  /** 豆包账号档案；每个账号拥有独立隔离的 CLI 用户目录。 */
  private doubaoAccounts: DoubaoAccountStore = { activeId: null, accounts: [] };
  /** 正在进行的豆包扫码登录目标，取消或失败时恢复原账号目录。 */
  private doubaoPendingLogin: { accountId: string; newAccount: boolean; previousCatalog: AntigravityAccountCatalog } | null = null;
  /** 同一进程内的实时事件排序。 */
  private sequence = 0;

  /** 使用 Core 自己的工作目录查询账号和模型目录。 */
  constructor(
    private readonly probeDirectory: string,
    private readonly interact: (request: PiAstraToolRequest, interaction: AntigravityInteraction) => Promise<unknown>,
    private readonly respond: (input: RespondAgentInteractionInput) => Promise<void>,
    private readonly now: () => string,
    private readonly options: AntigravityRuntimeOptions,
  ) {
    this.kind = options.kind ?? 'antigravity';
    if (this.kind === 'codebuddy') this.codeBuddyAccounts = readCodeBuddyAccountStore(this.probeDirectory);
    if (this.kind === 'doubao') this.doubaoAccounts = readDoubaoAccountStore(this.probeDirectory);
  }

  private get connection(): AcpConnection | undefined {
    return this.connections.get(probeConnectionKey);
  }

  private get desktopHistoryDirectory(): string | null {
    if (this.kind !== 'antigravity' || !this.options.shareDesktopHistory) return null;
    const directory = join(homedir(), '.gemini', 'antigravity', 'conversations');
    return statSync(directory, { throwIfNoEntry: false })?.isDirectory() ? directory : null;
  }

  /** 读取缓存的状态，无副作用。 */
  readAccount(): AntigravityAccountCatalog {
    return this.withManagedAccountCatalogExtras(this.catalog);
  }

  /** 只有通过账号检查的目录可以供模型选择器使用。 */
  readAvailableModels(): AntigravityModel[] {
    return this.catalog.status === 'ready' ? this.catalog.models : [];
  }

  /** 仅在账号仍待验证时向显式的验证操作提供官方链接。 */
  readVerificationUrl(): string | null {
    return this.catalog.status === 'verification_required' ? this.verificationUrl : null;
  }

  /** 冷启动复用本机此前通过 Astra 接入的官方个人 Google 账号。 */
  restoreGoogleAccount(): Promise<AntigravityAccountCatalog> {
    this.googleAccountSelected = true;
    return this.refreshAccount();
  }

  /** 使用 agy 已保存的 Google 账号检查模型目录。 */
  refreshAccount(): Promise<AntigravityAccountCatalog> {
    if (this.accountOperation) return this.accountOperation;
    if (this.kind === 'antigravity' && !this.googleAccountSelected) {
      this.setAccountCatalog({ status: readManagedCli(this.kind, this.probeDirectory) ? 'sign_in_required' : 'missing_cli', models: [] });
      return Promise.resolve(this.catalog);
    }
    if (this.kind === 'doubao' && !this.doubaoAccounts.activeId) {
      this.setAccountCatalog({ status: readManagedCli(this.kind, this.probeDirectory) ? 'sign_in_required' : 'missing_cli', models: [] });
      return Promise.resolve(this.catalog);
    }
    if (this.catalog.status === 'verification_required') {
      if ([...this.sessions.values()].some((session) => session.run)) return Promise.resolve(this.catalog);
      // 新进程会重新检查 Google 账号，当前进程的诊断仍保留上一次拒绝。
      this.closeConnections();
    }
    return this.checkAccount(false);
  }

  /** 在后台推进官方浏览器授权，界面可以取消。 */
  beginLogin(options: { newAccount?: boolean; methodId?: string } = {}): AntigravityAccountCatalog {
    if (this.accountOperation || [...this.sessions.values()].some((session) => session.run)) return this.readAccount();
    if (this.kind === 'doubao') {
      const newAccount = options.newAccount === true || !this.doubaoAccounts.activeId;
      const accountId = newAccount ? randomUUID() : this.doubaoAccounts.activeId!;
      this.doubaoPendingLogin = { accountId, newAccount, previousCatalog: this.readAccount() };
      prepareDoubaoAccountHome(this.probeDirectory, accountId);
      void this.checkAccount(true);
      return this.readAccount();
    }
    if (this.kind === 'codebuddy') {
      const newAccount = options.newAccount === true;
      const accountId = newAccount ? randomUUID() : this.codeBuddyAccounts.activeId;
      this.codeBuddyLogin = {
        accountId,
        newAccount,
        ...(options.methodId ? { methodId: options.methodId } : {}),
        previousCatalog: this.readAccount(),
      };
      if (newAccount) prepareCodeBuddyAccountDirectory(this.probeDirectory, accountId);
    }
    void this.checkAccount(true);
    return this.readAccount();
  }

  /** 快速切换到已保存的 CodeBuddy 或豆包账号，无需重新授权。 */
  async switchAccount(accountId: string): Promise<AntigravityAccountCatalog> {
    if (this.kind !== 'codebuddy' && this.kind !== 'doubao') throw agyError('ASTRA_AGY_OPERATION_UNAVAILABLE', '此操作仅适用于多账号运行时。');
    if (this.accountOperation || [...this.sessions.values()].some((session) => session.run)) {
      throw agyError('ASTRA_AGY_BUSY', `请等 ${acpRuntimeIdentities[this.kind].displayName} 当前操作或会话结束后再切换账号。`);
    }
    if (this.kind === 'doubao') {
      const target = this.doubaoAccounts.accounts.find((account) => account.id === accountId);
      if (!target) throw agyError('ASTRA_AGY_ACCOUNT_NOT_FOUND', '未找到要切换的豆包账号。');
      if (this.doubaoAccounts.activeId === target.id) return this.refreshAccount();
      this.doubaoAccounts.activeId = target.id;
      saveDoubaoAccountStore(this.probeDirectory, this.doubaoAccounts);
      this.setAccountCatalog({ status: 'checking', models: [] });
      this.closeConnections();
      return this.refreshAccount();
    }
    const target = this.codeBuddyAccounts.accounts.find((account) => account.id === accountId);
    if (!target) throw agyError('ASTRA_AGY_ACCOUNT_NOT_FOUND', '未找到要切换的 CodeBuddy 账号。');
    if (this.codeBuddyAccounts.activeId === target.id) return this.refreshAccount();
    this.codeBuddyAccounts.activeId = target.id;
    saveCodeBuddyAccountStore(this.probeDirectory, this.codeBuddyAccounts);
    this.setAccountCatalog({ status: 'checking', models: [] });
    this.closeConnections();
    return this.refreshAccount();
  }

  /** 用豆包网页账号昵称补全本地账号显示名；只保存昵称，不保存原始账号 ID。 */
  updateDoubaoAccountName(accountId: string, name: string): boolean {
    if (this.kind !== 'doubao') return false;
    const account = this.doubaoAccounts.accounts.find((item) => item.id === accountId);
    const trimmed = name.trim().slice(0, 80);
    if (!account || !trimmed || account.name === trimmed) return false;
    account.name = trimmed;
    saveDoubaoAccountStore(this.probeDirectory, this.doubaoAccounts);
    return true;
  }

  /** 取消正在等待的登录，不影响已建立的项目会话。 */
  cancelLogin(): AntigravityAccountCatalog {
    if (this.catalog.status === 'installing' || this.catalog.status === 'signing_in') {
      this.accountRevision++;
      this.installationAbort?.abort();
      this.accountOperation = null;
      if (this.kind === 'doubao') {
        const login = this.doubaoLogin;
        if (login) {
          login.cancelled = true;
          this.doubaoLogin = null;
          login.child.kill();
        }
        const pending = this.doubaoPendingLogin;
        this.doubaoPendingLogin = null;
        if (pending?.newAccount) cleanupDoubaoAccountHome(this.probeDirectory, pending.accountId);
        this.closeConnections();
        if (pending?.previousCatalog.status === 'ready') {
          this.setAccountCatalog({ status: 'checking', models: [] });
          void this.refreshAccount().catch(() => undefined);
          return this.readAccount();
        }
        const maybeExecutable = readManagedCli(this.kind, this.probeDirectory) ?? findExecutable('doubao', process.env, this.probeDirectory);
        this.setAccountCatalog({ status: maybeExecutable ? 'sign_in_required' : 'missing_cli', models: [] });
        return this.readAccount();
      }
      if (this.kind === 'codebuddy' && this.codeBuddyLogin) {
        const login = this.codeBuddyLogin;
        this.codeBuddyLogin = null;
        if (login.newAccount) {
          if (login.accountId !== defaultCodeBuddyAccountId) cleanupCodeBuddyAccountFiles(this.probeDirectory, login.accountId);
          this.closeConnections();
          if (login.previousCatalog.status === 'ready') {
            this.setAccountCatalog({ status: 'checking', models: [] });
            void this.refreshAccount().catch(() => undefined);
          } else this.setAccountCatalog(login.previousCatalog);
          return this.readAccount();
        }
      }
      const managedExecutable = this.managedExecutableHint();
      this.setAccountCatalog({ status: managedExecutable ? 'sign_in_required' : 'missing_cli', models: [], ...(managedExecutable ? { managedExecutable } : {}) });
      this.closeConnections();
    }
    return this.readAccount();
  }

  /** 提交 Astra 的接入退出后，释放当前连接、模型目录和验证链接。 */
  async logoutAccount(disableRestore: () => Promise<void>): Promise<AntigravityAccountCatalog> {
    if (this.accountOperation || [...this.sessions.values()].some((session) => session.run)) {
      throw agyError('ASTRA_AGY_BUSY', `请等 ${acpDisplayName(this.kind)} 当前操作或会话结束后再退出登录。`);
    }
    const previous = this.catalog;
    this.catalog = { status: 'checking', models: [] };
    const operation = (async () => {
      await disableRestore();
      if (this.kind === 'doubao') await this.logoutDoubao();
      this.googleAccountSelected = false;
      this.verificationUrl = null;
      this.setAccountCatalog({ status: 'sign_in_required', models: [] });
      this.closeConnections();
      return this.catalog;
    })();
    this.accountOperation = operation;
    try {
      return await operation;
    } catch (error) {
      this.setAccountCatalog(previous);
      throw error;
    } finally {
      this.accountOperation = null;
    }
  }

  /** 能力探测仅陈述已经观察到的 CLI 和账号状态。 */
  async probe(): Promise<AgentRuntimeProbe> {
    return { available: this.catalog.status === 'ready', checkedAt: this.now(), adapterVersion: null, binaryVersion: null, protocolVersion: this.connection ? 'acp' : null, reason: this.catalog.status };
  }

  /** 标记 Antigravity 的会话操作及确实缺失的计数能力。 */
  async readCapabilities(): Promise<AgentDescriptor> {
    return describeAcpRuntime(this.kind, this.catalog.status === 'ready');
  }

  /** 在选定的官方会话目录中创建原生会话。 */
  async openSession(input: OpenAgentSessionInput): Promise<AgentSessionIdentity> {
    const cliConnection = await this.requireAccount();
    const connection = this.kind === 'codebuddy' ? await this.connectCodeBuddySession(input.cwd) : this.desktopHistoryDirectory ? await this.connect('antigravity') : cliConnection;
    const toolBinding = this.issueNativeToolBinding();
    try {
      const config = record(await connection.request('session/new', { cwd: input.cwd, mcpServers: toolBinding?.mcpServers ?? [] }));
      if (typeof config.sessionId !== 'string' || !config.sessionId) throw agyError('ASTRA_AGY_PROTOCOL', `${acpRuntimeIdentities[this.kind].displayName} CLI 未返回会话 ID。`);
      const identity = this.bind(connection, config.sessionId, config, input.cwd, toolBinding);
      toolBinding?.bind(identity.nativeSessionId);
      return identity;
    } catch (error) {
      toolBinding?.close();
      if (this.kind === 'codebuddy') connection.close();
      throw error;
    }
  }

  /** 使用原生会话 ID 恢复，历史展示继续使用 Astra 已保存的事件。 */
  async resumeSession(input: ResumeAgentSessionInput): Promise<AgentSessionIdentity> {
    if (!input.cwd) throw agyError('ASTRA_AGY_SESSION', `${acpDisplayName(this.kind)} 会话缺少工作目录。`);
    const loading = this.loadingSessions.get(input.nativeSessionId);
    if (loading) return loading;
    const operation = (async () => {
      const cliConnection = await this.requireAccount();
      const present = this.sessions.get(input.nativeSessionId);
      if (present && !this.needsSessionReload(present.identity)) return present.identity;
      const connection = present?.connection ?? (this.kind === 'codebuddy' ? await this.connectCodeBuddySession(input.cwd!) : this.usesDesktopHistory(input) ? await this.connect('antigravity') : cliConnection);
      if (present) {
        await connection.request('session/close', { sessionId: input.nativeSessionId });
        present.toolBinding?.close();
        this.sessions.delete(input.nativeSessionId);
      }
      const toolBinding = this.issueNativeToolBinding();
      try {
        const config = record(await connection.request('session/load', { sessionId: input.nativeSessionId, cwd: input.cwd, mcpServers: toolBinding?.mcpServers ?? [] }));
        const identity = this.bind(connection, input.nativeSessionId, config, input.cwd, toolBinding);
        toolBinding?.bind(identity.nativeSessionId);
        return identity;
      } catch (error) {
        toolBinding?.close();
        if (this.kind === 'codebuddy') connection.close();
        throw error;
      }
    })();
    const tracked = operation.finally(() => this.loadingSessions.delete(input.nativeSessionId));
    this.loadingSessions.set(input.nativeSessionId, tracked);
    return tracked;
  }

  /** 当前会话的每次 open/load 都签发独立令牌，工具回调只回收到当前活动轮次。 */
  private issueNativeToolBinding(): AcpMcpToolBinding | undefined {
    return this.options.nativeToolProvider?.issue({
      getRunId: (nativeSessionId) => this.sessions.get(nativeSessionId)?.run?.id ?? null,
    });
  }

  /** 每次继续前重新加载空闲桌面会话，使最新的桌面端轮次进入模型上下文。 */
  needsSessionReload(identity: AgentSessionIdentity): boolean {
    const session = this.sessions.get(identity.nativeSessionId);
    return !session || session.connection.generationId !== identity.runtimeInstanceId || (session.connection.historyStore === 'antigravity' && !session.run && session.unfinished.size === 0);
  }

  /** 旧 Astra 会话以既有 CLI 目录为准，桌面端会话沿用已保存的原生路径。 */
  private usesDesktopHistory(input: ResumeAgentSessionInput): boolean {
    const directory = this.desktopHistoryDirectory;
    if (!directory || !isAntigravitySessionId(input.nativeSessionId)) return false;
    const database = `${input.nativeSessionId}.db`;
    const trajectory = `${input.nativeSessionId}.pb`;
    if (input.nativeSessionPath === join(directory, database) || input.nativeSessionPath === join(directory, trajectory)) return true;
    const cliDirectory = join(homedir(), '.gemini', 'antigravity-cli', 'conversations');
    if (existsSync(join(cliDirectory, database)) || existsSync(join(cliDirectory, trajectory))) return false;
    return existsSync(join(directory, database)) || existsSync(join(directory, trajectory));
  }

  /** 模型、操作模式与思考档位确认后才持久接纳并发送提示词。 */
  async startRun(input: StartAgentRunInput): Promise<AcceptedAgentRun> {
    await this.requireAccount();
    const session = this.requireSession(input.session);
    session.starting = true;
    this.clearIdleTimer(session);
    try {
      return await this.runAcceptedTurn(input, session);
    } finally {
      session.starting = false;
      if (!session.run) this.scheduleIdleReap(session);
    }
  }

  /** 完成模型、模式与档位确认后提交 ACP 提示词；调用方已持有会话启动期标记。 */
  private async runAcceptedTurn(input: StartAgentRunInput, session: SessionBinding): Promise<AcceptedAgentRun> {
    const { connection } = session;
    if (session.run) throw agyError('ASTRA_AGY_BUSY', `${acpRuntimeIdentities[this.kind].displayName} 会话已有运行中的轮次。`);
    if (this.kind === 'doubao' && input.images?.length) throw agyError('ASTRA_AGY_UNSUPPORTED', '豆包 CLI 的 ACP 会话当前不接受图片内容，请移除图片后重试。');
    const sessionId = session.identity.nativeSessionId;
    const config = selectConfig(session.config, 'model');
    if ((this.kind === 'codebuddy' || this.kind === 'doubao') && (!config || !input.model || !this.catalog.models.some((model) => model.id === input.model?.modelId))) {
      throw agyError('ASTRA_ACP_MODEL_UNCONFIRMED', `${acpRuntimeIdentities[this.kind].displayName} 未确认所选模型，消息尚未发送。`);
    }
    if (input.model && config) {
      if (!config.options.some((model) => model.id === input.model?.modelId)) throw agyError('ASTRA_AGY_MODEL_UNAVAILABLE', '当前账号无法使用所选模型。');
      if (config.current !== input.model.modelId) {
        await this.setConfig(connection, session, config.id, input.model.modelId);
        if (selectConfig(session.config, 'model')?.current !== input.model.modelId) {
          throw agyError('ASTRA_ACP_MODEL_UNCONFIRMED', 'ACP 未确认所选模型，消息尚未发送。');
        }
      }
    } else if (input.model) {
      const models = record(session.config.models);
      if (models.currentModelId !== input.model.modelId) {
        if (!legacyModels(models).some((model) => model.id === input.model?.modelId)) throw agyError('ASTRA_AGY_MODEL_UNAVAILABLE', '当前账号无法使用所选模型。');
        await connection.request('session/set_model', { sessionId, modelId: input.model.modelId });
        models.currentModelId = input.model.modelId;
      }
    }
    const mode = selectConfig(session.config, 'mode');
    const legacyModes = record(session.config.modes);
    const availableModes = mode?.options.map((item) => item.id) ?? (Array.isArray(legacyModes.availableModes) ? legacyModes.availableModes.map((item) => record(item).id) : []);
    const modeId = input.workMode === 'plan' || input.permissionMode === 'read-only' ? 'plan' : this.kind === 'antigravity' && input.permissionMode === 'auto-review' && availableModes.includes('auto') ? 'auto' : 'default';
    const currentMode = mode?.current ?? legacyModes.currentModeId;
    if (currentMode !== modeId) {
      if (mode?.options.some((item) => item.id === modeId)) {
        await this.setConfig(connection, session, mode.id, modeId);
        const confirmed = selectConfig(session.config, 'mode')?.current;
        if (confirmed !== modeId && !(modeId === 'auto' && confirmed === 'default')) throw agyError('ASTRA_AGY_MODE_UNCONFIRMED', `${acpDisplayName(this.kind)} 未确认本轮权限模式，消息尚未发送。`);
      } else if (availableModes.includes(modeId)) {
        await connection.request('session/set_mode', { sessionId, modeId });
        legacyModes.currentModeId = modeId;
      } else if (modeId !== 'default' || currentMode) throw agyError('ASTRA_AGY_MODE_UNAVAILABLE', `当前 ${acpDisplayName(this.kind)} 会话无法切换到所需的权限模式。`);
    }
    if (input.thinkingLevel) {
      /** agy 在模型或模式切换时可能重算档位，使用此时的回执核验。 */
      const thinking = selectConfig(session.config, thoughtLevelConfig);
      if (!thinking?.options.some((option) => option.id === input.thinkingLevel)) throw agyError('ASTRA_AGY_EFFORT_UNAVAILABLE', `${acpDisplayName(this.kind)} 当前会话未开放所选思考档位。`);
      if (thinking.current !== input.thinkingLevel) {
        await this.setConfig(connection, session, thinking.id, input.thinkingLevel);
        if (selectConfig(session.config, thoughtLevelConfig)?.current !== input.thinkingLevel) throw agyError('ASTRA_AGY_EFFORT_UNCONFIRMED', `${acpDisplayName(this.kind)} 未确认所选思考档位，消息尚未发送。`);
      }
    }
    // 模式和思考档位切换可能重算配置，发送前再核对实际计费模型。
    if ((this.kind === 'codebuddy' || this.kind === 'doubao') && selectConfig(session.config, 'model')?.current !== input.model?.modelId)
      throw agyError('ASTRA_ACP_MODEL_UNCONFIRMED', `${acpRuntimeIdentities[this.kind].displayName} 模型已改变，消息尚未发送。`);
    if (this.connections.get(connection.historyStore) !== connection) throw agyError('ASTRA_AGY_EXIT', `${acpDisplayName(this.kind)} CLI 已断开，消息尚未发送。`);
    const acceptance = { nativeRunId: randomUUID(), acceptedAt: this.now() };
    /** 该轮持有 ACP 原生会话内的正文和工具状态。 */
    const run: NonNullable<SessionBinding['run']> = { id: acceptance.nativeRunId, modelId: input.model?.modelId, messageId: randomUUID(), text: '', verificationNotice: null, abort: new AbortController(), tools: new Map() };
    const prompt = [{ type: 'text', text: [input.content, input.untrustedContext?.content].filter(Boolean).join('\n\n') }, ...(input.images ?? []).map((image) => ({ type: 'image', data: image.data, mimeType: image.mimeType }))];
    input.preflightResult?.(true);
    input.durableTransactionSync?.(acceptance);
    session.run = run;
    setImmediate(() => {
      if (session.run !== run) return;
      if (run.abort.signal.aborted) {
        this.finish(session, true, null);
        return;
      }
      if (this.catalog.status === 'verification_required') {
        this.finish(session, false, antigravityVerificationError());
        return;
      }
      void (async () => {
        try {
          input.providerWriteMayStart?.();
          const result = record(await connection.request('session/prompt', { sessionId, prompt }, null));
          run.usage = result.usage;
          if (typeof result.stopReason === 'string') run.stopReason = result.stopReason;
          const cancelled = result.stopReason === 'cancelled';
          const verification = !cancelled && (run.verificationNotice || run.text.trim() === verificationNotice) ? await connection.readVerification() : null;
          if (session.run !== run) return;
          if (verification && !run.abort.signal.aborted) {
            this.requireVerification(this.catalog.models, verification.url);
            this.finish(session, false, antigravityVerificationError());
            return;
          }
          this.finish(session, cancelled, cancelled ? null : (run.interactionError ?? acpStopError(result.stopReason, this.kind)));
        } catch (error) {
          if (session.run === run) this.finish(session, false, error instanceof Error ? error : agyError('ASTRA_AGY_RUN_FAILED', `${acpRuntimeIdentities[this.kind].displayName} 请求失败。`));
        }
      })();
    });
    return acceptance;
  }

  /** 活跃提示词完成后可继续原生会话。 */
  followUp(input: StartAgentRunInput): Promise<AcceptedAgentRun> {
    return this.startRun(input);
  }

  /** ACP 当前轮次的提示词保持不变。 */
  async steerRun(): Promise<never> {
    throw unsupportedAgyOperation();
  }

  /** ACP 的上下文压缩由 agy 管理。 */
  async compactSession(): Promise<never> {
    throw unsupportedAgyOperation();
  }

  /** ACP 可以恢复自己的会话，便携历史由宿主在能力入口约束。 */
  async importPortableHistory(): Promise<never> {
    throw unsupportedAgyOperation();
  }

  /** 独立的权限审查由用户操作完成。 */
  async reviewPermission(): Promise<never> {
    throw unsupportedAgyOperation();
  }

  /** ACP 目录由官方会话响应更新。 */
  invalidateModelRuntime(): void {}

  /** 取消原生轮次并释放挂起的工具审批。 */
  async interruptRun(input: InterruptAgentRunInput): Promise<void> {
    const session = this.requireSession(input.session);
    const run = session.run;
    if (run?.id !== input.nativeRunId) return;
    if (run.cancellation) return run.cancellation;
    run.abort.abort();
    session.connection.write({ method: 'session/cancel', params: { sessionId: input.session.nativeSessionId } });
    if (this.kind !== 'codebuddy') return;
    // CLI 可能不返回已取消轮次的终态。超时后回收会话进程，续聊时恢复原生历史。
    run.cancellation = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        session.connection.close(agyError('ASTRA_PROVIDER_WORKER_RESULT_UNKNOWN', 'CodeBuddy 未确认取消，已关闭此会话的 CLI 连接。'));
      }, codeBuddyCancelTimeoutMs);
      run.completeCancellation = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    return run.cancellation;
  }

  /** 将宿主已经持久接纳的批准或拒绝交回 ACP。 */
  respondToInteraction(input: RespondAgentInteractionInput): Promise<void> {
    return this.respond(input);
  }

  /** 查询本地绑定状态，不为读取状态发送模型请求。 */
  async readSession(input: ReadAgentSessionInput): Promise<AgentSessionSnapshot> {
    const session = this.requireSession(input.session);
    return { session: session.identity, state: session.run ? 'active' : 'idle', raw: null };
  }

  /** 恢复官方连接，不再次提交上一轮提示词。 */
  async recover(): Promise<void> {
    await this.refreshAccount();
  }

  /** 将恢复结果反馈给宿主运行健康页面。 */
  async recoverRuntime(): Promise<AgentRuntimeHealthSnapshot> {
    await this.recover();
    return this.getRuntimeHealth();
  }

  /** Core 关闭时退出子进程，Google 账号由 agy 保存。 */
  async close(): Promise<void> {
    this.disposed = true;
    this.accountRevision++;
    this.installationAbort?.abort();
    this.clearPendingCodeBuddyLogin();
    if (this.doubaoLogin) {
      this.doubaoLogin.cancelled = true;
      this.doubaoLogin.child.kill();
      this.doubaoLogin = null;
    }
    if (this.doubaoPendingLogin) {
      if (this.doubaoPendingLogin.newAccount) cleanupDoubaoAccountHome(this.probeDirectory, this.doubaoPendingLogin.accountId);
      this.doubaoPendingLogin = null;
    }
    this.closeConnections();
    this.catalog = { status: 'idle', models: [] };
  }

  /** 读取当前连接状态及原生进程。 */
  getRuntimeHealth(): AgentRuntimeHealthSnapshot {
    return {
      agentKind: this.kind,
      transport: 'rpc',
      generationId: this.connection?.generationId ?? null,
      lifecycle: this.connection ? (this.catalog.status === 'ready' ? 'healthy' : 'starting') : 'stopped',
      protocolVersion: this.connection ? 'acp' : null,
      processId: this.connection?.pid ?? null,
      checkedAt: this.now(),
      consecutiveFailures: 0,
      circuit: { state: 'closed', openedAt: null, reason: null, recovery: 'explicit' },
      lastFailure: null,
    };
  }

  /** 注册持久会话编排使用的事件订阅。 */
  subscribe(listener: (event: AgentRuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 在新进程内用目标账号凭据文件完成浏览器授权，成功后再用活动账号探测模型。 */
  private async loginCodeBuddy(revision: number): Promise<void> {
    const login = this.codeBuddyLogin;
    if (!login) return;
    const connection = await this.connect(`codebuddy-login:${randomUUID()}`, this.probeDirectory, this.codeBuddyLoginAuthFile());
    try {
      if (revision !== this.accountRevision) return;
      const methodId = this.chooseCodeBuddyLoginMethod(connection, login.methodId);
      if (!methodId) throw agyError('ASTRA_AGY_PROTOCOL', 'CodeBuddy CLI 未提供可用的登录方式。');
      const result = record(await connection.request('authenticate', { methodId }, 10 * 60_000));
      if (revision !== this.accountRevision) return;
      const meta = record(result._meta);
      let info = sanitizeCodeBuddyUserInfo(meta['codebuddy.ai/userinfo']);
      if (!info) info = await this.readCodeBuddyUserInfo(connection);
      if (!info) throw agyError('ASTRA_AGY_AUTH_REQUIRED', 'CodeBuddy 登录未返回账号信息，请重试。');
      connection.close();
      if (revision !== this.accountRevision) return;
      this.completeCodeBuddyLogin(info, methodId);
    } finally {
      connection.close();
    }
  }

  /** 启动豆包 CLI 的二维码登录，二维码图片只保存在当前账号目录内存中。 */
  private async loginDoubao(revision: number): Promise<void> {
    const pending = this.doubaoPendingLogin;
    const accountId = pending?.accountId ?? this.doubaoAccounts.activeId;
    if (!accountId) throw agyError('ASTRA_AGY_AUTH_REQUIRED', '请先添加豆包账号。');
    const env = await this.doubaoEnvironment(accountId);
    const executable = readManagedDoubao(this.probeDirectory) ?? findExecutable('doubao', env, this.probeDirectory);
    if (!executable) throw agyError('ASTRA_AGY_MISSING', '未找到豆包 CLI，请在设置中点击登录准备。');
    const invocation = resolveExecutableInvocation(executable, ['login', '--qr=png'], { env, cwd: this.probeDirectory });
    const child = spawn(invocation.command, invocation.args, { cwd: this.probeDirectory, env: invocation.env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, stdio: ['ignore', 'pipe', 'pipe'] });
    const login: { child: ChildProcess; qrPath: string | null; cancelled: boolean } = { child, qrPath: null, cancelled: false };
    this.doubaoLogin = login;
    child.stdout?.setEncoding('utf8');
    child.stderr?.resume();
    let buffer = '';
    let outputText = '';
    let exitCode: number | null = null;
    const readQr = async (path: string) => {
      try {
        const png = await readFile(path);
        if (revision !== this.accountRevision || this.doubaoLogin !== login || login.cancelled) return;
        login.qrPath = path;
        if (this.catalog.status === 'signing_in') this.setAccountCatalog({ ...this.catalog, qrImageDataUrl: `data:image/png;base64,${png.toString('base64')}` });
      } catch {
        // 文件可能刚写出或已被 CLI 清理，下一次输出或状态刷新会继续核对。
      }
    };
    child.stdout?.on('data', (chunk: string | Buffer) => {
      buffer += String(chunk);
      for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        outputText += `${line}\n`;
        if (line.startsWith('QR_IMAGE=')) void readQr(line.slice('QR_IMAGE='.length));
      }
    });
    const completed = new Promise<number>((resolve) => {
      const timer = setTimeout(() => {
        if (exitCode === null && this.doubaoLogin === login) child.kill();
      }, 10 * 60_000);
      timer.unref?.();
      child.once('error', () => resolve(1));
      child.once('close', (code) => {
        clearTimeout(timer);
        exitCode = code ?? 1;
        resolve(exitCode);
      });
    });
    const code = await completed;
    if (this.doubaoLogin === login) this.doubaoLogin = null;
    if (login.cancelled || revision !== this.accountRevision) return;
    if (code !== 0) throw agyError('ASTRA_AGY_AUTH_REQUIRED', '豆包扫码登录未完成，请重试。');
    let info = parseDoubaoAuthStatusOutput(outputText);
    if (!info.userId) {
      const status = await this.readDoubaoAuthStatus(executable, env);
      info = status;
    }
    if (revision !== this.accountRevision) return;
    this.completeDoubaoLogin(info);
  }

  /** 读取豆包官方 auth status 输出中的账号标识；只解析非敏感字段。 */
  private async readDoubaoAuthStatus(executable: string, env: NodeJS.ProcessEnv): Promise<{ userId: string | null; name: string | null }> {
    const invocation = resolveExecutableInvocation(executable, ['auth', 'status', '--verify'], { env, cwd: this.probeDirectory });
    return new Promise((resolve) => {
      execFile(
        invocation.command,
        invocation.args,
        { cwd: this.probeDirectory, env: invocation.env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, timeout: 30_000, encoding: 'utf8' },
        (error, stdout, stderr) => {
          if (error) resolve({ userId: null, name: null });
          else resolve(parseDoubaoAuthStatusOutput(`${stdout}\n${stderr}`));
        },
      );
    });
  }

  /** 登录成功后保存豆包账号元数据；重复账号复用既有档案并保留最新隔离目录。 */
  private completeDoubaoLogin(info: { userId: string | null; name: string | null }): void {
    const pending = this.doubaoPendingLogin;
    this.doubaoPendingLogin = null;
    const store = this.doubaoAccounts;
    const originalId = pending?.accountId ?? store.activeId;
    if (!originalId) return;
    const key = info.userId ? doubaoAccountKey(info.userId) : undefined;
    let targetId = originalId;
    let account = store.accounts.find((item) => item.id === originalId);
    if (pending?.newAccount && key) {
      const duplicate = store.accounts.find((item) => item.id !== originalId && item.key === key);
      if (duplicate) {
        if (promoteDoubaoAccountHome(this.probeDirectory, originalId, duplicate.id)) {
          targetId = duplicate.id;
          account = duplicate;
        } else {
          cleanupDoubaoAccountHome(this.probeDirectory, originalId);
          targetId = duplicate.id;
          account = duplicate;
        }
      }
    }
    if (!account) {
      account = { id: targetId, name: info.name ?? '' };
      store.accounts.push(account);
    }
    if (info.name) account.name = info.name;
    if (!account.name) account.name = `豆包账号 ${store.accounts.indexOf(account) + 1}`;
    if (key) account.key = key;
    store.activeId = account.id;
    if (originalId !== targetId) cleanupDoubaoAccountHome(this.probeDirectory, originalId);
    saveDoubaoAccountStore(this.probeDirectory, store);
  }

  /** 退出豆包官方 CLI 当前保存的账号，再清除界面目录。 */
  private async logoutDoubao(): Promise<void> {
    const env = await this.doubaoEnvironment();
    const executable = readManagedDoubao(this.probeDirectory) ?? findExecutable('doubao', env, this.probeDirectory);
    if (!executable) return;
    const invocation = resolveExecutableInvocation(executable, ['logout'], { env, cwd: this.probeDirectory });
    await new Promise<void>((resolve, reject) => {
      execFile(invocation.command, invocation.args, { cwd: this.probeDirectory, env: invocation.env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, timeout: 30_000 }, (error) => {
        if (error) reject(agyError('ASTRA_AGY_RPC', '退出豆包账号失败，请检查 CLI 后重试。'));
        else resolve();
      });
    });
  }

  /** 登录走官方个人账号，后台探测期间保留已有的可用目录。 */
  private checkAccount(login: boolean, background = false): Promise<AntigravityAccountCatalog> {
    if (this.kind === 'doubao' && !login && !this.doubaoAccounts.activeId) {
      this.setAccountCatalog({ status: readManagedCli(this.kind, this.probeDirectory) ? 'sign_in_required' : 'missing_cli', models: [] });
      return Promise.resolve(this.readAccount());
    }
    const revision = ++this.accountRevision;
    const needsInstallation = login && !readManagedCli(this.kind, this.probeDirectory);
    if (!background && (login || this.catalog.status !== 'ready')) this.catalog = needsInstallation ? { status: 'installing', models: [], installation: { stage: 'preparing' } } : { status: login ? 'signing_in' : 'checking', models: [] };
    /** CodeBuddy 登录会切换凭据文件，先关闭旧连接，避免复用旧账号的进程环境。 */
    if (login && this.kind === 'codebuddy') this.closeConnections();
    const operation = (async () => {
      /** 同一连接的诊断也用于识别授权或建探测会话时的验证要求。 */
      let connection: AcpConnection | undefined;
      try {
        if (needsInstallation) {
          const abort = new AbortController();
          this.installationAbort = abort;
          try {
            const report = (installation: AntigravityInstallProgress | CodeBuddyInstallProgress | DoubaoInstallProgress) => {
              if (revision === this.accountRevision) this.catalog = { status: 'installing', models: [], installation };
            };
            if (this.kind === 'codebuddy') await installManagedCodeBuddy(this.probeDirectory, abort.signal, report);
            else if (this.kind === 'doubao') await installManagedDoubao(this.probeDirectory, abort.signal, report);
            else await installManagedAntigravity(this.probeDirectory, abort.signal, report);
          } finally {
            if (this.installationAbort === abort) this.installationAbort = null;
          }
          if (revision !== this.accountRevision) return this.readAccount();
          this.catalog = { status: 'signing_in', models: [] };
        }
        if (login && this.kind === 'codebuddy') {
          await this.loginCodeBuddy(revision);
          if (revision !== this.accountRevision) return this.readAccount();
        }
        if (login && this.kind === 'doubao') {
          this.closeConnections();
          await this.loginDoubao(revision);
          if (revision !== this.accountRevision) return this.readAccount();
          this.catalog = { status: 'checking', models: [] };
        }
        connection = await this.connect();
        if (revision !== this.accountRevision) return this.readAccount();
        if (login && this.kind === 'antigravity') {
          if (!this.authMethods.some((item) => record(item).id === googleLoginMethod)) throw agyError('ASTRA_AGY_PROTOCOL', '请更新 Antigravity CLI 以使用个人 Google 账号登录。');
          await connection.request('authenticate', { methodId: googleLoginMethod }, 5 * 60_000);
          if (revision !== this.accountRevision) return this.readAccount();
          this.googleAccountSelected = true;
        }
        if (this.kind === 'codebuddy') {
          const info = await this.readCodeBuddyUserInfo(connection);
          if (info) this.syncActiveCodeBuddyUserInfo(info);
          if (revision !== this.accountRevision) return this.readAccount();
        }
        const probe = record(await connection.request('session/new', { cwd: this.probeDirectory, mcpServers: [] }));
        const verification = await connection.readVerification();
        const options = selectConfig(probe, 'model');
        let models = options?.options ?? legacyModels(record(probe.models));
        if (typeof probe.sessionId === 'string') {
          try {
            if ((this.kind === 'codebuddy' || this.kind === 'doubao') && !options) models = [];
            else if (options && !verification) {
              models = await this.readModelReasoningEfforts(connection, probe.sessionId, probe, options);
              if (this.kind === 'codebuddy') {
                // 保留原来的限免首选，其他型号沿用账号目录的次序。
                models.sort((a, b) => Number(b.id === codeBuddyFreeModelId) - Number(a.id === codeBuddyFreeModelId));
              }
            }
          } finally {
            await connection.request('session/close', { sessionId: probe.sessionId }).catch(() => undefined);
          }
        }
        if (revision === this.accountRevision) {
          if (connection !== this.connection) throw agyError('ASTRA_AGY_EXIT', `${acpDisplayName(this.kind)} CLI 已断开。`);
          if (verification) this.requireVerification(models, verification.url);
          else {
            this.verificationUrl = null;
            this.setAccountCatalog({ status: 'ready', models });
          }
        }
      } catch (error) {
        const verification = login || this.googleAccountSelected ? await connection?.readVerification() : null;
        if (revision === this.accountRevision) {
          if (this.kind === 'codebuddy' && this.codeBuddyLogin?.newAccount) {
            /** 添加新账号失败时保留原账号，不改变当前可用状态。 */
            const login = this.clearPendingCodeBuddyLogin();
            const previous = login?.previousCatalog ?? this.readAccount();
            this.setAccountCatalog({ ...previous, message: error instanceof Error ? error.message : previous.message });
            return this.readAccount();
          }
          if (this.kind === 'codebuddy') this.clearPendingCodeBuddyLogin();
          if (this.kind === 'doubao') {
            const pending = this.doubaoPendingLogin;
            this.doubaoPendingLogin = null;
            if (pending?.newAccount) cleanupDoubaoAccountHome(this.probeDirectory, pending.accountId);
            if (pending?.newAccount && pending.previousCatalog.status === 'ready') {
              this.setAccountCatalog({ ...pending.previousCatalog, message: error instanceof Error ? error.message : pending.previousCatalog.message });
              return this.readAccount();
            }
          }
          if (verification) {
            this.googleAccountSelected = true;
            this.requireVerification([], verification.url);
            return this.catalog;
          }
          this.verificationUrl = null;
          const code = record(error).code;
          if (background && this.catalog.status === 'ready' && code !== 'ASTRA_AGY_AUTH_REQUIRED') return this.catalog;
          const managedExecutable = this.kind === 'antigravity' && code === 'ASTRA_AGY_AUTH_REQUIRED' ? this.managedExecutableHint() : undefined;
          this.setAccountCatalog({
            status: code === 'ASTRA_AGY_MISSING' ? 'missing_cli' : code === 'ASTRA_AGY_AUTH_REQUIRED' ? 'sign_in_required' : 'unavailable',
            models: [],
            ...(managedExecutable ? { managedExecutable } : {}),
            message:
              this.kind === 'codebuddy' && code === 'ASTRA_AGY_AUTH_REQUIRED'
                ? error instanceof Error && error.message && !error.message.includes('终端')
                  ? error.message
                  : 'CodeBuddy 登录未完成，请重试。'
                : this.kind === 'doubao' && code === 'ASTRA_AGY_AUTH_REQUIRED'
                  ? error instanceof Error && error.message && !error.message.includes('Authentication required')
                    ? error.message
                    : '请在豆包账号卡片中扫码登录。'
                  : error instanceof Error
                    ? error.message
                    : undefined,
          });
        }
      }
      return this.readAccount();
    })();
    this.accountOperation = operation;
    void operation.finally(() => {
      if (this.accountOperation !== operation) return;
      this.accountOperation = null;
      this.scheduleProbeRelease();
    });
    return operation;
  }

  /** 在账号探测会话里逐型号读取档位，正式会话和模型目录均沿用 agy 的值。 */
  private async readModelReasoningEfforts(connection: AcpConnection, sessionId: string, probe: Record<string, unknown>, modelConfig: NonNullable<ReturnType<typeof selectConfig>>): Promise<AntigravityModel[]> {
    let config = probe;
    const models: AntigravityModel[] = [];
    for (const model of modelConfig.options) {
      if (selectConfig(config, 'model')?.current !== model.id) {
        try {
          config = record(await connection.request('session/set_config_option', { sessionId, configId: modelConfig.id, value: model.id }));
        } catch (error) {
          if (connection !== this.connection || record(error).code === 'ASTRA_AGY_AUTH_REQUIRED') throw error;
          if (this.kind === 'codebuddy') continue;
          models.push(model);
          continue;
        }
      }
      const confirmed = selectConfig(config, 'model')?.current === model.id;
      if (this.kind === 'codebuddy' && !confirmed) continue;
      const thinking = confirmed ? selectConfig(config, thoughtLevelConfig) : undefined;
      const efforts = thinking?.options.map((option) => option.id) ?? [];
      const current = thinking?.current;
      if (this.kind === 'codebuddy') {
        const suffix = model.id === codeBuddyFreeModelId ? '限时免费' : (model.creditRate ?? (model.id === codeBuddyCreditModelId ? '消耗积分' : null));
        if (suffix) model.name = `${model.name}（${suffix}）`;
      }
      models.push(efforts.length ? { ...model, supportedReasoningEfforts: efforts, defaultReasoningEffort: current && efforts.includes(current) ? current : null } : model);
    }
    return models;
  }

  /** 账号已授权，Google 需要验证后才接受模型请求。 */
  private requireVerification(models: AntigravityModel[], url: string | null): void {
    this.verificationUrl = url;
    this.setAccountCatalog({ status: 'verification_required', models, verificationAvailable: Boolean(url), message: antigravityVerificationError().message });
  }

  /** 检查结果、账号退出和连接中断都使各窗口重新读取同一份目录。 */
  private setAccountCatalog(catalog: AntigravityAccountCatalog): void {
    const previous = this.catalog;
    const next = this.withManagedAccountCatalogExtras(catalog);
    this.catalog = next;
    if (
      next.status !== previous.status ||
      next.verificationAvailable !== previous.verificationAvailable ||
      JSON.stringify(next.models) !== JSON.stringify(previous.models) ||
      JSON.stringify(next.account) !== JSON.stringify(previous.account) ||
      JSON.stringify(next.accounts) !== JSON.stringify(previous.accounts) ||
      JSON.stringify(next.loginMethods) !== JSON.stringify(previous.loginMethods) ||
      next.loginMethod !== previous.loginMethod ||
      next.qrImageDataUrl !== previous.qrImageDataUrl
    )
      this.options.onAccountCatalogChanged();
  }

  /** 从 ACP initialize 结果读取可用的 CodeBuddy 登录方式。 */
  private codeBuddyLoginMethods(source: unknown[] = this.authMethods): CodeBuddyLoginMethod[] {
    return source.flatMap((item) => {
      const method = record(item);
      if (typeof method.id !== 'string' || !method.id) return [];
      return [
        {
          id: method.id,
          name: typeof method.name === 'string' && method.name ? method.name : method.id,
          ...(typeof method.description === 'string' && method.description ? { description: method.description } : {}),
        },
      ];
    });
  }

  /** 优先沿用已保存的登录方式；首次登录优先微信，其次 Google/GitHub。 */
  private preferredCodeBuddyLoginMethod(methods: CodeBuddyLoginMethod[]): string | undefined {
    const saved = this.codeBuddyAccounts.preferredLoginMethod;
    if (saved && methods.some((method) => method.id === saved)) return saved;
    for (const id of ['internal', 'external']) if (methods.some((method) => method.id === id)) return id;
    return methods.find((method) => method.id !== 'iOA')?.id ?? methods[0]?.id;
  }

  /** 把已保存账号和登录方式附在目录上，供设置页切换。 */
  private codeBuddyCatalogExtras(): Pick<AntigravityAccountCatalog, 'account' | 'accounts' | 'loginMethods' | 'loginMethod'> {
    if (this.kind !== 'codebuddy') return {};
    const store = this.codeBuddyAccounts;
    const accounts: CodeBuddySavedAccount[] = store.accounts.map((entry) => ({
      id: entry.id,
      name: entry.name,
      ...(entry.authType ? { authType: entry.authType } : {}),
      ...(entry.enterpriseName ? { enterpriseName: entry.enterpriseName } : {}),
      ...(entry.id === store.activeId ? { active: true } : {}),
    }));
    const active = accounts.find((entry) => entry.active);
    const methods = this.codeBuddyLoginMethods();
    const loginMethod = this.preferredCodeBuddyLoginMethod(methods);
    return {
      ...(active
        ? {
            account: {
              id: active.id,
              name: active.name,
              ...(active.authType ? { authType: active.authType } : {}),
              ...(active.enterpriseName ? { enterpriseName: active.enterpriseName } : {}),
            },
          }
        : {}),
      accounts,
      ...(methods.length ? { loginMethods: methods } : {}),
      ...(loginMethod ? { loginMethod } : {}),
    };
  }

  /** 豆包保存的账号和当前活动身份，与 CodeBuddy 共用设置页切换结构。 */
  private doubaoCatalogExtras(): Pick<AntigravityAccountCatalog, 'account' | 'accounts'> {
    const store = this.doubaoAccounts;
    const accounts = store.accounts.map((entry) => ({
      id: entry.id,
      name: entry.name,
      ...(entry.id === store.activeId ? { active: true } : {}),
    }));
    const active = accounts.find((entry) => entry.active);
    return {
      ...(active ? { account: { id: active.id, name: active.name } } : {}),
      accounts,
    };
  }

  private managedAccountCatalogExtras(): Pick<AntigravityAccountCatalog, 'account' | 'accounts' | 'loginMethods' | 'loginMethod'> {
    if (this.kind === 'codebuddy') return this.codeBuddyCatalogExtras();
    if (this.kind === 'doubao') return this.doubaoCatalogExtras();
    return {};
  }

  private withManagedAccountCatalogExtras(catalog: AntigravityAccountCatalog): AntigravityAccountCatalog {
    if (this.kind !== 'codebuddy' && this.kind !== 'doubao') return catalog;
    return { ...catalog, ...this.managedAccountCatalogExtras() };
  }

  /** 当前活动账号的独立凭据文件；默认账号不设置覆盖，沿用官方 CLI 全局登录。 */
  private activeCodeBuddyAuthFile(): string | undefined {
    return this.kind === 'codebuddy' ? codeBuddyAccountAuthPath(this.probeDirectory, this.codeBuddyAccounts.activeId) : undefined;
  }

  /** 登录需要写入的凭据文件；添加新账号时它属于尚未保存的临时档案。 */
  private codeBuddyLoginAuthFile(): string | undefined {
    if (this.kind !== 'codebuddy') return undefined;
    const login = this.codeBuddyLogin;
    const accountId = login?.newAccount ? login.accountId : this.codeBuddyAccounts.activeId;
    return codeBuddyAccountAuthPath(this.probeDirectory, accountId);
  }

  /** 校验界面选择的登录方式，否则回落到保存值或默认顺序。 */
  private chooseCodeBuddyLoginMethod(connection: AcpConnection, requested?: string): string | undefined {
    const methods = this.codeBuddyLoginMethods(connection.authMethods);
    if (requested && methods.some((method) => method.id === requested)) return requested;
    return this.preferredCodeBuddyLoginMethod(methods);
  }

  /** 读取当前登录账号的非敏感信息；令牌等字段在解析时立即丢弃。 */
  private async readCodeBuddyUserInfo(connection: AcpConnection): Promise<CodeBuddyUserInfo | null> {
    try {
      const result = record(await connection.request('_codebuddy.ai/getUserInfo', {}));
      return sanitizeCodeBuddyUserInfo(result.userInfo);
    } catch {
      return null;
    }
  }

  /** 登录成功后保存账号元数据；重复账号复用既有档案并替换凭据文件。 */
  private completeCodeBuddyLogin(info: CodeBuddyUserInfo, methodId: string): void {
    const store = this.codeBuddyAccounts;
    const pending = this.codeBuddyLogin;
    const originalId = pending?.newAccount ? pending.accountId : store.activeId;
    let targetId = originalId;
    let account = store.accounts.find((item) => item.id === originalId);
    if (pending?.newAccount && info.key) {
      const duplicate = store.accounts.find((item) => item.id !== originalId && item.key === info.key);
      if (duplicate?.id === defaultCodeBuddyAccountId) {
        /** 新登录仍是本机默认账号的同一用户时，不重复建立档案。 */
        cleanupCodeBuddyAccountFiles(this.probeDirectory, originalId);
        store.accounts = store.accounts.filter((item) => item.id !== originalId);
        account = duplicate;
        targetId = duplicate.id;
      } else if (duplicate && promoteCodeBuddyAccountAuthFile(this.probeDirectory, originalId, duplicate.id)) {
        store.accounts = store.accounts.filter((item) => item.id !== originalId);
        account = duplicate;
        targetId = duplicate.id;
      }
    }
    if (!account) {
      account = { id: targetId, name: info.name };
      store.accounts.push(account);
    }
    Object.assign(account, {
      name: info.name || account.name,
      ...(info.key ? { key: info.key } : {}),
      ...(info.authType ? { authType: info.authType } : {}),
      ...(info.enterpriseName ? { enterpriseName: info.enterpriseName } : {}),
      loginMethod: methodId,
    });
    store.activeId = account.id;
    store.preferredLoginMethod = methodId;
    this.codeBuddyLogin = null;
    if (originalId !== targetId) cleanupCodeBuddyAccountFiles(this.probeDirectory, originalId);
    saveCodeBuddyAccountStore(this.probeDirectory, store);
  }

  /** 正常探测时同步账号昵称等变化，不修改当前激活账号。 */
  private syncActiveCodeBuddyUserInfo(info: CodeBuddyUserInfo): void {
    const store = this.codeBuddyAccounts;
    const account: CodeBuddyStoredAccount | undefined = store.accounts.find((item) => item.id === store.activeId);
    if (!account) return;
    if (account.name === (info.name || account.name) && account.key === (info.key ?? account.key) && account.authType === (info.authType ?? account.authType) && account.enterpriseName === (info.enterpriseName ?? account.enterpriseName))
      return;
    Object.assign(account, {
      ...(info.name ? { name: info.name } : {}),
      ...(info.key ? { key: info.key } : {}),
      ...(info.authType ? { authType: info.authType } : {}),
      ...(info.enterpriseName ? { enterpriseName: info.enterpriseName } : {}),
    });
    saveCodeBuddyAccountStore(this.probeDirectory, store);
  }

  /** 清理未完成的登录档案；已保存账号的旧凭据由 CLI 自己管理。 */
  private clearPendingCodeBuddyLogin(): { accountId: string; newAccount: boolean; previousCatalog: AntigravityAccountCatalog } | null {
    const login = this.codeBuddyLogin;
    this.codeBuddyLogin = null;
    if (login?.newAccount && login.accountId !== defaultCodeBuddyAccountId) cleanupCodeBuddyAccountFiles(this.probeDirectory, login.accountId);
    return login;
  }

  /** CodeBuddy 受管 CLI 的完整路径：终端登录指引需要它，因为受管目录不在系统 PATH 中。 */
  private managedExecutableHint(): string | undefined {
    return this.kind === 'codebuddy' ? (readManagedCli(this.kind, this.probeDirectory) ?? undefined) : undefined;
  }

  /** 会话的模型或可选档位变化时，用账号探测结果刷新公共目录。 */
  private updateSessionConfig(session: SessionBinding, configOptions: unknown): void {
    if (!Array.isArray(configOptions)) return;
    const previousModel = selectConfig(session.config, 'model');
    const previousEfforts = selectConfig(session.config, thoughtLevelConfig)?.options;
    session.config.configOptions = configOptions;
    if (this.catalog.status !== 'ready' || this.accountOperation) return;
    const nextModel = selectConfig(session.config, 'model');
    const modelOptionsChanged = JSON.stringify(previousModel?.options) !== JSON.stringify(nextModel?.options);
    const effortOptionsChanged = previousModel?.current === nextModel?.current && JSON.stringify(previousEfforts) !== JSON.stringify(selectConfig(session.config, thoughtLevelConfig)?.options);
    if (!modelOptionsChanged && !effortOptionsChanged) return;
    void this.checkAccount(false, true);
  }

  /** CodeBuddy 的 ACP 提示词队列会复用进程内首个会话，探测与会话分别启动 CLI。 */
  private connectCodeBuddySession(cwd: string): Promise<AcpConnection> {
    return this.connect(`codebuddy-session:${randomUUID()}`, cwd);
  }

  private async cliEnvironment() {
    const env = businessProcessEnvironment({ ...process.env, PATH: await resolveCliSearchPath() });
    if (this.disposed) throw agyError('ASTRA_AGY_EXIT', `${acpDisplayName(this.kind)} CLI 已关闭。`);
    for (const key of Object.keys(env)) {
      if (/^(?:GOOGLE_(?:APPLICATION_CREDENTIALS|GEMINI_BASE_URL|CLOUD_.*)|AGY_ADC_AUTH)$/iu.test(key) || /(?:_API_KEY|_ACCESS_TOKEN)$/iu.test(key)) delete env[key];
    }
    return env;
  }

  /** 为指定豆包账号注入隔离的用户目录，使官方 CLI 的服务与凭据只属于当前账号。 */
  private async doubaoEnvironment(accountId = this.doubaoAccounts.activeId): Promise<NodeJS.ProcessEnv> {
    const env = await this.cliEnvironment();
    if (this.kind !== 'doubao') return env;
    if (!accountId) throw agyError('ASTRA_AGY_AUTH_REQUIRED', '请先添加豆包账号。');
    const home = prepareDoubaoAccountHome(this.probeDirectory, accountId);
    if (process.platform === 'darwin') env.CFFIXED_USER_HOME = home;
    else if (process.platform === 'win32') {
      env.USERPROFILE = home;
      env.APPDATA = join(home, 'AppData', 'Roaming');
      env.LOCALAPPDATA = join(home, 'AppData', 'Local');
    } else {
      env.HOME = home;
      env.XDG_CONFIG_HOME = join(home, '.config');
      env.XDG_DATA_HOME = join(home, '.local', 'share');
    }
    return env;
  }

  /** 目录、会话和无状态生成使用同一官方 CLI 和本机授权。 */
  private codeBuddyInvocation(args: string[], env: NodeJS.ProcessEnv, cwd: string, authFile = this.activeCodeBuddyAuthFile()) {
    for (const key of Object.keys(env)) {
      if (/^(?:CODEBUDDY_|ANTHROPIC_|CLAUDE_)/iu.test(key)) delete env[key];
    }
    /** 官方 CLI 通过该变量读写指定账号凭据；未指定时沿用本机全局登录。 */
    if (authFile) env.CODEBUDDY_AUTH_FILE_PATH = authFile;
    const executable = readManagedCodeBuddy(this.probeDirectory) ?? findExecutable('codebuddy', env, cwd);
    if (!executable) throw agyError('ASTRA_AGY_MISSING', '未找到 CodeBuddy CLI，请在设置中安装或按腾讯官方文档安装。');
    return resolveExecutableInvocation(executable, args, { env, cwd });
  }

  /** 只发送一次图文请求，不加载项目设置、工具或 MCP，不续接或保存 CLI 会话。 */
  async generateCodeBuddyText(input: {
    onUsage?: (usage: AgentTurnUsage['usage']) => void;
    model: string;
    system: string;
    prepare: (supportsImages: boolean) => Promise<{ prompt: string; images: AgentImageInput[] }>;
    signal: AbortSignal;
  }): Promise<string> {
    const { model, system, prepare, signal } = input;
    signal.throwIfAborted();
    if (this.kind !== 'codebuddy') throw new Error('CodeBuddy 不可用');
    await this.requireAccount();
    const revision = this.accountRevision;
    const selected = this.readAvailableModels().find((item) => item.id === model);
    if (!selected) throw new Error('所选 CodeBuddy 模型不可用');
    const { prompt, images } = await prepare(selected.supportsImages === true);
    signal.throwIfAborted();
    if (images.length && !selected.supportsImages) throw new Error('所选 CodeBuddy 模型未声明支持图片');
    const stdin = images.length
      ? JSON.stringify({
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'text', text: prompt }, ...images.map(({ data, mimeType }) => ({ type: 'image', source: { type: 'base64', media_type: mimeType, data } }))],
          },
        }) + '\n'
      : prompt;
    const cwd = this.probeDirectory;
    const args = [
      '--print',
      '--model',
      model,
      ...(images.length ? ['--input-format', 'stream-json'] : []),
      '--tools=',
      '--strict-mcp-config',
      '--setting-sources=',
      '--settings',
      JSON.stringify({ disableAllHooks: true, permissions: { deny: ['*'] } }),
      '--no-session-persistence',
      '--max-turns',
      '1',
      '--output-format',
      'stream-json',
      '--verbose',
      '--system-prompt',
      system,
    ];
    const env = await this.cliEnvironment();
    // 下载或识别图片期间若切换账号，不能把这批来信交给新账号。
    if (revision !== this.accountRevision || this.catalog.status !== 'ready') throw new Error('CodeBuddy 账号或模型目录已变更，请重新生成');
    const invocation = this.codeBuddyInvocation(args, env, cwd);
    signal.throwIfAborted();
    // 私人来信仅经标准输入传递，错误信息不包含 CLI 输出或参数。
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        invocation.command,
        invocation.args,
        {
          cwd,
          env: invocation.env,
          windowsHide: true,
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
          signal,
          timeout: 60000,
          killSignal: 'SIGKILL',
          maxBuffer: 2 * 1024 * 1024,
        },
        (error, stdout) => {
          if (error) reject(new Error('CodeBuddy 文本生成失败'));
          else resolve(stdout);
        },
      );
      child.stdin?.on('error', () => child.kill('SIGKILL'));
      child.stdin?.end(stdin);
    });
    signal.throwIfAborted();
    // init 使用目录原始 ID，后续消息可能使用服务端别名。仅接受确认该 ID 的单轮成功结果。
    const events = output
      .trim()
      .split(/\r?\n/u)
      .map((line) => record(JSON.parse(line)));
    const init = events.find((event) => event.type === 'system' && event.subtype === 'init');
    const result = events.at(-1);
    if (init?.model !== model || result?.type !== 'result' || result.subtype !== 'success' || result.is_error !== false || typeof result.result !== 'string') throw new Error('CodeBuddy 未确认所选模型或生成结果');
    const rawUsage = record(result.usage);
    const reported = readAntigravityTurnUsage(rawUsage.prompt_tokens !== undefined ? summarizeCodeBuddyUsage(new Map([['result', rawUsage]])) : rawUsage);
    if (reported?.complete) input.onUsage?.(reported.usage);
    return result.result;
  }

  private connect(historyStore: AcpConnectionKey = probeConnectionKey, cwd = this.probeDirectory, authFile = this.activeCodeBuddyAuthFile()): Promise<AcpConnection> {
    const connecting = this.connecting.get(historyStore);
    if (connecting) return connecting;
    const existing = this.connections.get(historyStore);
    if (existing) return Promise.resolve(existing);
    const operation = (async () => {
      const env = this.kind === 'doubao' ? await this.doubaoEnvironment() : await this.cliEnvironment();
      if (this.kind === 'codebuddy') {
        const invocation = this.codeBuddyInvocation(['--acp'], env, cwd, authFile);
        const child = spawn(invocation.command, invocation.args, { cwd, env: invocation.env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, stdio: 'pipe' });
        return this.initializeConnection(historyStore, child, null);
      }
      if (this.kind === 'doubao') {
        const executable = readManagedDoubao(this.probeDirectory) ?? findExecutable('doubao', env, this.probeDirectory);
        if (!executable) throw agyError('ASTRA_AGY_MISSING', '未找到豆包 CLI，请在设置中点击登录准备。');
        const invocation = resolveExecutableInvocation(executable, ['acp', 'serve'], { env, cwd: this.probeDirectory });
        const child = spawn(invocation.command, invocation.args, { cwd: this.probeDirectory, env: invocation.env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, stdio: 'pipe' });
        return this.initializeConnection(historyStore, child, null);
      }
      const executable = readManagedAntigravity(this.probeDirectory);
      if (!executable) throw agyError('ASTRA_AGY_MISSING', '点击登录 Google，Astra 会准备 Antigravity CLI。');
      /** 独占诊断目录只在子进程存活期间保留，避免读取其他 agy 实例的账号挑战。 */
      const diagnosticDirectory = await mkdtemp(join(tmpdir(), 'astra-antigravity-'));
      const diagnosticPath = join(diagnosticDirectory, 'acp.log');
      /** 独立的附加目录只有规则引用，使用相对路径读取 Astra 当前保存的规则。 */
      let rulesDirectory: string | undefined;
      /** 进程退出或准备失败时清理这一代进程的本地文件。 */
      const removeProcessFiles = () => Promise.allSettled([rm(diagnosticDirectory, { recursive: true, force: true }), ...(rulesDirectory ? [rm(rulesDirectory, { recursive: true, force: true })] : [])]);
      let child: ChildProcessWithoutNullStreams;
      try {
        rulesDirectory = await mkdtemp(join(this.options.agentRulesDirectory, '.antigravity-'));
        await writeFile(
          join(rulesDirectory, 'AGENTS.md'),
          '# Astra session rules\n\nUse the Astra global rules below and the current project rules for this session. Personal global rules from the host Antigravity profile do not apply to this Astra session.\n\n@[Astra global rules](../AGENTS.md)\n',
          { mode: 0o400, flag: 'wx' },
        );
        if (this.disposed) throw agyError('ASTRA_AGY_EXIT', `${acpDisplayName(this.kind)} CLI 已关闭。`);
        const args = ['acp', '--sandbox', '--add-dir', rulesDirectory, '--log-file', diagnosticPath];
        if (historyStore === 'antigravity') args.push('--app-data-dir', historyStore);
        const invocation = resolveExecutableInvocation(executable, args, { env, cwd: this.probeDirectory });
        child = spawn(invocation.command, invocation.args, { cwd: this.probeDirectory, env: invocation.env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, stdio: 'pipe' });
      } catch (error) {
        await removeProcessFiles();
        throw error;
      }
      child.once('close', () => void removeProcessFiles());
      return this.initializeConnection(historyStore, child, diagnosticPath);
    })();
    this.connecting.set(historyStore, operation);
    const release = () => {
      if (this.connecting.get(historyStore) === operation) this.connecting.delete(historyStore);
    };
    void operation.then(release, release);
    return operation;
  }

  private async initializeConnection(historyStore: AcpConnectionKey, child: ChildProcessWithoutNullStreams, diagnosticPath: string | null): Promise<AcpConnection> {
    const connection = new AcpConnection(
      historyStore,
      child,
      diagnosticPath,
      this.kind,
      (source, message) => this.onMessage(source, message),
      (source, error) => this.onClose(source, error),
    );
    this.connections.set(historyStore, connection);
    try {
      const result = record(await connection.request('initialize', { protocolVersion: 1, clientInfo: { name: 'astra', version: '0.1.0' }, clientCapabilities: { elicitation: { form: {} } } }));
      if (result.protocolVersion !== 1) throw agyError('ASTRA_AGY_PROTOCOL', `当前 ${acpDisplayName(this.kind)} CLI 的 ACP 协议不可用。`);
      const authMethods = Array.isArray(result.authMethods) ? result.authMethods : [];
      connection.authMethods = authMethods;
      if (historyStore === probeConnectionKey || this.kind === 'codebuddy') this.authMethods = authMethods;
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  /** 只有已连通的官方 Google 账号才能创建会话。 */
  private async requireAccount(): Promise<AcpConnection> {
    let account = this.catalog.status === 'ready' || this.catalog.status === 'verification_required' ? this.catalog : await this.refreshAccount();
    if (account.status === 'ready' && !this.connection) account = await this.refreshAccount();
    if (account.status === 'verification_required') throw antigravityVerificationError();
    if (account.status !== 'ready' || !this.connection)
      throw agyError('ASTRA_AGY_AUTH_REQUIRED', account.message ?? (this.kind === 'codebuddy' ? '请在 CodeBuddy 账号卡片中重新登录。' : this.kind === 'doubao' ? '请在豆包账号卡片中扫码登录。' : '请在模型供应商中登录 Google 账号。'));
    this.scheduleProbeRelease();
    return this.connection;
  }

  /** 只在同一进程内使用内存中的会话绑定。 */
  private requireSession(identity: AgentSessionIdentity): SessionBinding {
    const binding = this.sessions.get(identity.nativeSessionId);
    if (!binding || identity.runtimeInstanceId !== binding.connection.generationId) throw agyError('ASTRA_AGY_SESSION', `${acpDisplayName(this.kind)} 连接已变化，请恢复会话后再发送。`);
    return binding;
  }

  /** 保存官方原生身份，避免重启后把桌面端会话发给旧 CLI 目录。 */
  private bind(connection: AcpConnection, nativeSessionId: string, config: Record<string, unknown>, cwd?: string | null, toolBinding?: AcpMcpToolBinding): AgentSessionIdentity {
    const directory = connection.historyStore === 'antigravity' ? this.desktopHistoryDirectory : null;
    const identity = {
      agentKind: this.kind,
      runtimeInstanceId: connection.generationId,
      nativeSessionId,
      nativeSessionPath: directory && isAntigravitySessionId(nativeSessionId) ? join(directory, `${nativeSessionId}.db`) : this.kind === 'codebuddy' ? codeBuddyNativeSessionPath(cwd, nativeSessionId) : null,
    };
    this.sessions.set(nativeSessionId, {
      identity,
      connection,
      config,
      ...(toolBinding ? { toolBinding } : {}),
      unfinished: new Map(),
      idleTimer: null,
      pendingInteractions: 0,
      starting: false,
    });
    return identity;
  }

  /** 保存 agy 确认过的可选值和当前值。 */
  private async setConfig(connection: AcpConnection, session: SessionBinding, configId: string, value: string): Promise<void> {
    const response = record(await connection.request('session/set_config_option', { sessionId: session.identity.nativeSessionId, configId, value }));
    this.updateSessionConfig(session, response.configOptions);
  }

  /** 处理实时文本、工具进度与官方权限请求。 */
  private onMessage(connection: AcpConnection, message: RpcMessage): void {
    if (this.connections.get(connection.historyStore) !== connection || !('method' in message)) return;
    const params = record(message.params);
    let session = typeof params.sessionId === 'string' ? this.sessions.get(params.sessionId) : undefined;
    if (session?.connection !== connection) session = undefined;
    if ('id' in message) {
      const form = message.method === 'elicitation/create';
      if (form && params.sessionId === undefined) {
        // 部分 agy 表单省略会话身份，只在同一进程内能唯一归属时交给用户。
        const active = [...this.sessions.values()].filter((item) => item.connection === connection && item.run && !item.run.abort.signal.aborted);
        const owners = typeof params.toolCallId === 'string' ? active.filter((item) => item.run!.tools.has(params.toolCallId as string)) : [];
        session = owners.length === 1 ? owners[0] : active.length === 1 ? active[0] : undefined;
      }
      const reply =
        form || message.method === 'session/request_permission' ? this.handleInteraction(connection, message.id, session, params, form) : connection.reply({ id: message.id, error: { code: -32601, message: 'Method not supported' } });
      void reply.catch(() => connection.close());
      return;
    }
    if (message.method !== 'session/update' || !session) return;
    const update = record(params.update);
    if (update.sessionUpdate === 'config_option_update') this.updateSessionConfig(session, update.configOptions);
    if (typeof update.toolCallId === 'string' && update.sessionUpdate === 'tool_call_update') {
      const unfinished = session.unfinished.get(update.toolCallId);
      if (unfinished) {
        unfinished.call = mergeAcpTool(unfinished.call, update);
        if (update.status === 'completed' || update.status === 'failed') {
          session.unfinished.delete(update.toolCallId);
          this.emit(session, 'tool_execution_end', { ...acpToolProgress(unfinished.call, this.kind), isError: update.status === 'failed', outcome: update.status, lateResult: true }, unfinished.runId);
          this.scheduleIdleReap(session);
        }
        return;
      }
    }
    const run = session.run;
    if (!run) return;
    if (update.sessionUpdate === 'usage_update') {
      if (this.kind === 'codebuddy') {
        const meta = record(update._meta);
        const id = meta['codebuddy.ai/messageId'];
        if (typeof id === 'string' && meta.usage) {
          (run.codeBuddyUsage ??= new Map()).set(id, record(meta.usage));
        }
      }
      const used = run.contextUsed;
      const size = run.contextSize;
      if (typeof update.used === 'number' && Number.isSafeInteger(update.used) && update.used >= 0) run.contextUsed = update.used;
      if (typeof update.size === 'number' && Number.isSafeInteger(update.size) && update.size > 0) run.contextSize = update.size;
      if (run.contextUsed !== used || run.contextSize !== size) this.emit(session, 'context_usage', { contextUsed: run.contextUsed, contextSize: run.contextSize });
    } else if (update.sessionUpdate === 'agent_thought_chunk') {
      const part = record(update.content);
      if (part.type !== 'text' || typeof part.text !== 'string' || !part.text) return;
      if (!run.thought) {
        this.endMessage(session, 'prework');
        run.thought = { id: randomUUID(), text: '' };
      }
      run.thought.text += part.text;
      this.emit(session, 'reasoning_update', { reasoningId: run.thought.id, summary: [run.thought.text] });
    } else if (update.sessionUpdate === 'agent_message_chunk') {
      const { text } = record(update.content);
      if (typeof text !== 'string' || !text) return;
      this.endThought(session, run);
      if (text.trim() === verificationNotice) {
        this.appendMessage(session, run, '');
        run.verificationNotice = text;
      } else this.appendMessage(session, run, text);
    } else if (typeof update.toolCallId === 'string' && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')) {
      this.projectTool(session, run, update.toolCallId, update);
    }
  }

  /** 同一条工具可从权限、声明或增量开始，按首次出现的位置保存。 */
  private projectTool(session: SessionBinding, run: NonNullable<SessionBinding['run']>, id: string, update: Record<string, unknown>): Record<string, unknown> {
    session.unfinished.delete(id);
    const previous = run.tools.get(id);
    if (previous?.status === 'completed' || previous?.status === 'failed') return previous;
    const call = mergeAcpTool(previous, update);
    if (!previous) {
      this.endThought(session, run);
      this.endMessage(session, 'toolUse');
    }
    run.tools.set(id, call);
    const terminal = call.status === 'completed' || call.status === 'failed';
    this.emit(session, terminal ? 'tool_execution_end' : previous ? 'tool_execution_update' : 'tool_execution_start', { ...acpToolProgress(call, this.kind), ...(terminal ? { isError: call.status === 'failed' } : {}) });
    return call;
  }

  /** 思考过程使用同一条目收口，正文继续进入回复区。 */
  private endThought(session: SessionBinding, run: NonNullable<SessionBinding['run']>): void {
    if (!run.thought) return;
    this.emit(session, 'reasoning_end', { reasoningId: run.thought.id, summary: [run.thought.text] });
    run.thought = undefined;
  }

  /** 保留原生回复文本及首次输出事件。 */
  private appendMessage(session: SessionBinding, run: NonNullable<SessionBinding['run']>, text: string): void {
    const delta = (run.verificationNotice ?? '') + text;
    run.verificationNotice = null;
    if (!delta) return;
    if (!run.text) this.emit(session, 'message_start', { message: { id: run.messageId, role: 'assistant' } });
    run.text += delta;
    this.emit(session, 'message_update', { message: { id: run.messageId, role: 'assistant' }, assistantMessageEvent: { type: 'text_delta', delta } });
  }

  /** 提问和权限共用等待与取消机制，回写保持原始请求、选项和会话身份。 */
  private async handleInteraction(connection: AcpConnection, id: RpcId, session: SessionBinding | undefined, params: Record<string, unknown>, form: boolean): Promise<void> {
    const run = session?.run;
    const tool = record(params.toolCall);
    const toolId = typeof tool.toolCallId === 'string' ? tool.toolCallId : undefined;
    const question = form || Boolean(toolId?.startsWith('interaction_'));
    const cancelled = form ? { action: 'cancel' } : { outcome: { outcome: 'cancelled' } };
    const selected = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } });
    const existing = toolId ? run?.tools.get(toolId) : undefined;
    if (!session || !run || run.abort.signal.aborted || (!question && (existing?.status === 'completed' || existing?.status === 'failed'))) return connection.reply({ id, result: cancelled });
    session.pendingInteractions += 1;
    this.clearIdleTimer(session);
    try {
      let confirm!: (written: boolean) => void;
      const delivered = new Promise<boolean>((resolve) => {
        confirm = resolve;
      });
      let result: object = cancelled;
      let live = false;
      try {
        const call = !question && toolId ? this.projectTool(session, run, toolId, tool) : tool;
        const operation = readAcpTool(call, this.kind);
        const request: PiAstraToolRequest = {
          session: session.identity,
          nativeRunId: run.id,
          requestId: `acp:${id}`,
          toolCallId: toolId ?? String(params.toolCallId ?? id),
          toolName: operation.toolName,
          args: operation.args,
          signal: run.abort.signal,
        };
        if (question) {
          const plans = acpQuestions(form, params);
          if (!plans) {
            if (!form) throw agyError('ASTRA_AGY_QUESTION_UNSUPPORTED', `${acpDisplayName(this.kind)} 提供的问题格式无法在当前会话中回答。`);
            result = { action: 'decline' };
          } else {
            const response = await this.interact(request, { kind: 'question', questions: plans.map((plan) => plan.question), delivered });
            const content = acpQuestionContent(plans, response);
            if (content) result = form ? { action: 'accept', content } : selected(String(content[toolId!]));
          }
        } else {
          if (!toolId) throw agyError('ASTRA_AGY_PERMISSION_INVALID', `${acpDisplayName(this.kind)} 的权限请求缺少工具身份。`);
          const options = acpPermissionOptions(params);
          const response = await this.interact(request, { kind: 'permission', tool: operation, decisions: [...options.keys(), 'cancel'], delivered });
          const decision = record(response).decision;
          const option = decision === 'accept' || decision === 'decline' ? options.get(decision) : undefined;
          if (option) result = selected(option);
        }
        live = session.run === run && !run.abort.signal.aborted && this.connections.get(connection.historyStore) === connection;
      } catch (error) {
        if (!run.abort.signal.aborted) {
          const failure = error instanceof Error ? error : agyError('ASTRA_AGY_INTERACTION_FAILED', `${acpDisplayName(this.kind)} 的交互请求未能处理。`);
          run.interactionError = failure;
          try {
            await connection.reply({ id, error: { code: -32603, message: 'Astra could not complete this interaction.' } });
          } finally {
            confirm(false);
          }
          return;
        }
      }
      let written = false;
      try {
        await connection.reply({ id, result: live ? result : cancelled });
        written = live;
      } finally {
        confirm(written);
      }
    } finally {
      session.pendingInteractions -= 1;
      this.scheduleIdleReap(session);
    }
  }

  /** 将工具调用前的正文与之后的回复存为独立原生条目。 */
  private endMessage(session: SessionBinding, phase?: 'toolUse' | 'prework'): void {
    const run = session.run;
    if (!run) return;
    if (run.verificationNotice) this.appendMessage(session, run, '');
    if (!run.text) return;
    this.emit(session, 'message_end', { phase: phase ? 'prework' : undefined, message: { id: run.messageId, role: 'assistant', stopReason: phase === 'toolUse' ? phase : undefined, content: [{ type: 'text', text: run.text }] } });
    run.text = '';
    run.messageId = randomUUID();
  }

  /** 收敛正常、取消和失败状态，保留已收到的正文。 */
  private finish(session: SessionBinding, cancelled: boolean, error: Error | null): void {
    if (!session.run) return;
    const run = session.run;
    run.abort.abort();
    this.endThought(session, run);
    for (const [id, tool] of run.tools) {
      if (tool.status === 'completed' || tool.status === 'failed') continue;
      const outcome = cancelled ? 'cancelled' : 'outcome_unknown';
      if (!cancelled && !error) session.unfinished.set(id, { runId: run.id, call: tool });
      this.emit(session, 'tool_execution_end', { ...acpToolProgress(tool, this.kind), toolCallId: id, status: outcome, outcome, isError: true, summary: cancelled ? '轮次已停止，未收到工具结果。' : '轮次结束前未收到工具结果。' });
    }
    if (record(error).code === 'ASTRA_AGY_VERIFICATION_REQUIRED') session.run.verificationNotice = null;
    this.endMessage(session);
    if (record(error).code === 'ASTRA_AGY_AUTH_REQUIRED') {
      const managedExecutable = this.kind === 'antigravity' ? this.managedExecutableHint() : undefined;
      this.setAccountCatalog({
        status: 'sign_in_required',
        models: [],
        ...(managedExecutable ? { managedExecutable } : {}),
        message: this.kind === 'codebuddy' ? 'CodeBuddy 登录已失效，请重新登录。' : this.kind === 'doubao' ? '豆包登录已失效，请重新扫码登录。' : error!.message,
      });
    }
    /** 上下文是即时读数，账本用量由 ACP 响应单独归一化。 */
    const context = { stopReason: run.stopReason, contextUsed: run.contextUsed, contextSize: run.contextSize };
    const usage = readAntigravityTurnUsage(this.kind === 'codebuddy' ? summarizeCodeBuddyUsage(run.codeBuddyUsage) : run.usage);
    if (error instanceof CodeBuddyQuotaError) error = error.forModel(run.modelId);
    if (error) this.emit(session, 'runtime_error', { ...context, code: record(error).code ?? 'ASTRA_AGY_RUN_FAILED', message: error.message }, run.id, usage);
    else this.emit(session, 'agent_settled', { ...context, cancelled }, run.id, usage, cancelled ? undefined : true);
    session.run = undefined;
    run.completeCancellation?.();
    this.scheduleIdleReap(session);
  }

  /** 断开只结束原进程的会话，正在进行的请求保留结果未知。 */
  private onClose(connection: AcpConnection, error: Error): void {
    if (this.connections.get(connection.historyStore) !== connection) return;
    this.connections.delete(connection.historyStore);
    if (connection.historyStore === 'antigravity-cli' && this.catalog.status === 'ready') this.setAccountCatalog({ status: 'unavailable', models: [], message: error.message });
    for (const [id, session] of this.sessions) {
      if (session.connection !== connection) continue;
      this.clearIdleTimer(session);
      this.finish(session, false, record(error).code === 'ASTRA_PROVIDER_WORKER_RESULT_UNKNOWN' ? error : agyError('ASTRA_PROVIDER_WORKER_RESULT_UNKNOWN', `${acpRuntimeIdentities[this.kind].displayName} CLI 已断开，此轮结果待核对。`));
      session.toolBinding?.close();
      this.sessions.delete(id);
    }
  }

  /** 只回收未承载任何会话的探测进程。保留账号目录，下次使用时重新校验。 */
  private scheduleProbeRelease(): void {
    this.cancelProbeRelease();
    const probe = this.connection;
    if (!probe || this.disposed || this.catalog.status !== 'ready') return;
    this.probeIdleTimer = setTimeout(() => {
      this.probeIdleTimer = null;
      if (this.disposed || probe !== this.connection || this.catalog.status !== 'ready') return;
      // 共享进程一旦绑定原生会话就不能按探测进程处理。独占会话也保留账号连接，避免续聊时重复认证。
      if (this.sessions.size || this.loadingSessions.size || this.connecting.size || this.accountOperation || probe.hasPendingRequests) {
        this.scheduleProbeRelease();
        return;
      }
      // 先解除映射，主动释放不应触发异常断线或清空模型列表。
      this.connections.delete(probeConnectionKey);
      probe.close();
    }, accountProbeIdleTimeoutMs);
    this.probeIdleTimer.unref?.();
  }

  private cancelProbeRelease(): void {
    if (this.probeIdleTimer) clearTimeout(this.probeIdleTimer);
    this.probeIdleTimer = null;
  }

  /** 会话级回收只适用于 CodeBuddy 独占的 ACP 进程。 */
  private isReapableSession(session: SessionBinding): boolean {
    return this.kind === 'codebuddy' && session.connection.historyStore.startsWith('codebuddy-session:') && this.connections.get(session.connection.historyStore) === session.connection;
  }

  private clearIdleTimer(session: SessionBinding): void {
    if (!session.idleTimer) return;
    clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }

  /** 轮次和交互全部收口后启动空闲回收计时；运行、等待交互或后台工具期间不回收。 */
  private scheduleIdleReap(session: SessionBinding): void {
    this.clearIdleTimer(session);
    if (this.disposed || !this.isReapableSession(session)) return;
    if (this.sessions.get(session.identity.nativeSessionId) !== session) return;
    if (session.run || session.starting || session.unfinished.size > 0 || session.pendingInteractions > 0) return;
    const timer = setTimeout(() => {
      session.idleTimer = null;
      this.reapIdleSession(session);
    }, codeBuddyIdleSessionTimeoutMs);
    timer.unref?.();
    session.idleTimer = timer;
  }

  /** 释放空闲会话的独占进程；不产生结果未知事件，续聊时由协调器重新恢复原生历史。 */
  private reapIdleSession(session: SessionBinding): void {
    const sessionId = session.identity.nativeSessionId;
    if (this.sessions.get(sessionId) !== session || !this.isReapableSession(session)) return;
    if (session.run || session.starting || session.unfinished.size > 0 || session.pendingInteractions > 0) return;
    const connection = session.connection;
    /** 仍有在途请求时等它们收口，避免把正常操作误判为断开。 */
    if (connection.hasPendingRequests) {
      this.scheduleIdleReap(session);
      return;
    }
    this.sessions.delete(sessionId);
    session.toolBinding?.close();
    this.connections.delete(connection.historyStore);
    // 先从连接映射移除，close 触发的 onClose 直接忽略，不向空闲会话报告结果未知。
    connection.close();
  }

  /** 归档或删除会话时立即释放其独占 ACP 进程；下次续聊按原生历史恢复。 */
  releaseSession(nativeSessionId: string): void {
    const session = this.sessions.get(nativeSessionId);
    if (!session) return;
    this.clearIdleTimer(session);
    if (session.run || session.starting || !this.isReapableSession(session)) return;
    if (session.unfinished.size > 0 || session.pendingInteractions > 0 || session.connection.hasPendingRequests) {
      this.scheduleIdleReap(session);
      return;
    }
    this.sessions.delete(nativeSessionId);
    session.toolBinding?.close();
    const connection = session.connection;
    this.connections.delete(connection.historyStore);
    connection.close();
  }

  private closeConnections(): void {
    this.cancelProbeRelease();
    for (const connection of this.connections.values()) connection.close();
  }

  /** 按原生会话与轮次的稳定身份提交事件。 */
  private emit(session: SessionBinding, type: string, payload: unknown, nativeRunId = session.run?.id ?? null, turnUsage?: AgentTurnUsage, resourceCaptureComplete?: true): void {
    for (const listener of this.listeners)
      listener({
        agentKind: this.kind,
        runtimeInstanceId: session.identity.runtimeInstanceId,
        nativeSessionId: session.identity.nativeSessionId,
        nativeRunId,
        sequence: ++this.sequence,
        type,
        payload,
        ...(turnUsage ? { turnUsage } : {}),
        ...(resourceCaptureComplete ? { resourceCaptureComplete } : {}),
        createdAt: this.now(),
      });
  }
}

function isAntigravitySessionId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}

/** CodeBuddy CLI 将项目目录编码为 ~/.codebuddy/projects 下的目录并保存会话 JSONL。 */
export function codeBuddyNativeSessionPath(cwd: string | null | undefined, sessionId: string | null | undefined): string | null {
  if (!cwd || !sessionId || !/^[A-Za-z0-9_-]+$/u.test(sessionId)) return null;
  const encodedCwd = resolve(cwd)
    .replace(/^[/\\]+/u, '')
    .replace(/[/\\:]+/gu, '-');
  if (!encodedCwd) return null;
  const sessionPath = join(homedir(), '.codebuddy', 'projects', encodedCwd, `${sessionId}.jsonl`);
  return existsSync(sessionPath) ? sessionPath : null;
}

/** 汇总同轮 ACP 用量事件，按服务端消息标识覆盖重复通知。 */
function summarizeCodeBuddyUsage(stages?: Map<string, Record<string, unknown>>): Record<string, number> | undefined {
  if (!stages?.size) return undefined;
  const result: Record<string, number> = {};
  const fields = {
    prompt_tokens: 'input_tokens',
    completion_tokens: 'output_tokens',
    total_tokens: 'total_tokens',
    cache_read_input_tokens: 'cached_read_tokens',
    cache_creation_input_tokens: 'cached_write_tokens',
    completion_thinking_tokens: 'thought_tokens',
    credit: 'credit',
  } as const;
  for (const [source, destination] of Object.entries(fields)) {
    const values = [...stages.values()].map((stage) => stage[source]);
    if (values.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
      result[destination] = (values as number[]).reduce((total, value) => total + value, 0);
    }
  }
  return result;
}

/** ACP 的输入和输出包含缓存与推理子项，只有明确收到的分类才标为已知。 */
function readAntigravityTurnUsage(value: unknown): AgentTurnUsage | undefined {
  const raw = record(value);
  /** Token 计数必须是非负整数，兼容 ACP 字段的两种命名方式。 */
  const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);
  const total = count(raw.totalTokens) ?? count(raw.total_tokens);
  const nativeInput = count(raw.inputTokens) ?? count(raw.input_tokens);
  const nativeOutput = count(raw.outputTokens) ?? count(raw.output_tokens);
  const input = nativeInput ?? (total !== null && nativeOutput !== null && total >= nativeOutput ? total - nativeOutput : null);
  const output = nativeOutput ?? (total !== null && nativeInput !== null && total >= nativeInput ? total - nativeInput : null);
  const cacheRead = count(raw.cachedReadTokens) ?? count(raw.cached_read_tokens);
  const cacheWrite = count(raw.cachedWriteTokens) ?? count(raw.cached_write_tokens);
  const thought = count(raw.thoughtTokens) ?? count(raw.thought_tokens);
  /** 只有输入、输出均已知时，才可从两者推导总量。 */
  const complete = input !== null && output !== null;
  const observed = { totalTokens: total ?? (complete ? input + output : null), inputTokens: input, outputTokens: output, cachedInputTokens: cacheRead, cacheWriteInputTokens: cacheWrite, reasoningOutputTokens: thought };
  const fields = tokenUsageFields.filter((field) => observed[field] !== null);
  if (!fields.length) return undefined;
  const inputTokens = input ?? (cacheRead ?? 0) + (cacheWrite ?? 0);
  const outputTokens = output ?? thought ?? 0;
  const cachedInputTokens = Math.min(inputTokens, cacheRead ?? 0);
  return {
    usage: {
      totalTokens: total ?? inputTokens + outputTokens,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      cacheWriteInputTokens: Math.min(inputTokens - cachedInputTokens, cacheWrite ?? 0),
      reasoningOutputTokens: Math.min(outputTokens, thought ?? 0),
    },
    fields,
    complete,
    ...(typeof raw.credit === 'number' ? { credits: raw.credit } : {}),
  };
}

/** 只在匹配 Google 结构化 403 时接收验证链接，链接必须指向 Google 账号站点。 */
async function readAntigravityVerification(path: string): Promise<{ url: string | null } | null> {
  const file = await open(path, 'r').catch(() => null);
  if (!file) return null;
  try {
    const { size } = await file.stat();
    /** 登录和本轮错误扫描最多读取最近 128 KiB。 */
    const tail = Buffer.alloc(Math.min(size, 128 * 1024));
    const { bytesRead } = await file.read(tail, 0, tail.length, size - tail.length);
    const diagnostics = tail.toString('utf8', 0, bytesRead);
    for (const match of [...diagnostics.matchAll(/Failed to make code assist backend request \([^\r\n]+\): (\{\r?\n[\s\S]*?^\})/gm)].reverse()) {
      const body = match[1];
      if (!body) continue;
      try {
        const error = record(record(JSON.parse(body)).error);
        if (error.code !== 403 || !Array.isArray(error.details)) continue;
        const validation = error.details.map(record).find((item) => item['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo' && item.reason === 'VALIDATION_REQUIRED' && item.domain === 'cloudcode-pa.googleapis.com');
        if (!validation) continue;
        const value = record(validation.metadata).validation_url;
        const url = typeof value === 'string' ? URL.parse(value) : null;
        return { url: url?.origin === 'https://accounts.google.com' && !url.username && !url.password ? url.href : null };
      } catch {
        // 单条截断的诊断不影响其他记录。
      }
    }
    return /^E\d{4} [^\r\n]* errorreport\.go:\d+\] PERMISSION_DENIED \(code 403\): Verify your account to continue\.\r?$/m.test(diagnostics) ? { url: null } : null;
  } catch {
    return null;
  } finally {
    await file.close().catch(() => undefined);
  }
}

/** 服务端提交和失败轮次共用明确的验证提示。 */
function antigravityVerificationError(): Error & { code: string } {
  return agyError('ASTRA_AGY_VERIFICATION_REQUIRED', '请在设置的 Google Antigravity 账号卡片中完成验证后重试。');
}

/** 读取 ACP 的分组选项。agy 的 thought_level 也可由配置 ID 识别。 */
function selectConfig(result: Record<string, unknown>, category: 'model' | 'mode' | typeof thoughtLevelConfig): { id: string; current: string | null; options: AntigravityModel[] } | undefined {
  const matchesCategory = (item: Record<string, unknown>): boolean => {
    if (item.category === category || item.id === category) return true;
    if (category === thoughtLevelConfig) {
      const value = `${String(item.category ?? '')}:${String(item.id ?? '')}`.toLowerCase();
      return value.includes('thought') || value.includes('reason') || value.includes('effort');
    }
    return false;
  };
  const config = Array.isArray(result.configOptions) ? result.configOptions.map(record).find((item) => item.type === 'select' && matchesCategory(item)) : undefined;
  if (!config || typeof config.id !== 'string' || !Array.isArray(config.options)) return undefined;
  const options = config.options
    .flatMap((item: unknown) => {
      const option = record(item);
      return Array.isArray(option.options) ? option.options : [option];
    })
    .flatMap((item: unknown) => {
      const option = record(item);
      if (typeof option.value !== 'string' || !option.value || typeof option.name !== 'string') return [];
      const { credits, supportsImages } = record(option._meta);
      const rate = typeof credits === 'string' ? /^x(\d+(?:\.\d+)?) credits$/i.exec(credits)?.[1] : undefined;
      return [{ id: option.value, name: option.name, ...(typeof supportsImages === 'boolean' ? { supportsImages } : {}), ...(rate ? { creditRate: Number(rate) === 0 ? '免费' : `积分 ×${rate}` } : {}) }];
    });
  return { id: config.id, current: typeof config.currentValue === 'string' ? config.currentValue : null, options };
}

/** agy 也可通过 ACP 的 models 扩展返回可选模型。 */
function legacyModels(models: Record<string, unknown>): AntigravityModel[] {
  return Array.isArray(models.availableModels) ? models.availableModels.map(record).flatMap((model) => (typeof model.modelId === 'string' && typeof model.name === 'string' ? [{ id: model.modelId, name: model.name }] : [])) : [];
}

/** 只有正常结束才能完成轮次，原生限额、拒答及未知状态保留独立原因。 */
function acpStopError(reason: unknown, kind: AcpAgentKind): Error | null {
  const name = acpDisplayName(kind);
  switch (reason) {
    case 'end_turn':
      return null;
    case 'refusal':
      return agyError('ASTRA_AGY_REFUSAL', `${name} 拒绝了本次请求。`);
    case 'max_tokens':
      return agyError('ASTRA_AGY_MAX_TOKENS', `${name} 已达到本轮输出 Token 上限。`);
    case 'max_turn_requests':
      return agyError('ASTRA_AGY_MAX_TURN_REQUESTS', `${name} 已达到本轮模型请求次数上限。`);
    case 'error':
      return agyError('ASTRA_AGY_RUN_FAILED', `${name} 报告本轮执行失败。`);
    default:
      return agyError('ASTRA_PROVIDER_WORKER_RESULT_UNKNOWN', `${name} 未确认本轮的停止原因。`);
  }
}

/** 未知 RPC 故障需要保留 CLI 的原始说明才能定位，转述前压平为单行并遮蔽疑似凭据。 */
function sanitizeAgyRpcDetail(message: string): string {
  const detail = message
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|authorization)[=:]\s*\S+/gi, '$1=…')
    .replace(/bearer\s+\S+/gi, 'bearer …')
    .replace(/[A-Za-z0-9_-]{32,}/g, '…');
  return detail.length > 200 ? `${detail.slice(0, 200)}…` : detail;
}

/** 只保留供应商明确标注的重置时间和时区，避免把请求标识带入会话。 */
class CodeBuddyQuotaError extends Error {
  readonly code = 'ASTRA_AGY_QUOTA';
  readonly resetAt?: string;

  constructor(detail: string) {
    const resetAt = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\s*UTC[+-]\d{1,2}(?::\d{2})?)?)\s*重置/.exec(detail)?.[1];
    super(`当前 CodeBuddy 模型额度已用尽或受到限流，${resetAt ? `将在 ${resetAt} 重置，可切换模型。` : '请稍后重试或切换模型。'}`);
    this.resetAt = resetAt;
  }

  forModel(modelId?: string): Error {
    const reset = this.resetAt && `将在 ${this.resetAt} 重置。`;
    if (modelId === codeBuddyFreeModelId) return agyError('ASTRA_CODEBUDDY_FREE_QUOTA', `Hy4 flash 免费额度已用尽或受到限流，${reset || '可稍后重试。'}`);
    if (modelId === codeBuddyCreditModelId) return agyError('ASTRA_CODEBUDDY_CREDIT_QUOTA', `Hy4 flash 积分额度不足或受到限流，${reset || '请检查积分或稍后重试。'}`);
    return this;
  }
}

/** 已知故障类别沿用固定提示；未知类别附带脱敏截断后的原始诊断，避免只剩兜底文案无法定位。 */
function agyRpcError(error: { code: number; message: string }, kind: AcpAgentKind): Error {
  const name = acpRuntimeIdentities[kind].displayName;
  if (kind === 'codebuddy' && (/quota|rate[ _-]?limit|resource.exhausted|429|超出频率限制|额度已用尽/i.test(error.message) || error.code === 429)) return new CodeBuddyQuotaError(error.message);
  if (/quota|rate limit|resource.exhausted|429/i.test(error.message)) return agyError('ASTRA_AGY_QUOTA', `${name} 额度已用尽或受到限流，请稍后重试。`);
  if (/authentication required|unauthenticated/i.test(error.message) || (kind === 'antigravity' && error.code === -32000)) {
    return agyError('ASTRA_AGY_AUTH_REQUIRED', kind === 'codebuddy' ? '请在 CodeBuddy 账号卡片中重新登录。' : kind === 'doubao' ? '请在豆包账号卡片中扫码登录。' : '请重新登录 Google 账号。');
  }
  const detail = sanitizeAgyRpcDetail(error.message);
  return agyError('ASTRA_AGY_RPC', detail ? `${name} CLI 拒绝了请求：${detail}` : `${name} CLI 拒绝了请求。`);
}

/** 通过 Astra 通用错误契约传递稳定错误码。 */
function agyError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/** 对 ACP 未提供的宿主操作返回明确原因。 */
function unsupportedAgyOperation(): Error {
  return agyError('ASTRA_AGY_OPERATION_UNAVAILABLE', '此操作在当前 ACP 会话中不可用。');
}
