import { Button, Checkbox, Input, Select } from '@skylight-f/tl-design';
import { type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import type { AstraSelectProps } from '../AstraSelect.js';
import type { AppShellSettings } from '../features/settings/settingsContracts.js';
import { TaskCreateModal } from '../features/workspace/workspaceSupport.js';
import type { ButtonProps } from '../ui/Button.js';
import { TLDesignScope } from '../ui/TLDesignScope.js';
import { useAsyncAction } from '../ui/useAsyncAction.js';
import { ZentaoImportModal } from './ZentaoSyncModal.js';
import './task-plan.css';

const dialogPopup = (trigger: HTMLElement) => trigger.closest<HTMLElement>('.task-create-modal-portal-root, .zentao-sync-modal-portal') ?? trigger.ownerDocument.body;

function PlanDialogButton({ type, size, variant, unstyled, busy, disabled, onClick, children, busyLabel, ...props }: Omit<ButtonProps, 'color'>) {
  const action = useAsyncAction(onClick);
  const pending = busy || action.pending;
  return (
    <Button
      {...props}
      type={unstyled ? 'text' : variant === 'primary' ? 'primary' : 'default'}
      htmlType={type}
      size={size === 'compact' ? 'small' : 'middle'}
      danger={variant === 'danger'}
      disabled={disabled || pending}
      loading={pending}
      aria-busy={pending || props['aria-busy']}
      onClick={(event) => action.execute(event as MouseEvent<HTMLButtonElement>)}
    >
      {pending && busyLabel ? busyLabel : children}
    </Button>
  );
}

function PlanDialogSelect<T extends string>(props: AstraSelectProps<T>) {
  return (
    <Select<T>
      aria-label={props.ariaLabel}
      aria-describedby={props.ariaDescribedBy}
      className={props.className}
      title={props.triggerTitle}
      value={props.value}
      options={[...props.options]}
      onChange={props.onChange}
      disabled={props.disabled}
      size={props.size === 'compact' ? 'small' : 'middle'}
      variant={props.className === 'task-create-type-select' || props.className === 'task-create-priority-select' ? 'borderless' : undefined}
      showSearch={props.searchable !== false && { optionFilterProp: 'label' }}
      notFoundContent={props.emptyLabel}
      getPopupContainer={dialogPopup}
      labelRender={props.triggerLabel ? () => props.triggerLabel : undefined}
    />
  );
}

function PlanDialogInput({ ref, ...props }: Omit<ComponentProps<'input'>, 'size'>) {
  return (
    <Input
      {...props}
      ref={(instance) => {
        const input = instance?.input ?? null;
        if (typeof ref === 'function') return ref(input);
        if (ref) ref.current = input;
      }}
    />
  );
}

const planControls = {
  Button: PlanDialogButton,
  Select: PlanDialogSelect,
  Input: PlanDialogInput,
  Textarea: Input.TextArea,
  Checkbox: ({ onChange, ...props }: PlanDialogCheckboxProps) => <Checkbox {...props} onChange={(event) => onChange(event.target.checked)} />,
};

export type PlanDialogCheckboxProps = { className?: string; children?: ReactNode; checked: boolean; disabled?: boolean; onChange(checked: boolean): void };
export type PlanDialogControls = typeof planControls;

export function PlanTaskCreateModal({ appearance = 'system', ...props }: ComponentProps<typeof TaskCreateModal> & { appearance?: AppShellSettings['appearance'] }) {
  return (
    <TLDesignScope appearance={appearance}>
      <TaskCreateModal {...props} controls={planControls} />
    </TLDesignScope>
  );
}

export function PlanZentaoImportModal({ appearance, ...props }: ComponentProps<typeof ZentaoImportModal> & { appearance: AppShellSettings['appearance'] }) {
  return (
    <TLDesignScope appearance={appearance}>
      <ZentaoImportModal {...props} controls={planControls} />
    </TLDesignScope>
  );
}
