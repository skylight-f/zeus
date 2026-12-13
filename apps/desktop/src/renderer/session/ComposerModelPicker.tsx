import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowCounterClockwise';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ModelOptionPresentation } from '../modelOptionPresentation.js';
import { Button } from '../ui/Button.js';
import { PopoverSurface } from '../ui/MotionPresence.js';
import { ComposerDropdown } from './ComposerDropdown.js';
import { ModelBrainIcon } from './ModelBrainIcon.js';
import { ReasoningEffortControl } from './ReasoningEffortControl.js';
import { ServiceTierIcon, ServiceTierSelect } from './ServiceTierSelect.js';
import { selectionFromEffectiveServiceTier, serviceTierOptions, serviceTierPickerValue, serviceTierSelectionValue } from './serviceTierSelection.js';
import type { CodexTaskPushModelCapability, NativeServiceTierSelection } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

interface ComposerModelPickerProps {
  language: SessionUiLanguage;
  presentation: ModelOptionPresentation<CodexTaskPushModelCapability>;
  model: CodexTaskPushModelCapability | undefined | null;
  fallbackLabel?: string;
  effort: string;
  tier: NativeServiceTierSelection;
  disabled: boolean;
  onModelChange: (value: string) => void | Promise<void>;
  onSettingsChange: (effort: string, tier: NativeServiceTierSelection) => void | Promise<void>;
}

function effortName(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** 两种会话入口共用一个面板。只简化显示名，菜单和持久化仍使用完整的模型身份。 */
export function ComposerModelPicker(props: ComposerModelPickerProps) {
  const { language, presentation, model, fallbackLabel, tier, disabled, onModelChange } = props;
  const zh = language === 'zh-CN';
  const label = zh ? '模型' : 'Model';
  const name = model?.displayName?.trim() || model?.model || fallbackLabel || presentation.triggerLabel || label;
  const fullName = model ? presentation.triggerLabel : name;
  const speeds = serviceTierOptions(model, language);
  const hasSpeed = Boolean(model && (speeds.length > 1 || tier.type === 'catalog'));
  const direct = !model?.supportedReasoningEfforts.length && !hasSpeed;
  const menu = (
    <ComposerDropdown
      label={label}
      triggerLabel={zh ? `模型：${fullName}` : `Model: ${fullName}`}
      displayLabel={name}
      className={direct ? 'session-model-direct' : 'session-model-menu'}
      triggerIcon={direct ? <ModelBrainIcon /> : undefined}
      value={presentation.selectedId}
      options={presentation.options}
      pinning={presentation.pinning}
      disabled={disabled}
      searchable
      searchPlaceholder={zh ? '搜索供应商或模型' : 'Search providers or models'}
      emptyLabel={zh ? '没有匹配模型' : 'No matching models'}
      onChange={onModelChange}
    />
  );
  // 没有运行参数时直接打开目录，切回可调模型时面板以关闭状态重新挂载。
  if (direct || !model) return menu;
  return <ModelSettingsPanel {...props} model={model} name={name} menu={menu} speeds={speeds} hasSpeed={hasSpeed} />;
}

interface ModelSettingsPanelProps extends Pick<ComposerModelPickerProps, 'language' | 'presentation' | 'effort' | 'tier' | 'disabled' | 'onSettingsChange'> {
  model: CodexTaskPushModelCapability;
  name: string;
  menu: ReactNode;
  speeds: ReturnType<typeof serviceTierOptions>;
  hasSpeed: boolean;
}

function ModelSettingsPanel({ language, presentation, model, name, menu, speeds, hasSpeed, effort, tier, disabled, onSettingsChange }: ModelSettingsPanelProps) {
  const id = useId();
  const anchor = `--session-model-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const zh = language === 'zh-CN';
  const effortLabel = zh ? '推理强度' : 'Reasoning effort';
  const efforts = model.supportedReasoningEfforts;
  const defaultEffort = efforts.find((item) => item === model.defaultReasoningEffort) ?? efforts[0] ?? '';
  const selected = efforts.includes(effort) ? effort : defaultEffort;
  const index = preview !== null && efforts[preview] ? preview : efforts.indexOf(selected);
  const defaultTier = selectionFromEffectiveServiceTier(speeds.find((item) => item.value === model.defaultServiceTier)?.value);
  const canReset = selected !== defaultEffort || serviceTierSelectionValue(tier) !== serviceTierSelectionValue(defaultTier);
  const reset = zh ? '恢复当前模型的默认推理强度和速度' : 'Reset effort and speed for this model';
  const speedValue = serviceTierPickerValue(tier, model);
  const speed = speeds.find((item) => item.value === speedValue) ?? speeds[0]!;
  const summary = [zh ? `模型：${presentation.triggerLabel}` : `Model: ${presentation.triggerLabel}`, selected && `${effortLabel} ${effortName(selected)}`, hasSpeed && speed.label].filter(Boolean).join(' · ');

  useLayoutEffect(() => {
    if (!open) return;
    const element = panel.current;
    if (!element) return;
    if (disabled) {
      element.hidePopover();
      return;
    }
    const control = element.querySelector<HTMLInputElement>('input[type="range"]') ?? element.querySelector<HTMLButtonElement>('.session-model-menu button');
    control?.focus({ preventScroll: true });
  }, [open, disabled]);

  return (
    <span className="session-model-picker">
      <Button
        unstyled
        type="button"
        className="session-model-pill"
        aria-label={summary}
        data-icon-tooltip={open ? undefined : summary}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        popoverTarget={id}
        style={{ anchorName: anchor }}
      >
        {speed !== speeds[0] ? (
          <ServiceTierIcon tierId={speed.value} size={16} />
        ) : (
          <span className="session-model-compact" aria-hidden="true">
            <ModelBrainIcon />
          </span>
        )}
        <span className="session-model-name">{name}</span>
        {selected ? <span className="session-model-effort">{effortName(selected)}</span> : null}
      </Button>
      <PopoverSurface
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={zh ? '模型设置' : 'Model settings'}
        className="session-model-panel"
        data-astra-select-host=""
        style={{ positionAnchor: anchor }}
        onToggle={(event) => {
          setOpen(event.currentTarget.matches(':popover-open'));
          setPreview(null);
        }}
      >
        {open ? (
          <>
            <div className="session-model-heading">
              <div className="session-model-speed">{hasSpeed ? <ServiceTierSelect language={language} model={model} value={tier} disabled={disabled} onChange={(next) => onSettingsChange(selected, next)} /> : null}</div>
              <div className="session-model-center">
                {selected ? <strong>{effortName(efforts[index] ?? selected)}</strong> : null}
                {menu}
              </div>
              <Button
                unstyled
                type="button"
                className="session-model-reset"
                aria-label={reset}
                data-icon-tooltip={reset}
                disabled={disabled || !canReset}
                onClick={() => {
                  setPreview(null);
                  return onSettingsChange(defaultEffort, defaultTier);
                }}
              >
                <ArrowCounterClockwiseIcon size={17} aria-hidden="true" />
              </Button>
            </div>
            {efforts.length > 1 ? (
              <ReasoningEffortControl
                key={presentation.selectedId}
                efforts={efforts}
                label={effortLabel}
                index={index}
                disabled={disabled}
                onPreview={setPreview}
                onCommit={(next) => {
                  const value = efforts[next];
                  if (value && value !== selected) void onSettingsChange(value, tier);
                }}
              />
            ) : null}
          </>
        ) : null}
      </PopoverSurface>
    </span>
  );
}
