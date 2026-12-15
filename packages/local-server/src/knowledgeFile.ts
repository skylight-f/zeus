import { knowledgeDocumentTextLimit, knowledgeFileByteLimit, knowledgeFileExtensions, knowledgeImageExtensions, knowledgeScanByteLimit } from '@astra/shared';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, extname, join, sep } from 'node:path';
import { installedKnowledgeModels, recognizeKnowledgeImage } from './knowledgeOllama.js';

const images = new Set<string>(knowledgeImageExtensions);
const formats = new Set<string>(knowledgeFileExtensions);

export function knowledgeFileFormat(name: string) {
  const extension = extname(name).slice(1).toLowerCase();
  if (!formats.has(extension)) return null;
  const scan = extension === 'pdf' || images.has(extension);
  return { extension, scan, limit: scan ? knowledgeScanByteLimit : knowledgeFileByteLimit };
}

function recognize(executable: string, kind: 'image' | 'pdf', bytes: Buffer, operation: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [kind], { stdio: ['pipe', 'pipe', 'ignore'], signal: AbortSignal.any([operation, AbortSignal.timeout(60_000)]), killSignal: 'SIGKILL', windowsHide: true });
    const stdout: Buffer[] = [];
    let length = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > knowledgeDocumentTextLimit * 4) child.kill('SIGKILL');
      else stdout.push(chunk);
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(Buffer.concat(stdout).toString('utf8'));
      else reject(new Error('扫描件文字识别失败或已超时。'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}

async function readPdf(bytes: Buffer, signal: AbortSignal, scan: boolean): Promise<string> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const loading = getDocument({ data: Uint8Array.from(bytes), cMapUrl: join(assets, 'cmaps') + sep, standardFontDataUrl: join(assets, 'standard_fonts') + sep, stopAtErrors: true, useWasm: false, useSystemFonts: false });
  try {
    const document = await loading.promise;
    if (document.numPages > 300) throw new Error('PDF 最多支持 300 页。');
    const pages: string[] = [];
    let combinedLength = 0;
    let visionModel: string | null | undefined;
    const factory = document.canvasFactory as {
      create(width: number, height: number): { context: CanvasRenderingContext2D; canvas: HTMLCanvasElement & { toBuffer(format: 'image/png'): Buffer } };
      destroy(surface: object): void;
    };
    for (let index = 1; index <= document.numPages; index++) {
      signal.throwIfAborted();
      const page = await document.getPage(index);
      try {
        const extracted = (await page.getTextContent()).items
          .flatMap((item) => ('str' in item ? [item.str + (item.hasEOL ? '\n' : ' ')] : []))
          .join('')
          .trim();
        let text = extracted;
        if (scan && extracted.length < 40) {
          visionModel ??= (await installedKnowledgeModels()).find(({ capabilities }) => capabilities?.includes('vision'))?.name ?? null;
          if (visionModel && factory?.create) {
            const size = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: 1600 / Math.max(size.width, size.height) });
            const surface = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
            try {
              await page.render({ canvasContext: surface.context, canvas: surface.canvas, viewport }).promise;
              const ocr = await recognizeKnowledgeImage(visionModel, surface.canvas.toBuffer('image/png'), signal);
              if (ocr.length > extracted.length) text = ocr;
            } finally {
              factory.destroy(surface);
            }
          }
        }
        if (!text) continue;
        pages.push(text);
        combinedLength += text.length + 2;
        if (combinedLength > knowledgeDocumentTextLimit) throw new Error('PDF 提取的正文超过长度限制。');
      } finally {
        page.cleanup();
      }
    }
    return pages.join('\n\n');
  } finally {
    await loading.destroy();
  }
}

// 已校验的图片直接交给本机识别器，避免将未知扩展名的图片按文本解码。
export async function recognizeLocalImage(bytes: Buffer, ocrExecutable: string | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  if (ocrExecutable) return recognize(ocrExecutable, 'image', bytes, signal);
  const model = (await installedKnowledgeModels()).find(({ capabilities }) => capabilities?.includes('vision'))?.name;
  if (!model) throw new Error('本机 Ollama 尚未安装视觉模型。');
  return recognizeKnowledgeImage(model, bytes, signal);
}

export async function parseKnowledgeFile(bytes: Buffer, extension: string, ocrExecutable?: string, signal = AbortSignal.timeout(60_000)): Promise<string> {
  signal.throwIfAborted();
  if (images.has(extension)) return recognizeLocalImage(bytes, ocrExecutable, signal);
  if (extension === 'pdf') {
    if (!ocrExecutable) return readPdf(bytes, signal, true);
    try {
      return await recognize(ocrExecutable, 'pdf', bytes, signal);
    } catch (error) {
      signal.throwIfAborted();
      const embedded = await readPdf(bytes, signal, false).catch(() => '');
      if (embedded.trim()) return embedded;
      throw error;
    }
  }
  if (extension === 'docx') {
    const { default: mammoth } = await import('mammoth');
    const result = await mammoth.extractRawText({ buffer: bytes });
    if (result.messages.some(({ type }) => type === 'error')) throw new Error('Word 文档解析失败。');
    return result.value;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
