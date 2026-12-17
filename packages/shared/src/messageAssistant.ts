import type { PersonalScheduleAccount } from './personalSchedule.js';

export interface MessageSourceSettings {
  profile: string;
  listening: boolean;
  direct: boolean;
  mentions: boolean;
  skipBots: boolean;
  mentionAll: boolean;
}

export type MessageSourceState = 'off' | 'connecting' | 'subscribed' | 'connected' | 'reconnecting' | 'unavailable' | 'storage_error' | 'invalid_event';

/** 实时事件可能缺少群名；旧版本还会把截断的会话 ID 拼成占位名，界面和后台都按缺失处理。 */
export function isPlaceholderGroupName(value: string) {
  const name = value.trim();
  return !name || name === '群聊' || name.startsWith('群聊 · ');
}

/** 钉钉官方 AI 听记与电话服务会话不属于需要处理的消息，监听、补收和展示都跳过。 */
export function isIgnoredDingTalkServiceConversation(value: string) {
  const name = value.trim();
  return /^AI听记/i.test(name) || name === '钉钉电话' || name === '钉钉通话';
}
export interface MessageSourceSnapshot {
  ai: MessageAiSettings;
  habits: MessageHabits;
  settings: MessageSourceSettings;
  account: PersonalScheduleAccount | null;
  state: MessageSourceState;
  unread: number;
  recovery: 'idle' | 'running' | 'complete' | 'partial' | 'failed';
  recovered: number;
  lastCheck: number | null;
}

export interface MessageInput {
  sender: string;
  kind: 'direct' | 'mention';
  group: string;
  text: string;
}
export interface MessageEntry extends MessageInput {
  /** 图片按原始位置穿插在文本片段中。资源身份只由后台按消息序号解析。 */
  imageParts?: string[];
  /** 该条消息自己的分析结果；同一会话的多条消息可分别保留。 */
  analysis?: MessageAnalysis | null;
  delivery?: MessageDelivery | null;
  sequence: number;
  createdAt: number;
  conversationId: string;
  /** 时间线区分手动录入、钉钉来信与主动发起的会话；仅钉钉来信可指定引用目标。 */
  origin?: 'manual' | 'dingtalk' | 'outbound';
}

/** 从钉钉通讯录搜索到的联系人；openDingTalkId 是当前登录用户视角下的真实收件人身份。 */
export interface DingTalkContact {
  name: string;
  nick?: string;
  userId: string;
  openDingTalkId: string;
  title?: string;
  corp?: string;
}
export interface ContactSearchResult {
  items: DingTalkContact[];
}
export interface DingTalkContactPage {
  items: DingTalkContact[];
  nextCursor?: string;
}
export interface DingTalkDepartment {
  deptId: string;
  name: string;
}
export interface DingTalkDepartmentMember {
  name: string;
  userId: string;
}
export type MessageReplyStyle = Pick<MessageAiSettings, 'style' | 'instruction'>;

/** 联系人只覆盖模型与措辞，自动分析、资料和提醒权限由账号统一控制。 */
export function resolveMessageReplySettings(global: MessageAiSettings, contact: Pick<MessageEdits, 'replyModel' | 'replyStyle'>): MessageAiSettings {
  return {
    ...global,
    model: contact.replyModel || global.model,
    style: contact.replyStyle?.style ?? global.style,
    instruction: contact.replyStyle?.instruction ?? global.instruction,
  };
}

export interface MessageDraftImage {
  id: string;
  name: string;
  mime: string;
  size: number;
}
export interface MessageEdits {
  replyModel: string;
  replyStyle: MessageReplyStyle | null;
  status: 'unread' | 'read';
  projectId: string;
  notes: string;
  draft: string;
  relatedIds: string[];
  libraryId: string;
}
export interface MessageThread extends MessageEntry, MessageEdits {
  /** 最新来信仍是回复目标。若其后有回复，收件箱显示最后一条回复。 */
  sentReply: string | null;
  repliedAt: number | null;
  canReply: boolean;
  analysis: MessageAnalysis | null;
  /** 当前会话中仍标为需处理的消息数量；多条消息可各自有状态。 */
  todoCount: number;
  /** 自动执行记录最后更新时间，用于前台刷新时间线中的执行状态。 */
  automationUpdatedAt: number;
  latestTodoIntent: string | null;
  analysisState?: MessageAnalysisState;
  id: string;
  origin: 'manual' | 'dingtalk' | 'outbound';
  count: number;
  lastSequence: number;
  hasDirect: boolean;
  hasMention: boolean;
  draftImages: MessageDraftImage[];
}
export interface MessageInbox extends MessageSourceSnapshot {
  libraries: { id: string; name: string }[];
  threads: MessageThread[];
}
export interface MessageHistory {
  entries: MessageEntry[];
  more: boolean;
  /** 该会话关联的自动执行记录，按来信序号对应展示。 */
  automations?: MessageAutomationRecord[];
}

