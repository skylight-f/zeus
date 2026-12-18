import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import type { AcpMcpServerConfig, AcpMcpToolBinding, AcpMcpToolCall, PiAstraToolResult } from '@astra/ai-runtime';
import { astraComputerDynamicTools } from './computerDynamicTools.js';

const mcpProtocolFallbackVersion = '2025-03-26';
const astraMcpServerName = 'astra';
/** 编译后的 stdio 桥与本网关同目录，由 ACP CLI 以 Electron 的 Node 模式启动。 */
const acpMcpStdioBridgePath = fileURLToPath(new URL('./acpMcpStdioBridge.js', import.meta.url));

interface AcpNativeToolEndpoint {
  token: string;
  nativeSessionId: string | null;
  invoke: (nativeSessionId: string, call: AcpMcpToolCall) => Promise<PiAstraToolResult>;
}

export interface AcpNativeToolGateway {
  /** 为一次 ACP session/new 或 session/load 签发专属令牌与 MCP 配置。 */
  issue(input: { invoke: AcpNativeToolEndpoint['invoke'] }): AcpMcpToolBinding;
  /** 注册仅凭会话令牌访问的本机 MCP 入口；路径不属于本地 API 的 Bearer 鉴权范围。 */
  registerRoute(server: FastifyInstance): void;
  close(): void;
}

/** Astra Computer Use 的 ACP MCP 网关：只暴露后台窗口工具，并绑定到具体原生会话。 */
export function createAcpNativeToolGateway(options: { baseUrl: () => string | null; serverVersion?: string }): AcpNativeToolGateway {
  const endpoints = new Map<string, AcpNativeToolEndpoint>();
  const tools = astraComputerMcpTools();
  const serverVersion = options.serverVersion?.trim() || '0.0.0';

  function issue(input: { invoke: AcpNativeToolEndpoint['invoke'] }): AcpMcpToolBinding {
    const token = randomBytes(32).toString('base64url');
    const endpoint: AcpNativeToolEndpoint = { token, nativeSessionId: null, invoke: input.invoke };
    endpoints.set(token, endpoint);
    const baseUrl = options.baseUrl();
    const mcpServers: AcpMcpServerConfig[] = baseUrl
      ? [
          {
            name: astraMcpServerName,
            command: process.execPath,
            args: [acpMcpStdioBridgePath],
            env: [
              // 受管 CLI 的 ACP stdio 通道在同进程中以 Node 模式复用自己的执行路径，不依赖系统 Node。
              { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
              { name: 'ASTRA_MCP_ENDPOINT', value: `${baseUrl}/mcp/astra/${encodeURIComponent(token)}` },
            ],
            // CodeBuddy 按 ACP 元信息决定是否跳过延迟加载；未知客户端会忽略该字段。
            _meta: { alwaysLoad: true },
          },
        ]
      : [];
    return {
      mcpServers,
      bind(nativeSessionId) {
        const current = endpoints.get(token);
        if (current) current.nativeSessionId = nativeSessionId;
      },
      close() {
        endpoints.delete(token);
      },
    };
  }

  function registerRoute(server: FastifyInstance): void {
    server.post('/mcp/astra/:token', async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const token = typeof (request.params as { token?: unknown } | undefined)?.token === 'string' ? String((request.params as { token: string }).token) : '';
      const endpoint = endpoints.get(token);
      if (!endpoint) {
        reply.code(401).send(JSON.stringify({ error: 'ASTRA_MCP_UNAUTHORIZED', message: 'MCP 会话令牌无效或已失效。' }));
        return;
      }
      const input = request.body;
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        reply
          .header('content-type', 'application/json; charset=utf-8')
          .code(400)
          .send(JSON.stringify(jsonRpcError(null, -32700, 'MCP 只接受单条 JSON-RPC 请求。')));
        return;
      }
      const message = input as Record<string, unknown>;
      if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        reply
          .header('content-type', 'application/json; charset=utf-8')
          .code(400)
          .send(JSON.stringify(jsonRpcError(message.id ?? null, -32600, '无效的 JSON-RPC 请求。')));
        return;
      }
      /** 通知（无 id）只需确认收到，不写响应体。 */
      const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
      try {
        const result = await handleMcpRequest(endpoint, message.method, record(message.params));
        if (!hasId || message.method.startsWith('notifications/')) {
          reply.code(202).send();
          return;
        }
        reply
          .header('content-type', 'application/json; charset=utf-8')
          .code(200)
          .send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      } catch (error) {
        if (!hasId || message.method.startsWith('notifications/')) {
          reply.code(202).send();
          return;
        }
        const failure = error && typeof error === 'object' ? (error as { code?: unknown; message?: unknown }) : {};
        const code = typeof failure.code === 'number' ? failure.code : -32603;
        const messageText = typeof failure.message === 'string' ? failure.message : 'MCP 请求处理失败。';
        reply
          .header('content-type', 'application/json; charset=utf-8')
          .code(200)
          .send(JSON.stringify(jsonRpcError(message.id, code, messageText)));
      }
    });
    server.get('/mcp/astra/:token', async (_request, reply) => {
      reply
        .header('allow', 'POST')
        .code(405)
        .send(JSON.stringify({ error: 'ASTRA_MCP_METHOD_NOT_ALLOWED', message: 'Astra MCP 端点仅支持 POST 请求。' }));
    });
    server.delete('/mcp/astra/:token', async (_request, reply) => {
      reply.code(204).send();
    });
  }

  async function handleMcpRequest(endpoint: AcpNativeToolEndpoint, method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'initialize') {
      return {
        protocolVersion: typeof params.protocolVersion === 'string' && params.protocolVersion.trim() ? params.protocolVersion : mcpProtocolFallbackVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'astra', version: serverVersion },
        instructions: tools.instructions,
      };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: tools.tools };
    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name : '';
      if (!toolName || !tools.toolNames.has(toolName)) throw Object.assign(new Error(`Astra Computer Use 工具不存在：${toolName || '<empty>'}`), { code: -32602 });
      if (!endpoint.nativeSessionId) throw Object.assign(new Error('Astra MCP 会话尚未绑定到原生会话。'), { code: -32602 });
      const args = record(params.arguments);
      const callId = `acp-mcp:${randomUUID()}`;
      const result = await endpoint.invoke(endpoint.nativeSessionId, { toolName, arguments: args, callId });
      return { content: mcpContent(result), isError: result.isError === true };
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return {};
    throw Object.assign(new Error(`Astra MCP 未实现方法：${method}`), { code: -32601 });
  }

  return { issue, registerRoute, close: () => endpoints.clear() };
}

