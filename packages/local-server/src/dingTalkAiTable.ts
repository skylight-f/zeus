import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWritableMessageTableField } from '@astra/shared';
import type { DingTalkAiTableBase, DingTalkAiTableCatalog, DingTalkAiTableField, DingTalkAiTableInfo } from '@astra/shared';

interface CliError extends Error {
  stdout?: string;
  stderr?: string;
  killed?: boolean;
  signal?: NodeJS.Signals | null;
  code?: string | number | null;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('钉钉响应格式无效');
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function runCli(cli: string, args: string[], signal?: AbortSignal, timeout = 20_000, maxBuffer = 4 * 1024 * 1024) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    execFile(cli, args, { signal, timeout, maxBuffer, windowsHide: true, cwd: homedir(), encoding: 'utf8' }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ stdout, stderr });
        return;
      }
      const failure = error as CliError;
      failure.stdout = stdout;
      failure.stderr = stderr;
      reject(failure);
    });
  });
}

function envelope(value: unknown) {
  const body = record(value);
  const error = body.error && typeof body.error === 'object' ? record(body.error) : null;
  const data = body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? record(body.data) : {};
  const success = body.success === true || body.status === 'success' || body.status === 'ok' || (!body.success && !error);
  const message = text(error?.message) || text(body.message) || text(body.error);
  return { success, data, error: message };
}

async function readEnvelope(cli: string, args: string[], signal?: AbortSignal) {
  const { stdout } = await runCli(cli, args, signal);
  const parsed = parseJson(stdout);
  if (!parsed) throw new Error('钉钉返回格式无效');
  const result = envelope(parsed);
  if (!result.success) throw new Error(result.error || '钉钉操作失败');
  return result.data;
}

export async function listDingTalkAiTableBases(cli: string, profile: string, query?: string, signal?: AbortSignal): Promise<DingTalkAiTableBase[]> {
  const keyword = (query ?? '').trim();
  const args = keyword.length >= 2 ? ['--profile', profile, 'aitable', 'base', 'search', '--query', keyword] : ['--profile', profile, 'aitable', 'base', 'list', '--limit', '10'];
  const data = await readEnvelope(cli, [...args, '--format', 'json'], signal);
  const rows = Array.isArray(data.bases) ? data.bases : Array.isArray(data.items) ? data.items : [];
  const seen = new Set<string>();
  const bases: DingTalkAiTableBase[] = [];
  for (const value of rows) {
    if (!value || typeof value !== 'object') continue;
    const row = record(value);
    const baseId = text(row.baseId) || text(row.id);
    if (!baseId || seen.has(baseId)) continue;
    seen.add(baseId);
    const baseName = text(row.baseName) || text(row.name) || baseId;
    bases.push({ baseId, baseName });
  }
  return bases;
}

async function readTableFields(cli: string, profile: string, baseId: string, tableId: string, signal?: AbortSignal) {
  try {
    const data = await readEnvelope(cli, ['--profile', profile, 'aitable', 'field', 'get', '--base-id', baseId, '--table-id', tableId, '--format', 'json'], signal);
    return Array.isArray(data.fields) ? data.fields : [];
  } catch {
    return [];
  }
}

function parseTableFields(rawFields: unknown[]): DingTalkAiTableField[] {
  const fields: DingTalkAiTableField[] = [];
  for (const fieldValue of rawFields) {
    if (!fieldValue || typeof fieldValue !== 'object') continue;
    const field = record(fieldValue);
    const fieldId = text(field.fieldId) || text(field.id);
    const fieldName = text(field.fieldName) || text(field.name) || fieldId;
    const type = text(field.type);
    if (!fieldId) continue;
    const description = text(field.description);
    fields.push({ fieldId, fieldName, type, ...(description ? { description } : {}), writable: isWritableMessageTableField({ type, fieldId }) });
  }
  return fields;
}

