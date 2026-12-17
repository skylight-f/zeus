/** 微信 ClawBot（iLink Bot）协议适配器：只使用官方 HTTP/JSON 长轮询接口，不依赖外部 SDK。 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const WECHAT_API_BASE_URL = 'https://ilinkai.weixin.qq.com';
export const WECHAT_CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c';
const channelVersion = '2.4.10';
const clientVersion = ((2 & 0xff) << 16) | ((4 & 0xff) << 8) | (10 & 0xff);
const defaultApiTimeoutMs = 15_000;
const defaultLongPollTimeoutMs = 35_000;

export type WechatQrLoginStatus = 'wait' | 'scaned' | 'confirmed' | 'expired' | 'scaned_but_redirect' | 'need_verifycode' | 'verify_code_blocked' | 'binded_redirect';

export interface WechatQrCodeResult {
  qrcode: string;
  qrUrl: string;
}

export interface WechatQrStatusResult {
  status: WechatQrLoginStatus;
  botToken: string | null;
  ilinkBotId: string | null;
  baseUrl: string | null;
  ilinkUserId: string | null;
  redirectHost: string | null;
}

export type WechatMediaKind = 'image' | 'file' | 'video' | 'voice';

export interface WechatMediaRef {
  kind: WechatMediaKind;
  fullUrl: string | null;
  encryptQueryParam: string | null;
  aesKeyBase64: string | null;
  fileName: string | null;
  fileSize: number | null;
}

export interface WechatInboundItem {
  kind: 'text' | WechatMediaKind;
  text: string | null;
  voiceText: string | null;
  media: WechatMediaRef | null;
}

export interface WechatInboundMessage {
  quotedText?: string;
  id: string;
  fromUserId: string;
  toUserId: string;
  clientId: string | null;
  groupId: string | null;
  messageType: number;
  contextToken: string | null;
  items: WechatInboundItem[];
}

export interface WechatUpdatesResult {
  ret: number;
  errcode: number | null;
  errmsg: string | null;
  messages: WechatInboundMessage[];
  syncBuf: string | null;
  longPollingTimeoutMs: number | null;
}

export interface WechatUploadedFile {
  downloadParam: string;
  aesKeyHex: string;
  rawSize: number;
  cipherSize: number;
}

export class WechatApiRejectedError extends Error {
  readonly name = 'WechatApiRejectedError';
  readonly dispatchDisposition = 'explicitly_rejected' as const;

  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

interface WechatApiCommonOptions {
  baseUrl?: string;
  token?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface WechatRawMedia {
  encrypt_query_param?: unknown;
  aes_key?: unknown;
  full_url?: unknown;
}

interface WechatRawItem {
  ref_msg?: { message_item?: { text_item?: { text?: unknown } }; title?: unknown };
  type?: unknown;
  text_item?: { text?: unknown };
  voice_item?: { text?: unknown; media?: WechatRawMedia };
  image_item?: { media?: WechatRawMedia; aeskey?: unknown };
  file_item?: { media?: WechatRawMedia; file_name?: unknown; len?: unknown };
  video_item?: { media?: WechatRawMedia; video_size?: unknown };
}

interface WechatRawMessage {
  message_id?: unknown;
  from_user_id?: unknown;
  to_user_id?: unknown;
  client_id?: unknown;
  group_id?: unknown;
  message_type?: unknown;
  context_token?: unknown;
  item_list?: unknown;
}

interface WechatRawUpdatesResponse {
  ret?: unknown;
  errcode?: unknown;
  errmsg?: unknown;
  msgs?: unknown;
  get_updates_buf?: unknown;
  longpolling_timeout_ms?: unknown;
}

function commonHeaders(): Record<string, string> {
  return {
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': String(clientVersion),
  };
}

function randomWechatUin(): string {
  return Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64');
}

function postHeaders(token?: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': randomWechatUin(),
    ...commonHeaders(),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function baseInfo(): Record<string, string> {
  return { channel_version: channelVersion };
}

function apiUrl(baseUrl: string, endpoint: string): string {
  return new URL(endpoint, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
}

function combineSignals(internal: AbortController | undefined, external: AbortSignal | undefined): { signal?: AbortSignal; cleanup(): void } {
  if (!external) return { signal: internal?.signal, cleanup: () => undefined };
  if (!internal) return { signal: external, cleanup: () => undefined };
  if (external.aborted) {
    internal.abort();
    return { signal: internal.signal, cleanup: () => undefined };
  }
  const onExternalAbort = () => internal.abort();
  external.addEventListener('abort', onExternalAbort, { once: true });
  return { signal: internal.signal, cleanup: () => external.removeEventListener('abort', onExternalAbort) };
}

async function requestJson(options: WechatApiCommonOptions & { method: 'GET' | 'POST'; endpoint: string; body?: Record<string, unknown>; label: string }): Promise<{ text: string; status: number }> {
  const baseUrl = options.baseUrl ?? WECHAT_API_BASE_URL;
  const timeoutMs = options.timeoutMs ?? defaultApiTimeoutMs;
  const controller = timeoutMs > 0 ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  const { signal, cleanup } = combineSignals(controller, options.signal);
  try {
    const response = await (options.fetch ?? fetch)(apiUrl(baseUrl, options.endpoint), {
      method: options.method,
      headers: options.method === 'POST' ? postHeaders(options.token) : commonHeaders(),
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500) throw new WechatApiRejectedError(`${options.label} 被微信拒绝：HTTP ${response.status}`, response.status);
      throw new Error(`${options.label} 失败：HTTP ${response.status}`);
    }
    return { text, status: response.status };
  } finally {
    if (timer) clearTimeout(timer);
    cleanup();
  }
}

/** 保留 message_id / msg_id / svr_id 的 uint64 精度。 */
export function parseWechatApiJson<T>(rawText: string): T {
  const fields = new Set(['message_id', 'msg_id', 'svr_id']);
  let output = '';
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index++];
      continue;
    }
    const stringStart = index;
    index += 1;
    let escaped = false;
    while (index < rawText.length) {
      const char = rawText[index++];
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') break;
    }
    const stringToken = rawText.slice(stringStart, index);
    output += stringToken;
    let cursor = index;
    while (/\s/u.test(rawText[cursor] ?? '')) cursor += 1;
    if (rawText[cursor] !== ':') continue;
    let key: unknown;
    try {
      key = JSON.parse(stringToken);
    } catch {
      continue;
    }
    if (typeof key !== 'string' || !fields.has(key)) continue;
    output += rawText.slice(index, cursor + 1);
    cursor += 1;
    while (/\s/u.test(rawText[cursor] ?? '')) output += rawText[cursor++];
    const numberStart = cursor;
    if (rawText[cursor] === '-') cursor += 1;
    while (/\d/u.test(rawText[cursor] ?? '')) cursor += 1;
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === '-')) {
      output += `"${rawText.slice(numberStart, cursor)}"`;
      index = cursor;
    } else {
      index = numberStart;
    }
  }
  return JSON.parse(output) as T;
}

