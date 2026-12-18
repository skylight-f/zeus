import type { PiAstraToolResult } from './piSdkRuntimeDriver.js';

/** ACP 会话可声明的 MCP Server 连接；字段沿用 ACP v1 的 McpServer 定义。 */
export interface AcpMcpServerConfig {
  name: string;
  type?: 'http' | 'sse' | 'stdio';
  url?: string;
  headers?: Array<{ name: string; value: string }>;
  command?: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
  _meta?: Record<string, unknown>;
}

/** ACP 客户端按 `mcp__<server>__<tool>` 调用工具，宿主只接收当前会话的活动轮次。 */
export interface AcpMcpToolCall {
  toolName: string;
  arguments: Record<string, unknown>;
  callId: string;
}

/** 一次 ACP session/new 或 session/load 持有的临时工具接入。 */
export interface AcpMcpToolBinding {
  mcpServers: AcpMcpServerConfig[];
  /** 原生会话 ID 取得后才能把 MCP 令牌归属到该会话。 */
  bind(nativeSessionId: string): void;
  close(): void;
}

/** Core 为每个 ACP 会话签发 MCP 端点，工具调用回到 Core 的原生工具注册表。 */
export interface AcpMcpToolProvider {
  issue(input: { getRunId: (nativeSessionId: string) => string | null }): AcpMcpToolBinding;
}

/** 与 Pi 工具桥共用的转换结果，不把 Provider 细节泄漏给 ACP 驱动。 */
export type AcpNativeToolResult = PiAstraToolResult;