export interface MessageAnalysis {
  model: string;
  sources?: string[];
  intent: string;
  verify: string;
  reply: string;
  priority: 'important' | 'normal' | 'ignore';
}
export interface MessageAiSettings {
  linkThreads: boolean;
  sourceCode: boolean;
  knowledge: boolean;
  learnStyle: boolean;
  automatic: boolean;
  model: string;
  style: string;
  instruction: string;
  mergeSeconds: string;
  alerts: 'all' | 'important' | 'off';
  hideContent: boolean;
  quiet: boolean;
  quietFrom: string;
  quietTo: string;
}
export const defaultMessageAiSettings: MessageAiSettings = {
  linkThreads: false,
  sourceCode: false,
  knowledge: false,
  learnStyle: false,
  automatic: false,
  model: '',
  style: 'brief',
  instruction: '',
  mergeSeconds: '10',
  alerts: 'off',
  hideContent: true,
  quiet: false,
  quietFrom: '22:00',
  quietTo: '08:00',
};
export type MessageAnalysisState = 'waiting' | 'working' | 'failed' | 'idle';

export type MessageAutoReplyMatch = 'contains' | 'equals' | 'regex' | 'ai' | 'any';
export type MessageTableFieldSource = 'ai' | 'fixed' | 'sender' | 'today' | 'now' | 'message';
export interface MessageTableFieldMapping {
  fieldId: string;
  fieldName: string;
  /** DWS 字段类型，用于校验提取值并生成对应的写入格式。 */
  type: string;
  source: MessageTableFieldSource;
  /** source=ai 时给模型的提取说明。 */
  instruction?: string;
  /** source=fixed 时的固定内容。 */
  value?: string;
}
export interface MessageTableRecordAction {
  baseId: string;
  baseName: string;
  tableId: string;
  tableName: string;
  fields: MessageTableFieldMapping[];
}
export interface MessageReplyRuleAction {
  id: string;
  type: 'reply';
  reply: string;
}
export interface MessageTableRuleAction extends MessageTableRecordAction {
  id: string;
  type: 'table-record';
}
export type MessageRuleAction = MessageReplyRuleAction | MessageTableRuleAction;
export interface MessageAutoReplyRule {
  id: string;
  enabled: boolean;
  name: string;
  keywords: string[];
  /** AI 意图匹配时的自然语言意图描述。 */
  intent?: string;
  match: MessageAutoReplyMatch;
  /** 任一关键字命中还是全部关键字都命中。 */
  mode: 'any' | 'all';
  scope: 'all' | 'direct' | 'mention';
  /** 可选：限定发送人身份白名单。 */
  contacts?: string[];
  /** 可选：每天生效的本地时间段（HH:MM），结束早于开始表示跨零点。 */
  timeFrom?: string;
  timeTo?: string;
  /** 可选：本条自动化的同一会话冷却秒数；未设置时沿用全局会话冷却。 */
  cooldownSeconds?: number;
  /** 命中后按顺序执行的执行动作，可配置多个。 */
  actions: MessageRuleAction[];
}
export interface MessageAutoReplySettings {
  enabled: boolean;
  rules: MessageAutoReplyRule[];
  cooldownSeconds: number;
  respectQuiet: boolean;
  dryRun: boolean;
}
export interface DingTalkAiTableBase {
  baseId: string;
  baseName: string;
  url?: string;
}
export interface DingTalkAiTableField {
  fieldId: string;
  fieldName: string;
  type: string;
  description?: string;
  writable: boolean;
}
export interface DingTalkAiTableInfo {
  tableId: string;
  tableName: string;
  fields: DingTalkAiTableField[];
}
export interface DingTalkAiTableCatalog {
  baseId: string;
  baseName: string;
  tables: DingTalkAiTableInfo[];
}