export async function fetchWechatQrCode(options: WechatApiCommonOptions & { baseUrl?: string } = {}): Promise<WechatQrCodeResult> {
  const { text } = await requestJson({
    ...options,
    baseUrl: options.baseUrl ?? WECHAT_API_BASE_URL,
    method: 'POST',
    endpoint: 'ilink/bot/get_bot_qrcode?bot_type=3',
    body: { local_token_list: [] },
    timeoutMs: options.timeoutMs ?? defaultApiTimeoutMs,
    label: 'get_bot_qrcode',
  });
  const parsed = parseWechatApiJson<{ qrcode?: unknown; qrcode_img_content?: unknown }>(text);
  if (typeof parsed.qrcode !== 'string' || !parsed.qrcode || typeof parsed.qrcode_img_content !== 'string' || !parsed.qrcode_img_content) {
    throw new Error('微信登录二维码响应无效。');
  }
  return { qrcode: parsed.qrcode, qrUrl: parsed.qrcode_img_content };
}

export async function pollWechatQrStatus(options: WechatApiCommonOptions & { qrcode: string; baseUrl?: string }): Promise<WechatQrStatusResult> {
  try {
    const { text } = await requestJson({
      ...options,
      baseUrl: options.baseUrl ?? WECHAT_API_BASE_URL,
      method: 'GET',
      endpoint: `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(options.qrcode)}`,
      timeoutMs: options.timeoutMs ?? defaultLongPollTimeoutMs,
      label: 'get_qrcode_status',
    });
    const parsed = parseWechatApiJson<Record<string, unknown>>(text);
    const status = typeof parsed.status === 'string' ? parsed.status : 'wait';
    return {
      status: (['wait', 'scaned', 'confirmed', 'expired', 'scaned_but_redirect', 'need_verifycode', 'verify_code_blocked', 'binded_redirect'].includes(status) ? status : 'wait') as WechatQrLoginStatus,
      botToken: typeof parsed.bot_token === 'string' && parsed.bot_token ? parsed.bot_token : null,
      ilinkBotId: typeof parsed.ilink_bot_id === 'string' && parsed.ilink_bot_id ? parsed.ilink_bot_id : null,
      baseUrl: typeof parsed.baseurl === 'string' && parsed.baseurl ? parsed.baseurl : null,
      ilinkUserId: typeof parsed.ilink_user_id === 'string' && parsed.ilink_user_id ? parsed.ilink_user_id : null,
      redirectHost: typeof parsed.redirect_host === 'string' && parsed.redirect_host ? parsed.redirect_host : null,
    };
  } catch (error) {
    if (error instanceof WechatApiRejectedError) throw error;
    return { status: 'wait', botToken: null, ilinkBotId: null, baseUrl: null, ilinkUserId: null, redirectHost: null };
  }
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseMediaRef(kind: WechatMediaKind, raw: WechatRawMedia | undefined, extra: { aesKey?: unknown; fileName?: unknown; fileSize?: unknown }): WechatMediaRef | null {
  if (!raw) return null;
  const encryptQueryParam = stringValue(raw.encrypt_query_param);
  const fullUrl = stringValue(raw.full_url);
  if (!encryptQueryParam && !fullUrl) return null;
  let aesKeyBase64 = stringValue(raw.aes_key);
  if (kind === 'image' && typeof extra.aesKey === 'string' && /^[0-9a-fA-F]{32}$/u.test(extra.aesKey)) {
    aesKeyBase64 = Buffer.from(extra.aesKey, 'hex').toString('base64');
  }
  return {
    kind,
    fullUrl,
    encryptQueryParam,
    aesKeyBase64,
    fileName: stringValue(extra.fileName),
    fileSize: numberValue(extra.fileSize),
  };
}

function parseInboundItem(raw: WechatRawItem): WechatInboundItem | null {
  const type = typeof raw.type === 'number' ? raw.type : 0;
  if (type === 1) return { kind: 'text', text: stringValue(raw.text_item?.text), voiceText: null, media: null };
  if (type === 2) return { kind: 'image', text: null, voiceText: null, media: parseMediaRef('image', raw.image_item?.media, { aesKey: raw.image_item?.aeskey }) };
  if (type === 3) return { kind: 'voice', text: null, voiceText: stringValue(raw.voice_item?.text), media: parseMediaRef('voice', raw.voice_item?.media, {}) };
  if (type === 4)
    return {
      kind: 'file',
      text: null,
      voiceText: null,
      media: parseMediaRef('file', raw.file_item?.media, { fileName: raw.file_item?.file_name, fileSize: raw.file_item?.len ? Number(String(raw.file_item.len)) : null }),
    };
  if (type === 5) return { kind: 'video', text: null, voiceText: null, media: parseMediaRef('video', raw.video_item?.media, { fileSize: raw.video_item?.video_size }) };
  return null;
}

function parseInboundMessage(raw: WechatRawMessage): WechatInboundMessage {
  const rawItems = Array.isArray(raw.item_list) ? (raw.item_list as WechatRawItem[]) : [];
  const items = rawItems.map(parseInboundItem).filter((item): item is WechatInboundItem => item !== null);
  return {
    quotedText: rawItems
      .flatMap((item) => (item?.ref_msg ? [stringValue(item.ref_msg.message_item?.text_item?.text), stringValue(item.ref_msg.title)] : []))
      .filter(Boolean)
      .join('\n'),
    id: stringValue(raw.message_id) ?? stringValue(raw.client_id) ?? (typeof raw.message_id === 'number' && raw.message_id > 0 ? String(raw.message_id) : ''),
    fromUserId: stringValue(raw.from_user_id) ?? '',
    toUserId: stringValue(raw.to_user_id) ?? '',
    clientId: stringValue(raw.client_id),
    groupId: stringValue(raw.group_id),
    messageType: typeof raw.message_type === 'number' ? raw.message_type : 1,
    contextToken: stringValue(raw.context_token),
    items,
  };
}

async function fetchWechatConfig(baseUrl: string, token: string, ilinkUserId: string, fetchImpl: typeof fetch, contextToken?: string): Promise<{ ret: number; errcode: number | null; errmsg: string | null; typingTicket: string | null }> {
  const { text } = await requestJson({
    baseUrl,
    token,
    fetch: fetchImpl,
    method: 'POST',
    endpoint: 'ilink/bot/getconfig',
    body: { ilink_user_id: ilinkUserId, ...(contextToken ? { context_token: contextToken } : {}), base_info: baseInfo() },
    timeoutMs: 10_000,
    label: 'getconfig',
  });
  const parsed = parseWechatApiJson<Record<string, unknown>>(text);
  return {
    ret: typeof parsed.ret === 'number' ? parsed.ret : 0,
    errcode: typeof parsed.errcode === 'number' ? parsed.errcode : null,
    errmsg: stringValue(parsed.errmsg),
    typingTicket: stringValue(parsed.typing_ticket),
  };
}

function parseAesKey(aesKeyBase64: string): Buffer {
  const decoded = Buffer.from(aesKeyBase64, 'base64');
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/u.test(decoded.toString('ascii'))) return Buffer.from(decoded.toString('ascii'), 'hex');
  throw new Error('微信媒体密钥格式无效。');
}

