import { ExtractionEditor, type TrialClient } from './ExtractionEditor.js';
import { useState } from 'react';
import { processingVariables, type MessageProcessingStep } from '@astra/shared';
import { Button } from '../../ui/Button.js';

export type Libraries = readonly { id: string; name: string }[];

export function VariablePicker({ zh, steps, onPick }: { zh: boolean; steps: MessageProcessingStep[]; onPick: (token: string) => void }) {
  const label = zh ? '插入内容' : 'Insert content';
  return (
    <select aria-label={label} value="" onChange={(event) => onPick('{{' + event.target.value + '}}')}>
      <option value="" disabled>
        {label}
      </option>
      {Array.from(new Set(processingVariables(steps)))
        .filter(Boolean)
        .map((key) => (
          <option key={key} value={key}>
            {sourceLabel(key, steps, zh)}
          </option>
        ))}
    </select>
  );
}

const message = '{{消息内容}}';
type Step = MessageProcessingStep;
function sourceLabel(key: string, steps: Step[], zh: boolean) {
  if (key === '消息内容') return zh ? '对方发来的消息' : 'Incoming message';
  if (key === '发送人') return zh ? '发送人姓名' : 'Sender name';
  const i = steps.findIndex((step) => step.name === key.split('.')[0]);
  return i < 0 ? key : (zh ? '第 ' + (i + 1) + ' 步 · ' : 'Step ' + (i + 1) + ' · ') + key;
}

