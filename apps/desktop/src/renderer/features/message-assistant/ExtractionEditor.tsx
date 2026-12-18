import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { normalizeMessageDate, extractionFields, extractionTypes, validExtractionFields, type ExtractionField, type MessageProcessingStep } from '@astra/shared';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { Button } from '../../ui/Button.js';

import type { MessageModels } from './useMessageModels.js';
import { SettingsModelSelect } from '../../settings/SettingsModelSelect.js';
export const TrialModels = createContext<Pick<MessageModels, 'models' | 'catalog'>>({ models: [], catalog: 'loading' });
export type TrialClient = Pick<MessageAssistantApiClient, 'previewExtraction'> | null;
type TrialResult = Awaited<ReturnType<NonNullable<TrialClient>['previewExtraction']>>;
const blank = (): ExtractionField => ({ name: '', type: 'text', instruction: '', options: [] });

export function ExtractionEditor({ client, model: defaultModel, zh, step, update }: { client: TrialClient; model: string; zh: boolean; step: MessageProcessingStep; update: (patch: Partial<MessageProcessingStep>) => void }) {
  const { models, catalog } = useContext(TrialModels);
  const [trialModel, setTrialModel] = useState('');
  const model = trialModel || defaultModel;
  const fields = extractionFields(step);
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const tomorrow = normalizeMessageDate('明天', today);
  const labels = zh
    ? { text: '文本', date: '日期', time: '时间', number: '数字', amount: '金额', boolean: '是 / 否', enum: '单选' }
    : { text: 'Text', date: 'Date', time: 'Time', number: 'Number', amount: 'Amount', boolean: 'Yes / No', enum: 'Choice' };
  const [input, setInput] = useState('');
  const [result, setResult] = useState<TrialResult>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const valid = validExtractionFields(fields);
  const signature = JSON.stringify([model, step, input]);
  useEffect(() => {
    setResult(undefined);
    setBusy(false);
    return () => pending.current?.abort();
  }, [signature]);
  function setFields(schema: ExtractionField[]) {
    update({ fields: '', schema });
  }
  async function run() {
    if (!client || busy || !valid || !model || !input.trim()) return;
    const controller = new AbortController();
    pending.current = controller;
    setResult(undefined);
    setBusy(true);
    try {
      const output = await client.previewExtraction({ input, fields, instruction: step.instruction, model }, controller.signal);
      if (!controller.signal.aborted) setResult(output);
    } catch {
      if (!controller.signal.aborted) setResult({ error: zh ? '试运行失败，请检查模型及本地服务。' : 'Check the model and local service.' });
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <div className="ma-rule-action-head">
        <span>{zh ? '要从消息里提取什么？' : 'What should be extracted?'}</span>
        {fields.length === 1 && !fields[0]?.name && !fields[0]?.instruction && (
          <Button
            size="compact"
            type="button"
            onClick={() => {
              setFields([{ ...blank(), name: zh ? '休息日期' : 'DayOff', type: 'date', instruction: zh ? '提取休息当天的日期' : 'Extract the date of the day off' }]);
              if (!input) setInput(zh ? '明天我休息' : 'I am off tomorrow');
            }}
          >
            {zh ? '试试「明天我休息」' : 'Use day-off example'}
          </Button>
        )}
      </div>
      {fields.map((field, index) => {
        const patch = (data: Partial<ExtractionField>) => setFields(fields.map((item, i) => (i === index ? { ...item, ...data } : item)));
        return (
          <div className="ma-extraction-row" key={index}>
            <label className="ma-rule-field">
              <span>{zh ? '字段名称' : 'Field name'}</span>
              <input maxLength={40} placeholder={zh ? '如 休息日期' : 'DayOff'} value={field.name} onChange={(e) => patch({ name: e.target.value })} />
            </label>
            <label className="ma-rule-field">
              <span>{zh ? '数据类型' : 'Type'}</span>
              <select value={field.type} onChange={(e) => patch({ type: e.target.value as ExtractionField['type'], options: [] })}>
                {extractionTypes.map((type) => (
                  <option key={type} value={type}>
                    {labels[type]}
                  </option>
                ))}
              </select>
            </label>
            <label className="ma-rule-field">
              <span>{zh ? '提取要求（可选）' : 'Instructions (optional)'}</span>
              <input maxLength={500} placeholder={zh ? '如 提取休息当天的日期' : 'Extract the date of the day off'} value={field.instruction} onChange={(e) => patch({ instruction: e.target.value })} />
            </label>
            <Button type="button" size="compact" disabled={fields.length === 1} onClick={() => setFields(fields.filter((_, i) => i !== index))}>
              {zh ? '移除' : 'Remove'}
            </Button>
            {field.type === 'enum' && (
              <label className="ma-rule-field ma-extraction-wide">
                <span>{zh ? '可选值（逗号分隔）' : 'Choices (comma separated)'}</span>
                <input
                  placeholder={zh ? '全天，上午，下午' : 'Full day,AM,PM'}
                  value={field.options.join('，')}
                  onChange={(e) => patch({ options: e.target.value.split(/[,，]/).map((value) => value.trimStart()) })}
                  onBlur={() => patch({ options: field.options.map((value) => value.trim()).filter(Boolean) })}
                />
              </label>
            )}
            {field.type === 'date' && (
              <small className="ma-rule-field-hint ma-extraction-wide">
                {zh ? '按消息发送时间（北京时间）换算日期。例如今天收到“明天我休息”，明天是 ' + tomorrow + '。' : 'Relative dates use the message date in UTC+8 and return YYYY-MM-DD.'}
              </small>
            )}
          </div>
        );
      })}
      {!valid && <small className="ma-rule-field-error">{zh ? '请填写不重复的字段名，使用文字、数字、下划线或短横线。单选需填写不重复的选项。' : 'Enter unique field names and choices.'}</small>}
      <div>
        <Button size="compact" type="button" disabled={fields.length >= 100} onClick={() => setFields([...fields, blank()])}>
          {zh ? '＋ 添加字段' : '＋ Add field'}
        </Button>
      </div>
      <label className="ma-rule-field">
        <span>{zh ? '试运行这一步' : 'Try this step'}</span>
        <textarea rows={2} maxLength={4000} placeholder={zh ? '输入示例消息，如 明天我休息' : 'Example message'} value={input} onChange={(e) => setInput(e.target.value)} />
      </label>
      <div className="ma-option">
        <span>{zh ? '试运行模型（仅本次）' : 'Preview model only'}</span>
        <SettingsModelSelect
          zh={zh}
          ariaLabel={zh ? '试运行模型' : 'Preview model'}
          placeholder={zh ? '选择模型' : 'Choose model'}
          models={models}
          loading={catalog === 'loading'}
          value={model}
          onChange={setTrialModel}
          disabled={!client || busy}
        />
      </div>
      <div className="ma-preset">
        <div>
          <small className="ma-rule-field-hint">
            {zh ? '将示例作为本步输入，按今天的北京时间调用模型。不会发消息或写入表格。' : 'Uses the sample as step input and today in UTC+8. Calls the model without sending messages or writing records.'}
          </small>
          {!model && <small className="ma-rule-field-hint">{zh ? '请选择试运行模型。正式执行使用「分析与回复」中的默认模型。' : 'Select a preview model. Automation uses the default in Replies.'}</small>}
        </div>
        <Button type="button" size="compact" disabled={!model || !client || !valid || !input.trim() || busy} onClick={() => void run()}>
          {busy ? (zh ? '正在提取…' : 'Extracting…') : zh ? '试运行' : 'Try now'}
        </Button>
      </div>
      <div aria-live="polite" className="ma-extraction-output">
        {result &&
          ('error' in result ? (
            <small className="ma-rule-field-error">{result.error}</small>
          ) : (
            <>
              <strong>
                {zh ? '提取结果 · 基准日期 ' : 'Result · Reference date '}
                {result.baseDate}
              </strong>
              {Object.entries(result.values).map(([key, value]) => (
                <div key={key}>
                  <span>{key}</span>
                  <strong>{String(value)}</strong>
                </div>
              ))}
            </>
          ))}
      </div>
    </>
  );
}
