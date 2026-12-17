import { useEffect, useRef, useState } from 'react';
import type { DingTalkAiTableBase, DingTalkAiTableCatalog, MessageTableFieldMapping, MessageTableFieldSource, MessageTableRecordAction } from '@astra/shared';
import type { MessageAssistantApiClient } from './messageAssistantApiClient.js';
import { Button } from '../../ui/Button.js';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';

type TableClient = Pick<MessageAssistantApiClient, 'searchMessageAutoReplyBases' | 'loadMessageAutoReplyTables'> | null;

const sourceOptions: { value: MessageTableFieldSource; zh: string; en: string }[] = [
  { value: 'ai', zh: 'AI 提取', en: 'AI extract' },
  { value: 'fixed', zh: '固定值', en: 'Fixed value' },
  { value: 'sender', zh: '发送人姓名', en: 'Sender name' },
  { value: 'today', zh: '当前日期（UTC+8）', en: 'Today (UTC+8)' },
  { value: 'now', zh: '当前时间（UTC+8）', en: 'Now (UTC+8)' },
  { value: 'message', zh: '原消息文本', en: 'Message text' },
];

function defaultInstruction(fieldName: string) {
  return `从消息中提取「${fieldName}」`;
}

export function TableRecordConfig({
  zh,
  client,
  value,
  onChange,
  autoOpen = false,
  onAutoOpen,
}: {
  zh: boolean;
  client: TableClient;
  value: MessageTableRecordAction | undefined;
  onChange(next: MessageTableRecordAction): void;
  autoOpen?: boolean;
  onAutoOpen?(): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [bases, setBases] = useState<DingTalkAiTableBase[]>([]);
  const [basesState, setBasesState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [chosenBase, setChosenBase] = useState<{ baseId: string; baseName: string } | null>(null);
  const [catalog, setCatalog] = useState<DingTalkAiTableCatalog | null>(null);
  const [catalogState, setCatalogState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const baseAbort = useRef<AbortController | null>(null);
  const catalogAbort = useRef<AbortController | null>(null);
  const autoOpened = useRef(false);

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
      baseAbort.current?.abort();
      catalogAbort.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (value?.baseId) void loadCatalog(value.baseId);
    // 打开选择器时始终读取当前 Base 的表目录；外部值变化时才按需要重新加载。
  }, [client, value?.baseId]);

  useEffect(() => {
    if (open && !chosenBase && basesState === 'idle') void loadBases('');
  }, [open, chosenBase]);

  useEffect(() => {
    if (open && chosenBase) void loadCatalog(chosenBase.baseId);
  }, [open, chosenBase?.baseId]);

  useEffect(() => {
    if (!autoOpen || autoOpened.current) return;
    autoOpened.current = true;
    setChosenBase(value?.baseId ? { baseId: value.baseId, baseName: value.baseName } : null);
    setBasesState('idle');
    setOpen(true);
    onAutoOpen?.();
  }, [autoOpen]);

  const schema = value && catalog?.baseId === value.baseId ? catalog.tables.find((table) => table.tableId === value.tableId) : undefined;
  const writableFields = schema?.fields.filter((field) => field.writable) ?? [];
  const extras = value ? value.fields.filter((mapping) => !writableFields.some((field) => field.fieldId === mapping.fieldId)) : [];
  if (!value) return null;

  function applyMapping(fieldId: string, fieldName: string, type: string, patch: Partial<MessageTableFieldMapping>) {
    if (!value) return;
    const current = value.fields.find((mapping) => mapping.fieldId === fieldId);
    const next: MessageTableFieldMapping = current
      ? { ...current, ...patch }
      : {
          fieldId,
          fieldName,
          type,
          source: 'ai',
          instruction: defaultInstruction(fieldName),
          value: '',
          ...patch,
        };
    onChange({ ...value, fields: [...value.fields.filter((mapping) => mapping.fieldId !== fieldId), next] });
  }

  function removeMapping(fieldId: string) {
    if (!value) return;
    onChange({ ...value, fields: value.fields.filter((mapping) => mapping.fieldId !== fieldId) });
  }

  function chooseTable(base: DingTalkAiTableBase, tableId: string, tableName: string) {
    if (!value) return;
    const sameTable = value.baseId === base.baseId && value.tableId === tableId;
    onChange({
      ...value,
      baseId: base.baseId,
      baseName: base.baseName,
      tableId,
      tableName,
      fields: sameTable ? value.fields : [],
    });
    setOpen(false);
  }

  function openPicker() {
    setChosenBase(value?.baseId ? { baseId: value.baseId, baseName: value.baseName } : null);
    setOpen(true);
    if (!value?.baseId) setBasesState('idle');
  }

  return (
    <div className="ma-table-action">
      <div className="ma-table-target">
        <div>
          <span className="ma-table-target-label">{zh ? '目标表格' : 'Target table'}</span>
          <strong>{value.tableId ? `${value.baseName || value.baseId} / ${value.tableName || value.tableId}` : zh ? '尚未选择表格' : 'No table selected'}</strong>
        </div>
        <div className="ma-table-target-actions">
          <Button type="button" size="compact" disabled={!client} onClick={openPicker}>
            {zh ? (value.tableId ? '更换表格' : '选择表格') : value.tableId ? 'Change table' : 'Choose table'}
          </Button>
        </div>
      </div>
      {value.tableId && (
        <div className="ma-table-fields">
          <div className="ma-table-fields-head">
            <span>{zh ? '写入字段与取值' : 'Fields and values'}</span>
            <small>{zh ? `已配置 ${value.fields.length} 个字段` : `${value.fields.length} configured`}</small>
          </div>
          {catalogState === 'loading' && catalog?.baseId !== value.baseId ? (
            <p className="ma-hint">{zh ? '正在读取表字段…' : 'Loading fields…'}</p>
          ) : catalogState === 'failed' && catalog?.baseId !== value.baseId ? (
            <p role="alert" className="ma-auto-rules-problem">
              {zh ? '读取表字段失败，请重新选择表格。' : 'Could not load fields. Choose the table again.'}
            </p>
          ) : writableFields.length === 0 && extras.length === 0 ? (
            <p className="ma-hint">{zh ? '该表没有可写入的字段。' : 'This table has no writable fields.'}</p>
          ) : (
            <>
              {writableFields.map((field) => {
                const mapping = value.fields.find((item) => item.fieldId === field.fieldId);
                return (
                  <div className="ma-table-field" key={field.fieldId} data-mapped={mapping ? 'true' : 'false'}>
                    <label className="ma-table-field-head">
                      <input type="checkbox" checked={Boolean(mapping)} onChange={(event) => (event.target.checked ? applyMapping(field.fieldId, field.fieldName, field.type, {}) : removeMapping(field.fieldId))} />
                      <span>
                        <strong>{field.fieldName}</strong>
                        <small>{field.type}</small>
                      </span>
                    </label>
                    {mapping && (
                      <div className="ma-table-field-body">
                        <select
                          aria-label={zh ? `${field.fieldName} 取值来源` : `${field.fieldName} source`}
                          value={mapping.source}
                          onChange={(event) => {
                            const source = event.target.value as MessageTableFieldSource;
                            applyMapping(field.fieldId, field.fieldName, field.type, {
                              source,
                              instruction: source === 'ai' ? mapping.instruction || defaultInstruction(field.fieldName) : mapping.instruction,
                              value: mapping.value ?? '',
                            });
                          }}
                        >
                          {sourceOptions.map((option) => (
                            <option key={option.value} value={option.value}>
                              {zh ? option.zh : option.en}
                            </option>
                          ))}
                        </select>
                        {mapping.source === 'ai' && (
                          <textarea
                            rows={2}
                            maxLength={500}
                            value={mapping.instruction ?? ''}
                            aria-invalid={!mapping.instruction?.trim() ? true : undefined}
                            placeholder={zh ? '说明如何从消息中提取该字段，例如：报备人姓名，未说明时使用发送人姓名' : 'Describe how to extract this field from the message.'}
                            onChange={(event) => applyMapping(field.fieldId, field.fieldName, field.type, { instruction: event.target.value })}
                          />
                        )}
                        {mapping.source === 'fixed' && (
                          <input
                            type="text"
                            maxLength={2000}
                            value={mapping.value ?? ''}
                            aria-invalid={!mapping.value?.trim() ? true : undefined}
                            placeholder={zh ? '固定写入的内容' : 'Constant value'}
                            onChange={(event) => applyMapping(field.fieldId, field.fieldName, field.type, { value: event.target.value })}
                          />
                        )}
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
                      <small>{zh ? '字段已不在当前表中' : 'Field no longer in table'}</small>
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
      {open && (
        <div className="ma-table-picker" role="group" aria-label={zh ? '选择钉钉 AI 表格' : 'Choose DingTalk AI table'}>
          {!chosenBase ? (
            <>
              <form
                className="ma-table-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  void loadBases(query);
                }}
              >
                <input type="search" maxLength={80} value={query} placeholder={zh ? '按表格名称搜索，留空显示最近访问' : 'Search by table name'} onChange={(event) => setQuery(event.target.value)} />
                <Button type="submit" size="compact" disabled={!client || basesState === 'loading'} busy={basesState === 'loading'}>
                  {zh ? '搜索' : 'Search'}
                </Button>
              </form>
              {basesState === 'failed' && (
                <p role="alert" className="ma-auto-rules-problem">
                  {zh ? '读取表格列表失败，请检查 DWS 授权后重试。' : 'Could not load tables. Check DWS authorization.'}
                </p>
              )}
              {basesState === 'ready' && bases.length === 0 && <p className="ma-hint">{zh ? '没有找到可访问的表格。' : 'No accessible tables found.'}</p>}
              <div className="ma-table-choices">
                {bases.map((base) => (
                  <Button key={base.baseId} type="button" size="compact" onClick={() => setChosenBase({ baseId: base.baseId, baseName: base.baseName })}>
                    {base.baseName}
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="ma-table-picker-head">
                <Button type="button" size="compact" onClick={() => setChosenBase(null)}>
                  {zh ? '返回表格列表' : 'Back to tables'}
                </Button>
                <strong>{chosenBase.baseName}</strong>
              </div>
              {catalogState === 'loading' && <p className="ma-hint">{zh ? '正在读取数据表…' : 'Loading tables…'}</p>}
              {catalogState === 'failed' && (
                <p role="alert" className="ma-auto-rules-problem">
                  {zh ? '读取数据表失败，请重试。' : 'Could not load data tables.'}
                </p>
              )}
              {catalogState === 'ready' && catalog?.baseId === chosenBase.baseId && (
                <div className="ma-table-choices">
                  {catalog.tables.length === 0 ? (
                    <p className="ma-hint">{zh ? '该表格下没有数据表。' : 'No data tables found.'}</p>
                  ) : (
                    catalog.tables.map((table) => (
                      <Button key={table.tableId} type="button" size="compact" aria-pressed={value?.tableId === table.tableId && value?.baseId === chosenBase.baseId} onClick={() => chooseTable(chosenBase, table.tableId, table.tableName)}>
                        {table.tableName}
                      </Button>
                    ))
                  )}
                </div>
              )}
            </>
          )}
          <div className="ma-table-picker-foot">
            <Button type="button" size="compact" onClick={() => setOpen(false)}>
              {zh ? '取消' : 'Cancel'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
