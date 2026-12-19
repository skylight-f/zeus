import { astraWorkDynamicTools, type TaskWorkToolPort } from './taskWorkDynamicTools.js';
import type { CodexDynamicToolNamespaceSpec, CodexDynamicToolSpec, PiAstraToolDefinitionSpec } from '@astra/ai-runtime';
import { isBrowserCuaPointerMethod, type BrowserAutomationPort, type BrowserAutomationToolCall, type BrowserAutomationToolResult } from './browserAutomation.js';
import { browserFrozenContractEntry, browserFrozenContractVersion, browserFrozenMethodSupportsSurface, validateBrowserFrozenArguments } from './browserFrozenContract.js';
import { astraBrowserDynamicTools } from './browserDynamicTools.js';
import { astraComputerDynamicTools } from './computerDynamicTools.js';
import { conversationSourceDynamicTools, type ConversationSourceContextReader } from './conversationSourceContext.js';
import { browserAutomationDeadline, remainingBrowserAutomationTime } from './browserAutomationFlow.js';
import { automationAgentDynamicTools } from './automationAgentDynamicTools.js';

/** 注册、调用分派和 Pi 名称映射共用的原生工具归属集合。 */
export const astraNativeToolNamespaces = ['astra_browser', 'astra_computer', 'astra_work', 'astra_conversation', 'astra_automation'] as const;
export type AstraNativeToolNamespace = (typeof astraNativeToolNamespaces)[number];

export interface AstraToolRegistry {
  codexTools: CodexDynamicToolSpec[];
  piTools: PiAstraToolDefinitionSpec[];
  resolvePiTool(name: string): { namespace: AstraNativeToolNamespace; tool: string } | null;
  has(namespace: AstraNativeToolNamespace, tool: string): boolean;
}

export interface AstraToolBroker {
  readonly registry: AstraToolRegistry;
  invoke(input: BrowserAutomationToolCall & { namespace: AstraNativeToolNamespace }): Promise<BrowserAutomationToolResult>;
  invokePi(input: Omit<BrowserAutomationToolCall, 'tool'> & { toolName: string }): Promise<BrowserAutomationToolResult>;
}

export interface AstraToolAuditEvent {
  phase: 'started' | 'completed' | 'failed';
  conversationId: string;
  threadId: string;
  turnId: string;
  callId: string;
  namespace: AstraNativeToolNamespace;
  tool: string;
  surface: string;
  durationMs?: number;
  success?: boolean;
  resultKinds?: Array<'text' | 'image'>;
  errorCode?: string;
}

export interface CreateAstraToolBrokerOptions {
  /** 操作模型委派在 Core 复用普通子代理。 */
  automationAgents?: Pick<BrowserAutomationPort, 'invoke'>;
  /** 来源历史由产品查询执行，不转交桌面自动化宿主。 */
  sources?: Pick<ConversationSourceContextReader, 'invoke'>;
  /** 工作工具由本地业务服务执行，不转交浏览器宿主。 */
  work?: TaskWorkToolPort;
  timeoutMs?: number;
  audit?: (event: AstraToolAuditEvent) => void | Promise<void>;
}

export function createAstraToolRegistry(options: { automation?: boolean; automationAgents?: boolean; work?: boolean; sources?: boolean } = {}): AstraToolRegistry {
  const codexTools = [
    ...(options.automation !== false ? [...astraBrowserDynamicTools(), ...astraComputerDynamicTools()] : []),
    ...(options.automationAgents ? automationAgentDynamicTools() : []),
    ...(options.work ? astraWorkDynamicTools() : []),
    ...(options.sources ? conversationSourceDynamicTools() : []),
  ];
  const mapping = new Map<string, { namespace: AstraNativeToolNamespace; tool: string }>();
  const piTools: PiAstraToolDefinitionSpec[] = [];
  for (const namespace of codexTools.filter(isNamespace)) {
    if (!isAstraNativeToolNamespace(namespace.name)) continue;
    for (const tool of namespace.tools) {
      const name = `${namespace.name}_${tool.name}`;
      mapping.set(name, { namespace: namespace.name, tool: tool.name });
      piTools.push({
        name,
        label: piToolLabel(namespace.name, tool.name),
        description: tool.description,
        parameters: asSchemaRecord(tool.inputSchema),
        ...(isSequentialTool(namespace.name, tool.name) ? { executionMode: 'sequential' } : {}),
        ...(tool.deferLoading ? { deferLoading: true } : {}),
      });
    }
  }
  return {
    codexTools,
    piTools,
    resolvePiTool: (name) => mapping.get(name) ?? null,
    has: (namespace, tool) => codexTools.some((spec) => isNamespace(spec) && spec.name === namespace && spec.tools.some((candidate) => candidate.name === tool)),
  };
}