export async function readDingTalkAiTableCatalog(cli: string, profile: string, baseId: string, signal?: AbortSignal): Promise<DingTalkAiTableCatalog> {
  const data = await readEnvelope(cli, ['--profile', profile, 'aitable', 'table', 'get', '--base-id', baseId, '--format', 'json'], signal);
  const rows = Array.isArray(data.tables) ? data.tables : [];
  const parsedTables = rows.flatMap((value) => {
    if (!value || typeof value !== 'object') return [];
    const table = record(value);
    const tableId = text(table.tableId) || text(table.id);
    if (!tableId) return [];
    return [{ tableId, tableName: text(table.tableName) || text(table.name) || tableId, rawFields: Array.isArray(table.fields) ? table.fields : [] }];
  });
  // 部分 DWS 版本的 table get 只返回表目录，字段需再按表读取。
  const tables: DingTalkAiTableInfo[] = await Promise.all(
    parsedTables.map(async (table) => ({
      tableId: table.tableId,
      tableName: table.tableName,
      fields: parseTableFields(table.rawFields.length ? table.rawFields : await readTableFields(cli, profile, baseId, table.tableId, signal)),
    })),
  );
  const baseName = text(data.baseName) || text(data.name) || baseId;
  return { baseId, baseName, tables };
}

export interface DingTalkAiTableWriteOptions {
  cli: string;
  profile: string;
  baseId: string;
  tableId: string;
  cells: Record<string, unknown>;
  clientToken: string;
  signal?: AbortSignal;
}

export type DingTalkAiTableWriteResult = { status: 'succeeded'; recordId: string; result: string } | { status: 'failed'; error: string } | { status: 'unknown'; error: string; recordId?: string };

function structuredFailure(error: CliError) {
  const stdout = parseJson(error.stdout ?? '');
  const stderr = parseJson(error.stderr ?? '');
  for (const candidate of [stdout, stderr]) {
    if (!candidate || typeof candidate !== 'object') continue;
    const parsed = envelope(candidate);
    if (!parsed.success && parsed.error) return { definite: true, message: parsed.error };
  }
  const message = (error.stderr || error.message || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const ambiguous = error.killed === true || error.signal === 'SIGTERM' || error.code === 'ETIMEDOUT' || /timeout|timed out|ECONNRESET|socket hang up/i.test(message);
  return { definite: !ambiguous && Boolean(message), message: message || '钉钉调用失败' };
}

function recordIdsFrom(data: Record<string, unknown>) {
  const ids: string[] = [];
  for (const key of ['newRecordIds', 'createdRecordIds', 'recordIds']) {
    const value = data[key];
    if (Array.isArray(value)) for (const item of value) if (typeof item === 'string' && item.trim()) ids.push(item.trim());
  }
  if (Array.isArray(data.records)) {
    for (const value of data.records) {
      if (!value || typeof value !== 'object') continue;
      const row = record(value);
      const id = text(row.recordId) || text(row.id);
      if (id) ids.push(id);
    }
  }
  return [...new Set(ids)];
}

function normalizeComparable(fieldType: string, value: unknown): string[] {
  const type = fieldType.toLowerCase();
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const row = record(value);
    if (type === 'singleselect') return [text(row.name) || text(row.id)];
    if ('link' in row) return [text(row.link)];
    if ('markdown' in row) return [text(row.markdown)];
    return [JSON.stringify(value)];
  }
  if (Array.isArray(value)) {
    if (type === 'multiselect')
      return value
        .map((item) => (item && typeof item === 'object' ? text(record(item).name) || text(record(item).id) : String(item ?? '').trim()))
        .filter(Boolean)
        .sort();
    return [JSON.stringify(value)];
  }
  if (value === null || value === undefined) return [''];
  if (type === 'date') {
    const raw = String(value).trim();
    return [raw.slice(0, 10), raw];
  }
  return [String(value).trim()];
}

function cellsMatch(expected: Record<string, unknown>, actual: Record<string, unknown>, fields: { fieldId: string; type: string }[]) {
  for (const [fieldId, expectedValue] of Object.entries(expected)) {
    if (!(fieldId in actual)) return false;
    const field = fields.find((item) => item.fieldId === fieldId);
    const left = normalizeComparable(field?.type ?? '', expectedValue);
    const right = normalizeComparable(field?.type ?? '', actual[fieldId]);
    if (!left.some((value) => right.includes(value))) return false;
  }
  return true;
}

