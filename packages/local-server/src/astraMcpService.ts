import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const maximumConfigBytes = 4 * 1024 * 1024;

export type AstraMcpSourceKind = 'astra' | 'codex';
export type AstraMcpSourceStatus = 'loaded' | 'missing' | 'invalid' | 'unreadable';
export type AstraMcpTransport = 'stdio' | 'http' | 'unknown';

export interface AstraMcpConfigurationSource {
  source: AstraMcpSourceKind;
  path: string;
  status: AstraMcpSourceStatus;
}

export interface AstraMcpConfigurationServer {
  name: string;
  source: AstraMcpSourceKind;
  transport: AstraMcpTransport;
  enabled: boolean;
  overridesCodex: boolean;
}

/** 扩展页只接收配置展示元信息，不暴露命令参数、环境变量或密钥。 */
export interface AstraMcpConfigurationCatalog {
  sources: AstraMcpConfigurationSource[];
  servers: AstraMcpConfigurationServer[];
}

export interface AstraMcpService {
  inspect(): Promise<AstraMcpConfigurationCatalog>;
  remove(input: { source: AstraMcpSourceKind; name: string }): Promise<{ removed: true; source: AstraMcpSourceKind; name: string }>;
}

export type AstraMcpServiceErrorCode = 'ASTRA_MCP_INPUT_INVALID' | 'ASTRA_MCP_SOURCE_UNAVAILABLE' | 'ASTRA_MCP_SERVER_NOT_FOUND' | 'ASTRA_MCP_CONFIG_INVALID' | 'ASTRA_MCP_CONFIG_UNSUPPORTED' | 'ASTRA_MCP_OPERATION_FAILED';

export class AstraMcpServiceError extends Error {
  readonly name = 'AstraMcpServiceError';

  constructor(
    readonly code: AstraMcpServiceErrorCode,
    message: string,
    readonly statusCode: 400 | 404 | 409 | 422 = 400,
  ) {
    super(message);
  }
}

type ParsedServer = {
  name: string;
  transport: AstraMcpTransport;
  enabled: boolean;
  /** 标准 [mcp_servers.<name>] 表定义可以安全移除；内联定义只展示。 */
  removal: 'table' | 'unsupported';
};

type TableBlock = {
  path: string[];
  start: number;
  end: number;
};

interface ParsedConfig {
  sourcesStatus: AstraMcpSourceStatus;
  servers: Map<string, ParsedServer>;
  blocks: TableBlock[];
  lines: string[];
  eol: string;
}