export function createAstraToolBroker(automation: BrowserAutomationPort | undefined, options: CreateAstraToolBrokerOptions = {}): AstraToolBroker {
  const registry = createAstraToolRegistry({ automation: Boolean(automation), automationAgents: Boolean(options.automationAgents), work: Boolean(options.work), sources: Boolean(options.sources) });
  const timeoutMs = options.timeoutMs ?? 120_000;
  const invoke = async (input: BrowserAutomationToolCall & { namespace: AstraNativeToolNamespace }): Promise<BrowserAutomationToolResult> => {
    validateToolIdentity(input);
    if (!registry.has(input.namespace, input.tool)) throw Object.assign(new Error(`Astra 原生工具不存在：${input.namespace}.${input.tool}`), { code: 'ASTRA_NATIVE_TOOL_UNSUPPORTED' });
    const surface =
      input.namespace === 'astra_automation'
        ? 'automation'
        : input.namespace === 'astra_conversation'
          ? 'conversation'
          : input.namespace === 'astra_computer'
            ? 'computer'
            : typeof input.arguments.surface === 'string'
              ? input.arguments.surface
              : 'built_in';
    if (input.namespace === 'astra_browser' && input.tool === 'invoke') {
      validateAdvancedBrowserCall(input.arguments, surface);
      const path = String(input.arguments.path);
      const browserSurface = surface === 'chrome' || surface === 'edge' ? surface : 'built_in';
      if (!browserFrozenMethodSupportsSurface(path, browserSurface)) {
        throw Object.assign(new Error(`unsupported_surface: Browser ${browserFrozenContractVersion} does not expose ${path} on ${browserSurface}.`), { code: 'ASTRA_BROWSER_UNSUPPORTED_SURFACE' });
      }
    }
    const startedAt = Date.now();
    await options.audit?.({ phase: 'started', conversationId: input.conversationId, threadId: input.threadId, turnId: input.turnId, callId: input.callId, namespace: input.namespace, tool: input.tool, surface });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      /** 调度端已有截止时间不会在工具代理内被延长。 */
      const deadlineUnixMs = input.namespace === 'astra_browser' ? browserAutomationDeadline(Math.min(input.deadlineUnixMs ?? Infinity, Date.now() + timeoutMs)) : Math.min(input.deadlineUnixMs ?? Infinity, Date.now() + timeoutMs);
      /** 排队与桥接继续沿用此绝对期限。 */
      const remainingMs = remainingBrowserAutomationTime(deadlineUnixMs);
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(`Astra 原生工具调用超时：${input.namespace}.${input.tool}。已发出的动作可能已执行，请先观察，不要自动重放。`), { code: 'ASTRA_NATIVE_TOOL_TIMEOUT' })), remainingMs);
        timer.unref();
      });
      /** 宿主共用本次截止时间，外层超时后不得遗留可执行的确认框。 */
      const boundedInput = { ...input, deadlineUnixMs };
      const operation =
        input.namespace === 'astra_automation'
          ? options.automationAgents!.invoke(boundedInput)
          : input.namespace === 'astra_conversation'
            ? options.sources!.invoke(boundedInput)
            : input.namespace === 'astra_work'
              ? options.work!.invoke(boundedInput)
              : automation!.invoke(boundedInput);
      const result = await Promise.race([operation, timeout]);
      await options.audit?.({
        phase: 'completed',
        conversationId: input.conversationId,
        threadId: input.threadId,
        turnId: input.turnId,
        callId: input.callId,
        namespace: input.namespace,
        tool: input.tool,
        surface,
        durationMs: Date.now() - startedAt,
        success: result.success,
        resultKinds: [...new Set(result.contentItems.map((item) => (item.type === 'inputImage' ? ('image' as const) : ('text' as const))))],
      });
      return result;
    } catch (error) {
      const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
      await options.audit?.({
        phase: 'failed',
        conversationId: input.conversationId,
        threadId: input.threadId,
        turnId: input.turnId,
        callId: input.callId,
        namespace: input.namespace,
        tool: input.tool,
        surface,
        durationMs: Date.now() - startedAt,
        success: false,
        errorCode: typeof record.code === 'string' ? record.code : 'ASTRA_NATIVE_TOOL_FAILED',
      });
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  return {
    registry,
    invoke,
    invokePi(input) {
      const resolved = registry.resolvePiTool(input.toolName);
      if (!resolved) throw Object.assign(new Error(`Astra 原生工具不存在：${input.toolName}`), { code: 'ASTRA_NATIVE_TOOL_UNSUPPORTED' });
      return invoke({ ...input, namespace: resolved.namespace, tool: resolved.tool });
    },
  };
}

