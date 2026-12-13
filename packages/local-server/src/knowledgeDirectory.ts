import { knowledgeDocumentTextLimit, type KnowledgeDirectoryProgress, type KnowledgeDocumentInput } from '@astra/shared';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir, realpath } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, parse, relative, sep } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { knowledgeFileFormat, parseKnowledgeFile } from './knowledgeFile.js';

const ignoredDirectories = new Set(['node_modules', 'vendor', 'dist', 'build', 'coverage', '__pycache__', 'target']);
const maxEntries = 20_000;
const batchTextBytes = 256 * 1024;
const batchFiles = 24;

function directoryError(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 422, code: 'ASTRA_KNOWLEDGE_DIRECTORY_INVALID' });
}

async function readBytes(path: string, limit: number): Promise<Buffer | null> {
  // 有界读取。文件被替换、变大或指向链接时，跳过本次更新。
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const before = await file.stat();
    if (!before.isFile() || !before.size || before.size > limit) return null;
    bytes = Buffer.alloc(before.size);
    let position = 0;
    while (position < bytes.length) {
      const { bytesRead } = await file.read(bytes, position, bytes.length - position, position);
      if (!bytesRead) return null;
      position += bytesRead;
    }
    const after = await file.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) return null;
  } finally {
    await file.close();
  }

  return bytes;
}

/** 解析并校验目录根路径，供建库请求同步校验与后台扫描复用。 */
export async function resolveKnowledgeDirectoryRoot(selectedPath: string): Promise<string> {
  const root = isAbsolute(selectedPath) ? await realpath(selectedPath).catch(() => null) : null;
  if (!root || root === parse(root).root) throw directoryError('无法访问已选目录，请确认目录仍在原位置。');
  return root;
}

type DirectoryFile = { path: string; name: string; format: NonNullable<ReturnType<typeof knowledgeFileFormat>> };
type DirectoryEntry = { input: KnowledgeDocumentInput; digest: string };

async function listDirectoryFiles(root: string, signal: AbortSignal) {
  if ((await resolveKnowledgeDirectoryRoot(root)) !== root) throw directoryError('无法访问已选目录，请确认目录仍在原位置。');
  const documents: DirectoryFile[] = [];
  const scans: DirectoryFile[] = [];
  const directories = [root];
  let visited = 0;
  for (const directory of directories) {
    signal.throwIfAborted();
    if ((await realpath(directory).catch(() => null)) !== directory) throw directoryError('目录结构已改变，请重新刷新。');
    const entries = await opendir(directory).catch(() => {
      throw directoryError('目录或其中的子目录无法读取。');
    });
    for await (const entry of entries) {
      signal.throwIfAborted();
      if (++visited > maxEntries) throw directoryError('目录内容过多，请选择更具体的子目录。');
      if (entry.name.startsWith('.')) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) directories.push(path);
      const format = knowledgeFileFormat(entry.name);
      if (!entry.isFile() || !format) continue;
      const name = relative(root, path).split(sep).join('/');
      const group = format.scan ? scans : documents;
      group.push({ path, name, format });
    }
  }
  return { documents, scans };
}

async function extractFile(file: DirectoryFile, previousDigest: string | undefined, ocrExecutable: string | undefined, signal: AbortSignal) {
  const { path, format, name } = file;
  if ((await realpath(path).catch(() => null)) !== path) return null;
  const bytes = await readBytes(path, format.limit).catch(() => null);
  signal.throwIfAborted();
  if (!bytes) return null;
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest === previousDigest) return 'unchanged';
  const timeout = format.scan || format.extension === 'docx' ? AbortSignal.timeout(60_000) : undefined;
  const content = (await parseKnowledgeFile(bytes, format.extension, ocrExecutable, timeout ? AbortSignal.any([signal, timeout]) : signal).catch(() => '')).trim();
  if (timeout?.aborted || !content || content.length > knowledgeDocumentTextLimit || content.includes('\0')) return null;
  const title = basename(name, extname(name)).trim() || basename(name);
  const input: KnowledgeDocumentInput = { title: title.slice(0, 160), kind: 'document', content, tags: [], sourceName: name };
  return { input, digest };
}

/** 先处理普通文档，再逐份识别图片和 PDF。整次刷新没有时限，单文件失败不影响后续批次。 */
export async function scanKnowledgeDirectory(
  root: string,
  ocrExecutable: string | undefined,
  signal: AbortSignal,
  digests: ReadonlyMap<string, string>,
  commit: (batch: ReadonlyMap<string, DirectoryEntry>, progress: Pick<KnowledgeDirectoryProgress, 'stage' | 'total' | 'indexed' | 'skipped'>) => void,
) {
  const groups = await listDirectoryFiles(root, signal);
  const total = groups.documents.length + groups.scans.length;
  const paths = new Set<string>();
  let skipped = 0;
  for (const stage of ['documents', 'scans'] as const) {
    if (!groups[stage].length) continue;
    const batch = new Map<string, DirectoryEntry>();
    let size = 0;
    const flush = () => {
      signal.throwIfAborted();
      commit(batch, { stage, total, indexed: paths.size - skipped, skipped });
      batch.clear();
      size = 0;
    };
    flush();
    for (const file of groups[stage]) {
      signal.throwIfAborted();
      const result = await extractFile(file, digests.get(file.name), ocrExecutable, signal);
      paths.add(file.name);
      if (!result) skipped++;
      else if (result !== 'unchanged') {
        batch.set(file.name, result);
        size += Buffer.byteLength(result.input.content);
      }
      if (stage === 'scans' || paths.size % batchFiles === 0 || size >= batchTextBytes) {
        flush();
        await setImmediate();
      }
    }
    flush();
  }
  if ((await resolveKnowledgeDirectoryRoot(root)) !== root) throw directoryError('目录结构已改变，请重新刷新。');
  signal.throwIfAborted();
  return paths;
}
