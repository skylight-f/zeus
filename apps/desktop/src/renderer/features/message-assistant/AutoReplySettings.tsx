import { automationNeedsModel } from '@astra/shared';
import type { Libraries } from './ProcessingSteps.js';
import { useState } from 'react';
import type { MessageAutoReplyRule, MessageAutoReplySettings, MessageReplyRuleAction, MessageTableRuleAction } from '@astra/shared';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CaretUpIcon } from '@phosphor-icons/react/dist/csr/CaretUp';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';
import { Button } from '../../ui/Button.js';
import { AutomationRuleEditor, automationRuleErrors, cooldownSummaryText, cooldownUnitFactor, cooldownUnitOptions, displayCooldown, type CooldownUnit } from './AutomationRuleEditor.js';
import { AutomationHistoryDialog } from './AutomationHistoryDialog.js';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';

type TableClient = Pick<MessageAssistantApiClient, 'searchMessageAutoReplyBases' | 'loadMessageAutoReplyTables' | 'previewExtraction' | 'loadMessageAutomationRecords'> | null;

function cleanedKeywords(rule: MessageAutoReplyRule) {
  return rule.keywords.map((keyword) => keyword.trim()).filter(Boolean);
}

function normalizedRule(rule: MessageAutoReplyRule): MessageAutoReplyRule {
  return {
    ...rule,
    name: rule.name.trim(),
    keywords: rule.match === 'any' ? [] : cleanedKeywords(rule),
    ...(rule.match === 'ai' ? { intent: (rule.intent ?? '').trim() } : {}),
    actions: rule.actions.map((action) =>
      action.type === 'reply'
        ? { ...action, reply: action.reply.trim() }
        : {
            ...action,
            baseId: action.baseId.trim(),
            baseName: action.baseName.trim(),
            tableId: action.tableId.trim(),
            tableName: action.tableName.trim(),
            fields: action.fields.map((field) => ({
              ...field,
              fieldName: field.fieldName.trim(),
              type: field.type.trim(),
              ...(field.instruction !== undefined ? { instruction: field.instruction.trim() } : {}),
              ...(field.value !== undefined ? { value: field.value.trim() } : {}),
            })),
          },
    ),
  };
}