/** Astra 配置与原 Codex 配置各自管理；同名时以 Astra 配置为准。 */
export function createAstraMcpService(options: { codexHome: string; sourceRoot?: string }): AstraMcpService {
  const codexHome = resolveAbsolute(options.codexHome, 'Astra Codex Home');
  const sourceRoot = options.sourceRoot ? resolveAbsolute(options.sourceRoot, '原 Codex 配置目录') : null;
  const paths: Array<{ source: AstraMcpSourceKind; path: string }> = [{ source: 'astra', path: join(codexHome, 'config.toml') }];
  if (sourceRoot && sourceRoot !== codexHome) paths.push({ source: 'codex', path: join(sourceRoot, 'config.toml') });

  async function inspect(): Promise<AstraMcpConfigurationCatalog> {
    const sources: AstraMcpConfigurationSource[] = [];
    const servers = new Map<string, AstraMcpConfigurationServer>();
    /** 先合并原 Codex，再让 Astra 覆盖同名服务，避免重复行并明确覆盖关系。 */
    const ordered = [...paths].sort((left, right) => (left.source === 'codex' ? 0 : 1) - (right.source === 'codex' ? 0 : 1));
    for (const entry of ordered) {
      const parsed = await readConfig(entry.path);
      const sourceInfo = paths.find((candidate) => candidate.source === entry.source)!;
      const sourceIndex = paths.indexOf(sourceInfo);
      sources[sourceIndex] = { source: entry.source, path: sourceInfo.path, status: parsed.sourcesStatus };
      if (parsed.sourcesStatus !== 'loaded') continue;
      for (const server of parsed.servers.values()) {
        const overridesCodex = entry.source === 'astra' && servers.has(server.name);
        servers.set(server.name, { name: server.name, source: entry.source, transport: server.transport, enabled: server.enabled, overridesCodex });
      }
    }
    return {
      sources,
      servers: [...servers.values()].sort((left, right) => left.name.localeCompare(right.name)),
    };
  }

  async function remove(input: { source: AstraMcpSourceKind; name: string }): Promise<{ removed: true; source: AstraMcpSourceKind; name: string }> {
    if (input.source !== 'astra' && input.source !== 'codex') throw new AstraMcpServiceError('ASTRA_MCP_INPUT_INVALID', 'MCP 配置来源无效。');
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 256 || /[\r\n\0]/u.test(input.name)) {
      throw new AstraMcpServiceError('ASTRA_MCP_INPUT_INVALID', 'MCP 服务名称无效。');
    }
    const name = input.name.trim();
    const target = paths.find((entry) => entry.source === input.source);
    if (!target) throw new AstraMcpServiceError('ASTRA_MCP_SOURCE_UNAVAILABLE', '未找到对应的 MCP 配置文件。', 404);
    const parsed = await readConfig(target.path);
    if (parsed.sourcesStatus === 'missing') throw new AstraMcpServiceError('ASTRA_MCP_SOURCE_UNAVAILABLE', 'MCP 配置文件不存在。', 404);
    if (parsed.sourcesStatus !== 'loaded') throw new AstraMcpServiceError('ASTRA_MCP_CONFIG_INVALID', 'MCP 配置文件无法读取或格式无效。', 422);
    const server = parsed.servers.get(name);
    if (!server) throw new AstraMcpServiceError('ASTRA_MCP_SERVER_NOT_FOUND', `未找到 MCP 服务“${name}”。`, 404);
    if (server.removal !== 'table') throw new AstraMcpServiceError('ASTRA_MCP_CONFIG_UNSUPPORTED', '该 MCP 服务使用内联写法，请在配置文件中手动移除。', 409);
    const ranges = parsed.blocks
      .filter((block) => block.path[0] === 'mcp_servers' && block.path.length >= 2 && block.path[1] === name)
      .map((block) => [block.start, block.end] as const)
      .sort((left, right) => left[0] - right[0]);
    if (ranges.length === 0) throw new AstraMcpServiceError('ASTRA_MCP_SERVER_NOT_FOUND', `未找到 MCP 服务“${name}”的配置表。`, 404);
    const remaining: string[] = [];
    let cursor = 0;
    for (const [start, end] of ranges) {
      if (start < cursor) {
        cursor = Math.max(cursor, end);
        continue;
      }
      remaining.push(...parsed.lines.slice(cursor, start));
      cursor = end;
    }
    remaining.push(...parsed.lines.slice(cursor));
    const nextText = remaining.join(parsed.eol);
    const verify = parseConfigText(nextText);
    if (verify.servers.has(name)) throw new AstraMcpServiceError('ASTRA_MCP_OPERATION_FAILED', '移除后仍检测到同名 MCP 配置，未写入文件。', 409);
    const fileStat = await statRegularFile(target.path);
    const temporaryPath = join(dirname(target.path), `.config.toml.astra-${randomUUID()}.tmp`);
    try {
      await writeFile(temporaryPath, nextText, { encoding: 'utf8', mode: fileStat.mode & 0o777, flag: 'wx' });
      await chmod(temporaryPath, fileStat.mode & 0o777).catch(() => undefined);
      await rename(temporaryPath, target.path);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw new AstraMcpServiceError('ASTRA_MCP_OPERATION_FAILED', `写入 MCP 配置失败：${error instanceof Error ? error.message : String(error)}`, 409);
    }
    return { removed: true, source: input.source, name };
  }

  return { inspect, remove };
}