function cdnDownloadUrl(cdnBaseUrl: string, encryptQueryParam: string): string {
  return `${cdnBaseUrl}/download?encrypted_query_param=${encodeURIComponent(encryptQueryParam)}`;
}

export async function downloadWechatMedia(options: { media: WechatMediaRef; cdnBaseUrl?: string; maximumBytes: number; fetch?: typeof fetch }): Promise<Uint8Array> {
  const url = options.media.fullUrl ?? (options.media.encryptQueryParam ? cdnDownloadUrl(options.cdnBaseUrl ?? WECHAT_CDN_BASE_URL, options.media.encryptQueryParam) : null);
  if (!url || !/^https?:\/\//iu.test(url)) throw new Error('微信媒体下载地址无效。');
  const response = await (options.fetch ?? fetch)(url);
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) throw new WechatApiRejectedError(`微信媒体下载被拒绝：HTTP ${response.status}`, response.status);
    throw new Error(`微信媒体下载失败：HTTP ${response.status}`);
  }
  const raw = Buffer.from(await response.arrayBuffer());
  if (raw.byteLength > options.maximumBytes + 1024 * 1024) throw Object.assign(new Error('微信附件超过大小限制。'), { code: 'ASTRA_IM_ATTACHMENT_TOO_LARGE' });
  let bytes: Buffer;
  if (options.media.aesKeyBase64) {
    const decipher = createDecipheriv('aes-128-ecb', parseAesKey(options.media.aesKeyBase64), null);
    bytes = Buffer.concat([decipher.update(raw), decipher.final()]);
  } else bytes = raw;
  if (bytes.byteLength > options.maximumBytes) throw Object.assign(new Error('微信附件超过大小限制。'), { code: 'ASTRA_IM_ATTACHMENT_TOO_LARGE' });
  return new Uint8Array(bytes);
}

