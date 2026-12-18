import type { MessageProcessingStep } from '@astra/shared';
import { VariablePicker } from './ProcessingSteps.js';
import { AstraSelect } from '../../AstraSelect.js';
import { useEffect, useRef, useState } from 'react';
import type { DingTalkAiTableBase, DingTalkAiTableCatalog, MessageTableFieldMapping, MessageTableFieldSource, MessageTableRecordAction } from '@astra/shared';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { Button } from '../../ui/Button.js';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';

type TableClient = Pick<MessageAssistantApiClient, 'searchMessageAutoReplyBases' | 'loadMessageAutoReplyTables'> | null;

const sourceOptions: { value: MessageTableFieldSource; zh: string; en: string }[] = [
  { value: 'ai', zh: 'AI 提取', en: 'AI extract' },
  { value: 'fixed', zh: '固定值或变量', en: 'Value or variable' },
  { value: 'sender', zh: '发送人姓名', en: 'Sender name' },
  { value: 'today', zh: '当前日期（UTC+8）', en: 'Today (UTC+8)' },
  { value: 'now', zh: '当前时间（UTC+8）', en: 'Now (UTC+8)' },
  { value: 'message', zh: '原消息文本', en: 'Message text' },
];

const fieldTypes: Record<string, string> = {
  text: '文本',
  number: '数字',
  singleselect: '单选',
  multiselect: '多选',
  date: '日期',
  checkbox: '复选框',
  url: '链接',
  richtext: '富文本',
  telephone: '电话',
  email: '邮箱',
  barcode: '条码',
  idcard: '身份证号',
};

function defaultInstruction(fieldName: string) {
  return `从消息中提取「${fieldName}」`;
}