export type MessageAutomationAction = 'reply' | 'table_record';
export type MessageAutomationStatus = 'planned' | 'pending' | 'succeeded' | 'failed' | 'unknown' | 'skipped' | 'dry_run';
export interface MessageAutomationRecord {
  id: string;
  threadId: string;
  sequence: number;
  ruleId: string;
  ruleName: string;
  action: MessageAutomationAction;
  status: MessageAutomationStatus;
  requestId: string;
  baseId: string;
  tableId: string;
  tableName: string;
  payload: string;
  result: string;
  error: string;
  createdAt: number;
  updatedAt: number;
}
export interface MessageAutomationQueryItem extends MessageAutomationRecord {
  sender: string;
  messageText: string;
}
export interface MessageAutomationQueryResult {
  items: MessageAutomationQueryItem[];
  total: number;
  limit: number;
}
export const defaultMessageAutoReplySettings: MessageAutoReplySettings = {
  enabled: false,
  rules: [],
  cooldownSeconds: 60,
  respectQuiet: true,
  dryRun: false,
};

const textField = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const readOnlyTableFields = new Set(['filterup', 'lookup', 'creator', 'lastmodifier', 'createdtime', 'lastmodifiedtime', 'unidirectionallink', 'bidirectionallink', 'attachment']);
const writableTableFields = new Set(['text', 'number', 'singleselect', 'multiselect', 'date', 'checkbox', 'url', 'richtext', 'telephone', 'email', 'barcode', 'idcard']);

export function isWritableMessageTableField(field: { type: string; fieldId?: string }) {
  const type = field.type.trim().toLowerCase();
  if (readOnlyTableFields.has(type)) return false;
  return writableTableFields.has(type);
}

