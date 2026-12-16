import { useEffect, useRef, useState } from 'react';
import type { MessageAutoReplyRule, MessageAutoReplySettings } from '@astra/shared';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CaretUpIcon } from '@phosphor-icons/react/dist/csr/CaretUp';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';
import { Button } from '../../ui/Button.js';

type RuleField = 'keywords' | 'intent' | 'reply';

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

export function AutoReplySettings({ zh, value, model, onConfigureModel, onChange }: { zh: boolean; value: MessageAutoReplySettings; model: string; onChange(next: MessageAutoReplySettings): void; onConfigureModel?(): void }) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [touched, setTouched] = useState<Record<string, Partial<Record<RuleField, boolean>>>>({});
  const keywordsRef = useRef<HTMLTextAreaElement>(null);
  const matches = zh
    ? [
        { value: 'contains', label: '包含关键词' },
        { value: 'equals', label: '完全匹配' },
        { value: 'regex', label: '正则表达式' },
        { value: 'ai', label: 'AI 分析意图' },
      ]
    : [
        { value: 'contains', label: 'Contains' },
        { value: 'equals', label: 'Exact match' },
        { value: 'regex', label: 'Regex' },
        { value: 'ai', label: 'AI intent analysis' },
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
  function touch(id: string, field: RuleField) {
    setTouched((old) => (old[id]?.[field] ? old : { ...old, [id]: { ...old[id], [field]: true } }));
  }
  function keywordError(rule: MessageAutoReplyRule) {
    if (rule.match === 'ai') return '';
    const keywords = cleanedKeywords(rule);
    if (!keywords.length) return zh ? '至少填写一个关键词' : 'Enter at least one keyword';
    if (keywords.length > 50) return zh ? '最多填写 50 个关键词' : 'Use at most 50 keywords';
    if (keywords.some((keyword) => keyword.length > 200)) return zh ? '单个关键词不能超过 200 字' : 'Each keyword must be under 200 characters';
    if (rule.match === 'regex' && keywords.some((keyword) => !validRegex(keyword))) {
      return zh ? '正则表达式需有效、不超过 200 字且不含嵌套量词' : 'Use valid regex under 200 characters without nested quantifiers';
    }
    return '';
  }
  function intentError(rule: MessageAutoReplyRule) {
    if (rule.match !== 'ai') return '';
    const intent = (rule.intent ?? '').trim();
    if (!intent) return zh ? '请填写意图描述' : 'Describe the intent';
    if (intent.length > 1000) return zh ? '意图描述不能超过 1000 字' : 'Intent description must be under 1000 characters';
    return '';
  }
  function replyError(rule: MessageAutoReplyRule) {
    return rule.reply.trim() ? '' : zh ? '请填写回复内容' : 'Enter a reply';
  }
  function ruleInvalid(rule: MessageAutoReplyRule) {
    return Boolean(keywordError(rule) || intentError(rule) || replyError(rule));
  }
  function removeRule(id: string) {
    onChange({ ...value, rules: value.rules.filter((rule) => rule.id !== id) });
    setConfirmId((current) => (current === id ? null : current));
    setExpandedId((current) => (current === id ? null : current));
    setTouched((old) => {
      if (!(id in old)) return old;
      const next = { ...old };
      delete next[id];
      return next;
    });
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
    const id = crypto.randomUUID();
    onChange({
      ...value,
      rules: [...value.rules, { id, enabled: true, name: '', keywords: [], intent: '', match: 'contains', mode: 'any', scope: 'all', reply: '' }],
    });
    setExpandedId(id);
    setPendingFocusId(id);
    setConfirmId(null);
  }
  function toggleRule(id: string) {
    setConfirmId(null);
    setExpandedId((current) => (current === id ? null : id));
  }
  useEffect(() => {
    if (!pendingFocusId || expandedId !== pendingFocusId) return;
    const id = pendingFocusId;
    const frame = requestAnimationFrame(() => {
      document.getElementById(`ma-rule-${id}`)?.scrollIntoView({ block: 'nearest' });
      keywordsRef.current?.focus({ preventScroll: true });
      setPendingFocusId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [expandedId, pendingFocusId]);
  const invalidCount = value.rules.filter(ruleInvalid).length;
  const needsModel = value.rules.some((rule) => rule.match === 'ai' && rule.enabled) && !model.trim();
  return (
    <>
      <p className="ma-hint">
        {zh
          ? '开启后会直接向对方发送命中的回复，不会先询问。只处理实时监听或后台补收到的真实钉钉来信，跳过手动录入和自己发出的消息。'
          : 'Matched replies are sent to the other person automatically without a prompt. Only real incoming DingTalk messages from live or catch-up events are checked.'}
      </p>
      <label className="ma-option">
        <span>{zh ? '启用自动回复' : 'Enable auto-reply'}</span>
        <input type="checkbox" checked={value.enabled} onChange={(event) => patch({ enabled: event.target.checked })} />
      </label>
      <label className="ma-option">
        <span>{zh ? '演练模式（只记本地，不实际发送）' : 'Dry run (record locally, do not send)'}</span>
        <input type="checkbox" checked={value.dryRun} onChange={(event) => patch({ dryRun: event.target.checked })} />
      </label>
      <label className="ma-option">
        <span>{zh ? '免打扰时段不自动回复' : 'Skip during quiet hours'}</span>
        <input type="checkbox" checked={value.respectQuiet} onChange={(event) => patch({ respectQuiet: event.target.checked })} />
      </label>
      <label className="ma-option ma-option-number">
        <span>{zh ? '同一会话冷却' : 'Per-conversation cooldown'}</span>
        <span className="ma-cooldown-field">
          <input
            type="number"
            min={0}
            max={86400}
            step={1}
            value={value.cooldownSeconds}
            aria-label={zh ? '同一会话冷却（秒）' : 'Per-conversation cooldown in seconds'}
            onChange={(event) => patch({ cooldownSeconds: Math.max(0, Math.min(86400, Math.round(Number(event.target.value) || 0))) })}
          />
          <span aria-hidden="true">{zh ? '秒' : 's'}</span>
        </span>
      </label>
      <div className="ma-auto-rules-toolbar">
        <div className="ma-auto-rules-title">
          <strong>{zh ? '自动回复规则' : 'Auto-reply rules'}</strong>
          {value.rules.length > 0 &&
            (invalidCount > 0 ? (
              <span className="ma-auto-rules-problem">{zh ? `${invalidCount} 条待完善` : `${invalidCount} incomplete`}</span>
            ) : (
              <span className="ma-auto-rules-count">{zh ? `${value.rules.length} 条` : `${value.rules.length} ${value.rules.length === 1 ? 'rule' : 'rules'}`}</span>
            ))}
        </div>
        {value.rules.length > 0 && (
          <Button type="button" size="compact" className="ma-add-rule" onClick={addRule}>
            <PlusIcon aria-hidden="true" />
            {zh ? '添加规则' : 'Add rule'}
          </Button>
        )}
      </div>
      <p className="ma-hint ma-auto-rules-hint">
        {zh
          ? '按列表顺序匹配，命中第一条启用的规则后停止；每封来信最多自动回复一次。点击规则可展开编辑，用上下箭头调整顺序。'
          : 'Rules are checked in order and the first enabled match wins; each incoming message is answered at most once. Click a rule to edit it, and use the arrows to reorder.'}
      </p>
      {needsModel && (
        <div className="ma-auto-model-warning" role="status">
          <span>{zh ? 'AI 意图匹配需要先在「分析与回复」选择全局默认模型。' : 'AI intent matching needs a default model in “Replies”.'}</span>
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
              {zh ? '自动回复已开启，但还没有规则，不会自动回复任何消息。' : 'Auto-reply is on, but there are no rules yet.'}
            </p>
          )}
          <Button type="button" size="compact" className="ma-add-rule-empty" onClick={addRule}>
            <PlusIcon aria-hidden="true" />
            {zh ? '添加第一条规则' : 'Add your first rule'}
          </Button>
        </>
      ) : (
        <div className="ma-auto-rules">
          {value.rules.map((rule, index) => {
            const keywords = cleanedKeywords(rule);
            const isAi = rule.match === 'ai';
            const matchLabel = matches.find((option) => option.value === rule.match)?.label ?? rule.match;
            const scopeLabel = scopes.find((option) => option.value === rule.scope)?.label ?? rule.scope;
            const intentText = (rule.intent ?? '').replace(/\s+/g, ' ').trim();
            const headingName = rule.name.trim() || (isAi ? intentText.slice(0, 24) : keywords[0]) || '';
            const keywordSummary = keywords.length ? keywords.slice(0, 3).join(zh ? '、' : ', ') + (keywords.length > 3 ? (zh ? ` 等 ${keywords.length} 个` : ` +${keywords.length - 3}`) : '') : zh ? '未填写关键词' : 'No keywords';
            const intentSummary = intentText || (zh ? '未填写意图描述' : 'No intent description');
            const replySummary = rule.reply.replace(/\s+/g, ' ').trim();
            const keywordProblem = keywordError(rule);
            const intentProblem = intentError(rule);
            const replyProblem = replyError(rule);
            const invalid = Boolean(keywordProblem || intentProblem || replyProblem);
            const expanded = expandedId === rule.id;
            const bodyId = `ma-rule-body-${rule.id}`;
            const showKeywordError = expanded && touched[rule.id]?.keywords && keywordProblem;
            const showIntentError = expanded && touched[rule.id]?.intent && intentProblem;
            const showReplyError = expanded && touched[rule.id]?.reply && replyProblem;
            return (
              <div className="ma-auto-rule" key={rule.id} id={`ma-rule-${rule.id}`} data-enabled={rule.enabled ? 'true' : 'false'} data-expanded={expanded ? 'true' : 'false'}>
                <div className="ma-auto-rule-head">
                  <button type="button" className="ma-auto-rule-toggle" aria-expanded={expanded} aria-controls={expanded ? bodyId : undefined} onClick={() => toggleRule(rule.id)}>
                    <CaretRightIcon aria-hidden="true" />
                    <span className="ma-auto-rule-heading">
                      <span className="ma-auto-rule-title">
                        <strong>
                          {zh ? `规则 ${index + 1}` : `Rule ${index + 1}`}
                          {headingName ? ' · ' + headingName : ''}
                        </strong>
                        {invalid && <span className="ma-auto-rule-badge">{zh ? '待完善' : 'Incomplete'}</span>}
                      </span>
                      {!expanded && (
                        <span className="ma-auto-rule-meta">
                          <span>
                            {matchLabel}：{isAi ? intentSummary : keywordSummary} · {scopeLabel}
                          </span>
                          <span>{replySummary ? (zh ? `回复：${replySummary}` : `Reply: ${replySummary}`) : zh ? '未填写回复内容' : 'No reply yet'}</span>
                        </span>
                      )}
                    </span>
                  </button>
                  <div className="ma-auto-rule-actions">
                    <label className="ma-rule-toggle">
                      <input type="checkbox" checked={rule.enabled} aria-label={zh ? `启用规则 ${index + 1}` : `Enable rule ${index + 1}`} onChange={(event) => updateRule(rule.id, { enabled: event.target.checked })} />
                      <span>{zh ? '启用' : 'On'}</span>
                    </label>
                    <Button
                      unstyled
                      type="button"
                      className="ma-rule-icon"
                      title={zh ? '上移（优先匹配）' : 'Move up'}
                      aria-label={zh ? `上移规则 ${index + 1}` : `Move rule ${index + 1} up`}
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
                      aria-label={zh ? `下移规则 ${index + 1}` : `Move rule ${index + 1} down`}
                      disabled={index === value.rules.length - 1}
                      onClick={() => moveRule(rule.id, 1)}
                    >
                      <CaretDownIcon aria-hidden="true" />
                    </Button>
                    <Button unstyled type="button" className="ma-rule-icon ma-rule-delete" title={zh ? '删除规则' : 'Delete rule'} aria-label={zh ? `删除规则 ${index + 1}` : `Delete rule ${index + 1}`} onClick={() => setConfirmId(rule.id)}>
                      <TrashIcon aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                {confirmId === rule.id && (
                  <div className="ma-rule-confirm" role="group" aria-label={zh ? `确认删除规则 ${index + 1}` : `Confirm deleting rule ${index + 1}`}>
                    <span>{zh ? `删除规则 ${index + 1}${headingName ? `「${headingName}」` : ''}？` : `Delete rule ${index + 1}${headingName ? ` “${headingName}”` : ''}?`}</span>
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
                {expanded && (
                  <div className="ma-auto-rule-body" id={bodyId}>
                    <div className="ma-auto-rule-grid">
                      <label className="ma-rule-field">
                        <span>{zh ? '匹配方式' : 'Match'}</span>
                        <select
                          value={rule.match}
                          onChange={(event) => {
                            const match = event.target.value as MessageAutoReplyRule['match'];
                            updateRule(rule.id, { match });
                            if (match === 'regex' && keywords.length) touch(rule.id, 'keywords');
                          }}
                        >
                          {matches.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      {!isAi && keywords.length > 1 && (
                        <label className="ma-rule-field">
                          <span>{zh ? '关键词组合' : 'Keyword match'}</span>
                          <select value={rule.mode} onChange={(event) => updateRule(rule.id, { mode: event.target.value as MessageAutoReplyRule['mode'] })}>
                            <option value="any">{zh ? '任一命中' : 'Any match'}</option>
                            <option value="all">{zh ? '全部命中' : 'All match'}</option>
                          </select>
                        </label>
                      )}
                      <label className="ma-rule-field">
                        <span>{zh ? '作用范围' : 'Scope'}</span>
                        <select value={rule.scope} onChange={(event) => updateRule(rule.id, { scope: event.target.value as MessageAutoReplyRule['scope'] })}>
                          {scopes.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {isAi ? (
                      <label className="ma-rule-field">
                        <span>{zh ? '意图描述' : 'Intent description'}</span>
                        <textarea
                          rows={2}
                          maxLength={1000}
                          value={rule.intent ?? ''}
                          aria-invalid={showIntentError ? true : undefined}
                          placeholder={zh ? '用自然语言描述要识别的意图，例如：对方想索要测试环境链接或访问地址' : 'Describe the intent in natural language, e.g. the sender is asking for the test environment link or URL.'}
                          onChange={(event) => {
                            updateRule(rule.id, { intent: event.target.value });
                            touch(rule.id, 'intent');
                          }}
                          onBlur={() => touch(rule.id, 'intent')}
                        />
                        {showIntentError && <small className="ma-rule-field-error">{intentProblem}</small>}
                        <small className="ma-rule-field-hint">{zh ? 'AI 会分析来信意图是否匹配，命中后再发送下面的回复。' : 'AI analyzes the incoming intent before sending the reply below.'}</small>
                      </label>
                    ) : (
                      <label className="ma-rule-field">
                        <span>{rule.match === 'regex' ? (zh ? '正则表达式（每行一个）' : 'Regex patterns (one per line)') : zh ? '关键词（每行一个）' : 'Keywords (one per line)'}</span>
                        <textarea
                          ref={keywordsRef}
                          rows={2}
                          maxLength={10000}
                          value={rule.keywords.join('\n')}
                          aria-invalid={showKeywordError ? true : undefined}
                          placeholder={
                            rule.match === 'regex'
                              ? zh
                                ? '例如：^测试.*$'
                                : 'For example: ^test.*$'
                              : rule.match === 'equals'
                                ? zh
                                  ? '每行一个完整的消息文本'
                                  : 'One exact message per line'
                                : zh
                                  ? '例如：测试环境'
                                  : 'For example: test environment'
                          }
                          onChange={(event) => {
                            updateRule(rule.id, { keywords: event.target.value.split('\n') });
                            touch(rule.id, 'keywords');
                          }}
                          onBlur={() => touch(rule.id, 'keywords')}
                        />
                        {showKeywordError && <small className="ma-rule-field-error">{keywordProblem}</small>}
                      </label>
                    )}
                    <label className="ma-rule-field">
                      <span>{zh ? '回复内容' : 'Reply'}</span>
                      <textarea
                        rows={3}
                        maxLength={4000}
                        value={rule.reply}
                        aria-invalid={showReplyError ? true : undefined}
                        placeholder={zh ? '命中后直接发送给对方的内容，可用 {sender} 代表发送人姓名' : 'Sent automatically. {sender} is replaced with the sender name.'}
                        onChange={(event) => {
                          updateRule(rule.id, { reply: event.target.value });
                          touch(rule.id, 'reply');
                        }}
                        onBlur={() => touch(rule.id, 'reply')}
                      />
                      {showReplyError && <small className="ma-rule-field-error">{replyProblem}</small>}
                    </label>
                    <label className="ma-rule-field">
                      <span>{zh ? '名称（可选）' : 'Name (optional)'}</span>
                      <input type="text" maxLength={100} value={rule.name} placeholder={zh ? '便于在规则列表中识别这条规则' : 'Shown in the rule list'} onChange={(event) => updateRule(rule.id, { name: event.target.value })} />
                    </label>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
