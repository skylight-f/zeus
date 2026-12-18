import { clipboard, ClipboardItem, nativeImage, type NativeImage } from 'electron';

/** Electron 44+ 剪贴板统一适配：新 API 全部异步，旧格式按一次快照读取。 */

export type NativeClipboardEntry = {
  mimeType: string;
  text?: string;
  bytes?: Uint8Array;
};

type RawClipboardItem = Electron.ClipboardItem;

type ClipboardSnapshotItem = {
  index: number;
  item: RawClipboardItem;
  types: string[];
};

const osClipboardFormatPrefix = 'electron application/osclipboard;format="';
const osClipboardFormatSuffix = '"';

/** 旧平台格式名与 Electron 新 API 标准 MIME 之间的映射。 */
const standardClipboardMimeTypes = new Map<string, string>([
  ['public.utf8-plain-text', 'text/plain'],
  ['public.plain-text', 'text/plain'],
  ['NSStringPboardType', 'text/plain'],
  ['public.html', 'text/html'],
  ['HTML Format', 'text/html'],
  ['Apple HTML pasteboard type', 'text/html'],
  ['public.rtf', 'text/rtf'],
  ['NeXT Rich Text Format v1.0 pasteboard type', 'text/rtf'],
  ['public.png', 'image/png'],
  ['PNG', 'image/png'],
  ['public.jpeg', 'image/jpeg'],
  ['public.jpg', 'image/jpeg'],
  ['JPEG', 'image/jpeg'],
  ['public.tiff', 'image/tiff'],
  ['TIFF', 'image/tiff'],
  ['public.gif', 'image/gif'],
  ['GIF', 'image/gif'],
  ['public.webp', 'image/webp'],
  ['public.heic', 'image/heic'],
  ['public.file-url', 'text/uri-list'],
  ['NSFilenamesPboardType', 'text/uri-list'],
]);