export function ContentSource({ zh, steps, value, onChange, label, combine = false, onBlur }: { zh: boolean; steps: Step[]; value: string; onChange: (value: string) => void; label: string; combine?: boolean; onBlur?: () => void }) {
  const [editing, setEditing] = useState(false);
  const choices = new Map<string, string>();
  for (const key of new Set(processingVariables(steps))) {
    const token = '{{' + key + '}}';
    const name = sourceLabel(key, steps, zh);
    if (combine && steps.some((step) => step.name === key)) choices.set(message + '\n' + token, (zh ? '对方的消息 + ' : 'Message + ') + name);
    choices.set(token, name);
  }
  const custom = editing || !choices.has(value);
  return (
    <>
      <label className="ma-rule-field">
        <span>{label}</span>
        <select
          value={custom ? '' : value}
          onChange={(e) => {
            const next = e.target.value;
            setEditing(!next);
            if (next) onChange(next);
          }}
        >
          {[...choices].map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
          <option value="">{zh ? '自定义内容' : 'Custom content'}</option>
        </select>
      </label>
      {custom && (
        <>
          <div className="ma-rule-action-head">
            <span>{zh ? '输入文字，也可以插入已有内容' : 'Type text or insert content'}</span>
            <VariablePicker zh={zh} steps={steps} onPick={(token) => onChange(value + token)} />
          </div>
          <textarea aria-label={label} placeholder={zh ? '在这里填写内容' : 'Enter content'} rows={3} maxLength={4000} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />
        </>
      )}
    </>
  );
}

function makeStep(type: Step['type'], steps: Step[], zh: boolean): Step {
  const prefix = zh ? { knowledge: '知识库资料', reply: '回复正文', extract: '提取字段', transform: '整理结果' }[type] : { knowledge: 'Excerpts', reply: 'Reply', extract: 'Fields', transform: 'Summary' }[type];
  let name = prefix;
  for (let n = 2; steps.some((step) => step.name === name); n++) name = prefix + n;
  const last = steps.at(-1);
  const input = last ? '{{' + last.name + '}}' : message;
  return { type, name, input: last && type === 'reply' ? message + '\n' + input : input, instruction: '', libraryId: '', fields: '', failure: 'stop', fallback: '' };
}

export function ProcessingSteps({
  client,
  model,
  zh,
  steps,
  libraries,
  onChange,
  onPreset,
}: {
  client: TrialClient;
  model: string;
  zh: boolean;
  steps: Step[];
  libraries: Libraries;
  onChange: (steps: Step[]) => void;
  onPreset?: (steps: Step[], reply: string) => void;
}) {
  const labels = zh
    ? { transform: '用 AI 整理内容', extract: '用 AI 提取字段', knowledge: '查询知识库', reply: '用 AI 生成回复' }
    : { transform: 'AI transform', extract: 'AI extraction', knowledge: 'Search a library', reply: 'Generate a reply' };
  function add(type: Step['type']) {
    onChange([...steps, makeStep(type, steps, zh)]);
  }
  function preset() {
    const lookup = steps[0] ?? makeStep('knowledge', [], zh);
    const reply = makeStep('reply', [lookup], zh);
    reply.instruction = zh ? '只根据查到的资料简短回答对方的问题。资料不足时说明无法确认，不要编造。' : 'Answer briefly using only the excerpts. Say when the information is insufficient.';
    onPreset?.([lookup, reply], '{{' + reply.name + '}}');
  }
  return (
    <div className="ma-rule-actions-builder">
      <span className="ma-rule-field-title">{zh ? '执行动作前，先做什么？（可选）' : 'Before running actions (optional)'}</span>
      {onPreset && (!steps.length || (steps.length === 1 && steps[0]?.type === 'knowledge')) && (
        <div className="ma-preset">
          <div>
            <strong>{zh ? '查知识库后自动回复' : 'Answer from a library'}</strong>
            <small className="ma-rule-field-hint">
              {zh ? '用对方的消息查资料，让 AI 整理答案并自动发送。找不到资料时默认不回复。' : 'Search the incoming message, draft an answer and send it automatically. By default, no hits means no reply.'}
            </small>
          </div>
          <Button type="button" size="compact" onClick={preset}>
            {zh ? '套用此流程' : 'Use this flow'}
          </Button>
        </div>
      )}
      {steps.map((step, index) => {
        function update(patch: Partial<MessageProcessingStep>) {
          onChange(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));
        }
        function move(delta: number) {
          const next = [...steps];
          next.splice(index, 1);
          next.splice(index + delta, 0, step);
          onChange(next);
        }
        return (
          <div className="ma-rule-action-card" key={index}>
            <div className="ma-rule-action-head">
              <span>
                {index + 1} · {labels[step.type]}
              </span>
              <div>
                <Button type="button" size="compact" disabled={!index} onClick={() => move(-1)}>
                  {zh ? '上移' : 'Up'}
                </Button>
                <Button type="button" size="compact" disabled={index === steps.length - 1} onClick={() => move(1)}>
                  {zh ? '下移' : 'Down'}
                </Button>
                <Button type="button" size="compact" onClick={() => onChange(steps.filter((_, i) => i !== index))}>
                  {zh ? '移除' : 'Remove'}
                </Button>
              </div>
            </div>
            {step.type === 'knowledge' && (
              <>
                <label className="ma-rule-field">
                  <span>{zh ? '去哪个知识库查？' : 'Which library?'}</span>
                  <select disabled={!libraries.length} value={step.libraryId} onChange={(e) => update({ libraryId: e.target.value })}>
                    <option value="">{libraries.length ? (zh ? '请选择知识库' : 'Choose a library') : zh ? '暂无可用知识库' : 'No libraries available'}</option>
                    {libraries.map((lib) => (
                      <option key={lib.id} value={lib.id}>
                        {lib.name}
                      </option>
                    ))}
                  </select>
                </label>
                {!libraries.length ? (
                  <small className="ma-rule-field-hint">{zh ? '先到左侧「知识库」新建知识库并导入文档，再回来选择。' : 'Create a library and import documents in Knowledge, then return here.'}</small>
                ) : (
                  !libraries.some((l) => l.id === step.libraryId) && <small className="ma-rule-field-error">{zh ? '请选择一个可用的知识库' : 'Select an available library'}</small>
                )}
              </>
            )}
            <ContentSource
              zh={zh}
              label={zh ? { knowledge: '用什么内容查询？', reply: '回复时参考什么？', extract: '从哪里提取？', transform: '要整理什么？' }[step.type] : 'Source'}
              steps={steps.slice(0, index)}
              combine={step.type === 'reply'}
              value={step.input}
              onChange={(input) => update({ input })}
            />
            {step.type === 'extract' && <ExtractionEditor client={client} model={model} zh={zh} step={step} update={update} />}
            {step.type === 'knowledge' ? (
              <small className="ma-rule-field-hint">{zh ? '最多查找 3 条相关摘录。后续步骤可将摘录发给 AI 或对方，请只选择可共享的资料。' : 'Up to 3 excerpts may be shared with AI or the recipient.'}</small>
            ) : (
              <label className="ma-rule-field">
                <span>{zh ? (step.type === 'reply' ? '希望 AI 怎么回答？（可选）' : step.type === 'transform' ? '希望 AI 怎么整理？' : '提取要求（可选）') : 'Instructions and output format'}</span>
                <textarea
                  rows={2}
                  maxLength={2000}
                  placeholder={step.type === 'transform' ? (zh ? '例如，按 Markdown 列表整理要点' : 'Summarize as Markdown bullets') : zh ? '可选' : 'Optional'}
                  value={step.instruction}
                  onChange={(e) => update({ instruction: e.target.value })}
                />
              </label>
            )}

            <details className="ma-step-options">
              <summary>
                {zh ? '高级设置' : 'Advanced'} · {zh ? (step.failure === 'stop' ? (step.type === 'knowledge' ? '查不到资料就停止' : '失败就停止') : step.failure === 'skip' ? '失败就跳过' : '失败时使用默认值') : step.failure}
              </summary>
              <div className="ma-auto-rule-grid">
                <label className="ma-rule-field">
                  <span>{zh ? '给这一步的结果取名' : 'Output name'}</span>
                  <input maxLength={40} value={step.name} onChange={(e) => update({ name: e.target.value })} />
                </label>
                <label className="ma-rule-field">
                  <span>{zh ? '没能完成这一步时' : 'On failure'}</span>
                  <select value={step.failure} onChange={(e) => update({ failure: e.target.value as MessageProcessingStep['failure'] })}>
                    <option value="stop">{zh ? '停止执行' : 'Stop'}</option>
                    <option value="skip">{zh ? '跳过，输出留空' : 'Skip with empty output'}</option>
                    <option value="default">{zh ? '使用默认值' : 'Use default'}</option>
                  </select>
                </label>
              </div>
              {step.failure === 'default' && (
                <input aria-label={zh ? '默认值' : 'Default'} placeholder={zh ? '默认值（提取时应用于每个字段）' : 'Default for each field'} value={step.fallback} maxLength={2000} onChange={(e) => update({ fallback: e.target.value })} />
              )}
            </details>
          </div>
        );
      })}
      <select aria-label={zh ? '添加处理步骤' : 'Add processing step'} value="" disabled={steps.length >= 10} onChange={(e) => add(e.target.value as MessageProcessingStep['type'])}>
        <option value="" disabled>
          {zh ? '＋ 添加处理步骤' : '＋ Add processing step'}
        </option>
        {Object.entries(labels).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}