function aesEcbPaddedSize(size: number): number {
  return Math.ceil((size + 1) / 16) * 16;
}

async function uploadWechatToCdn(options: { baseUrl: string; cdnBaseUrl: string; token: string; toUserId: string; bytes: Buffer; mediaType: number; fetch: typeof fetch; timeoutMs?: number }): Promise<WechatUploadedFile> {
  const aesKey = randomBytes(16);
  const aesKeyHex = aesKey.toString('hex');
  const filekey = randomBytes(16).toString('hex');
  const rawMd5 = createHash('md5').update(options.bytes).digest('hex');
  const rawSize = options.bytes.byteLength;
  const cipherSize = aesEcbPaddedSize(rawSize);
  const { text } = await requestJson({
    baseUrl: options.baseUrl,
    token: options.token,
    fetch: options.fetch,
    method: 'POST',
    endpoint: 'ilink/bot/getuploadurl',
    body: {
      filekey,
      media_type: options.mediaType,
      to_user_id: options.toUserId,
      rawsize: rawSize,
      rawfilemd5: rawMd5,
      filesize: cipherSize,
      no_need_thumb: true,
      aeskey: aesKeyHex,
      base_info: baseInfo(),
    },
    timeoutMs: options.timeoutMs ?? defaultApiTimeoutMs,
    label: 'getuploadurl',
  });
  const upload = parseWechatApiJson<{ upload_param?: unknown; upload_full_url?: unknown }>(text);
  const fullUrl = stringValue(upload.upload_full_url);
  const uploadParam = stringValue(upload.upload_param);
  if (!fullUrl && !uploadParam) throw new Error('微信上传地址响应无效。');
  const uploadUrl = fullUrl ?? `${options.cdnBaseUrl}/upload?encrypted_query_param=${encodeURIComponent(uploadParam!)}&filekey=${encodeURIComponent(filekey)}`;
  const cipher = createCipheriv('aes-128-ecb', aesKey, null);
  const encrypted = Buffer.concat([cipher.update(options.bytes), cipher.final()]);
  let downloadParam: string | null = null;
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await options.fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(encrypted) });
      if (response.status >= 400 && response.status < 500) {
        const message = response.headers.get('x-error-message') ?? `HTTP ${response.status}`;
        throw new WechatApiRejectedError(`微信 CDN 上传被拒绝：${message.slice(0, 200)}`, response.status);
      }
      if (response.status !== 200) throw new Error(`微信 CDN 上传失败：HTTP ${response.status}`);
      downloadParam = response.headers.get('x-encrypted-param');
      if (!downloadParam) throw new Error('微信 CDN 上传响应缺少下载参数。');
      break;
    } catch (error) {
      lastError = error;
      if (error instanceof WechatApiRejectedError) throw error;
    }
  }
  if (!downloadParam) throw lastError instanceof Error ? lastError : new Error('微信 CDN 上传失败。');
  return { downloadParam, aesKeyHex, rawSize, cipherSize };
}

