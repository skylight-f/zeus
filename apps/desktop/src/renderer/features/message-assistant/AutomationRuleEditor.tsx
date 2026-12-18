import { validProcessing } from '@astra/shared';
import { ProcessingSteps, ContentSource } from './ProcessingSteps.js';
import { automationNeedsModel } from '@astra/shared';
import type { Libraries } from './ProcessingSteps.js';
import { useState } from 'react';
import type { MessageAutoReplyRule, MessageRuleAction, MessageTableRecordAction, MessageTableRuleAction } from '@astra/shared';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { Button } from '../../ui/Button.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { TableRecordConfig } from './TableRecordConfig.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

type TableClient = Pick<MessageAssistantApiClient, 'searchMessageAutoReplyBases' | 'loadMessageAutoReplyTables' | 'previewExtraction'> | null;
type RuleField = 'keywords' | 'intent' | 'time' | 'cooldown';

function cleanedKeywords(rule: MessageAutoReplyRule) {
  return rule.keywords.map((keyword) => keyword.trim()).filter(Boolean);
}

/** 与共享校验保持一致：拒绝嵌套量词等容易拖慢匹配的表达式，并限制模式长度。 */
function validRegex(pattern: string) {
  if (!pattern.trim() || pattern.length > 200) return false;
  if (/\([^()]*[+*{][^()]*\)\s*[+*{]/.test(pattern)) return false;
  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
}

function keywordError(rule: MessageAutoReplyRule, zh: boolean) {
  if (rule.match === 'ai' || rule.match === 'any') return '';
  const keywords = cleanedKeywords(rule);
  if (!keywords.length) return zh ? '至少填写一个关键词' : 'Enter at least one keyword';
  if (keywords.length > 50) return zh ? '最多填写 50 个关键词' : 'Use at most 50 keywords';
  if (keywords.some((keyword) => keyword.length > 200)) return zh ? '单个关键词不能超过 200 字' : 'Each keyword must be under 200 characters';
  if (rule.match === 'regex' && keywords.some((keyword) => !validRegex(keyword))) {
    return zh ? '正则表达式需有效、不超过 200 字且不含嵌套量词' : 'Use valid regex under 200 characters without nested quantifiers';
  }
  return '';
}

function intentError(rule: MessageAutoReplyRule, zh: boolean) {
  if (rule.match !== 'ai') return '';
  const intent = (rule.intent ?? '').trim();
  if (!intent) return zh ? '请填写意图描述' : 'Describe the intent';
  if (intent.length > 1000) return zh ? '意图描述不能超过 1000 字' : 'Intent description must be under 1000 characters';
  return '';
}

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export type CooldownUnit = 's' | 'm' | 'h';
export const cooldownUnitFactor: Record<CooldownUnit, number> = { s: 1, m: 60, h: 3600 };

export function cooldownUnitOptions(zh: boolean) {
  return [
    { value: 's' as const, label: zh ? '秒' : 'seconds' },
    { value: 'm' as const, label: zh ? '分钟' : 'minutes' },
    { value: 'h' as const, label: zh ? '小时' : 'hours' },
  ];
}

export function displayCooldown(seconds: number, unit?: CooldownUnit) {
  const selected: CooldownUnit = unit ?? (seconds > 0 && seconds % 3600 === 0 ? 'h' : seconds >= 60 && seconds % 60 === 0 ? 'm' : 's');
  const amount = Math.round((seconds / cooldownUnitFactor[selected]) * 100) / 100;
  return { amount: String(amount), unit: selected };
}

export function cooldownSummaryText(seconds: number, zh: boolean) {
  if (seconds > 0 && seconds % 3600 === 0) return zh ? `${seconds / 3600} 小时` : `${seconds / 3600}h`;
  if (seconds >= 60 && seconds % 60 === 0) return zh ? `${seconds / 60} 分钟` : `${seconds / 60}m`;
  return zh ? `${seconds} 秒` : `${seconds}s`;
}

function timeError(rule: MessageAutoReplyRule, zh: boolean) {
  if (rule.timeFrom === undefined && rule.timeTo === undefined) return '';
  if (!clockTime.test(rule.timeFrom ?? '') || !clockTime.test(rule.timeTo ?? '')) return zh ? '请填写完整的生效时段' : 'Enter both start and end times';
  if (rule.timeFrom === rule.timeTo) return zh ? '开始时间和结束时间不能相同' : 'Start and end times must differ';
  return '';
}

function cooldownError(rule: MessageAutoReplyRule, zh: boolean) {
  if (rule.cooldownSeconds === undefined) return '';
  if (!Number.isSafeInteger(rule.cooldownSeconds) || rule.cooldownSeconds < 0 || rule.cooldownSeconds > 86400) {
    return zh ? '冷却时间需在 0–86400 秒（24 小时）范围内' : 'Cooldown must be between 0 and 86400 seconds (24 hours)';
  }
  return '';
}

function tableError(rule: MessageAutoReplyRule, action: MessageTableRuleAction, zh: boolean) {
  if (!action.baseId || !action.tableId) return zh ? '请选择目标钉钉表格和数据表' : 'Choose a target DingTalk table';
  if (action.fields.length === 0) return zh ? '至少配置一个写入字段' : 'Configure at least one field';
  if (action.fields.some((field) => field.source === 'ai') && rule.match !== 'ai') return zh ? '使用 AI 提取字段时，匹配方式需选择「AI 分析意图」' : 'AI-extracted fields require AI intent analysis';
  if (action.fields.some((field) => field.source === 'ai' && !field.instruction?.trim())) return zh ? 'AI 提取字段需填写提取说明' : 'Describe how to extract each AI field';
  if (action.fields.some((field) => field.source === 'fixed' && !field.value?.trim())) return zh ? '固定值字段需填写内容' : 'Enter a value for each fixed field';
  return '';
}

export function automationRuleErrors(rule: MessageAutoReplyRule, zh: boolean) {
  const keyword = rule.match === 'ai' ? '' : keywordError(rule, zh);
  const intent = intentError(rule, zh);
  const time = timeError(rule, zh);
  const cooldown = cooldownError(rule, zh);
  const actions = (rule.actions ?? []).map((action) => ({
    id: action.id,
    error: action.type === 'reply' ? (action.reply.trim() ? '' : zh ? '请填写回复内容' : 'Enter a reply') : tableError(rule, action, zh),
  }));
  const actionsMissing = actions.length === 0 ? (zh ? '请至少添加一个执行动作' : 'Add at least one action') : '';
  return { keyword, intent, time, cooldown, actions, actionsMissing, invalid: Boolean(!validProcessing(rule) || keyword || intent || time || cooldown || actionsMissing || actions.some((action) => action.error)) };
}

function cloneRule(rule: MessageAutoReplyRule): MessageAutoReplyRule {
  return {
    ...rule,
    keywords: [...rule.keywords],
    actions: (rule.actions ?? []).map((action) => (action.type === 'reply' ? { ...action } : { ...action, fields: action.fields.map((field) => ({ ...field })) })),
  };
}

export function AutomationRuleEditor({
  libraries,
  zh,
  client,
  model,
  globalCooldownSeconds,
  initial,
  isNew,
  onCancel,
  onSave,
}: {
  libraries: Libraries;
  zh: boolean;
  client: TableClient;
  model: string;
  globalCooldownSeconds: number;
  initial: MessageAutoReplyRule;
  isNew?: boolean;
  onCancel(): void;
  onSave(rule: MessageAutoReplyRule): void;
}) {
  const [rule, setRule] = useState<MessageAutoReplyRule>(() => cloneRule(initial));
  const [cooldownInput, setCooldownInput] = useState(() => displayCooldown(initial.cooldownSeconds ?? globalCooldownSeconds));
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [pendingTablePicker, setPendingTablePicker] = useState<string | null>(null);
  const [touched, setTouched] = useState<Partial<Record<RuleField, boolean>>>({});
  const [touchedActions, setTouchedActions] = useState<Record<string, boolean>>({});

  const matches = zh
    ? [
        { value: 'contains', label: '包含关键词' },
        { value: 'equals', label: '完全匹配' },
        { value: 'regex', label: '正则表达式' },
        { value: 'ai', label: 'AI 分析意图' },
        { value: 'any', label: '任意消息' },
      ]
    : [
        { value: 'contains', label: 'Contains' },
        { value: 'equals', label: 'Exact match' },
        { value: 'regex', label: 'Regex' },
        { value: 'ai', label: 'AI intent analysis' },
        { value: 'any', label: 'Any message' },
      ];
  const scopes = zh
    ? [
        { value: 'all', label: '全部会话' },
        { value: 'direct', label: '仅私聊' },
        { value: 'mention', label: '仅群聊 @ 我' },
      ]
    : [
        { value: 'all', label: 'All conversations' },
        { value: 'direct', label: 'Direct only' },
        { value: 'mention', label: 'Group mentions only' },
      ];
  const actionOptions = zh
    ? [
        { value: 'reply' as const, label: '自动回复', description: '命中后自动向对方发送一条文本回复' },
        { value: 'table' as const, label: '写入钉钉 AI 表格', description: '命中后按字段映射向指定表格插入一条记录' },
      ]
    : [
        { value: 'reply' as const, label: 'Auto reply', description: 'Send a text reply to the sender automatically' },
        { value: 'table' as const, label: 'Write to DingTalk AI table', description: 'Insert a record into the configured table with field mappings' },
      ];

  function touch(field: RuleField) {
    setTouched((old) => (old[field] ? old : { ...old, [field]: true }));
  }
  function touchAction(id: string) {
    setTouchedActions((old) => (old[id] ? old : { ...old, [id]: true }));
  }
  function updateRule(update: Partial<MessageAutoReplyRule>) {
    setRule((current) => ({ ...current, ...update }));
  }
  function updateAction(id: string, update: Partial<MessageRuleAction>, forceAiMatch = false) {
    setRule((current) => {
      const actions = current.actions.map((action) => (action.id === id ? ({ ...action, ...update } as MessageRuleAction) : action));
      return { ...current, actions, ...(forceAiMatch && current.match !== 'ai' ? { match: 'ai' as const } : {}) };
    });
  }
  function updateTable(id: string, tableRecord: MessageTableRecordAction) {
    updateAction(
      id,
      tableRecord,
      tableRecord.fields.some((field) => field.source === 'ai'),
    );
  }
  function addAction(kind: 'reply' | 'table') {
    const id = crypto.randomUUID();
    const action: MessageRuleAction = kind === 'reply' ? { id, type: 'reply', reply: '' } : { id, type: 'table-record', baseId: '', baseName: '', tableId: '', tableName: '', fields: [] };
    setRule((current) => ({ ...current, actions: [...current.actions, action] }));
    if (kind === 'table') setPendingTablePicker(id);
    else touchAction(id);
    setActionMenuOpen(false);
  }
  function removeAction(id: string) {
    setRule((current) => ({ ...current, actions: current.actions.filter((action) => action.id !== id) }));
    setPendingTablePicker((current) => (current === id ? null : current));
  }

  const keywords = cleanedKeywords(rule);
  const missingLibrary = rule.steps?.some((step) => step.type === 'knowledge' && !libraries.some((l) => l.id === step.libraryId));
  const isAi = rule.match === 'ai';
  const isAny = rule.match === 'any';
  const timeEnabled = rule.timeFrom !== undefined || rule.timeTo !== undefined;
  const cooldownEnabled = rule.cooldownSeconds !== undefined;
  const cooldownFactor = cooldownUnitFactor[cooldownInput.unit];
  const cooldownOptions = cooldownUnitOptions(zh);
  const errors = automationRuleErrors(rule, zh);
  const actionErrors = new Map(errors.actions.map((item) => [item.id, item.error]));
  const headingName = rule.name.trim() || (isAny ? (zh ? '任意消息' : 'Any message') : isAi ? (rule.intent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24) : keywords[0]) || '';

  return (
    <FormDialog
      className="ma-dialog ma-rule-editor"
      title={isNew ? (zh ? '新建自动化' : 'New automation') : zh ? `编辑自动化${headingName ? ' · ' + headingName : ''}` : `Edit automation${headingName ? ' · ' + headingName : ''}`}
      description={zh ? '先选哪些消息会触发，再设置处理步骤和执行动作。点「确定」后，记得「保存偏好」。' : 'Configure the trigger and actions. OK updates the list; save preferences to apply.'}
      zh={zh}
      busy={false}
      submitLabel={zh ? '确定' : 'OK'}
      submitDisabled={errors.invalid || missingLibrary}
      onClose={onCancel}
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (errors.invalid || missingLibrary) return;
        onSave(rule);
      }}
    >
      <div className="ma-auto-rule-body ma-rule-editor-body">
        <div className="ma-auto-rule-grid">
          <label className="ma-rule-field">
            <span>{zh ? '匹配方式' : 'Match'}</span>
            <select
              value={rule.match}
              onChange={(event) => {
                const match = event.target.value as MessageAutoReplyRule['match'];
                updateRule({ match });
                if (match === 'regex' && keywords.length) touch('keywords');
              }}
            >
              {matches.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {!isAi && !isAny && keywords.length > 1 && (
            <label className="ma-rule-field">
              <span>{zh ? '关键词组合' : 'Keyword match'}</span>
              <select value={rule.mode} onChange={(event) => updateRule({ mode: event.target.value as MessageAutoReplyRule['mode'] })}>
                <option value="any">{zh ? '任一命中' : 'Any match'}</option>
                <option value="all">{zh ? '全部命中' : 'All match'}</option>
              </select>
            </label>
          )}
          <label className="ma-rule-field">
            <span>{zh ? '作用范围' : 'Scope'}</span>
            <select value={rule.scope} onChange={(event) => updateRule({ scope: event.target.value as MessageAutoReplyRule['scope'] })}>
              {scopes.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="ma-rule-field">
            <span>{zh ? '名称（可选）' : 'Name (optional)'}</span>
            <input type="text" maxLength={100} value={rule.name} placeholder={zh ? '便于在自动化列表中识别它' : 'Shown in the automation list'} onChange={(event) => updateRule({ name: event.target.value })} />
          </label>
        </div>
        {isAny && (
          <p className="ma-rule-field-hint">
            {zh ? '任意消息不筛选内容，作用范围内收到的每条来信都会命中（可再限定生效时段）。' : 'Any message matches every incoming message within the scope, optionally limited to the active time window.'}
          </p>
        )}
        <div className="ma-rule-field ma-rule-time-field">
          <label className="ma-rule-time-toggle">
            <span>{zh ? '限定生效时段' : 'Limit to a time window'}</span>
            <input
              type="checkbox"
              checked={timeEnabled}
              onChange={(event) => {
                if (event.target.checked) updateRule({ timeFrom: '18:00', timeTo: '08:00' });
                else updateRule({ timeFrom: undefined, timeTo: undefined });
                touch('time');
              }}
            />
          </label>
          {timeEnabled && (
            <div className="ma-rule-time-range">
              <label>
                <span>{zh ? '开始' : 'Start'}</span>
                <input
                  type="time"
                  required
                  value={rule.timeFrom ?? ''}
                  aria-invalid={touched.time && errors.time ? true : undefined}
                  onChange={(event) => {
                    updateRule({ timeFrom: event.target.value });
                    touch('time');
                  }}
                  onBlur={() => touch('time')}
                />
              </label>
              <span aria-hidden="true">{zh ? '至' : 'to'}</span>
              <label>
                <span>{zh ? '结束' : 'End'}</span>
                <input
                  type="time"
                  required
                  value={rule.timeTo ?? ''}
                  aria-invalid={touched.time && errors.time ? true : undefined}
                  onChange={(event) => {
                    updateRule({ timeTo: event.target.value });
                    touch('time');
                  }}
                  onBlur={() => touch('time')}
                />
              </label>
              <small className="ma-rule-field-hint">
                {zh ? '每天按本机时间生效；结束时间早于开始时间表示跨零点，例如 18:00 至次日 08:00。' : 'Repeats daily in local time; an end earlier than the start crosses midnight, e.g. 18:00 to 08:00.'}
              </small>
            </div>
          )}
          {touched.time && errors.time && <small className="ma-rule-field-error">{errors.time}</small>}
        </div>
        <div className="ma-rule-field ma-rule-cooldown-field">
          <label className="ma-rule-time-toggle">
            <span>{zh ? '单独设置会话冷却' : 'Set a custom cooldown'}</span>
            <input
              type="checkbox"
              checked={cooldownEnabled}
              onChange={(event) => {
                if (event.target.checked) {
                  const seconds = rule.cooldownSeconds ?? globalCooldownSeconds;
                  setCooldownInput(displayCooldown(seconds));
                  updateRule({ cooldownSeconds: seconds });
                } else {
                  updateRule({ cooldownSeconds: undefined });
                }
                touch('cooldown');
              }}
            />
          </label>
          {cooldownEnabled ? (
            <div className="ma-rule-time-range ma-rule-cooldown-range">
              <label>
                <span>{zh ? '冷却时间' : 'Cooldown'}</span>
                <span className="ma-cooldown-fields">
                  <input
                    type="number"
                    min={0}
                    max={Math.floor(86400 / cooldownFactor)}
                    step={cooldownInput.unit === 's' ? 1 : 'any'}
                    value={cooldownInput.amount}
                    aria-invalid={touched.cooldown && errors.cooldown ? true : undefined}
                    onChange={(event) => {
                      const raw = event.target.value;
                      setCooldownInput((current) => ({ ...current, amount: raw }));
                      const parsed = Number(raw);
                      const seconds = raw.trim() && Number.isFinite(parsed) ? Math.max(0, Math.min(86400, Math.round(parsed * cooldownFactor))) : 0;
                      updateRule({ cooldownSeconds: seconds });
                      touch('cooldown');
                    }}
                    onBlur={() => {
                      touch('cooldown');
                      setCooldownInput(displayCooldown(rule.cooldownSeconds ?? 0, cooldownInput.unit));
                    }}
                  />
                  <select
                    value={cooldownInput.unit}
                    aria-label={zh ? '冷却时间单位' : 'Cooldown unit'}
                    onChange={(event) => {
                      const unit = event.target.value as CooldownUnit;
                      setCooldownInput(displayCooldown(rule.cooldownSeconds ?? 0, unit));
                    }}
                  >
                    {cooldownOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </span>
              </label>
              <small className="ma-rule-field-hint">
                {zh
                  ? '同一会话中，距上次自动执行不足该时长时不会再次执行本条自动化；设为 0 表示不限制。'
                  : 'In the same conversation, this automation will not run again until the cooldown has passed since the last automated run; 0 disables the cooldown.'}
              </small>
            </div>
          ) : (
            <small className="ma-rule-field-hint">{zh ? `跟随全局会话冷却（${cooldownSummaryText(globalCooldownSeconds, zh)}）` : `Uses the global per-conversation cooldown (${cooldownSummaryText(globalCooldownSeconds, zh)}).`}</small>
          )}
          {touched.cooldown && errors.cooldown && <small className="ma-rule-field-error">{errors.cooldown}</small>}
        </div>
        {isAi ? (
          <label className="ma-rule-field">
            <span>{zh ? '意图描述' : 'Intent description'}</span>
            <textarea
              rows={2}
              maxLength={1000}
              value={rule.intent ?? ''}
              aria-invalid={touched.intent && errors.intent ? true : undefined}
              placeholder={zh ? '用自然语言描述要识别的意图，例如：对方想索要测试环境链接或访问地址' : 'Describe the intent in natural language, e.g. the sender is asking for the test environment link or URL.'}
              onChange={(event) => {
                updateRule({ intent: event.target.value });
                touch('intent');
              }}
              onBlur={() => touch('intent')}
            />
            {touched.intent && errors.intent && <small className="ma-rule-field-error">{errors.intent}</small>}
            <small className="ma-rule-field-hint">{zh ? 'AI 会分析来信意图是否匹配，命中后再依次执行下面添加的动作。' : 'AI analyzes the incoming intent before running the added actions.'}</small>
          </label>
        ) : isAny ? null : (
          <label className="ma-rule-field">
            <span>{rule.match === 'regex' ? (zh ? '正则表达式（每行一个）' : 'Regex patterns (one per line)') : zh ? '关键词（每行一个）' : 'Keywords (one per line)'}</span>
            <textarea
              rows={2}
              maxLength={10000}
              value={rule.keywords.join('\n')}
              aria-invalid={touched.keywords && errors.keyword ? true : undefined}
              placeholder={
                rule.match === 'regex' ? (zh ? '例如：^测试.*$' : 'For example: ^test.*$') : rule.match === 'equals' ? (zh ? '每行一个完整的消息文本' : 'One exact message per line') : zh ? '例如：测试环境' : 'For example: test environment'
              }
              onChange={(event) => {
                updateRule({ keywords: event.target.value.split('\n') });
                touch('keywords');
              }}
              onBlur={() => touch('keywords')}
            />
            {touched.keywords && errors.keyword && <small className="ma-rule-field-error">{errors.keyword}</small>}
          </label>
        )}
        <ProcessingSteps
          client={client}
          model={model}
          onPreset={rule.actions.length ? undefined : (steps, reply) => updateRule({ steps, actions: [{ id: crypto.randomUUID(), type: 'reply', reply }] })}
          zh={zh}
          libraries={libraries}
          steps={rule.steps ?? []}
          onChange={(steps) => updateRule({ steps })}
        />
        {!missingLibrary && !validProcessing(rule) && <small className="ma-rule-field-error">{zh ? '请补全处理步骤。若调整了顺序或名称，请重新选择要使用的内容。' : 'Complete each step and check names and variable references.'}</small>}
        <div className="ma-rule-actions-builder">
          <div>
            <span className="ma-rule-field-title">{zh ? '执行动作' : 'Actions'}</span>
            <small className="ma-rule-field-hint">{zh ? '可添加多个执行动作，按列表顺序依次执行；点击「添加执行动作」选择动作类型。' : 'Multiple actions can be added and run in order. Click “Add action” to choose a type.'}</small>
          </div>
          {rule.actions.map((action) =>
            action.type === 'reply' ? (
              <div className="ma-rule-action-card" key={action.id}>
                <div className="ma-rule-action-head">
                  <span>{zh ? '自动回复' : 'Auto reply'}</span>
                  <Button type="button" size="compact" onClick={() => removeAction(action.id)}>
                    {zh ? '移除' : 'Remove'}
                  </Button>
                </div>
                <ContentSource
                  zh={zh}
                  label={zh ? '发给对方的内容' : 'What to send'}
                  steps={rule.steps ?? []}
                  value={action.reply}
                  onChange={(reply) => {
                    updateRule({ steps: rule.steps ?? [] });
                    updateAction(action.id, { reply });
                  }}
                  onBlur={() => touchAction(action.id)}
                />
                {touchedActions[action.id] && actionErrors.get(action.id) && <small className="ma-rule-field-error">{actionErrors.get(action.id)}</small>}
              </div>
            ) : (
              <div className="ma-rule-action-card" key={action.id}>
                <div className="ma-rule-action-head">
                  <span>{zh ? '写入钉钉 AI 表格' : 'Write to DingTalk AI table'}</span>
                  <Button type="button" size="compact" onClick={() => removeAction(action.id)}>
                    {zh ? '移除' : 'Remove'}
                  </Button>
                </div>
                <TableRecordConfig
                  steps={rule.steps ?? []}
                  onVariable={() => updateRule({ steps: rule.steps ?? [] })}
                  zh={zh}
                  client={client}
                  value={action}
                  autoOpen={pendingTablePicker === action.id}
                  onAutoOpen={() => setPendingTablePicker((current) => (current === action.id ? null : current))}
                  onChange={(tableRecord) => updateTable(action.id, tableRecord)}
                />
                {actionErrors.get(action.id) && <small className="ma-rule-field-error">{actionErrors.get(action.id)}</small>}
                <small className="ma-rule-field-hint">
                  {zh ? '每次命中新增一条记录。写入结果未知时不会自动重试，可在时间线查看状态。' : 'Inserts one record using the field mappings. Ambiguous writes are never replayed automatically; check status in the timeline.'}
                </small>
              </div>
            ),
          )}
          <div className="ma-action-add">
            <Button type="button" size="compact" className="ma-add-rule" aria-expanded={actionMenuOpen} onClick={() => setActionMenuOpen((open) => !open)}>
              <PlusIcon aria-hidden="true" />
              {zh ? '添加执行动作' : 'Add action'}
            </Button>
            {actionMenuOpen && (
              <div className="ma-action-menu" role="menu" aria-label={zh ? '选择执行动作类型' : 'Choose action type'}>
                {actionOptions.map((option) => (
                  <button type="button" role="menuitem" className="ma-action-option" key={option.value} onClick={() => addAction(option.value)}>
                    <strong>{option.label}</strong>
                    <small>{option.description}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
          {rule.actions.length === 0 && <p className="ma-rule-action-empty">{zh ? '请点击「添加执行动作」主动选择并添加至少一个执行动作；可添加多个。' : 'Click “Add action” to add one or more actions.'}</p>}
        </div>
        {automationNeedsModel(rule) && !model.trim() && (
          <div className="ma-auto-model-warning" role="status">
            <span>{zh ? 'AI 匹配和 AI 前置处理需要先在「分析与回复」选择全局默认模型。' : 'AI matching and processing need a default model in “Replies”.'}</span>
          </div>
        )}
      </div>
    </FormDialog>
  );
}