/** 拒绝嵌套量词等容易拖慢匹配的表达式，并限制模式长度。 */
function validAutoReplyRegex(pattern: string) {
  if (!pattern.trim() || pattern.length > 200) return false;
  if (/\([^()]*[+*{][^()]*\)\s*[+*{]/.test(pattern)) return false;
  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
}

const tableFieldSources = ['ai', 'fixed', 'sender', 'today', 'now', 'message'] as const;

function validTableFieldMapping(value: unknown): value is MessageTableFieldMapping {
  if (!value || typeof value !== 'object') return false;
  const field = value as Partial<MessageTableFieldMapping>;
  if (!textField(field.fieldId, 128) || !field.fieldId.trim()) return false;
  if (!textField(field.fieldName, 200) || !field.fieldName.trim()) return false;
  if (!textField(field.type, 64)) return false;
  if (!isWritableMessageTableField({ type: field.type, fieldId: field.fieldId })) return false;
  if (!tableFieldSources.includes(field.source as MessageTableFieldSource)) return false;
  if (field.instruction !== undefined && !textField(field.instruction, 500)) return false;
  if (field.source === 'ai' && !field.instruction?.trim()) return false;
  if (field.value !== undefined && !textField(field.value, 2000)) return false;
  if (field.source === 'fixed' && !field.value?.trim()) return false;
  return true;
}

function validTableRecordAction(value: unknown): value is MessageTableRecordAction {
  if (!value || typeof value !== 'object') return false;
  const action = value as Partial<MessageTableRecordAction>;
  return (
    textField(action.baseId, 128) &&
    !!action.baseId.trim() &&
    textField(action.baseName, 200) &&
    textField(action.tableId, 128) &&
    !!action.tableId.trim() &&
    textField(action.tableName, 200) &&
    Array.isArray(action.fields) &&
    action.fields.length >= 1 &&
    action.fields.length <= 64 &&
    action.fields.every(validTableFieldMapping) &&
    new Set(action.fields.map((field) => field.fieldId)).size === action.fields.length
  );
}

function validRuleAction(value: unknown): value is MessageRuleAction {
  if (!value || typeof value !== 'object') return false;
  const action = value as Partial<MessageRuleAction>;
  if (!textField(action.id, 160) || !action.id.trim()) return false;
  if (action.type === 'reply') return textField(action.reply, 4000) && !!action.reply.trim();
  if (action.type === 'table-record') return validTableRecordAction(action);
  return false;
}

const clockTime = (value: unknown): value is string => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function validMessageAutoReplyRule(value: unknown): value is MessageAutoReplyRule {
  if (!value || typeof value !== 'object') return false;
  const rule = value as Partial<MessageAutoReplyRule>;
  const match = String(rule.match);
  const ai = match === 'ai';
  const any = match === 'any';
  const actions = Array.isArray(rule.actions) ? rule.actions : [];
  const actionsValid = actions.length > 0 && actions.length <= 30 && actions.every(validRuleAction) && new Set(actions.map((action) => action.id)).size === actions.length;
  const tableNeedsAi = actions.some((action) => action && typeof action === 'object' && action.type === 'table-record' && Array.isArray(action.fields) && action.fields.some((field) => field && field.source === 'ai'));
  const timeValid = (rule.timeFrom === undefined && rule.timeTo === undefined) || (clockTime(rule.timeFrom) && clockTime(rule.timeTo) && rule.timeFrom !== rule.timeTo);
  const cooldownValid = rule.cooldownSeconds === undefined || (typeof rule.cooldownSeconds === 'number' && Number.isSafeInteger(rule.cooldownSeconds) && rule.cooldownSeconds >= 0 && rule.cooldownSeconds <= 86400);
  return (
    textField(rule.id, 128) &&
    !!rule.id &&
    typeof rule.enabled === 'boolean' &&
    textField(rule.name, 100) &&
    Array.isArray(rule.keywords) &&
    rule.keywords.length <= 50 &&
    rule.keywords.every((keyword) => textField(keyword, 200)) &&
    ['contains', 'equals', 'regex', 'ai', 'any'].includes(match) &&
    ['any', 'all'].includes(String(rule.mode)) &&
    ['all', 'direct', 'mention'].includes(String(rule.scope)) &&
    (rule.contacts === undefined || (Array.isArray(rule.contacts) && rule.contacts.length <= 100 && rule.contacts.every((contact) => textField(contact, 512) && !!contact.trim()))) &&
    timeValid &&
    cooldownValid &&
    actionsValid &&
    (!tableNeedsAi || ai) &&
    (ai ? textField(rule.intent, 1000) && !!rule.intent.trim() : any ? true : rule.keywords.length >= 1 && rule.keywords.every((keyword) => !!keyword.trim()) && (rule.match !== 'regex' || rule.keywords.every(validAutoReplyRegex)))
  );
}

export function validMessageAutoReplySettings(value: unknown): value is MessageAutoReplySettings {
  if (!value || typeof value !== 'object') return false;
  const settings = value as Partial<MessageAutoReplySettings>;
  return (
    typeof settings.enabled === 'boolean' &&
    typeof settings.respectQuiet === 'boolean' &&
    typeof settings.dryRun === 'boolean' &&
    typeof settings.cooldownSeconds === 'number' &&
    Number.isSafeInteger(settings.cooldownSeconds) &&
    settings.cooldownSeconds >= 0 &&
    settings.cooldownSeconds <= 86400 &&
    Array.isArray(settings.rules) &&
    settings.rules.length <= 100 &&
    settings.rules.every(validMessageAutoReplyRule)
  );
}

/** 旧版单回复/单表格字段升级为动作列表，保留原规则可读性。 */
function upgradeRuleActions(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  if (Array.isArray(raw.actions)) return raw;
  const { reply, tableRecord, ...rest } = raw;
  const actions: MessageRuleAction[] = [];
  if (typeof reply === 'string' && reply.trim()) actions.push({ id: 'legacy-reply', type: 'reply', reply });
  if (tableRecord && typeof tableRecord === 'object' && !Array.isArray(tableRecord)) actions.push({ id: 'legacy-table', type: 'table-record', ...(tableRecord as MessageTableRecordAction) });
  return { ...rest, actions };
}

export function normalizeMessageAutoReplySettings(value: unknown): MessageAutoReplySettings {
  if (value && typeof value === 'object') {
    const input = value as Partial<MessageAutoReplySettings>;
    const candidate = {
      ...defaultMessageAutoReplySettings,
      ...input,
      rules: Array.isArray(input.rules) ? input.rules.map(upgradeRuleActions) : [],
    };
    if (validMessageAutoReplySettings(candidate)) return candidate;
  }
  return { ...defaultMessageAutoReplySettings, rules: [] };
}

export type MessageDelivery = 'sent' | 'unknown' | 'sending' | 'local';
export interface MessageHabits {
  count: number;
  summary: string;
}
export interface MessageEvidence {
  label: string;
  excerpt: string;
}
export interface MessageContext {
  evidence: MessageEvidence[];
  notices: string[];
  suggestions: string[];
}
/** 用户在时间线中选中的引用目标；未选中时按直接发送给联系人处理。 */
export interface ReplyTarget {
  sequence: number;
  sender: string;
  text: string;
}
export interface ReplyPreview {
  token: string;
  account: string;
  conversationId: string;
  sender: string;
  group: string;
  draft: string;
  sequence: number;
  expiresAt: number;
  /** quote 引用选中的来信；direct 不引用，直接发给联系人或群。 */
  mode: 'quote' | 'direct';
  /** quote 模式下被引用来信的本地序号，供确认发送时复核。 */
  quotedSequence?: number;
}