async function verifyRecord(cli: string, profile: string, baseId: string, tableId: string, recordId: string, expected: Record<string, unknown>, fields: { fieldId: string; type: string }[], signal?: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const data = await readEnvelope(cli, ['--profile', profile, 'aitable', 'record', 'query', '--base-id', baseId, '--table-id', tableId, '--record-ids', recordId, '--format', 'json'], signal);
      const rows = Array.isArray(data.records) ? data.records : Array.isArray(data.items) ? data.items : [];
      const found = rows.find((value) => {
        if (!value || typeof value !== 'object') return false;
        const row = record(value);
        return (text(row.recordId) || text(row.id)) === recordId;
      });
      if (!found) return false;
      const row = record(found);
      const cells = row.cells && typeof row.cells === 'object' && !Array.isArray(row.cells) ? record(row.cells) : row.fields && typeof row.fields === 'object' && !Array.isArray(row.fields) ? record(row.fields) : {};
      return cellsMatch(expected, cells, fields);
    } catch {
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  return false;
}

/** 插入一条记录并在写入后独立回读；只有回读一致才返回 succeeded。 */
export async function createDingTalkAiTableRecord(options: DingTalkAiTableWriteOptions, fields: { fieldId: string; type: string }[], signal?: AbortSignal): Promise<DingTalkAiTableWriteResult> {
  const directory = await mkdtemp(join(tmpdir(), 'astra-aitable-'));
  const recordsFile = join(directory, 'records.json');
  try {
    await writeFile(recordsFile, JSON.stringify([{ cells: options.cells }]), { encoding: 'utf8', mode: 0o600 });
    const args = ['--profile', options.profile, 'aitable', 'record', 'create', '--base-id', options.baseId, '--table-id', options.tableId, '--records-file', recordsFile, '--client-token', options.clientToken, '--yes', '--format', 'json'];
    let data: Record<string, unknown>;
    try {
      const { stdout } = await runCli(options.cli, args, signal, 45_000);
      const parsed = parseJson(stdout);
      if (!parsed) return { status: 'unknown', error: '钉钉返回格式无效' };
      const result = envelope(parsed);
      if (!result.success) return { status: 'failed', error: result.error || '钉钉写入失败' };
      data = result.data;
    } catch (error) {
      const failure = structuredFailure(error as CliError);
      return failure.definite ? { status: 'failed', error: failure.message } : { status: 'unknown', error: failure.message };
    }
    const recordIds = recordIdsFrom(data);
    const recordId = recordIds[0] ?? '';
    if (!recordId) return { status: 'unknown', error: '写入回执缺少记录 ID，无法确认结果' };
    const verified = await verifyRecord(options.cli, options.profile, options.baseId, options.tableId, recordId, options.cells, fields, signal);
    if (!verified) return { status: 'unknown', error: '已返回记录 ID，但独立回读未确认写入内容', recordId };
    return { status: 'succeeded', recordId, result: JSON.stringify({ recordId }) };
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

/** 超时或回执不明后按原 clientToken 只读对账，不重放创建。 */
export async function reconcileDingTalkAiTableRecord(
  options: Omit<DingTalkAiTableWriteOptions, 'cells'>,
  signal?: AbortSignal,
): Promise<{ status: 'succeeded'; recordId: string; result: string } | { status: 'pending'; error: string } | { status: 'failed'; error: string }> {
  try {
    const data = await readEnvelope(
      options.cli,
      ['--profile', options.profile, 'aitable', '+record-write-result', '--base-id', options.baseId, '--table-id', options.tableId, '--client-token', options.clientToken, '--format', 'json'],
      signal,
    );
    const recordIds = recordIdsFrom(data);
    if (text(data.state) === 'applied' && recordIds.length) return { status: 'succeeded', recordId: recordIds[0]!, result: JSON.stringify({ recordId: recordIds[0] }) };
    return { status: 'pending', error: '写入结果仍未确认' };
  } catch (error) {
    const message = (error as Error).message || '对账失败';
    return { status: 'failed', error: message };
  }
}
