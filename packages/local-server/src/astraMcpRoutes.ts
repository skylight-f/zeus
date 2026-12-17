import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AstraMcpServiceError, type AstraMcpService, type AstraMcpSourceKind } from './astraMcpService.js';

export function registerAstraMcpRoutes(options: { server: FastifyInstance; service?: AstraMcpService }): void {
  const { server } = options;

  server.get('/api/mcp-configuration', async (_request, reply) => {
    if (!options.service) return unavailable(reply);
    try {
      return await options.service.inspect();
    } catch (error) {
      return sendMcpError(reply, error);
    }
  });

  server.delete('/api/mcp-servers/:source/:name', async (request: FastifyRequest<{ Params: { source: string; name: string } }>, reply) => {
    if (!options.service) return unavailable(reply);
    try {
      const source = mcpSource(request.params.source);
      const name = mcpServerName(request.params.name);
      return await options.service.remove({ source, name });
    } catch (error) {
      return sendMcpError(reply, error);
    }
  });
}

function mcpSource(value: unknown): AstraMcpSourceKind {
  if (value !== 'astra' && value !== 'codex') throw new AstraMcpServiceError('ASTRA_MCP_INPUT_INVALID', 'MCP 配置来源无效。');
  return value;
}

function mcpServerName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 256 || /[\r\n\0]/u.test(value)) {
    throw new AstraMcpServiceError('ASTRA_MCP_INPUT_INVALID', 'MCP 服务名称无效。');
  }
  return value.trim();
}

function unavailable(reply: FastifyReply) {
  return reply.code(503).send({ error: 'ASTRA_MCP_HOST_UNAVAILABLE', message: 'Astra MCP 配置服务当前不可用。' });
}

function sendMcpError(reply: FastifyReply, error: unknown) {
  if (error instanceof AstraMcpServiceError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  return reply.code(500).send({ error: 'ASTRA_MCP_OPERATION_FAILED', message: error instanceof Error ? error.message : 'MCP 配置操作失败。' });
}
