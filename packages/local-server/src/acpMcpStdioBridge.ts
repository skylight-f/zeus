/** ACP 官方 CLI 通过 stdio 启动本文件；本桥只把 JSON-RPC 行转发给本机 Astra MCP 网关。 */
const endpoint = process.env.ASTRA_MCP_ENDPOINT?.trim();

if (!endpoint) {
  process.stderr.write('ASTRA_MCP_ENDPOINT is required for the Astra MCP bridge.\n');
  process.exit(1);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line) void forward(line);
  }
});
process.stdin.on('end', () => process.exit(0));

async function forward(line: string): Promise<void> {
  let message: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    message = parsed as Record<string, unknown>;
  } catch {
    return;
  }
  const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
  try {
    const response = await fetch(endpoint!, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: line,
    });
    const text = await response.text();
    if (text) {
      process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
      return;
    }
    if (hasId) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: `Astra MCP 网关返回 HTTP ${response.status}。` } }) + '\n');
    }
  } catch {
    if (hasId) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Astra MCP bridge 无法连接本机服务。' } }) + '\n');
    }
  }
}