async function readConfig(path: string): Promise<ParsedConfig> {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const fileStat = await file.stat();
    if (!fileStat.isFile() || fileStat.size > maximumConfigBytes) return emptyConfig('invalid');
    const text = await file.readFile('utf8');
    return parseConfigText(text);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    return emptyConfig(code === 'ENOENT' ? 'missing' : code ? 'unreadable' : 'invalid');
  } finally {
    await file?.close();
  }
}

async function statRegularFile(path: string) {
  const fileStat = await lstat(path);
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) throw new AstraMcpServiceError('ASTRA_MCP_CONFIG_INVALID', 'MCP 配置文件必须是普通文件。', 422);
  return fileStat;
}

function emptyConfig(status: AstraMcpSourceStatus): ParsedConfig {
  return { sourcesStatus: status, servers: new Map(), blocks: [], lines: [], eol: '\n' };
}

function parseConfigText(text: string): ParsedConfig {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/u);
  const blocks = scanTableBlocks(lines);
  const servers = new Map<string, ParsedServer>();
  for (const block of blocks) {
    if (block.path[0] !== 'mcp_servers') continue;
    if (block.path.length === 1) {
      /** [mcp_servers] 下直接赋值的内联写法可展示，但不能安全地局部改写。 */
      for (const [name, value] of readAssignments(lines, block.start, block.end)) {
        if (!name || servers.has(name)) continue;
        servers.set(name, { name, transport: transportFromAssignment(value), enabled: !/\benabled\s*=\s*false\b/u.test(value), removal: 'unsupported' });
      }
      continue;
    }
    const name = block.path[1];
    if (!name) continue;
    if (block.path.length === 2) {
      const existing = servers.get(name);
      const assignments = readAssignments(lines, block.start, block.end);
      const values = new Map(assignments);
      const transport = transportFromFields(values);
      const enabled = parseEnabled(values.get('enabled')) ?? existing?.enabled ?? true;
      servers.set(name, { name, transport, enabled, removal: 'table' });
    } else if (!servers.has(name)) {
      servers.set(name, { name, transport: 'unknown', enabled: true, removal: 'table' });
    }
  }
  return { sourcesStatus: 'loaded', servers, blocks, lines, eol };
}

function scanTableBlocks(lines: string[]): TableBlock[] {
  const blocks: TableBlock[] = [{ path: [], start: 0, end: lines.length }];
  let current = blocks[0]!;
  let multiline: '"""' | "'''" | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (!multiline) {
      const header = parseTableHeader(line);
      if (header) {
        current.end = index;
        const next: TableBlock = { path: header.path, start: index, end: lines.length };
        blocks.push(next);
        current = next;
        continue;
      }
    }
    multiline = advanceMultilineState(line, multiline);
  }
  return blocks.filter((block) => (block.path.length === 0 ? block.end > block.start : true));
}

function parseTableHeader(line: string): { path: string[]; isArray: boolean } | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith('[')) return null;
  const isArray = trimmed.startsWith('[[');
  const start = isArray ? 2 : 1;
  let index = start;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let end = -1;
  for (; index < trimmed.length; index += 1) {
    const character = trimmed[index]!;
    if (quote) {
      if (quote === '"' && character === '\\' && !escaped) {
        escaped = true;
        continue;
      }
      if (character === quote && !escaped) quote = null;
      escaped = false;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === ']') {
      if (isArray) {
        if (trimmed[index + 1] === ']') {
          end = index;
          break;
        }
      } else {
        end = index;
        break;
      }
    }
  }
  if (end < 0) return null;
  const rest = trimmed.slice(end + (isArray ? 2 : 1)).trim();
  if (rest && !rest.startsWith('#')) return null;
  const path = splitTomlKey(trimmed.slice(start, end));
  return path ? { path, isArray } : null;
}

