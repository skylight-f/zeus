import { knowledgeDocumentTextLimit, type KnowledgeDocumentInput } from '@astra/shared';
import { constants } from 'node:fs';
import { open, opendir, realpath } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, parse, relative, sep } from 'node:path';
import { knowledgeFileFormat, parseKnowledgeFile } from './knowledgeFile.js';

const ignoredDirectories = new Set(['node_modules', 'vendor', 'dist', 'build', 'coverage', '__pycache__', 'target']);
const maxEntries = 20_000;
const maxTextBytes = 20 * 1024 * 1024;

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

export async function scanKnowledgeDirectory(selectedPath: string, expectedPath: string, ocrExecutable: string | undefined, signal: AbortSignal) {
  const root = await resolveKnowledgeDirectoryRoot(selectedPath);
  if (expectedPath && expectedPath !== root) throw directoryError('无法访问已选目录，请确认目录仍在原位置。');
  const files = new Map<string, KnowledgeDocumentInput | null>();
  const directories = [root];
  let visited = 0;
  let indexed = 0;
  let textBytes = 0;
  const timeout = AbortSignal.timeout(60_000);
  const extractionSignal = AbortSignal.any([signal, timeout]);
  for (const directory of directories) {
    signal.throwIfAborted();
    if ((await realpath(directory).catch(() => null)) !== directory) throw directoryError('目录结构已改变，请重新刷新。');
    const entries = await opendir(directory).catch(() => {
      throw directoryError('目录或其中的子目录无法读取。');
    });
    for await (const entry of entries) {
      signal.throwIfAborted();
      if (timeout.aborted) throw directoryError('建立索引用时过长，请选择更具体的子目录。');
      if (++visited > maxEntries) throw directoryError('目录内容过多，请选择更具体的子目录。');
      if (entry.name.startsWith('.')) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) directories.push(path);
      const format = knowledgeFileFormat(entry.name);
      if (!entry.isFile() || !format) continue;
      const name = relative(root, path).split(sep).join('/');
      const verifiedPath = await realpath(path).catch(() => null);
      const bytes = verifiedPath === path ? await readBytes(path, format.limit).catch(() => null) : null;
      const content = bytes ? (await parseKnowledgeFile(bytes, format.extension, ocrExecutable, extractionSignal).catch(() => '')).trim() : '';
      if (!content || content.length > knowledgeDocumentTextLimit || content.includes('\0')) {
        files.set(name, null);
        continue;
      }
      textBytes += Buffer.byteLength(content);
      if (textBytes > maxTextBytes) throw directoryError('提取后的资料总量超过 20 MB，请选择更具体的子目录。');
      const title = basename(entry.name, extname(entry.name)).trim() || entry.name;
      files.set(name, { title: title.slice(0, 160), kind: 'document', content, tags: [], sourceName: name });
      indexed += 1;
    }
  }
  signal.throwIfAborted();
  if (timeout.aborted) throw directoryError('建立索引用时过长，请选择更具体的子目录。');
  return { root, files, indexed, skipped: files.size - indexed };
}
