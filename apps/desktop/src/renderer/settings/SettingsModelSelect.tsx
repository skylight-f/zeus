import { ComposerDropdown } from '../session/ComposerDropdown.js';
import { ModelBrainIcon } from '../session/ModelBrainIcon.js';
import type { InputSuggestionModelOption } from '@astra/shared';
import { AstraSelect } from '../AstraSelect.js';
import { modelProviderOptionForRef, presentModelOptions } from '../modelOptionPresentation.js';

/** 设置保存带来源的模型引用，目录 ID 用于和会话共享置顶。 */
export function SettingsModelSelect({
  zh,
  ariaLabel,
  placeholder,
  composerDefault,
  models,
  value,
  loading,
  disabled,
  onChange,
}: {
  zh: boolean;
  ariaLabel: string;
  placeholder: string;
  /** 回复框使用会话的紧凑触发器，空选择跟随全局模型。 */
  composerDefault?: string;
  models: readonly InputSuggestionModelOption[];
  value: string;
  loading: boolean;
  disabled: boolean;
  onChange(modelRef: string): void;
}) {
  const catalog = models.map((item) => ({ ...item, id: item.catalogId ?? item.id, modelRef: item.id, model: item.model ?? item.id, displayName: item.displayName ?? item.label }));
  const selected = catalog.find((item) => item.modelRef === value);
  const selectedId = selected?.id ?? value;
  const presentation = presentModelOptions(catalog, selectedId, zh ? 'zh-CN' : 'en-US', { preserveMissingSelection: true });
  const options = [
    { value: '', label: placeholder },
    ...presentation.options,
    ...(value && !selected ? [{ value, label: `${value}${loading ? '' : zh ? '（目录不可用）' : ' (unavailable)'}`, disabled: true, ...modelProviderOptionForRef(value) }] : []),
  ];
  const shared = {
    value: selectedId,
    options,
    pinning: presentation.pinning,
    disabled,
    onChange(id: string) {
      if (id === selectedId) return;
      const next = catalog.find((item) => item.id === id);
      if (next || !id) onChange(next?.modelRef ?? '');
    },
    searchable: true,
    searchPlaceholder: zh ? '搜索模型' : 'Search models',
    emptyLabel: zh ? '没有匹配模型' : 'No matching models',
  };
  if (composerDefault !== undefined) {
    const inherited = catalog.find((item) => item.modelRef === composerDefault);
    const label = selected ? presentation.triggerLabel : value || inherited?.label || composerDefault || (zh ? '选择模型' : 'Choose model');
    return <ComposerDropdown {...shared} label={ariaLabel} triggerLabel={ariaLabel + ' · ' + label} displayLabel={label} className="session-model-direct" triggerIcon={<ModelBrainIcon />} />;
  }
  return <AstraSelect {...shared} size="regular" ariaLabel={ariaLabel} triggerLabel={selected ? presentation.triggerLabel : undefined} triggerTitle={selected ? presentation.triggerLabel : undefined} />;
}