export function AutoReplySettings({
  libraries,
  zh,
  client,
  value,
  model,
  onConfigureModel,
  onChange,
}: {
  libraries: Libraries;
  zh: boolean;
  client: TableClient;
  value: MessageAutoReplySettings;
  model: string;
  onChange(next: MessageAutoReplySettings): void;
  onConfigureModel?(): void;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ rule: MessageAutoReplyRule; isNew: boolean } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [globalCooldown, setGlobalCooldown] = useState(() => displayCooldown(value.cooldownSeconds));
  const globalCooldownFactor = cooldownUnitFactor[globalCooldown.unit];
  const cooldownOptions = cooldownUnitOptions(zh);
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
  function patch(update: Partial<MessageAutoReplySettings>) {
    onChange({ ...value, ...update });
  }
  function updateRule(id: string, update: Partial<MessageAutoReplyRule>) {
    onChange({ ...value, rules: value.rules.map((rule) => (rule.id === id ? { ...rule, ...update } : rule)) });
  }
  function removeRule(id: string) {
    onChange({ ...value, rules: value.rules.filter((rule) => rule.id !== id) });
    setConfirmId((current) => (current === id ? null : current));
  }
  function moveRule(id: string, offset: -1 | 1) {
    const index = value.rules.findIndex((rule) => rule.id === id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= value.rules.length) return;
    const rules = [...value.rules];
    [rules[index], rules[target]] = [rules[target], rules[index]];
    onChange({ ...value, rules });
    setConfirmId(null);
  }
  function addRule() {
    setEditor({
      rule: { id: crypto.randomUUID(), enabled: true, name: '', keywords: [], intent: '', match: 'contains', steps: [], mode: 'any', scope: 'all', actions: [] },
      isNew: true,
    });
    setConfirmId(null);
  }
  function openEditor(rule: MessageAutoReplyRule) {
    setEditor({ rule, isNew: false });
    setConfirmId(null);
  }
  function saveRule(rule: MessageAutoReplyRule) {
    const next = normalizedRule(rule);
    onChange({
      ...value,
      rules: editor?.isNew ? [...value.rules, next] : value.rules.map((item) => (item.id === next.id ? next : item)),
    });
    setEditor(null);
  }
  const invalidCount = value.rules.filter((rule) => automationRuleErrors(rule, zh).invalid).length;
  const needsModel = value.rules.some((rule) => automationNeedsModel(rule) && rule.enabled) && !model.trim();
  return (
    <>
      <p className="ma-hint">
        {zh
          ? '开启后会对命中的真实钉钉来信自动执行你主动添加的自动化动作：直接向对方发送回复，或向配置的钉钉 AI 表格插入记录，不会先询问。只处理实时监听或后台补收到的真实来信，跳过手动录入和自己发出的消息。'
          : 'Matched incoming DingTalk messages run the actions you add to each automation without a prompt: send a reply or insert a row into a configured DingTalk AI table. Only live or caught-up incoming messages are checked.'}
      </p>
      <label className="ma-option">
        <span>{zh ? '启用自动化' : 'Enable automation'}</span>
        <input type="checkbox" checked={value.enabled} onChange={(event) => patch({ enabled: event.target.checked })} />
      </label>
      <label className="ma-option">
        <span>{zh ? '演练模式（只记录本地，不实际发送或写入表格）' : 'Dry run (record locally, do not send or write)'}</span>
        <input type="checkbox" checked={value.dryRun} onChange={(event) => patch({ dryRun: event.target.checked })} />
      </label>
      <label className="ma-option">
        <span>{zh ? '免打扰时段不自动执行' : 'Skip during quiet hours'}</span>
        <input type="checkbox" checked={value.respectQuiet} onChange={(event) => patch({ respectQuiet: event.target.checked })} />
      </label>
      <label className="ma-option ma-option-number">
        <span>{zh ? '全局会话冷却' : 'Global per-conversation cooldown'}</span>
        <span className="ma-cooldown-field">
          <input
            type="number"
            min={0}
            max={Math.floor(86400 / globalCooldownFactor)}
            step={globalCooldown.unit === 's' ? 1 : 'any'}
            value={globalCooldown.amount}
            aria-label={zh ? '全局会话冷却' : 'Global per-conversation cooldown'}
            onChange={(event) => {
              const raw = event.target.value;
              setGlobalCooldown((current) => ({ ...current, amount: raw }));
              const parsed = Number(raw);
              const seconds = raw.trim() && Number.isFinite(parsed) ? Math.max(0, Math.min(86400, Math.round(parsed * globalCooldownFactor))) : 0;
              patch({ cooldownSeconds: seconds });
            }}
            onBlur={() => setGlobalCooldown(displayCooldown(value.cooldownSeconds, globalCooldown.unit))}
          />
          <select
            value={globalCooldown.unit}
            aria-label={zh ? '全局会话冷却单位' : 'Global cooldown unit'}
            onChange={(event) => {
              const unit = event.target.value as CooldownUnit;
              setGlobalCooldown(displayCooldown(value.cooldownSeconds, unit));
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
      <div className="ma-auto-rules-toolbar">
        <div className="ma-auto-rules-title">
          <strong>{zh ? '自动化规则' : 'Automations'}</strong>
          {value.rules.length > 0 &&
            (invalidCount > 0 ? (
              <span className="ma-auto-rules-problem">{zh ? `${invalidCount} 条待完善` : `${invalidCount} incomplete`}</span>
            ) : (
              <span className="ma-auto-rules-count">{zh ? `${value.rules.length} 条` : `${value.rules.length} ${value.rules.length === 1 ? 'rule' : 'rules'}`}</span>
            ))}
        </div>
        <div className="ma-auto-rules-toolbar-actions">
          <Button type="button" size="compact" onClick={() => setHistoryOpen(true)}>
            {zh ? '执行记录' : 'History'}
          </Button>
          {value.rules.length > 0 && (
            <Button type="button" size="compact" className="ma-add-rule" onClick={addRule}>
              <PlusIcon aria-hidden="true" />
              {zh ? '新建自动化' : 'New automation'}
            </Button>
          )}
        </div>
      </div>
      <p className="ma-hint ma-auto-rules-hint">
        {zh
          ? '按列表顺序只执行第一条命中的规则。候选 AI 意图合并判断一次，命中后依次运行前置处理和动作。每个 AI 处理步骤会再调用一次模型。'
          : 'Only the first matching rule runs. AI intents share one call. Each AI processing step makes one additional call before the actions run.'}
      </p>
      {needsModel && (
        <div className="ma-auto-model-warning" role="status">
          <span>{zh ? 'AI 匹配和 AI 前置处理需要先在「分析与回复」选择全局默认模型。' : 'AI matching and processing need a default model in “Replies”.'}</span>
          {onConfigureModel && (
            <Button type="button" size="compact" onClick={onConfigureModel}>
              {zh ? '去选择模型' : 'Choose model'}
            </Button>
          )}
        </div>
      )}
      {value.rules.length === 0 ? (
        <>
          {value.enabled && (
            <p className="ma-auto-rules-problem ma-auto-rules-empty-hint" role="status">
              {zh ? '自动化已开启，但还没有自动化规则，不会执行任何动作。' : 'Automation is on, but there are no automations yet.'}
            </p>
          )}
          <Button type="button" size="compact" className="ma-add-rule-empty" onClick={addRule}>
            <PlusIcon aria-hidden="true" />
            {zh ? '新建第一条自动化' : 'New automation'}
          </Button>
        </>
      ) : (
        <div className="ma-auto-rules">
          {value.rules.map((rule, index) => {
            const keywords = cleanedKeywords(rule);
            const isAi = rule.match === 'ai';
            const isAny = rule.match === 'any';
            const matchLabel = matches.find((option) => option.value === rule.match)?.label ?? rule.match;
            const scopeLabel = scopes.find((option) => option.value === rule.scope)?.label ?? rule.scope;
            const intentText = (rule.intent ?? '').replace(/\s+/g, ' ').trim();
            const headingName = rule.name.trim() || (isAny ? (zh ? '任意消息' : 'Any message') : isAi ? intentText.slice(0, 24) : keywords[0]) || '';
            const keywordSummary = keywords.length ? keywords.slice(0, 3).join(zh ? '、' : ', ') + (keywords.length > 3 ? (zh ? ` 等 ${keywords.length} 个` : ` +${keywords.length - 3}`) : '') : zh ? '未填写关键词' : 'No keywords';
            const intentSummary = intentText || (zh ? '未填写意图描述' : 'No intent description');
            const timeSummary = rule.timeFrom && rule.timeTo ? `${zh ? '生效时段' : 'Active'} ${rule.timeFrom}–${rule.timeTo}` : '';
            const cooldownSummary = rule.cooldownSeconds !== undefined ? `${zh ? '冷却' : 'Cooldown'} ${cooldownSummaryText(rule.cooldownSeconds, zh)}` : '';
            const conditionSummary = isAi ? `${matchLabel}：${intentSummary}` : isAny ? matchLabel : `${matchLabel}：${keywordSummary}`;
            const replyActions = rule.actions.filter((action): action is MessageReplyRuleAction => action.type === 'reply' && Boolean(action.reply.trim()));
            const tableActions = rule.actions.filter((action): action is MessageTableRuleAction => action.type === 'table-record' && Boolean(action.tableId));
            const actionParts: string[] = [];
            if (replyActions.length) {
              const first = replyActions[0]!.reply.replace(/\s+/g, ' ').trim();
              actionParts.push(replyActions.length > 1 ? `${zh ? `回复 ×${replyActions.length}` : `Reply ×${replyActions.length}`}：${first}` : zh ? `回复：${first}` : `Reply: ${first}`);
            }
            if (tableActions.length) {
              const first = tableActions[0]!;
              const target = `${first.baseName || first.baseId} / ${first.tableName || first.tableId}（${first.fields.length} ${zh ? '字段' : 'fields'}）`;
              actionParts.push(tableActions.length > 1 ? `${zh ? `写入表格 ×${tableActions.length}` : `Table ×${tableActions.length}`}：${target}` : zh ? `写入表格：${target}` : `Table: ${target}`);
            }
            const actionSummary = actionParts.join(' · ') || (zh ? '未添加执行动作' : 'No actions yet');
            const invalid = automationRuleErrors(rule, zh).invalid;
            return (
              <div className="ma-auto-rule" key={rule.id} id={`ma-rule-${rule.id}`} data-enabled={rule.enabled ? 'true' : 'false'}>
                <div className="ma-auto-rule-head">
                  <button type="button" className="ma-auto-rule-toggle" aria-haspopup="dialog" title={zh ? '点击配置自动化' : 'Configure automation'} onClick={() => openEditor(rule)}>
                    <CaretRightIcon aria-hidden="true" />
                    <span className="ma-auto-rule-heading">
                      <span className="ma-auto-rule-title">
                        <strong>
                          {zh ? `自动化 ${index + 1}` : `Automation ${index + 1}`}
                          {headingName ? ' · ' + headingName : ''}
                        </strong>
                        {invalid && <span className="ma-auto-rule-badge">{zh ? '待完善' : 'Incomplete'}</span>}
                      </span>
                      <span className="ma-auto-rule-meta">
                        <span>
                          {conditionSummary} · {scopeLabel}
                          {timeSummary ? ` · ${timeSummary}` : ''}
                          {cooldownSummary ? ` · ${cooldownSummary}` : ''}
                        </span>
                        <span>{actionSummary}</span>
                      </span>
                    </span>
                  </button>
                  <div className="ma-auto-rule-actions">
                    <label className="ma-rule-toggle">
                      <input type="checkbox" checked={rule.enabled} aria-label={zh ? `启用自动化 ${index + 1}` : `Enable automation ${index + 1}`} onChange={(event) => updateRule(rule.id, { enabled: event.target.checked })} />
                      <span>{zh ? '启用' : 'On'}</span>
                    </label>
                    <Button
                      unstyled
                      type="button"
                      className="ma-rule-icon"
                      title={zh ? '上移（优先匹配）' : 'Move up'}
                      aria-label={zh ? `上移自动化 ${index + 1}` : `Move automation ${index + 1} up`}
                      disabled={index === 0}
                      onClick={() => moveRule(rule.id, -1)}
                    >
                      <CaretUpIcon aria-hidden="true" />
                    </Button>
                    <Button
                      unstyled
                      type="button"
                      className="ma-rule-icon"
                      title={zh ? '下移' : 'Move down'}
                      aria-label={zh ? `下移自动化 ${index + 1}` : `Move automation ${index + 1} down`}
                      disabled={index === value.rules.length - 1}
                      onClick={() => moveRule(rule.id, 1)}
                    >
                      <CaretDownIcon aria-hidden="true" />
                    </Button>
                    <Button
                      unstyled
                      type="button"
                      className="ma-rule-icon ma-rule-delete"
                      title={zh ? '删除自动化' : 'Delete automation'}
                      aria-label={zh ? `删除自动化 ${index + 1}` : `Delete automation ${index + 1}`}
                      onClick={() => setConfirmId(rule.id)}
                    >
                      <TrashIcon aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                {confirmId === rule.id && (
                  <div className="ma-rule-confirm" role="group" aria-label={zh ? `确认删除自动化 ${index + 1}` : `Confirm deleting automation ${index + 1}`}>
                    <span>{zh ? `删除自动化 ${index + 1}${headingName ? `「${headingName}」` : ''}？` : `Delete automation ${index + 1}${headingName ? ` “${headingName}”` : ''}?`}</span>
                    <div className="ma-rule-confirm-actions">
                      <Button type="button" size="compact" variant="danger" onClick={() => removeRule(rule.id)}>
                        {zh ? '删除' : 'Delete'}
                      </Button>
                      <Button type="button" size="compact" onClick={() => setConfirmId(null)}>
                        {zh ? '取消' : 'Cancel'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {editor && (
        <AutomationRuleEditor
          libraries={libraries}
          key={editor.rule.id}
          zh={zh}
          client={client}
          model={model}
          globalCooldownSeconds={value.cooldownSeconds}
          initial={editor.rule}
          isNew={editor.isNew}
          onCancel={() => setEditor(null)}
          onSave={saveRule}
        />
      )}
      {historyOpen && <AutomationHistoryDialog zh={zh} client={client} onClose={() => setHistoryOpen(false)} />}
    </>
  );
}
