import type { MessageAutoReplyRule, MessageAutoReplySettings } from '@astra/shared';
import { Button } from '../../ui/Button.js';

export function AutoReplySettings({ zh, value, onChange }: { zh: boolean; value: MessageAutoReplySettings; onChange(next: MessageAutoReplySettings): void }) {
  function patch(update: Partial<MessageAutoReplySettings>) {
    onChange({ ...value, ...update });
  }
  function updateRule(id: string, update: Partial<MessageAutoReplyRule>) {
    onChange({ ...value, rules: value.rules.map((rule) => (rule.id === id ? { ...rule, ...update } : rule)) });
  }
  function removeRule(id: string) {
    onChange({ ...value, rules: value.rules.filter((rule) => rule.id !== id) });
  }
  function addRule() {
    onChange({
      ...value,
      rules: [
        ...value.rules,
        { id: crypto.randomUUID(), enabled: true, name: '', keywords: [], match: 'contains', mode: 'any', scope: 'all', reply: '' },
      ],
    });
  }
  const matches = zh
    ? [
        { value: 'contains', label: '包含关键词' },
        { value: 'equals', label: '完全匹配' },
        { value: 'regex', label: '正则表达式' },
      ]
    : [
        { value: 'contains', label: 'Contains' },
        { value: 'equals', label: 'Exact match' },
        { value: 'regex', label: 'Regex' },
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
      <label className="ma-option">
        <span>{zh ? '同一会话冷却（秒）' : 'Per-conversation cooldown (s)'}</span>
        <input
          type="number"
          min={0}
          max={86400}
          step={1}
          value={value.cooldownSeconds}
          onChange={(event) => patch({ cooldownSeconds: Math.max(0, Math.min(86400, Math.round(Number(event.target.value) || 0))) })}
        />
      </label>
      <p>{zh ? '按列表顺序匹配，命中第一条启用的规则后停止；每封来信最多自动回复一次。' : 'Rules are checked in order and the first enabled match wins. Each incoming message is answered at most once.'}</p>
      {value.rules.map((rule, index) => (
        <div className="ma-auto-rule" key={rule.id}>
          <div className="ma-row">
            <strong>
              {zh ? `规则 ${index + 1}` : `Rule ${index + 1}`}
              {rule.name.trim() && ' · ' + rule.name.trim()}
            </strong>
            <div className="ma-spacer" />
            <label className="ma-inline-check">
              <input type="checkbox" checked={rule.enabled} onChange={(event) => updateRule(rule.id, { enabled: event.target.checked })} />
              {zh ? '启用' : 'On'}
            </label>
            <Button type="button" size="compact" onClick={() => removeRule(rule.id)}>
              {zh ? '删除' : 'Delete'}
            </Button>
          </div>
          <label>
            {zh ? '名称（可选）' : 'Name (optional)'}
            <input type="text" maxLength={100} value={rule.name} onChange={(event) => updateRule(rule.id, { name: event.target.value })} />
          </label>
          <label>
            {rule.match === 'regex' ? (zh ? '正则表达式（每行一个）' : 'Regex patterns (one per line)') : zh ? '关键词（每行一个）' : 'Keywords (one per line)'}
            <textarea rows={2} maxLength={10000} value={rule.keywords.join('\n')} onChange={(event) => updateRule(rule.id, { keywords: event.target.value.split('\n') })} />
          </label>
          <div className="ma-auto-rule-grid">
            <label>
              {zh ? '匹配方式' : 'Match'}
              <select value={rule.match} onChange={(event) => updateRule(rule.id, { match: event.target.value as MessageAutoReplyRule['match'] })}>
                {matches.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {zh ? '多个关键词' : 'Keywords'}
              <select value={rule.mode} onChange={(event) => updateRule(rule.id, { mode: event.target.value as MessageAutoReplyRule['mode'] })}>
                <option value="any">{zh ? '任一命中' : 'Any match'}</option>
                <option value="all">{zh ? '全部命中' : 'All match'}</option>
              </select>
            </label>
            <label>
              {zh ? '作用范围' : 'Scope'}
              <select value={rule.scope} onChange={(event) => updateRule(rule.id, { scope: event.target.value as MessageAutoReplyRule['scope'] })}>
                {scopes.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            {zh ? '回复内容' : 'Reply'}
            <textarea
              rows={3}
              maxLength={4000}
              value={rule.reply}
              placeholder={zh ? '命中后直接发送给对方的内容，可用 {sender} 代表发送人姓名' : 'Sent automatically. {sender} is replaced with the sender name.'}
              onChange={(event) => updateRule(rule.id, { reply: event.target.value })}
            />
          </label>
        </div>
      ))}
      <Button type="button" size="compact" onClick={addRule}>
        {zh ? '添加规则' : 'Add rule'}
      </Button>
    </>
  );
}