function splitTomlKey(value: string): string[] | null {
  const parts: string[] = [];
  let index = 0;
  while (index < value.length) {
    while (index < value.length && (value[index] === ' ' || value[index] === '\t')) index += 1;
    if (index >= value.length) break;
    let part = '';
    if (value[index] === '"') {
      index += 1;
      let closed = false;
      while (index < value.length) {
        const character = value[index]!;
        if (character === '\\' && index + 1 < value.length) {
          part += value[index + 1]!;
          index += 2;
          continue;
        }
        index += 1;
        if (character === '"') {
          closed = true;
          break;
        }
        part += character;
      }
      if (!closed) return null;
    } else if (value[index] === "'") {
      const next = value.indexOf("'", index + 1);
      if (next < 0) return null;
      part = value.slice(index + 1, next);
      index = next + 1;
    } else {
      const startIndex = index;
      while (index < value.length && value[index] !== '.' && value[index] !== ' ' && value[index] !== '\t') index += 1;
      part = value.slice(startIndex, index);
      if (!part) return null;
    }
    parts.push(part);
    while (index < value.length && (value[index] === ' ' || value[index] === '\t')) index += 1;
    if (index < value.length) {
      if (value[index] !== '.') return null;
      index += 1;
    }
  }
  return parts.length > 0 ? parts : null;
}

function advanceMultilineState(line: string, state: '"""' | "'''" | null): '"""' | "'''" | null {
  let current = state;
  let index = 0;
  while (index < line.length) {
    if (current === null) {
      if (line.startsWith('"""', index)) {
        current = '"""';
        index += 3;
      } else if (line.startsWith("'''", index)) {
        current = "'''";
        index += 3;
      } else {
        index += 1;
      }
      continue;
    }
    if (current === '"""' && line[index] === '\\') {
      index += 2;
      continue;
    }
    if (line.startsWith(current, index)) {
      current = null;
      index += 3;
      continue;
    }
    index += 1;
  }
  return current;
}

function readAssignments(lines: string[], start: number, end: number): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (let index = start + 1; index < end; index += 1) {
    const line = lines[index] ?? '';
    if (/^\s*#/u.test(line) || /^\s*\[/u.test(line)) continue;
    const match = /^\s*([A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')\s*=\s*(.*)$/u.exec(line);
    if (!match) continue;
    entries.push([unquoteKey(match[1]!), match[2]!.trim()]);
  }
  return entries;
}

function unquoteKey(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value;
}

function transportFromFields(values: Map<string, string>): AstraMcpTransport {
  if (values.has('command')) return 'stdio';
  if (values.has('url')) return 'http';
  const kind = stripTomlString(values.get('type') ?? values.get('transport') ?? '');
  if (kind === 'stdio') return 'stdio';
  if (kind === 'http' || kind === 'streamable_http' || kind === 'streamable-http' || kind === 'sse') return 'http';
  return 'unknown';
}

function transportFromAssignment(value: string): AstraMcpTransport {
  if (/\bcommand\s*=/u.test(value)) return 'stdio';
  if (/\burl\s*=/u.test(value)) return 'http';
  return 'unknown';
}

function parseEnabled(value: string | undefined): boolean | null {
  if (value === undefined) return null;
  const normalized = value.replace(/#.*/u, '').trim();
  if (normalized.startsWith('true')) return true;
  if (normalized.startsWith('false')) return false;
  return null;
}

function stripTomlString(value: string): string {
  const trimmed = value.replace(/#.*/u, '').trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) return trimmed.slice(1, -1).toLowerCase();
  return trimmed.toLowerCase();
}

function resolveAbsolute(value: string, label: string): string {
  if (typeof value !== 'string' || !value.trim() || !isAbsolutePath(value.trim())) throw new Error(`${label}必须是绝对路径。`);
  return resolve(value.trim());
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('\\\\');
}
