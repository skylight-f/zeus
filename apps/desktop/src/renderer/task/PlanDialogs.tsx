import { parseZentaoSourceLink, type ZentaoInstanceRecord, type ZentaoStoryDetail } from '@astra/shared';
import { Alert, Button, Checkbox, Form, Input, Select } from '@skylight-f/tl-design';
import { useId, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import type { AstraSelectProps } from '../AstraSelect.js';
import type { DashboardClient } from '../dashboardClient.js';
import type { AppShellSettings } from '../features/settings/settingsContracts.js';
import type { TaskRecord } from '../features/tasks/taskContracts.js';
import { TaskCreateModal } from '../features/workspace/workspaceSupport.js';
import { AstraApiError } from '../transport/localApiTransport.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import type { ButtonProps } from '../ui/Button.js';
import { TLDesignScope } from '../ui/TLDesignScope.js';
import { useAsyncAction } from '../ui/useAsyncAction.js';
import { readSourceContext, zentaoImportPriority, ZentaoImportModal } from './ZentaoSyncModal.js';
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

export function PlanZentaoStoryImportModal(props: {
  appearance: AppShellSettings['appearance'];
  language: 'zh-CN' | 'en-US';
  instances: readonly ZentaoInstanceRecord[];
  client: Pick<DashboardClient, 'loadZentaoStory' | 'createTask'>;
  defaultProjectId: string;
  projects: readonly { id: string; name: string }[];
  existingTasks: readonly TaskRecord[];
  onImported(task: TaskRecord): void;
  onOpen(task: TaskRecord): void;
  onClose(): void;
}) {
  const zh = props.language === 'zh-CN';
  const titleId = useId();
  const [instanceId, setInstanceId] = useState(props.instances[0]?.id ?? '');
  const [selectedProjectId, setSelectedProjectId] = useState(props.defaultProjectId);
  const [number, setNumber] = useState('');
  const [preview, setPreview] = useState<{ story: ZentaoStoryDetail; instanceId: string; readAt: string; title: string; description: string } | null>(null);
  const [imported, setImported] = useState<TaskRecord | null>(null);
  const [error, setError] = useState('');
  const objectId = number.trim().replace(/^#\s*/u, '').replace(/^0+/u, '');
  const validNumber = /^[1-9]\d{0,15}$/u.test(objectId);
  const projectId = props.projects.find((project) => project.id === selectedProjectId)?.id;
  const existing =
    preview &&
    props.existingTasks.find((task) => {
      if (task.projectId !== projectId) return false;
      const link = parseZentaoSourceLink(readSourceContext(task.sourceContextJson).zentao);
      return link?.kind === 'story' && link.instanceId === preview.instanceId && link.objectId === preview.story.objectId;
    });
  const localTask = imported?.projectId === projectId ? imported : existing;
  const instanceAvailable = props.instances.some((instance) => instance.id === instanceId);

  function resetPreview() {
    setPreview(null);
    setImported(null);
    setError('');
  }

  const lookup = useAsyncAction(async () => {
    if (!validNumber || !instanceAvailable) return;
    resetPreview();
    try {
      const story = await props.client.loadZentaoStory(instanceId, objectId);
      const acceptance = story.acceptanceCriteria && [zh ? '验收标准' : 'Acceptance criteria', story.acceptanceCriteria].join('\n');
      setPreview({ story, instanceId, readAt: new Date().toISOString(), title: story.title, description: [story.description, acceptance].filter(Boolean).join('\n\n') });
    } catch (reason) {
      const missing = reason instanceof AstraApiError && (reason.status === 403 || reason.status === 404);
      setError(missing ? (zh ? '需求不存在，或当前账号无权查看。' : 'The requirement was not found or is unavailable to this account.') : zh ? '读取禅道需求失败，请重试。' : 'Could not load the ZenTao requirement. Try again.');
    }
  });
  const save = useAsyncAction(async () => {
    if (!projectId || !preview || !instanceAvailable || preview.instanceId !== instanceId || !preview.title.trim() || localTask) return;
    setError('');
    const { story } = preview;
    try {
      const task = await props.client.createTask({
        idempotencyKey: `zentao-story-import:${projectId}:${instanceId}:${story.objectId}`,
        projectId,
        taskType: 'requirement',
        title: preview.title.trim(),
        description: preview.description,
        priority: zentaoImportPriority(story.priority),
        tags: ['zentao'],
        sourceContext: {
          type: 'zentao',
          sourceUrl: story.sourceUrl,
          zentao: {
            instanceId,
            kind: 'story',
            objectId: story.objectId,
            sourceUrl: story.sourceUrl,
            projectId: story.projectId,
            productId: story.productId,
            remoteTitle: story.title,
            remoteUpdatedAt: story.updatedAt,
            lastSyncedAt: preview.readAt,
          },
        },
      });
      setImported(task);
      props.onImported(task);
    } catch {
      setError(zh ? '导入失败，请重试。' : 'The import failed. Try again.');
    }
  });
  const busy = lookup.pending || save.pending;

  return (
    <TLDesignScope appearance={props.appearance}>
      <ModalPortal rootClassName="zentao-sync-modal-portal" role="dialog" aria-labelledby={titleId} dismissDisabled={save.pending} onDismiss={props.onClose}>
        <section className="zentao-sync-modal astra-solid-form-surface">
          <header className="zentao-sync-modal-header">
            <div>
              <strong id={titleId}>{zh ? '按禅道编号导入需求' : 'Import a ZenTao requirement by ID'}</strong>
            </div>
            <Button className="zentao-sync-modal-close" aria-label={zh ? '关闭' : 'Close'} disabled={save.pending} onClick={props.onClose}>
              ×
            </Button>
          </header>
          <div className="zentao-sync-modal-body">
            <label className="zentao-sync-field">
              <span>{zh ? '导入到 Astra 项目' : 'Import into Astra project'}</span>
              <Select
                aria-label={zh ? '导入到 Astra 项目' : 'Import into Astra project'}
                value={projectId}
                placeholder={zh ? '选择 Astra 项目' : 'Choose an Astra project'}
                options={props.projects.map((project) => ({ value: project.id, label: project.name }))}
                showSearch={{ optionFilterProp: 'label' }}
                getPopupContainer={dialogPopup}
                disabled={save.pending}
                onChange={(value) => {
                  setSelectedProjectId(value);
                  setError('');
                }}
              />
            </label>
            <Form className="zentao-story-lookup" onFinish={() => void lookup.execute()}>
              <label className="zentao-sync-field">
                <span>{zh ? '禅道实例' : 'ZenTao instance'}</span>
                <Select
                  aria-label={zh ? '禅道实例' : 'ZenTao instance'}
                  value={instanceAvailable ? instanceId : undefined}
                  options={props.instances.map((instance) => ({ value: instance.id, label: `${instance.host}${instance.basePath} · ${instance.account}` }))}
                  getPopupContainer={dialogPopup}
                  disabled={busy}
                  onChange={(value) => {
                    setInstanceId(value);
                    resetPreview();
                  }}
                />
              </label>
              <label className="zentao-sync-field">
                <span>{zh ? '禅道需求编号' : 'ZenTao requirement ID'}</span>
                <Input
                  value={number}
                  placeholder={zh ? '输入数字编号' : 'Enter the numeric ID'}
                  inputMode="numeric"
                  disabled={busy}
                  onChange={(event) => {
                    setNumber(event.target.value);
                    resetPreview();
                  }}
                />
              </label>
              <Button htmlType="submit" loading={lookup.pending} disabled={busy || !instanceAvailable || !validNumber}>
                {zh ? '查询需求' : 'Look up requirement'}
              </Button>
            </Form>
            {error ? <Alert type="error" title={error} role="alert" /> : null}
            {localTask ? (
              <Alert
                type="success"
                role="status"
                title={zh ? `该需求已导入到 Astra${localTask.taskCode ? ` · ${localTask.taskCode}` : ''}` : `The requirement is in Astra${localTask.taskCode ? ` · ${localTask.taskCode}` : ''}`}
                description={localTask.title}
              />
            ) : preview ? (
              <div className="zentao-story-preview">
                <p>{zh ? `禅道原单 #${preview.story.objectId} · ${preview.story.title}` : `ZenTao #${preview.story.objectId} · ${preview.story.title}`}</p>
                <label className="zentao-sync-field">
                  <span>{zh ? 'Astra 需求标题' : 'Astra requirement title'}</span>
                  <Input value={preview.title} disabled={busy} onChange={(event) => setPreview({ ...preview, title: event.target.value })} />
                </label>
                <label className="zentao-sync-field">
                  <span>{zh ? 'Astra 需求说明' : 'Astra requirement description'}</span>
                  <Input.TextArea rows={5} value={preview.description} disabled={busy} onChange={(event) => setPreview({ ...preview, description: event.target.value })} />
                </label>
              </div>
            ) : null}
          </div>
          <footer className="zentao-sync-modal-footer zentao-story-import-footer">
            {localTask ? (
              <Button type="primary" onClick={() => props.onOpen(localTask)}>
                {zh ? '打开 Astra 需求' : 'Open Astra requirement'}
              </Button>
            ) : (
              <Button type="primary" loading={save.pending} disabled={busy || !projectId || !instanceAvailable || !preview?.title.trim()} onClick={() => void save.execute()}>
                {zh ? '确认导入' : 'Confirm import'}
              </Button>
            )}
          </footer>
        </section>
      </ModalPortal>
    </TLDesignScope>
  );
}