export function TableRecordConfig({
  steps,
  onVariable,
  zh,
  client,
  value,
  onChange,
  autoOpen = false,
  onAutoOpen,
}: {
  steps: MessageProcessingStep[];
  onVariable(): void;
  zh: boolean;
  client: TableClient;
  value: MessageTableRecordAction | undefined;
  onChange(next: MessageTableRecordAction): void;
  autoOpen?: boolean;
  onAutoOpen?(): void;
}) {
  const [previous, setPrevious] = useState<MessageTableRecordAction | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [bases, setBases] = useState<DingTalkAiTableBase[]>([]);
  const [basesState, setBasesState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [catalog, setCatalog] = useState<DingTalkAiTableCatalog | null>(null);
  const [catalogState, setCatalogState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const baseAbort = useRef<AbortController | null>(null);
  const catalogAbort = useRef<AbortController | null>(null);
  const drafts = useRef(new Map<string, MessageTableFieldMapping>());
  useEffect(() => {
    drafts.current.clear();
  }, [value?.baseId, value?.tableId]);
  function cancelSearch() {
    clearTimeout(searchTimer.current);
    baseAbort.current?.abort();
  }

  function searchBases(keyword: string) {
    cancelSearch();
    setBases([]);
    setBasesState('loading');
    searchTimer.current = setTimeout(() => void loadBases(keyword), keyword.trim() ? 300 : 0);
  }

  async function loadBases(keyword: string) {
    if (!client) return;
    baseAbort.current?.abort();
    const controller = new AbortController();
    baseAbort.current = controller;
    setBasesState('loading');
    try {
      const result = await client.searchMessageAutoReplyBases(keyword.trim(), controller.signal);
      if (controller.signal.aborted) return;
      setBases(result.bases);
      setBasesState('ready');
    } catch {
      if (!controller.signal.aborted) setBasesState('failed');
    }
  }

  async function loadCatalog(baseId: string) {
    if (!client || !baseId) return;
    if (catalog?.baseId === baseId && catalogState === 'ready') return;
    catalogAbort.current?.abort();
    const controller = new AbortController();
    catalogAbort.current = controller;
    setCatalogState('loading');
    try {
      const result = await client.loadMessageAutoReplyTables(baseId, controller.signal);
      if (controller.signal.aborted) return;
      setCatalog(result.catalog);
      setCatalogState('ready');
    } catch {
      if (!controller.signal.aborted) setCatalogState('failed');
    }
  }

  useEffect(
    () => () => {
      cancelSearch();
      catalogAbort.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (value?.baseId) void loadCatalog(value.baseId);
    return () => catalogAbort.current?.abort();
  }, [client, value?.baseId]);

  useEffect(() => {
    if (autoOpen) onAutoOpen?.();
  }, [autoOpen]);

  const tables = catalog?.baseId === value?.baseId ? catalog?.tables : undefined;
  useEffect(() => {
    if (!value || value.tableId || tables?.length !== 1) return;
    const [table] = tables;
    if (table) onChange({ ...value, tableId: table.tableId, tableName: table.tableName });
  }, [tables, value?.tableId]);

  const schema = tables?.find((table) => table.tableId === value?.tableId);
  const writableFields = schema?.fields.filter((field) => field.writable) ?? [];
  const extras = value ? value.fields.filter((mapping) => !writableFields.some((field) => field.fieldId === mapping.fieldId)) : [];
  if (!value) return null;

  function applyMapping(fieldId: string, fieldName: string, type: string, patch: Partial<MessageTableFieldMapping>) {
    if (!value) return;
    const current = value.fields.find((mapping) => mapping.fieldId === fieldId) ?? drafts.current.get(fieldId);
    const next: MessageTableFieldMapping = current
      ? { ...current, ...patch }
      : {
          fieldId,
          fieldName,
          type,
          source: 'fixed',
          instruction: defaultInstruction(fieldName),
          value: '',
          ...patch,
        };
    const fields = value.fields.some((item) => item.fieldId === fieldId) ? value.fields.map((item) => (item.fieldId === fieldId ? next : item)) : [...value.fields, next];
    onChange({ ...value, fields });
  }

  function removeMapping(fieldId: string) {
    if (!value) return;
    const removed = value.fields.find((item) => item.fieldId === fieldId);
    if (removed) drafts.current.set(fieldId, removed);
    onChange({ ...value, fields: value.fields.filter((mapping) => mapping.fieldId !== fieldId) });
  }

  function changeTarget(target: DingTalkAiTableBase, tableId = '', tableName = '') {
    if (!value || (target.baseId === value.baseId && (!tableId || tableId === value.tableId))) return;
    if (value.fields.length) setPrevious(value);
    onChange({ ...value, baseId: target.baseId, baseName: target.baseName, tableId, tableName, fields: [] });
  }

  const tablePlaceholder = !value.baseId
    ? zh
      ? '请先选择 AI 表格'
      : 'Choose a base first'
    : catalogState === 'failed'
      ? zh
        ? '读取失败'
        : 'Load failed'
      : !tables
        ? zh
          ? '正在读取…'
          : 'Loading…'
        : !tables.length
          ? zh
            ? '没有数据表'
            : 'No tables'
          : zh
            ? '选择数据表'
            : 'Choose table';

  return (
    <div className="ma-table-action">
      <div className="ma-table-target">
        <div>
          <span>{zh ? 'AI 表格' : 'AI table base'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? 'AI 表格' : 'AI table base'}
            defaultOpen={autoOpen}
            disabled={!client}
            value={value.baseId}
            triggerLabel={value.baseName || value.baseId || (zh ? '选择 AI 表格' : 'Choose base')}
            options={bases.map((base) => ({ value: base.baseId, label: base.baseName }))}
            onRemoteSearch={searchBases}
            searchMaxLength={80}
            searchPlaceholder={zh ? '搜索表格名称，留空查看最近访问' : 'Search bases or browse recent'}
            emptyLabel={
              basesState === 'failed' ? (zh ? '读取失败，请检查钉钉授权后重试' : 'Check DingTalk access and retry') : basesState === 'ready' ? (zh ? '未找到表格，试试其他名称' : 'No bases found') : zh ? '正在读取表格…' : 'Loading bases…'
            }
            onOpenChange={(open) => {
              if (!open) cancelSearch();
            }}
            onChange={(id) => {
              const base = bases.find((item) => item.baseId === id);
              if (base) changeTarget(base);
            }}
          />
        </div>
        <div>
          <span>{zh ? '数据表' : 'Data table'}</span>
          <AstraSelect
            size="regular"
            ariaLabel={zh ? '数据表' : 'Data table'}
            disabled={!tables?.length}
            value={value.tableId}
            triggerLabel={schema?.tableName || value.tableName || tablePlaceholder}
            options={(tables ?? []).map((table) => ({ value: table.tableId, label: table.tableName }))}
            searchPlaceholder={zh ? '搜索数据表' : 'Search tables'}
            emptyLabel={zh ? '未找到数据表' : 'No matching tables'}
            onChange={(id) => {
              const table = tables?.find((item) => item.tableId === id);
              if (table) changeTarget(value, id, table.tableName);
            }}
          />
        </div>
      </div>
      {previous && (
        <div className="ma-table-notice" role="status">
          <span>{zh ? `已更换目标，原来的 ${previous.fields.length} 个字段配置已移除。` : `Target changed. Removed ${previous.fields.length} field mappings.`}</span>
          <Button
            type="button"
            size="compact"
            onClick={() => {
              onChange(previous);
              setPrevious(null);
            }}
          >
            {zh ? '撤销换表' : 'Undo change'}
          </Button>
        </div>
      )}
      {catalogState === 'failed' && (
        <div className="ma-table-notice" role="alert">
          <span>{zh ? '无法读取数据表，请检查钉钉授权。' : 'Unable to load tables. Check DingTalk access.'}</span>
          <Button type="button" size="compact" onClick={() => void loadCatalog(value.baseId)}>
            {zh ? '重试' : 'Retry'}
          </Button>
        </div>
      )}
      {value.tableId && tables && (
        <div className="ma-table-fields">
          <div className="ma-table-fields-head">
            <span>{zh ? '写入字段与取值' : 'Fields and values'}</span>
            <small>{zh ? `已选 ${value.fields.length} 个字段` : `${value.fields.length} configured`}</small>
          </div>
          {writableFields.length === 0 && extras.length === 0 ? (
            <p className="ma-hint">{zh ? '该表没有可写入的字段。' : 'This table has no writable fields.'}</p>
          ) : (
            <>
              {writableFields.map((field) => {
                const mapping = value.fields.find((item) => item.fieldId === field.fieldId);
                const type = zh ? (fieldTypes[field.type.toLowerCase()] ?? field.type) : field.type;
                const update = (patch: Partial<MessageTableFieldMapping>) => applyMapping(field.fieldId, field.fieldName, field.type, patch);
                return (
                  <div className="ma-table-field" key={field.fieldId} data-mapped={Boolean(mapping)}>
                    <label className="ma-table-field-head" title={field.description}>
                      <input type="checkbox" checked={Boolean(mapping)} onChange={(event) => (event.target.checked ? update({}) : removeMapping(field.fieldId))} />
                      <strong>{field.fieldName}</strong>
                      {type !== field.fieldName && <small>{type}</small>}
                    </label>
                    <AstraSelect<MessageTableFieldSource | ''>
                      size="compact"
                      ariaLabel={zh ? `${field.fieldName} 取值来源` : `${field.fieldName} source`}
                      value={mapping?.source ?? ''}
                      triggerLabel={mapping ? undefined : zh ? '选择取值来源' : 'Choose source'}
                      options={sourceOptions.map((option) => ({ value: option.value, label: zh ? option.zh : option.en }))}
                      onChange={(source) => {
                        if (!source) return;
                        const previous = mapping ?? drafts.current.get(field.fieldId);
                        update(source === 'ai' ? { source, instruction: previous?.instruction || defaultInstruction(field.fieldName) } : { source });
                      }}
                    />
                    {mapping?.source === 'ai' && (
                      <textarea
                        rows={1}
                        maxLength={500}
                        value={mapping.instruction ?? ''}
                        aria-label={zh ? `${field.fieldName} 提取说明` : `${field.fieldName} extraction instructions`}
                        aria-invalid={!mapping.instruction?.trim() || undefined}
                        placeholder={zh ? '说明要从消息中提取什么' : 'Describe what to extract'}
                        onChange={(event) => update({ instruction: event.target.value })}
                      />
                    )}
                    {mapping?.source === 'fixed' && (
                      <div className="ma-table-value">
                        {' '}
                        <input
                          type="text"
                          maxLength={2000}
                          value={mapping.value ?? ''}
                          aria-label={zh ? `${field.fieldName} 固定值` : `${field.fieldName} fixed value`}
                          aria-invalid={!mapping.value?.trim() || undefined}
                          placeholder={zh ? '输入固定值' : 'Enter a fixed value'}
                          onChange={(event) => update({ value: event.target.value })}
                        />
                        <VariablePicker
                          zh={zh}
                          steps={steps}
                          onPick={(token) => {
                            onVariable();
                            update({ value: (mapping.value ?? '') + token });
                          }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
              {extras.map((mapping) => (
                <div className="ma-table-field ma-table-field-stale" key={mapping.fieldId} data-mapped="true">
                  <div className="ma-table-field-head">
                    <span>
                      <strong>{mapping.fieldName}</strong>
                      <small>{zh ? '字段不存在或不可写' : 'Field no longer in table'}</small>
                    </span>
                    <Button
                      type="button"
                      unstyled
                      className="ma-rule-icon ma-rule-delete"
                      title={zh ? '移除字段' : 'Remove field'}
                      aria-label={zh ? `移除字段 ${mapping.fieldName}` : `Remove field ${mapping.fieldName}`}
                      onClick={() => removeMapping(mapping.fieldId)}
                    >
                      <TrashIcon aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
