import { useState } from 'react';
import type { MessageAiSettings, MessageEdits, MessageThread } from '@astra/shared';
import { ComposerDropdown } from '../../session/ComposerDropdown.js';
import { SettingsModelSelect } from '../../settings/SettingsModelSelect.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { replyStyles, conversationName } from './messageAssistantModel.js';
import type { MessageModels } from './useMessageModels.js';

/** 联系人设置随收件箱身份保存，空选择始终读取当前全局值。 */
export function ContactReplySettings({ zh, item, modelCatalog, defaults, onUpdate }: { zh: boolean; item: MessageThread; modelCatalog: MessageModels; defaults: MessageAiSettings; onUpdate(patch: Partial<MessageEdits>): void }) {
  const [instruction, setInstruction] = useState<string | null>(null);
  const styles = replyStyles(zh);
  const globalStyle = styles.find(({ value }) => value === defaults.style)?.label;
  const style = item.replyStyle?.style;
  const globalModel = modelCatalog.models.find((model) => model.id === defaults.model)?.label || defaults.model;
  const follow = zh ? '跟随全局' : 'Use default';
  const styleLabel = style ? styles.find(({ value }) => value === style)?.label : (zh ? '全局' : 'Default') + ' · ' + globalStyle;
  const styleOptions = [
    { value: '', label: follow + ' · ' + globalStyle },
    ...styles.map((option) => (option.value === 'custom' ? { ...option, label: option.label + '…' } : option)),
    ...(style === 'custom' ? [{ value: 'edit', label: zh ? '编辑自定义风格…' : 'Edit custom style…' }] : []),
  ];
  const name = conversationName(item, zh);
  return (
    <>
      <ComposerDropdown
        label={zh ? '回复风格' : 'Reply style'}
        triggerLabel={zh ? `${name} 的回复风格 · ${styleLabel}` : `Reply style for ${name} · ${styleLabel}`}
        displayLabel={styleLabel}
        value={style ?? ''}
        options={styleOptions}
        onChange={(value) => {
          if (value === 'custom' || value === 'edit') return setInstruction(item.replyStyle?.instruction ?? '');
          onUpdate({ replyStyle: value ? { style: value, instruction: '' } : null });
        }}
      />
      <SettingsModelSelect
        zh={zh}
        ariaLabel={zh ? `${name} 的回复模型` : `Reply model for ${name}`}
        composerDefault={defaults.model}
        placeholder={globalModel ? follow + ' · ' + globalModel : zh ? '跟随全局（未设置）' : 'Use default (not set)'}
        value={item.replyModel ?? ''}
        models={modelCatalog.models}
        loading={modelCatalog.catalog === 'loading'}
        disabled={modelCatalog.catalog === 'loading' && !modelCatalog.models.length}
        onChange={(replyModel) => onUpdate({ replyModel })}
      />
      {instruction !== null && (
        <FormDialog
          className="ma-dialog"
          zh={zh}
          title={zh ? `给${name}的回复风格` : `Reply style for ${name}`}
          description={zh ? '仅用于当前会话的回复，替代全局回复风格和补充要求。' : 'Applies to this conversation, replacing the default style and instructions.'}
          busy={false}
          submitDisabled={!instruction.trim()}
          submitLabel={zh ? '保存风格' : 'Save style'}
          onClose={() => setInstruction(null)}
          onSubmit={(event) => {
            event.preventDefault();
            onUpdate({ replyStyle: { style: 'custom', instruction: instruction.trim() } });
            setInstruction(null);
          }}
        >
          <textarea
            aria-label={zh ? '自定义回复风格' : 'Custom reply style'}
            rows={4}
            maxLength={500}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder={zh ? '例如，像同事间聊天，先说结论，尽量用两句话。' : 'For example, start with the conclusion and keep it to two sentences.'}
          />
        </FormDialog>
      )}
    </>
  );
}