export function isAstraNativeToolMutation(namespace: AstraNativeToolNamespace, tool: string, args: Record<string, unknown>): boolean {
  // 委派不授予额外操作权限，实际动作仍在子轮次逐项校验。
  if (namespace === 'astra_automation') return false;
  if (namespace === 'astra_conversation') return false;
  if (namespace === 'astra_work') return tool !== 'inspect';
  if (namespace === 'astra_computer') return !['list_apps', 'list_windows', 'get_window_state', 'verify_state'].includes(tool);
  if (tool === 'invoke') {
    const path = typeof args.path === 'string' ? args.path : '';
    const contract = browserFrozenContractEntry(path);
    return !contract || contract.risk !== 'read';
  }
  if (tool === 'clipboard') return args.action !== 'read';
  return !['list_tabs', 'snapshot', 'element', 'wait', 'screenshot', 'downloads', 'catalog', 'release_handles'].includes(tool);
}

/** 内置指针操作使用当前 CUA 参数契约，外部浏览器继续使用冻结契约。 */
function validateAdvancedBrowserCall(input: Record<string, unknown>, surface: string): void {
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  if (surface === 'built_in' && isBrowserCuaPointerMethod(input.path)) {
    const args = input.arguments;
    if (args !== undefined && (!args || typeof args !== 'object' || Array.isArray(args))) {
      throw Object.assign(new Error('CUA 指针操作的参数必须为对象。'), { code: 'ASTRA_BROWSER_ARGUMENT_INVALID' });
    }
    return;
  }
  if (!path || !browserFrozenContractEntry(path)) {
    throw Object.assign(new Error(`Browser ${browserFrozenContractVersion} 冻结契约未注册方法：${path || '<empty>'}`), { code: 'ASTRA_BROWSER_METHOD_NOT_ALLOWLISTED' });
  }
  const methodArguments = input.arguments === undefined ? {} : input.arguments;
  const issues = validateBrowserFrozenArguments(path, methodArguments);
  if (issues.length > 0) {
    throw Object.assign(new Error(`Browser ${path} 参数不符合冻结契约：${issues.join('；')}`), { code: 'ASTRA_BROWSER_ARGUMENT_INVALID', issues });
  }
}

function validateToolIdentity(input: BrowserAutomationToolCall): void {
  for (const [name, value] of Object.entries({ conversationId: input.conversationId, threadId: input.threadId, turnId: input.turnId, callId: input.callId })) {
    if (typeof value !== 'string' || !value.trim()) throw Object.assign(new Error(`Astra 原生工具缺少调用身份：${name}`), { code: 'ASTRA_NATIVE_TOOL_IDENTITY_INVALID' });
  }
}

function isNamespace(spec: CodexDynamicToolSpec): spec is CodexDynamicToolNamespaceSpec {
  return spec.type === 'namespace';
}

export function resolveAstraNativeToolName(value: unknown): { namespace: AstraNativeToolNamespace; tool: string } | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  /** ACP MCP 客户端统一映射工具名：CodeBuddy 使用 `mcp__<server>__<tool>`，Antigravity 使用 `mcp_<server>_<tool>`。 */
  const withoutMcpPrefix = trimmed.replace(/^mcp__[A-Za-z0-9_-]+__/u, '').replace(/^mcp_[A-Za-z0-9-]+_(?=(?:functions\.)?astra_)/u, '');
  const match = /^(?:functions\.)?(astra)_(browser|computer|work|conversation|automation)(?:__|[._])([a-z_]+)$/u.exec(withoutMcpPrefix);
  if (!match) return null;
  const namespace = `${match[1]}_${match[2]}`;
  if (!isAstraNativeToolNamespace(namespace)) return null;
  return { namespace, tool: match[3]! };
}

function isAstraNativeToolNamespace(value: string): value is AstraNativeToolNamespace {
  return (astraNativeToolNamespaces as readonly string[]).includes(value);
}

function asSchemaRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { type: 'object', properties: {}, additionalProperties: false };
}

function isSequentialTool(namespace: AstraNativeToolNamespace, tool: string): boolean {
  if (namespace === 'astra_automation') return !['settings', 'list'].includes(tool);
  if (namespace === 'astra_conversation') return tool === 'automation_create' || tool === 'automation_update';
  if (namespace === 'astra_work') return tool !== 'inspect';
  if (namespace === 'astra_computer') return !['list_apps', 'list_windows'].includes(tool);
  return !['list_tabs', 'snapshot', 'element', 'wait', 'screenshot', 'downloads', 'catalog'].includes(tool);
}

function piToolLabel(namespace: AstraNativeToolNamespace, tool: string): string {
  const prefix =
    namespace === 'astra_automation'
      ? '操作智能体'
      : namespace === 'astra_conversation'
        ? tool.startsWith('automation_')
          ? '自动化规则'
          : '会话来源'
        : namespace === 'astra_work'
          ? '任务工作'
          : namespace === 'astra_browser'
            ? '浏览器'
            : '电脑';
  return `${prefix} · ${tool}`;
}