function astraComputerMcpTools(): {
  instructions: string;
  tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown>; _meta: Record<string, unknown> }>;
  toolNames: Set<string>;
} {
  const namespace = astraComputerDynamicTools().find((spec) => spec.type === 'namespace' && spec.name === 'astra_computer');
  if (!namespace || namespace.type !== 'namespace') return { instructions: '', tools: [], toolNames: new Set() };
  const tools = namespace.tools.map((tool) => ({
    name: `${namespace.name}_${tool.name}`,
    description: `${namespace.description}\n\n${tool.description}`,
    inputSchema: record(tool.inputSchema),
    // Antigravity 与 CodeBuddy 都会延迟加载 MCP 工具；Astra 原生操作需直接进入模型工具面。
    _meta: { 'antigravity/alwaysLoad': true, alwaysLoad: true },
  }));
  return { instructions: namespace.description, tools, toolNames: new Set(tools.map((tool) => tool.name)) };
}

function mcpContent(result: PiAstraToolResult): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const item of result.contentItems ?? []) {
    if (item.type === 'text') {
      if (item.text) blocks.push({ type: 'text', text: item.text });
      continue;
    }
    if (item.type === 'image' && item.data && item.mimeType) blocks.push({ type: 'image', data: item.data, mimeType: item.mimeType });
  }
  if (!blocks.some((block) => block.type === 'text') && result.text) blocks.unshift({ type: 'text', text: result.text });
  return blocks;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function jsonRpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}