function osClipboardFormatType(format: string): string {
  if (!format || /["\r\n]/u.test(format)) throw new Error('剪贴板格式名称无效。');
  return `${osClipboardFormatPrefix}${format}${osClipboardFormatSuffix}`;
}

function unwrapOsClipboardFormat(type: string): string | null {
  if (!type.startsWith(osClipboardFormatPrefix) || !type.endsWith(osClipboardFormatSuffix)) return null;
  return type.slice(osClipboardFormatPrefix.length, -osClipboardFormatSuffix.length);
}

function canonicalMimeType(type: string): string {
  const name = unwrapOsClipboardFormat(type) ?? type;
  return standardClipboardMimeTypes.get(name) ?? name;
}

function typeMatchesFormat(type: string, requested: string): boolean {
  if (type === requested) return true;
  const raw = unwrapOsClipboardFormat(type);
  if (raw === requested) return true;
  return canonicalMimeType(type) === canonicalMimeType(requested);
}

function blobFromBytes(bytes: Uint8Array, type?: string): Blob {
  return new Blob([new Uint8Array(bytes)], type ? { type } : undefined);
}

function createClipboardSnapshot() {
  let itemsPromise: Promise<ClipboardSnapshotItem[]> | null = null;
  const payloadCache = new Map<string, Promise<Blob | null>>();

  const getItems = () => {
    itemsPromise ??= clipboard.read().then((items) => items.map((item, index) => ({ index, item, types: item.types })));
    return itemsPromise;
  };

  async function getBlob(entry: ClipboardSnapshotItem, type: string): Promise<Blob | null> {
    const cacheKey = `${entry.index}\u0000${type}`;
    let pending = payloadCache.get(cacheKey);
    if (!pending) {
      pending = entry.item
        .getType(type)
        .then((payload) => (payload instanceof Blob ? payload : null))
        .catch(() => null);
      payloadCache.set(cacheKey, pending);
    }
    return pending;
  }

  async function findBlob(requested: string): Promise<Blob | null> {
    const entries = await getItems();
    for (const entry of entries) {
      for (const type of entry.types) {
        if (!typeMatchesFormat(type, requested)) continue;
        const blob = await getBlob(entry, type);
        if (blob) return blob;
      }
    }
    return null;
  }

  return {
    async availableFormats(): Promise<string[]> {
      const entries = await getItems();
      const formats = new Set<string>();
      for (const entry of entries) {
        for (const type of entry.types) {
          const raw = unwrapOsClipboardFormat(type);
          formats.add(raw ?? type);
          if (canonicalMimeType(type) === 'text/uri-list') {
            formats.add('text/uri-list');
            formats.add('public.file-url');
            formats.add('NSFilenamesPboardType');
          }
        }
      }
      return [...formats];
    },
    async readBuffer(format: string): Promise<Uint8Array> {
      const blob = await findBlob(format);
      if (!blob) throw new Error(`Clipboard format is unavailable: ${format}`);
      return new Uint8Array(await blob.arrayBuffer());
    },
    async readImage(): Promise<NativeImage> {
      const entries = await getItems();
      for (const entry of entries) {
        for (const type of entry.types) {
          if (!canonicalMimeType(type).toLowerCase().startsWith('image/')) continue;
          const blob = await getBlob(entry, type);
          if (!blob) continue;
          const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
          if (!image.isEmpty()) return image;
        }
      }
      return nativeImage.createEmpty();
    },
    async readTextMime(mimeType: string): Promise<string> {
      const blob = await findBlob(mimeType);
      return blob ? blob.text() : '';
    },
    async readEntries(): Promise<NativeClipboardEntry[]> {
      const entries = await getItems();
      const result = new Map<string, NativeClipboardEntry>();
      for (const entry of entries) {
        for (const type of entry.types) {
          const mimeType = unwrapOsClipboardFormat(type) ?? type;
          if (result.has(mimeType)) continue;
          const blob = await getBlob(entry, type);
          if (!blob) continue;
          if (mimeType === 'text/plain' || mimeType === 'text/html' || mimeType === 'text/rtf') {
            result.set(mimeType, { mimeType, text: await blob.text() });
          } else {
            result.set(mimeType, { mimeType, bytes: new Uint8Array(await blob.arrayBuffer()) });
          }
        }
      }
      return [...result.values()];
    },
  };
}

export function readClipboardText(): Promise<string> {
  return clipboard.readText();
}

export function writeClipboardText(text: string): Promise<void> {
  return clipboard.writeText(text);
}

export async function writeClipboardImage(image: NativeImage): Promise<void> {
  const bytes = image.toPNG();
  if (bytes.byteLength === 0) return;
  await clipboard.write([new ClipboardItem({ 'image/png': blobFromBytes(bytes, 'image/png') })]);
}

export function createNativeTaskClipboardReader() {
  const snapshot = createClipboardSnapshot();
  return {
    readImage: () => snapshot.readImage(),
    availableFormats: () => snapshot.availableFormats(),
    readBuffer: (format: string) => snapshot.readBuffer(format),
    readText: () => clipboard.readText(),
    readHTML: () => snapshot.readTextMime('text/html'),
  };
}

export function readClipboardEntries(): Promise<NativeClipboardEntry[]> {
  return createClipboardSnapshot().readEntries();
}

export async function writeClipboardEntries(entries: readonly NativeClipboardEntry[]): Promise<void> {
  const record: Record<string, string | Blob> = {};
  for (const entry of entries) {
    const mimeType = entry.mimeType.trim();
    if (!mimeType) continue;
    const normalized = mimeType.toLowerCase();
    if (normalized === 'text/plain' && entry.text !== undefined) {
      record['text/plain'] = entry.text;
      continue;
    }
    if (normalized === 'text/html' && entry.text !== undefined) {
      record['text/html'] = entry.text;
      continue;
    }
    if (normalized === 'text/rtf' && entry.text !== undefined) {
      record['text/rtf'] = entry.text;
      continue;
    }
    if (normalized === 'image/png' && entry.bytes) {
      record['image/png'] = blobFromBytes(entry.bytes, 'image/png');
      continue;
    }
    const bytes = entry.bytes ?? (entry.text !== undefined ? Buffer.from(entry.text, 'utf8') : undefined);
    if (!bytes) continue;
    record[osClipboardFormatType(mimeType)] = blobFromBytes(bytes);
  }
  if (Object.keys(record).length === 0) return;
  await clipboard.write([new ClipboardItem(record)]);
}