export interface WechatClient {
  getUpdates(input?: { syncBuf?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<WechatUpdatesResult>;
  sendText(input: { toUserId: string; text: string; contextToken?: string | null }): Promise<{ messageId: string }>;
  sendMedia(input: { toUserId: string; contextToken?: string | null; localPath: string; displayName: string; mime: string }): Promise<{ messageId: string }>;
  config(input: { ilinkUserId: string; contextToken?: string | null }): Promise<{ ret: number; errcode: number | null; errmsg: string | null; typingTicket: string | null }>;
}

export function createWechatClient(options: { token: string; baseUrl?: string; cdnBaseUrl?: string; fetch?: typeof fetch }): WechatClient {
  const baseUrl = options.baseUrl ?? WECHAT_API_BASE_URL;
  const cdnBaseUrl = options.cdnBaseUrl ?? WECHAT_CDN_BASE_URL;
  const fetchImpl = options.fetch ?? fetch;
  const sendMessage = async (msg: Record<string, unknown>): Promise<{ messageId: string }> => {
    const { text } = await requestJson({
      baseUrl,
      token: options.token,
      fetch: fetchImpl,
      method: 'POST',
      endpoint: 'ilink/bot/sendmessage',
      body: { msg: { from_user_id: '', message_type: 2, message_state: 2, ...msg }, base_info: baseInfo() },
      timeoutMs: defaultApiTimeoutMs,
      label: 'sendmessage',
    });
    if (!text.trim()) return { messageId: typeof msg.client_id === 'string' ? msg.client_id : '' };
    const parsed = parseWechatApiJson<{ ret?: unknown; errcode?: unknown; errmsg?: unknown; message_id?: unknown }>(text);
    const ret = typeof parsed.ret === 'number' ? parsed.ret : 0;
    const errcode = typeof parsed.errcode === 'number' ? parsed.errcode : 0;
    if (ret !== 0 || errcode !== 0) {
      const message = stringValue(parsed.errmsg) ?? `ret=${ret} errcode=${errcode}`;
      throw new WechatApiRejectedError(`微信发送消息失败：${message.slice(0, 200)}`);
    }
    return { messageId: stringValue(parsed.message_id) ?? (typeof msg.client_id === 'string' ? msg.client_id : '') };
  };
  return {
    async getUpdates(input = {}) {
      const timeoutMs = input.timeoutMs ?? defaultLongPollTimeoutMs;
      try {
        const { text } = await requestJson({
          baseUrl,
          token: options.token,
          fetch: fetchImpl,
          method: 'POST',
          endpoint: 'ilink/bot/getupdates',
          body: { get_updates_buf: input.syncBuf ?? '', base_info: baseInfo() },
          timeoutMs,
          signal: input.signal,
          label: 'getupdates',
        });
        const parsed = parseWechatApiJson<WechatRawUpdatesResponse>(text);
        const rawMessages = Array.isArray(parsed.msgs) ? (parsed.msgs as WechatRawMessage[]) : [];
        return {
          ret: typeof parsed.ret === 'number' ? parsed.ret : 0,
          errcode: typeof parsed.errcode === 'number' ? parsed.errcode : null,
          errmsg: stringValue(parsed.errmsg),
          messages: rawMessages.map(parseInboundMessage),
          syncBuf: typeof parsed.get_updates_buf === 'string' ? parsed.get_updates_buf : null,
          longPollingTimeoutMs: typeof parsed.longpolling_timeout_ms === 'number' && parsed.longpolling_timeout_ms > 0 ? parsed.longpolling_timeout_ms : null,
        };
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          if (input.signal?.aborted) throw error;
          return { ret: 0, errcode: null, errmsg: null, messages: [], syncBuf: null, longPollingTimeoutMs: null };
        }
        if (error instanceof WechatApiRejectedError) throw error;
        throw error;
      }
    },
    async sendText(input) {
      const clientId = `astra-${randomUUID()}`;
      return sendMessage({
        to_user_id: input.toUserId,
        client_id: clientId,
        message_type: 2,
        message_state: 2,
        ...(input.contextToken ? { context_token: input.contextToken } : {}),
        item_list: [{ type: 1, text_item: { text: input.text } }],
      });
    },
    async sendMedia(input) {
      const bytes = await readFile(input.localPath);
      const isImage = input.mime.startsWith('image/');
      const uploaded = await uploadWechatToCdn({ baseUrl, cdnBaseUrl, token: options.token, toUserId: input.toUserId, bytes, mediaType: isImage ? 1 : 3, fetch: fetchImpl });
      const media = {
        encrypt_query_param: uploaded.downloadParam,
        aes_key: Buffer.from(uploaded.aesKeyHex).toString('base64'),
        encrypt_type: 1,
      };
      const item = isImage ? { type: 2, image_item: { media, mid_size: uploaded.cipherSize } } : { type: 4, file_item: { media, file_name: input.displayName.slice(0, 200), len: String(uploaded.rawSize) } };
      const clientId = `astra-${randomUUID()}`;
      return sendMessage({
        to_user_id: input.toUserId,
        client_id: clientId,
        message_type: 2,
        message_state: 2,
        ...(input.contextToken ? { context_token: input.contextToken } : {}),
        item_list: [item],
      });
    },
    async config(input) {
      return fetchWechatConfig(baseUrl, options.token, input.ilinkUserId, fetchImpl, input.contextToken ?? undefined);
    },
  };
}
