import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { redactRuntimeCredentialText, type MessageEntry } from '@astra/shared';
import type { AgentImageInput } from '@astra/ai-runtime';
import type { MessageAssistantStore } from '@astra/storage';
import { findDingTalkCli } from './dingTalkCalendarSource.js';
import { recognizeLocalImage } from './knowledgeFile.js';
import { hasTaskImageSignature } from './taskAttachmentLifecycle.js';

const execute = promisify(execFile);
const formats = ['png', 'jpeg', 'webp', 'gif', 'bmp'];

type Target = NonNullable<ReturnType<MessageAssistantStore['imageTarget']>>;
type Image = { bytes: Buffer; extension: string };

/** 每次下载独占工作目录。DWS 只接受相对输出路径。 */
async function download(profile: string, target: Target, signal: AbortSignal): Promise<Image> {
  const cli = findDingTalkCli();
  if (!cli) throw new Error('缺少 DWS CLI');
  const cwd = await mkdtemp(join(tmpdir(), 'astra-message-image-'));
  try {
    const args = [
      '--profile',
      profile,
      'chat',
      '+messages-resource-download',
      '--message-id',
      target.messageId,
      '--open-conversation-id',
      target.conversationId,
      '--resource-id',
      target.resourceId,
      '--type',
      'mediaId',
      '--output',
      './',
      '--format',
      'json',
    ];
    await execute(cli, args, { cwd, signal, windowsHide: true, timeout: 25000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
    // DWS 根据实际媒体格式补上文件扩展名，只接受隔离目录里的单个普通文件。
    const files = await readdir(cwd, { withFileTypes: true });
    if (files.length !== 1 || !files[0]?.isFile()) throw new Error('未取得唯一图片');
    const path = join(cwd, files[0].name);
    const file = await lstat(path);
    if (!file.isFile() || file.size > 8 * 1024 * 1024) throw new Error('图片过大或不可用');
    const bytes = await readFile(path);
    const extension = formats.find((format) => hasTaskImageSignature('image/' + format, bytes));
    if (!extension) throw new Error('不支持预览此图片');
    return { bytes, extension };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** 同一账号的气泡和分析任务可复用一次下载，最多短暂保留四张，切换账号或删除时释放。 */
export function createMessageImageReader(store: MessageAssistantStore, activeProfile: () => string, ocrExecutable?: string) {
  const cache = new Map<string, { image: Image; timer: NodeJS.Timeout }>();
  function evict(key: string) {
    clearTimeout(cache.get(key)?.timer);
    cache.delete(key);
  }
  const pending = new Map<string, Promise<Image>>();
  let controller = new AbortController();
  async function read(profile: string, id: string, sequence: number, index: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const target = profile && profile === activeProfile() && store.imageTarget(profile, id, sequence, index);
    if (!target) throw new Error('图片不可用');
    const key = JSON.stringify([profile, id, sequence, index]);
    const lifetime = controller.signal;
    while (!cache.has(key) && pending.size >= 3 && !pending.has(key)) {
      await Promise.race(pending.values()).catch(() => undefined);
      lifetime.throwIfAborted();
      signal.throwIfAborted();
    }
    let result = cache.get(key)?.image;
    if (!result) {
      let job = pending.get(key);
      if (!job) {
        job = download(profile, target, lifetime)
          .then((image) => {
            lifetime.throwIfAborted();
            if (cache.size >= 4) evict(cache.keys().next().value!);
            cache.set(key, { image, timer: setTimeout(() => evict(key), 30000).unref() });
            return image;
          })
          .finally(() => {
            if (pending.get(key) === job) pending.delete(key);
          });
        pending.set(key, job);
      }
      result = await job;
    }
    signal.throwIfAborted();
    if (profile !== activeProfile() || !store.imageTarget(profile, id, sequence, index)) throw new Error('图片已失效');
    return result;
  }
  async function recognize(image: Image, signal: AbortSignal) {
    const timeout = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(30000)]);
    try {
      const text = await recognizeLocalImage(image.bytes, ocrExecutable, timeout);
      return text.trim().slice(0, 16000);
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }
  function clear() {
    controller.abort();
    controller = new AbortController();
    for (const key of cache.keys()) evict(key);
    pending.clear();
  }
  return { read, recognize, clear };
}

export type MessageImageReader = ReturnType<typeof createMessageImageReader>;

/** 图片只从当前会话已经筛选的来信中取得。优先保留引用的消息，再保留最近的图片，按来信顺序编号。 */
export async function prepareMessageImages(
  history: Pick<MessageEntry, 'createdAt' | 'text' | 'sequence' | 'imageParts' | 'delivery'>[],
  supportsImages: boolean,
  reader: MessageImageReader,
  profile: string,
  id: string,
  signal: AbortSignal,
  quotedSequence?: number | null,
) {
  const images: AgentImageInput[] = [];
  const sources: string[] = [];
  const messages = history.map((entry) => ({
    role: entry.delivery ? 'me' : 'incoming',
    time: new Date(entry.createdAt).toISOString(),
    text: entry.text.slice(0, 1800),
    ...(quotedSequence != null && entry.sequence === quotedSequence ? { quoted: true } : {}),
  }));
  const targets = history.flatMap((entry, row) => entry.imageParts?.slice(1).map((_, index) => ({ row, sequence: entry.sequence, index })) ?? []);
  const quoted = quotedSequence == null ? [] : targets.filter((target) => target.sequence === quotedSequence).slice(0, 8);
  const others = targets.filter((target) => target.sequence !== quotedSequence);
  const budget = Math.max(0, 8 - quoted.length);
  const ordered = [...quoted, ...(budget > 0 ? others.slice(-budget).reverse() : [])];
  type Part = { position: number; attachment?: number; recognizedText?: string; unavailable?: boolean };
  const records: Array<{ row: number; index: number; part: Part; image?: AgentImageInput }> = [];
  let remaining = 16 * 1024 * 1024;
  let textBudget = 16000;
  let recognized = 0;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  for (const { row, sequence, index } of ordered) {
    if (limit.aborted) break;
    const position = index + 1;
    try {
      const image = await reader.read(profile, id, sequence, index, limit);
      if (supportsImages && image.extension !== 'bmp' && image.bytes.length <= remaining) {
        remaining -= image.bytes.length;
        records.push({ row, index, part: { position, attachment: 0 }, image: { mimeType: 'image/' + image.extension, data: image.bytes.toString('base64') } });
        continue;
      }
      const text = textBudget > 0 && (await reader.recognize(image, limit));
      if (text) {
        const recognizedText = redactRuntimeCredentialText(text).text.slice(0, textBudget);
        textBudget -= recognizedText.length;
        records.push({ row, index, part: { position, recognizedText } });
        recognized++;
        continue;
      }
    } catch {
      signal.throwIfAborted();
    }
    records.push({ row, index, part: { position, unavailable: true } });
  }
  signal.throwIfAborted();
  records.sort((a, b) => a.row - b.row || a.index - b.index);
  const inputs = new Map<number, Part[]>();
  for (const record of records) {
    if (record.image) {
      record.part.attachment = images.length + 1;
      images.push(record.image);
    }
    const parts = inputs.get(record.row) ?? [];
    parts.push(record.part);
    inputs.set(record.row, parts);
  }
  const entries = messages.map((message, row) => {
    const parts = inputs.get(row);
    return parts ? { ...message, pictures: parts } : message;
  });
  if (images.length) sources.push(`来信原图 · ${images.length} 张`);
  if (recognized) sources.push(`本机识别文字 · ${recognized} 张`);
  const missing = targets.length - images.length - recognized;
  if (missing) sources.push(`未读取图片 · ${missing} 张`);
  return { messages: entries, images, sources };
}
