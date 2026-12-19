import { SidebarSimpleIcon } from '@phosphor-icons/react/dist/csr/SidebarSimple';
import { useOfficialWorkbench } from '../git/officialWorkbench.js';
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { arrayMove, horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable';
import { MotionPresence } from '../../ui/MotionPresence.js';
import { isMacOSPlatform, platformShortcutLabel } from '../../platform.js';
import { automationWorkspaceId, isManagedWorkspaceId, temporaryWorkspaceId, normalizeSidebarConversationFilters, sidebarConversationRunStatusGroup, sidebarConversationRunStatusGroups, type SidebarConversationFilters } from '@astra/shared';
import { Collapsible } from '../../ui/Collapsible.js';
import { WorkspaceIcon } from '../../ui/WorkspaceIcon.js';
import { FileTypeIcon } from '../../code/FileTypeIcon.js';
import { handleSourceListKeyboardNavigation } from './workspaceSupport.js';
import { type CSSProperties, type FormEvent, type ReactNode, type UIEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { WarningIcon } from '@phosphor-icons/react/dist/csr/Warning';
import { FolderOpenIcon as FolderOpen } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { FolderPlusIcon as FolderPlus } from '@phosphor-icons/react/dist/csr/FolderPlus';
import { FunnelIcon as Funnel } from '@phosphor-icons/react/dist/csr/Funnel';
import { GearSixIcon as GearSix } from '@phosphor-icons/react/dist/csr/GearSix';
import { NotePencilIcon } from '@phosphor-icons/react/dist/csr/NotePencil';
import { PencilSimpleIcon as PencilSimple } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { PlusIcon as Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { PushPinIcon as PushPin } from '@phosphor-icons/react/dist/csr/PushPin';
import { PushPinSlashIcon as PushPinSlash } from '@phosphor-icons/react/dist/csr/PushPinSlash';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { CheckCircleIcon as CheckCircle } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { DownloadSimpleIcon as DownloadSimple } from '@phosphor-icons/react/dist/csr/DownloadSimple';
import { SpinnerGapIcon as SpinnerGap } from '@phosphor-icons/react/dist/csr/SpinnerGap';
import { ListChecksIcon as WorkspaceTasksIcon } from '@phosphor-icons/react/dist/csr/ListChecks';
import { KanbanIcon } from '@phosphor-icons/react/dist/csr/Kanban';
import { TrayIcon } from '@phosphor-icons/react/dist/csr/Tray';
import '../message-assistant/messageAssistant.css';
import { CalendarDotsIcon } from '@phosphor-icons/react/dist/csr/CalendarDots';
import { BooksIcon } from '@phosphor-icons/react/dist/csr/Books';
import { ChatCircleDotsIcon as ChatCircleDots } from '@phosphor-icons/react/dist/csr/ChatCircleDots';
import { CodeIcon as Code } from '@phosphor-icons/react/dist/csr/Code';
import { LightningIcon as Lightning } from '@phosphor-icons/react/dist/csr/Lightning';
import { type AutomaticUpdateIndicatorState } from '../../appShellBridge.js';
import {
  type ConversationTreeRuntimeState,
  type ProjectConversationGroup,
  ProjectConversationTree,
  ConversationStatusIcon,
  summarizeProjectConversationStatuses,
  resolveConversationTreeRuntimeState,
  taskRunStatusFromConversationTreeState,
} from '../../session/ProjectConversationTree.js';
import type { NativeConversationChoice } from '../../session/sessionTypes.js';
import { conversationDisplayTitle } from '../../session/conversationDisplayTitle.js';
import { type AppLanguage } from './workspaceCopy.js';
import type { AppShellSettings } from '../settings/settingsContracts.js';
import { Button } from '../../ui/Button.js';
import { AstraSelect } from '../../AstraSelect.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { formatVisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import { ConfirmPopconfirm } from '../../ui/ConfirmPopconfirm.js';
import { MenuSurface } from '../../ui/MenuSurface.js';
import { SourceListRow } from '../../ui/SourceListRow.js';
import { useNewItemMotionIds } from '../../ui/useNewItemMotion.js';
import { type AiRuntimeAdapterDescriptor, type AiRuntimeAdapterStatus, type AiRuntimeTerminalEvent, type ProjectConfig, type ProjectRecord, type RuntimeSettings } from '../../apiClient.js';
import { GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE, type GenericShellCommandRisk } from './workspaceFormatters.js';
import {
  controlBusyProps,
  defaultProjectNameFromLocalPath,
  getLanguageCopy,
  type InlineRecoveryAction,
  type LocalUiErrorSnapshot,
  type ProjectCodeWorkspaceMode,
  type ProjectCreateFormState,
  type ProjectWorkspaceSection,
  type RuntimeConfirmationStatusState,
  type WorkspaceViewId,
} from './workspaceSupport.js';
import { Form } from '../../ui/Form.js';

/** 项目普通会话首屏数量，进行中的会话始终展示且不占额度。 */
const defaultVisibleConversationCount = 6;
/** 每次展开更多追加的普通会话数量。 */
const additionalVisibleConversationCount = 10;
/** 仅用于接收旧界面缓存；之后以本机设置数据库为准。 */
const sidebarConversationFilterStorageKey = 'astra.sidebar.conversation-filters';

/** 旧偏好只读取一次，数据库已有记录时不会被它覆盖。 */
function readLegacySidebarConversationFilters(): SidebarConversationFilters | undefined {
  try {
    /** 本机存储也可能被清理或损坏，读取后逐字段校验。 */
    const value: unknown = JSON.parse(window.localStorage.getItem(sidebarConversationFilterStorageKey) ?? 'null');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return normalizeSidebarConversationFilters(value);
  } catch {
    return undefined;
  }
}

/** 首次工作面聚焦选择工作目录。 */
export function ProjectStartGuide(props: { language: AppLanguage; busy: boolean; available: boolean; onChooseFolder: () => void }) {
  /** 引导文案沿用应用语言。 */
  const zh = props.language === 'zh-CN';
  /** 功能愿景卡片：图标、标题与一句话说明，均随应用语言切换。 */
  const visionItems: Array<{ icon: ReactNode; title: string; description: string }> = [
    {
      icon: <WorkspaceTasksIcon size={20} aria-hidden="true" />,
      title: zh ? '任务与计划' : 'Tasks & planning',
      description: zh ? '列表看板、排期与跨项目协作' : 'Boards, scheduling and cross-project work',
    },
    {
      icon: <ChatCircleDots size={20} aria-hidden="true" />,
      title: zh ? 'AI 会话' : 'AI conversations',
      description: zh ? '带上项目上下文讨论、规划与执行' : 'Discuss, plan and execute with project context',
    },
    {
      icon: <Code size={20} aria-hidden="true" />,
      title: zh ? '源码与 Git' : 'Source & Git',
      description: zh ? '浏览编辑代码，审查变更与提交' : 'Browse, edit and review changes',
    },
    {
      icon: <TrayIcon size={20} aria-hidden="true" />,
      title: zh ? '消息助理' : 'Message assistant',
      description: zh ? '汇聚钉钉消息，辅助分析与回复' : 'Gather messages, analyze and reply',
    },
    {
      icon: <CalendarDotsIcon size={20} aria-hidden="true" />,
      title: zh ? '日程与知识库' : 'Schedule & knowledge',
      description: zh ? '日历同步、本地检索与问答' : 'Calendar, local search and Q&A',
    },
    {
      icon: <Lightning size={20} aria-hidden="true" />,
      title: zh ? '数字员工与自动化' : 'Employees & automations',
      description: zh ? '配置 AI 角色，自动触发任务' : 'Configure AI roles and scheduled tasks',
    },
  ];
  return (
    <section className="project-start-guide" aria-labelledby="project-start-title">
      <div className="project-start-symbol" aria-hidden="true">
        <FolderOpen size={32} weight="regular" />
      </div>
      <h1 id="project-start-title">{zh ? '让想法，从这里开始' : 'Your ideas start here'}</h1>
      <p className="project-start-description">
        {zh
          ? '本地优先的 AI 研发工作台。项目、任务、代码和 AI 团队在同一个空间协作，数据始终留在你的电脑上。'
          : 'A local-first AI workbench. Projects, tasks, code and your AI team work together in one space — your data stays on your machine.'}
      </p>
      <div className="project-start-vision">
        <h2 className="project-start-vision-title">{zh ? '能为你做什么' : 'What Astra can do'}</h2>
        <ul className="project-start-vision-grid">
          {visionItems.map((item) => (
            <li className="project-start-vision-card" key={item.title}>
              <span className="project-start-vision-icon" aria-hidden="true">
                {item.icon}
              </span>
              <strong>{item.title}</strong>
              <small>{item.description}</small>
            </li>
          ))}
        </ul>
      </div>
      <div className="project-start-action">
        <Button variant="primary" size="regular" onClick={props.onChooseFolder} disabled={props.busy || !props.available} busy={props.busy}>
          <FolderPlus size={18} aria-hidden="true" />
          {zh ? '选择工作文件夹' : 'Choose working folder'}
        </Button>
      </div>
      <p className="project-start-note">{zh ? '项目与任务保存在本机 · 高风险操作需二次确认 · 模型可稍后接入' : 'Projects stay on your Mac · Confirm high-risk actions · Connect a model later'}</p>
    </section>
  );
}

/** 先选择工作目录，再确认名称；复用已有创建与弹窗交互。 */
export function ProjectCreateDialog(props: {
  open: boolean;
  form: ProjectCreateFormState;
  busy: boolean;
  directoryBusy: boolean;
  error?: string;
  copy: ReturnType<typeof getLanguageCopy>['sidebar'];
  onStartTemporary?: () => void;
  onNameChange: (name: string) => void;
  onChooseDirectory: () => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  /** 目录未选时作为首个操作，原生选择器关闭后再恢复表单焦点。 */
  const directoryButtonRef = useRef<HTMLButtonElement>(null);
  /** 目录已有值时允许直接确认或修改自动填入的名称。 */
  const nameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!props.open || props.directoryBusy) return;
    /** 等待原生选择器结束且控件恢复可用，兼容首次引导直接选目录的入口。 */
    const focusFrame = window.requestAnimationFrame(() => {
      (props.form.localPath ? nameInputRef.current : directoryButtonRef.current)?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [props.open, props.directoryBusy, props.form.localPath]);
  if (!props.open) return null;

  /** 选择目录或创建期间，统一阻止重复操作和关闭。 */
  const interactionBusy = props.busy || props.directoryBusy;
  /** 错误与目录说明一并提供给辅助阅读工具。 */
  const describedBy = props.error ? 'project-create-folder-help project-create-error' : 'project-create-folder-help';

  return (
    <ModalPortal
      rootClassName="project-create-dialog-portal-root"
      backdropClassName="project-create-dialog-backdrop"
      dismissDisabled={interactionBusy}
      onDismiss={props.onClose}
      role="dialog"
      aria-labelledby="project-create-dialog-title"
      aria-describedby={describedBy}
    >
      <Form className="project-create-dialog astra-solid-form-surface" onSubmit={props.onSubmit} data-modal-surface="dialog">
        <header className="project-create-dialog-header">
          <strong id="project-create-dialog-title">{props.copy.createDialogTitle}</strong>
          <Button unstyled type="button" className="project-create-dialog-close" aria-label={props.copy.createCancel} onClick={props.onClose} disabled={interactionBusy}>
            <X aria-hidden="true" weight="regular" />
          </Button>
        </header>
        <div className="project-create-dialog-body">
          <section className="project-create-folder-field" aria-labelledby="project-create-folder-label">
            <strong id="project-create-folder-label">{props.copy.createFolderLabel}</strong>
            <Button
              unstyled
              ref={directoryButtonRef}
              type="button"
              className="project-create-folder-picker"
              aria-describedby="project-create-folder-help"
              onClick={props.onChooseDirectory}
              disabled={interactionBusy}
              {...controlBusyProps(props.directoryBusy)}
            >
              <span className="project-create-folder-picker-icon" aria-hidden="true">
                {props.form.localPath ? <FileTypeIcon path={props.form.localPath} kind="directory" size={22} /> : <FolderPlus weight="regular" />}
              </span>
              <span className="project-create-folder-picker-copy">
                <strong>{props.form.localPath ? defaultProjectNameFromLocalPath(props.form.localPath) : props.copy.createChooseFolder}</strong>
                {props.form.localPath ? <small data-icon-tooltip={props.form.localPath}>{props.form.localPath}</small> : null}
              </span>
              <span className="project-create-folder-change">{props.form.localPath ? props.copy.createChangeFolder : props.copy.createSelectFolder}</span>
            </Button>
            <p id="project-create-folder-help">{props.copy.createFolderHelp}</p>
          </section>
          <label className="project-create-name-field" htmlFor="project-create-name-input">
            <span>{props.copy.createNameLabel}</span>
            <input
              ref={nameInputRef}
              id="project-create-name-input"
              value={props.form.name}
              placeholder={props.copy.createNamePlaceholder}
              aria-invalid={props.error === props.copy.createNameRequired ? true : undefined}
              aria-describedby={props.error === props.copy.createNameRequired ? 'project-create-error' : undefined}
              onChange={(event) => props.onNameChange(event.currentTarget.value)}
              disabled={interactionBusy}
            />
          </label>
          {props.error ? (
            <p className="project-create-error" id="project-create-error" role="alert">
              {props.error}
            </p>
          ) : null}
        </div>
        <footer className="project-create-dialog-footer">
          {props.onStartTemporary ? (
            <Button variant="secondary" size="regular" onClick={props.onStartTemporary} disabled={interactionBusy}>
              {props.copy.createTemporary}
            </Button>
          ) : null}
          <Button variant="secondary" size="regular" onClick={props.onClose} disabled={interactionBusy}>
            {props.copy.createCancel}
          </Button>
          <Button type="submit" variant="primary" size="regular" busy={props.busy} disabled={interactionBusy || !props.form.name.trim() || !props.form.localPath}>
            {props.busy ? props.copy.createSubmitting : props.copy.createSubmit}
          </Button>
        </footer>
      </Form>
    </ModalPortal>
  );
}

export function ProjectRenameDialog(props: {
  project?: ProjectRecord;
  draft: string;
  busy: boolean;
  error?: string;
  copy: ReturnType<typeof getLanguageCopy>['sidebar'];
  onDraftChange: (draft: string) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!props.project) return;
    const focusFrame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [props.project?.id]);
  if (!props.project) return null;

  const describedBy = props.error ? 'project-rename-dialog-help project-rename-error' : 'project-rename-dialog-help';
  const surface = (
    <ModalPortal
      rootClassName="project-rename-dialog-portal-root"
      backdropClassName="project-rename-dialog-backdrop"
      dismissDisabled={props.busy}
      onDismiss={props.onClose}
      role="dialog"
      aria-labelledby="project-rename-dialog-title"
      aria-describedby={describedBy}
    >
      <Form
        className="project-rename-dialog astra-solid-form-surface"
        onSubmit={props.onSubmit}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || props.busy) return;
          event.stopPropagation();
          return props.onClose();
        }}
        data-modal-surface="dialog"
      >
        <header className="project-rename-dialog-header">
          <span>
            <strong id="project-rename-dialog-title">{props.copy.renameDialogTitle}</strong>
            <small id="project-rename-dialog-help">{props.copy.renameDialogHelp}</small>
          </span>
          <Button unstyled type="button" className="project-rename-dialog-close" aria-label={props.copy.renameCancel} onClick={props.onClose} disabled={props.busy}>
            <X aria-hidden="true" weight="regular" />
          </Button>
        </header>
        <div className="project-rename-dialog-body">
          <label htmlFor="project-rename-input">{props.copy.renameLabel}</label>
          <input
            ref={inputRef}
            id="project-rename-input"
            value={props.draft}
            placeholder={props.copy.renamePlaceholder}
            aria-invalid={props.error ? true : undefined}
            onChange={(event) => props.onDraftChange(event.currentTarget.value)}
            disabled={props.busy}
          />
          {props.error ? (
            <small className="project-rename-error" id="project-rename-error" role="alert">
              {props.error}
            </small>
          ) : null}
        </div>
        <footer className="project-rename-dialog-footer">
          <Button variant="secondary" size="regular" className="project-rename-dialog-cancel" onClick={props.onClose} disabled={props.busy}>
            {props.copy.renameCancel}
          </Button>
          <Button type="submit" variant="primary" size="regular" className="project-rename-dialog-submit" busy={props.busy} disabled={!props.draft.trim()}>
            {props.busy ? props.copy.renameSaving : props.copy.renameSave}
          </Button>
        </footer>
      </Form>
    </ModalPortal>
  );
  return surface;
}

type ProjectWorkspaceNavigationProps = {
  gitOpen: boolean;
  closeGit: () => void;
  pendingMessages: number;
  hasLocationIssue: (project: ProjectRecord) => boolean;
  onRevealLocationIssue: () => void;
  project?: ProjectRecord;
  projects: ProjectRecord[];
  onSelectProject: (project: ProjectRecord) => void;
  canCreateProject: boolean;
  createProjectBusy: boolean;
  activeNavTarget: WorkspaceViewId;
  section: ProjectWorkspaceSection;
  codeMode: ProjectCodeWorkspaceMode;
  language: AppLanguage;
  onOpen: (section: ProjectWorkspaceSection, codeMode?: ProjectCodeWorkspaceMode) => void;
  onNavigate: (target: WorkspaceViewId) => void;
  onCreateProject: () => void;
  onCreateConversation: () => void;
  /** 重启后恢复的已打开项目槽位顺序；设置未就绪时缺省。 */
  openProjectSlotIds?: string[];
  /** 槽位变化即保存，重启后按原顺序恢复。 */
  onChangeOpenProjectSlots?: (slotProjectIds: string[]) => void;
  conversationGroups: ProjectConversationGroup[];
  conversationStates?: Record<string, ConversationTreeRuntimeState>;
};

function SortableProjectSlot(props: { id: string; active: boolean; disabled: boolean; children: (listeners: ReturnType<typeof useSortable>['listeners']) => ReactNode }) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: props.id, disabled: props.disabled });
  return (
    <span
      ref={setNodeRef}
      className={`project-workspace-project-slot${props.active ? ' is-active' : ''}`}
      data-project-slot-id={props.id}
      data-dragging={isDragging || undefined}
      style={{ transform: transform ? `translateX(${transform.x}px)` : undefined, transition }}
    >
      {props.children(listeners)}
    </span>
  );
}

/** 仅在选中项目后恢复和保存槽位，避免空态覆盖已有顺序。 */
function OpenProjectSlots(props: ProjectWorkspaceNavigationProps & { project: ProjectRecord }) {
  const zh = props.language === 'zh-CN';
  /** 创建项目作为独立操作固定在下拉底部，不随项目列表滚动。 */
  const createProjectFooter = (close: () => void) => (
    <Button
      unstyled
      type="button"
      className="project-select-create-action"
      disabled={!props.canCreateProject}
      onClick={() => {
        close();
        props.onCreateProject();
      }}
    >
      <Plus size={16} aria-hidden="true" />
      {zh ? '创建新项目' : 'Create new project'}
    </Button>
  );
  /** 顶部允许并列打开多个项目槽位；点击标签直接切换项目。 */
  const projectSlotSequenceRef = useRef(1);
  const slotListRef = useRef<HTMLElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const projectStatuses = useMemo(() => summarizeProjectConversationStatuses(props.conversationGroups, props.conversationStates, props.language), [props.conversationGroups, props.conversationStates, props.language]);
  const [projectSlots, setProjectSlots] = useState<Array<{ id: string; projectId: string }>>(() => {
    /** 重启后按保存顺序恢复已打开的项目；记录已删除或设置未就绪时保留当前项目。 */
    const restoredIds = props.openProjectSlotIds ?? [];
    const knownIds = new Set(props.projects.map((project) => project.id));
    /** 自动化项目可能晚于设置加载，槽位先按稳定身份恢复，项目记录到达后再显示名称。 */
    const restored = restoredIds.filter((id) => knownIds.has(id) || id === automationWorkspaceId).map((id, index) => ({ id: `project-slot-restored-${index + 1}`, projectId: id }));
    if (!restored.some((slot) => slot.projectId === props.project.id)) restored.push({ id: 'project-slot-0', projectId: props.project.id });
    return restored;
  });
  /** 槽位顺序变化即保存；回调保存在引用中，避免保存回执触发的重渲染再次写盘。 */
  const onChangeOpenProjectSlotsRef = useRef(props.onChangeOpenProjectSlots);
  onChangeOpenProjectSlotsRef.current = props.onChangeOpenProjectSlots;
  /** 设置未就绪（openProjectSlotIds 缺省）时不写回，避免启动期空列表覆盖已存顺序。 */
  const openProjectSlotsReadyRef = useRef(props.openProjectSlotIds !== undefined);
  if (props.openProjectSlotIds !== undefined) openProjectSlotsReadyRef.current = true;
  useEffect(() => {
    if (!openProjectSlotsReadyRef.current) return;
    onChangeOpenProjectSlotsRef.current?.(projectSlots.map((slot) => slot.projectId).filter((projectId) => Boolean(projectId)));
  }, [projectSlots]);
  /** 设置晚于首屏就绪时补一次恢复；用户已手动增删槽位后不再覆盖。 */
  const restoredSlotsRef = useRef(props.openProjectSlotIds !== undefined);
  useEffect(() => {
    if (restoredSlotsRef.current || props.openProjectSlotIds === undefined) return;
    restoredSlotsRef.current = true;
    const savedIds = props.openProjectSlotIds;
    if (savedIds.length === 0) return;
    setProjectSlots((current) => {
      if (current.length !== 1 || current[0]?.projectId !== props.project.id) return current;
      const knownIds = new Set(props.projects.map((project) => project.id));
      const next = savedIds.filter((id) => knownIds.has(id) || id === automationWorkspaceId).map((id, index) => ({ id: `project-slot-restored-${index + 1}`, projectId: id }));
      if (!next.some((slot) => slot.projectId === props.project.id)) next.push({ id: 'project-slot-0', projectId: props.project.id });
      return next;
    });
  }, [props.openProjectSlotIds, props.projects, props.project.id]);
  const projectIdsKey = props.projects.map((project) => project.id).join('\u0000');
  useEffect(() => {
    const knownProjectIds = new Set(props.projects.map((project) => project.id));
    /** 自动化会话槽位不受业务项目目录刷新影响，只有用户手动关闭才移除。 */
    setProjectSlots((current) => {
      const next = current.filter((slot) => !slot.projectId || knownProjectIds.has(slot.projectId) || slot.projectId === automationWorkspaceId);
      if (!next.some((slot) => slot.projectId === props.project.id)) {
        const emptyIndex = next.findIndex((slot) => !slot.projectId);
        if (emptyIndex >= 0) next[emptyIndex] = { ...next[emptyIndex]!, projectId: props.project.id };
        else next.push({ id: `project-slot-${projectSlotSequenceRef.current++}`, projectId: props.project.id });
      }
      return next.length === current.length && next.every((slot, index) => slot.id === current[index]?.id && slot.projectId === current[index]?.projectId) ? current : next;
    });
  }, [projectIdsKey, props.project.id, props.projects]);
  const openedProjectIds = new Set(projectSlots.map((slot) => slot.projectId).filter(Boolean));
  // 从加号菜单或其他页面切换项目时，让当前标签回到可见区域。
  useEffect(() => {
    slotListRef.current?.querySelector('.project-workspace-project-slot.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [props.project.id, projectSlots]);
  /** 加号也打开项目选择菜单：已打开项目直接激活，未打开项目新增槽位。 */
  const selectProjectFromAddMenu = (id: string) => {
    const project = props.projects.find((item) => item.id === id);
    if (!project) return;
    if (!openedProjectIds.has(project.id)) {
      const slotId = `project-slot-${projectSlotSequenceRef.current++}`;
      setProjectSlots((current) => [...current, { id: slotId, projectId: project.id }]);
    }
    if (project.id !== props.project.id) props.onSelectProject(project);
  };
  /** 关闭项目槽位；关闭当前项目时切换到相邻的已打开项目。 */
  const closeProjectSlot = (slotId: string) => {
    if (projectSlots.length <= 1) return;
    const closingIndex = projectSlots.findIndex((slot) => slot.id === slotId);
    const closingSlot = closingIndex >= 0 ? projectSlots[closingIndex] : undefined;
    if (!closingSlot) return;
    const nextSlots = projectSlots.filter((slot) => slot.id !== slotId);
    setProjectSlots(nextSlots);
    if (closingSlot.projectId !== props.project.id) return;
    const replacementSlot = nextSlots[closingIndex] ?? nextSlots[closingIndex - 1];
    const replacementProject = replacementSlot ? props.projects.find((project) => project.id === replacementSlot.projectId) : undefined;
    if (replacementProject) props.onSelectProject(replacementProject);
  };
  const moveSlot = (id: string, targetId: string) => {
    setProjectSlots((current) => {
      const from = current.findIndex((slot) => slot.id === id);
      const to = current.findIndex((slot) => slot.id === targetId);
      return from < 0 || to < 0 || from === to ? current : arrayMove(current, from, to);
    });
  };
  const finishDrag = ({ active, over }: DragEndEvent) => {
    if (over) moveSlot(String(active.id), String(over.id));
  };
  return (
    <>
      <nav ref={slotListRef} className="project-workspace-project-slots" aria-label={zh ? '已打开的项目' : 'Open projects'}>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={finishDrag}>
          <SortableContext items={projectSlots} strategy={horizontalListSortingStrategy}>
            {projectSlots.map((slot, index) => {
              const slotProject = props.projects.find((project) => project.id === slot.projectId);
              const active = slotProject?.id === props.project.id;
              const projectStatus = projectStatuses.get(slot.projectId);
              const locationWarning = slotProject && props.hasLocationIssue(slotProject) ? (zh ? '检查项目目录' : 'Check project folder') : undefined;
              const selectLabel = slotProject ? (zh ? `选择项目 ${slotProject.name}` : `Select project ${slotProject.name}`) : zh ? '尚未选择项目' : 'No project selected';
              return (
                <SortableProjectSlot key={slot.id} id={slot.id} active={active} disabled={projectSlots.length < 2 || !slotProject}>
                  {(listeners) => (
                    <>
                      <Button
                        {...listeners}
                        unstyled
                        type="button"
                        className="project-workspace-project-slot-primary"
                        aria-label={[selectLabel, locationWarning, projectStatus?.label].filter(Boolean).join(' · ')}
                        data-icon-tooltip={[slotProject?.name, locationWarning, projectStatus?.label].filter(Boolean).join(' · ')}
                        aria-pressed={active}
                        disabled={!slotProject}
                        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                        onKeyDown={(event) => {
                          if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
                          event.preventDefault();
                          event.stopPropagation();
                          const neighbor = projectSlots[index + (event.key === 'ArrowLeft' ? -1 : 1)];
                          if (neighbor) moveSlot(slot.id, neighbor.id);
                        }}
                        onClick={() => {
                          if (active && locationWarning) props.onRevealLocationIssue();
                          if (slotProject && !active) return props.onSelectProject(slotProject);
                        }}
                      >
                        {locationWarning ? (
                          <WarningIcon className="project-location-warning" size={16} weight="fill" aria-hidden />
                        ) : projectStatus ? (
                          <ConversationStatusIcon {...projectStatus} />
                        ) : (
                          <FolderOpen size={16} aria-hidden="true" />
                        )}
                        <span className="project-workspace-project-name">{slotProject?.name ?? (zh ? '选择项目' : 'Select project')}</span>
                      </Button>
                      {projectSlots.length > 1 ? (
                        <Button
                          unstyled
                          type="button"
                          className="project-workspace-project-slot-close"
                          aria-label={slotProject ? (zh ? `关闭项目 ${slotProject.name}` : `Close project ${slotProject.name}`) : zh ? '关闭项目槽位' : 'Close project slot'}
                          data-icon-tooltip={slotProject ? (zh ? `关闭 ${slotProject.name}` : `Close ${slotProject.name}`) : zh ? '关闭项目槽位' : 'Close project slot'}
                          onClick={(event) => {
                            event.stopPropagation();
                            closeProjectSlot(slot.id);
                          }}
                        >
                          <X size={15} weight="regular" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </>
                  )}
                </SortableProjectSlot>
              );
            })}
          </SortableContext>
        </DndContext>
      </nav>
      <AstraSelect
        className="project-workspace-add-project-select"
        ariaLabel={zh ? '打开项目菜单' : 'Open project menu'}
        value={props.project.id}
        options={props.projects.map((project) => ({ value: project.id, label: project.name, searchText: project.localPath }))}
        onChange={selectProjectFromAddMenu}
        triggerIcon={<Plus size={18} weight="regular" aria-hidden="true" />}
        triggerClassName="project-workspace-add-project"
        triggerTitle={zh ? '打开项目菜单' : 'Open project menu'}
        hideSelectedLabel
        searchable
        searchPlaceholder={zh ? '搜索项目' : 'Search projects'}
        emptyLabel={zh ? '没有可选择的项目' : 'No projects available'}
        popoverMinWidth={260}
        popoverArrowAlignment="center"
        popoverClassName="project-select-popover"
        footer={createProjectFooter}
        disabled={props.createProjectBusy}
        size="compact"
      />
    </>
  );
}

const expandedKey = 'astra.project.navigation.expanded';
const orderKey = 'astra.project.navigation.order';
function savedNavigationOrder(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(orderKey) ?? '[]');
    return Array.isArray(saved) ? [...new Set(saved.filter((id) => typeof id === 'string'))] : [];
  } catch {
    return [];
  }
}

type RailItem = { id: string; label: string; tooltip?: string; icon: ReactNode; active: boolean; open: (alt: boolean) => void; badge?: number };
function NavigationButton({ item, move, hint }: { item: RailItem; move: (offset: number) => void; hint: string }) {
  const cancel = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  useEffect(() => () => cancel.current?.(), []);

  function startDrag(event: React.PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    cancel.current?.();
    suppressClick.current = false;
    const button = event.currentTarget;
    const rail = button.parentElement!;
    const { pointerId, clientX, clientY } = event;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let marker: HTMLElement | undefined;

    function clear() {
      controller.abort();
      cancel.current = null;
      marker?.removeAttribute('data-insert');
      button.removeAttribute('data-moving');
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
    }

    // 快速拖动可能只有按下和松手。以当前布局及松手坐标为准，不依赖上一次移动事件。
    function track(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return;
      if (Math.hypot(pointer.clientX - clientX, pointer.clientY - clientY) >= 6) suppressClick.current = true;
      const finish = pointer.type === 'pointerup';
      if (!suppressClick.current) {
        if (finish) clear();
        return;
      }
      button.dataset.moving = 'true';
      const buttons = Array.from(rail.querySelectorAll<HTMLElement>(':scope > [data-navigation-item]'));
      const horizontal = getComputedStyle(rail).flexDirection === 'row';
      const from = buttons.indexOf(button);
      const to = buttons.findIndex((node) => {
        const rect = node.getBoundingClientRect();
        // 相邻入口间距为 6px，各接收一半，底部固定操作区不参与排序。
        const dx = horizontal ? 3 : 0;
        const dy = horizontal ? 0 : 3;
        return pointer.clientX >= rect.left - dx && pointer.clientX < rect.right + dx && pointer.clientY >= rect.top - dy && pointer.clientY < rect.bottom + dy;
      });
      if (finish) {
        clear();
        if (from >= 0 && to >= 0 && from !== to) move(to - from);
        return;
      }
      const next = from === to ? undefined : buttons[to];
      if (marker !== next) {
        marker?.removeAttribute('data-insert');
        marker = next;
        if (marker) marker.dataset.insert = from < to ? 'after' : 'before';
      }
    }

    cancel.current = clear;
    button.setPointerCapture(pointerId);
    window.addEventListener('pointermove', track, options);
    window.addEventListener('pointerup', track, options);
    window.addEventListener('pointercancel', clear, options);
    window.addEventListener('blur', clear, { signal: controller.signal });
    window.addEventListener(
      'keydown',
      (key) => {
        if (key.key !== 'Escape') return;
        key.stopPropagation();
        suppressClick.current = true;
        clear();
      },
      options,
    );
  }

  return (
    <Button
      data-navigation-item={item.id}
      onPointerDown={startDrag}
      unstyled
      type="button"
      data-busy-behavior="background"
      aria-label={item.badge ? item.label + ' (' + item.badge + ')' : item.label}
      aria-description={hint}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      className={item.active ? 'is-active' : ''}
      aria-current={item.active ? 'page' : undefined}
      data-icon-tooltip={(item.tooltip ?? item.label) + ' · ' + hint}
      onKeyDown={(event) => {
        if (event.altKey && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          move(event.key === 'ArrowDown' ? 1 : -1);
        }
      }}
      onClick={(event) => {
        if (!suppressClick.current || event.detail === 0) item.open(event.altKey);
      }}
    >
      <span className="project-workspace-mode-icon" aria-hidden="true">
        {item.icon}
      </span>
      {item.badge && item.badge > 0 ? (
        <span className="workspace-unread-badge" aria-hidden="true">
          {item.badge > 99 ? '99+' : item.badge}
        </span>
      ) : null}
      <span className="project-workspace-mode-label">{item.label}</span>
    </Button>
  );
}

/** 项目切换器固定在左上角，左侧活动栏保留会话、任务与全局入口。 */
export function ProjectWorkspaceNavigation(props: ProjectWorkspaceNavigationProps) {
  /** 导航文案跟随当前应用语言。 */
  const zh = props.language === 'zh-CN';
  /** 会话入口支持 Option 点击创建新会话。 */
  const conversationLabel = zh ? '会话' : 'Conversations';
  const modifier = isMacOSPlatform() ? 'Option' : 'Alt';
  const conversationTitle = zh ? `按住 ${modifier} 点击可新建会话` : `${modifier}-click to start a conversation`;
  const installed = useOfficialWorkbench();
  const [order, setOrder] = useState(savedNavigationOrder);
  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem(expandedKey) === 'true';
    } catch {
      return false;
    }
  });
  const toggleLabel = expanded ? (zh ? '收起菜单' : 'Collapse menu') : zh ? '展开菜单' : 'Expand menu';
  function toggleMenu() {
    setExpanded(!expanded);
    try {
      localStorage.setItem(expandedKey, String(!expanded));
    } catch {
      /* 存储受限时只改变当前窗口。 */
    }
  }
  const local = props.project && !isManagedWorkspaceId(props.project.id);
  const active = props.activeNavTarget === 'projects' || props.activeNavTarget === 'conversations';
  const globalEntry = (id: 'messages' | 'plan' | 'schedule' | 'knowledge', label: string, icon: ReactNode): RailItem => ({
    id,
    label,
    icon,
    active: !props.gitOpen && props.activeNavTarget === id,
    open: () => {
      props.closeGit();
      props.onNavigate(id);
    },
  });
  const entries: RailItem[] = [
    {
      id: 'sessions',
      label: conversationLabel,
      tooltip: props.project ? conversationLabel + ' · ' + conversationTitle : conversationLabel,
      icon: <WorkspaceIcon name="chat" size={20} weight="duotone" />,
      active: !props.gitOpen && active && props.section === 'sessions',
      open: (alt) => {
        props.closeGit();
        if (alt && props.project) props.onCreateConversation();
        else props.onOpen('sessions');
      },
    },
    { ...globalEntry('messages', zh ? '消息助理' : 'Message assistant', <TrayIcon size={20} weight="duotone" />), badge: props.pendingMessages },
    globalEntry('plan', zh ? '计划' : 'Plan', <KanbanIcon size={20} weight="duotone" />),
    globalEntry('schedule', zh ? '日程' : 'Schedule', <CalendarDotsIcon size={20} weight="duotone" />),
    globalEntry('knowledge', zh ? '知识库' : 'Knowledge base', <BooksIcon size={20} weight="duotone" />),
  ];
  if (local)
    for (const item of installed.navigation ?? []) {
      if (item.placement !== 'left') continue;
      const git = item.surface === 'project.git';
      entries.push({
        id: 'plugin:' + item.id,
        label: item.surface === 'project.source' && !zh ? 'Source' : item.title,
        tooltip: item.surface === 'project.source' ? platformShortcutLabel(zh ? '源码（⌘3）' : 'Source (⌘3)') : undefined,
        icon: <WorkspaceIcon name={item.icon === 'git-branch' ? 'branch' : 'source'} size={20} weight="duotone" />,
        active: git ? props.gitOpen : !props.gitOpen && active && props.section === 'code',
        open: () => props.onOpen('code', git ? 'git' : 'source'),
      });
    }
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  entries.sort((a, b) => rank(a.id) - rank(b.id));
  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= entries.length || from === to) return;
    const next = arrayMove(
      entries.map((item) => item.id),
      from,
      to,
    );
    setOrder(next);
    try {
      localStorage.setItem(orderKey, JSON.stringify(next));
    } catch {
      /* 会话内仍保留排序。 */
    }
  };
  const initialized = useRef(false);
  const switching = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!installed.ready || !props.project) return;
    const switched = switching.current === props.project.id;
    if (initialized.current && !switched) return;
    initialized.current = true;
    switching.current = undefined;
    if (!local || !active || props.section !== 'sessions' || props.gitOpen) return;
    const first = entries[0];
    if (first && first.id !== 'sessions') first.open(false);
  }, [installed.ready, props.project, props.section, props.gitOpen, local, active, entries]);
  return (
    <>
      <header className="project-workspace-project-switcher" aria-label={props.project?.name ?? (zh ? '项目' : 'Projects')}>
        <div className="project-workspace-project-switcher-leading">
          <Button unstyled type="button" className="project-menu-toggle" aria-controls="project-navigation-menu" aria-label={toggleLabel} data-icon-tooltip={toggleLabel} aria-expanded={expanded} onClick={toggleMenu}>
            <SidebarSimpleIcon size={19} weight={expanded ? 'duotone' : 'regular'} aria-hidden="true" />
          </Button>
          {props.project ? (
            <OpenProjectSlots
              {...props}
              project={props.project}
              onSelectProject={(project) => {
                switching.current = project.id;
                props.closeGit();
                props.onSelectProject(project);
              }}
            />
          ) : (
            <Button variant="secondary" size="compact" onClick={props.onCreateProject} disabled={!props.canCreateProject}>
              <Plus size={18} aria-hidden="true" />
              {zh ? '创建新项目' : 'Create new project'}
            </Button>
          )}
        </div>
      </header>
      <nav id="project-navigation-menu" className="project-workspace-mode-rail" data-expanded={expanded} aria-label={zh ? '项目工作区' : 'Project workspace'} data-icon-tooltip-placement="right">
        {entries.map((item, index) => (
          <NavigationButton key={item.id} item={item} move={(offset) => move(index, index + offset)} hint={zh ? '拖动或按 ' + modifier + ' + ↑ / ↓ 排序' : 'Drag or use ' + modifier + ' + ↑ / ↓ to reorder'} />
        ))}
        <span className="project-workspace-mode-rail-spacer" aria-hidden="true" />
        <Button
          unstyled
          data-icon-tooltip={zh ? '自动化' : 'Automations'}
          type="button"
          className={props.activeNavTarget === 'automations' ? 'is-active' : ''}
          aria-label={zh ? '自动化' : 'Automations'}
          aria-current={props.activeNavTarget === 'automations' ? 'page' : undefined}
          onClick={() => props.onNavigate('automations')}
        >
          <span className="project-workspace-mode-icon" aria-hidden="true">
            <WorkspaceIcon name="automation" size={20} weight="duotone" />
          </span>
          <span className="project-workspace-mode-label">{zh ? '自动化' : 'Automations'}</span>
        </Button>
        <Button
          unstyled
          data-icon-tooltip={zh ? '扩展管理' : 'Extensions'}
          type="button"
          className={props.activeNavTarget === 'skills' ? 'is-active' : ''}
          aria-label={zh ? '扩展管理' : 'Extensions'}
          aria-current={props.activeNavTarget === 'skills' ? 'page' : undefined}
          onClick={() => props.onNavigate('skills')}
        >
          <span className="project-workspace-mode-icon" aria-hidden="true">
            <WorkspaceIcon name="extensions" size={20} weight="duotone" />
          </span>
          <span className="project-workspace-mode-label">{zh ? '扩展管理' : 'Extensions'}</span>
        </Button>
        {/* 数字员工使用人物头像线框，并在全局导航中紧邻数字团队上方。 */}
        <Button
          unstyled
          data-icon-tooltip={zh ? '数字员工' : 'Digital employees'}
          type="button"
          className={props.activeNavTarget === 'digital-employees' ? 'is-active' : ''}
          aria-label={zh ? '数字员工' : 'Digital employees'}
          aria-current={props.activeNavTarget === 'digital-employees' ? 'page' : undefined}
          onClick={() => props.onNavigate('digital-employees')}
        >
          <span className="project-workspace-mode-icon" aria-hidden="true">
            <WorkspaceIcon name="employee" size={20} weight="duotone" />
          </span>
          <span className="project-workspace-mode-label">{zh ? '数字员工' : 'Digital employees'}</span>
        </Button>
        <Button
          unstyled
          data-icon-tooltip={zh ? '数字团队' : 'Digital teams'}
          type="button"
          className={props.activeNavTarget === 'digital-teams' ? 'is-active' : ''}
          aria-label={zh ? '数字团队' : 'Digital teams'}
          aria-current={props.activeNavTarget === 'digital-teams' ? 'page' : undefined}
          onClick={() => props.onNavigate('digital-teams')}
        >
          <span className="project-workspace-mode-icon" aria-hidden="true">
            <WorkspaceIcon name="users" size={20} weight="duotone" />
          </span>
          <span className="project-workspace-mode-label">{zh ? '数字团队' : 'Digital teams'}</span>
        </Button>
        <Button
          unstyled
          data-icon-tooltip={zh ? '设置' : 'Settings'}
          type="button"
          className={props.activeNavTarget === 'settings' ? 'is-active' : ''}
          aria-label={zh ? '设置' : 'Settings'}
          aria-current={props.activeNavTarget === 'settings' ? 'page' : undefined}
          onClick={() => props.onNavigate('settings')}
        >
          <span className="project-workspace-mode-icon" aria-hidden="true">
            <GearSix size={20} weight="duotone" />
          </span>
          <span className="project-workspace-mode-label">{zh ? '设置' : 'Settings'}</span>
        </Button>
      </nav>
    </>
  );
}

/** 项目会话列表的开合时序，时长单位为毫秒。 */
const projectConversationHeightMotion = { enterMs: 280, exitMs: 220, easing: 'cubic-bezier(0.2, 0, 0.2, 1)' };

/** 项目导航保留状态筛选与标题关键词搜索，会话始终平铺。 */
export function SidebarNav(props: {
  activeNavTarget: WorkspaceViewId;
  activeProjectId?: string;
  activeProjectSection: ProjectWorkspaceSection;
  activeProjectCodeMode: ProjectCodeWorkspaceMode;
  projects: ProjectRecord[];
  pinnedProjectIds: string[];
  collapsedProjectIds: string[];
  /** 启动时已加载的持久漏斗偏好，不依赖项目列表就绪。 */
  conversationFilters?: SidebarConversationFilters;
  /** 用户操作与旧偏好接收共用本机设置保存入口。 */
  onConversationFiltersChange: (filters: SidebarConversationFilters) => void;
  conversationGroups: ProjectConversationGroup[];
  selectedConversationId?: string | null;
  conversationStates: Record<string, ConversationTreeRuntimeState>;
  automaticUpdateIndicator: AutomaticUpdateIndicatorState | null;
  appLanguage: AppLanguage;
  appearance: AppShellSettings['appearance'];
  canCreateProject: boolean;
  createProjectBusy: boolean;
  onCreateProject: () => void;
  onCreateConversation: () => void;
  /** 项目侧栏按用户发言关键词检索当前项目。 */
  onOpenMessageSearch: () => void;
  onSelectConversation: (conversation: NativeConversationChoice) => void;
  /** 经过会话行时优先在后台准备其可读首屏。 */
  onPrepareConversation?: (conversationId: string) => void;
  /** 客户端就绪时可归档已保存的会话。 */
  onBatchConversations?: (items: readonly NativeConversationChoice[], action: 'archive' | 'delete') => Promise<void>;
  onArchiveConversation?: (conversation: NativeConversationChoice) => Promise<void>;
  /** 在需求分组头直接发起该需求的新会话。 */
  onStartWorkItemConversation?: (workItemId: string) => void;
  /** 会话行使用既有任务完成流程。 */
  onCompleteTask?: (taskId: string) => Promise<void>;
  /** 只在真实会话客户端就绪时提供重命名能力。 */
  onRenameConversation?: (conversation: NativeConversationChoice, title: string) => Promise<void>;
  /** 调整会话所属需求或移出需求。 */
  onAssignWorkItem?: (conversation: NativeConversationChoice, workItemId: string | null) => Promise<void>;
  /** 切换会话所属项目。 */
  onMoveConversationToProject?: (conversation: NativeConversationChoice, projectId: string) => Promise<void>;
  /** 只在真实会话客户端就绪时提供彻底删除能力。 */
  onDeleteConversation?: (conversation: NativeConversationChoice) => Promise<void>;
  onOpenAutomaticUpdate: () => void;
  onOpenProjectSection: (project: ProjectRecord, section: ProjectWorkspaceSection, codeMode?: ProjectCodeWorkspaceMode) => void;
  onTogglePinnedProject: (projectId: string) => void;
  onToggleProjectCollapsed: (projectId: string) => void;
  onRevealProjectInFinder: (projectPath: string) => Promise<void>;
  onRenameProject: (projectId: string, displayName: string) => Promise<void>;
  onConfirmProjectDelete: (projectId: string) => void;
}) {
  /** 项目右键菜单同一时刻只显示一项，退出动画由 MotionPresence 处理。 */
  const [projectContextMenu, setProjectContextMenu] = useState<{ projectId: string; position: { left: number; top: number } } | null>(null);
  /** 分组收起不改变每个项目原有的展开偏好。 */
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  /** 组级开关和内容保持唯一的无障碍关联。 */
  const projectsListId = useId();
  /** 已保存的数据库设置优先；旧缓存只作为首次接收来源。 */
  const [legacyConversationFilters] = useState(readLegacySidebarConversationFilters);
  /** 漏斗继续由工作台的持久设置直接控制。 */
  const conversationFilters = props.conversationFilters ?? legacyConversationFilters ?? normalizeSidebarConversationFilters(undefined);
  useEffect(() => {
    if (props.conversationFilters !== undefined || !legacyConversationFilters) return;
    props.onConversationFiltersChange(legacyConversationFilters);
  }, [props.conversationFilters, props.onConversationFiltersChange, legacyConversationFilters]);
  /** 筛选和显示共用同一份持久偏好，避免分别恢复时出现中间态。 */
  const { conversationStatusFilters, hideEmptyFilteredProjects, latestConversationOnly } = conversationFilters;
  /** 只提交本次漏斗修改，异步目录刷新不会写回默认值。 */
  function updateConversationFilters(patch: Partial<SidebarConversationFilters>): void {
    /** 合并本次修改，保留同一漏斗内未修改的选项。 */
    const next = { ...conversationFilters, ...patch };
    props.onConversationFiltersChange(next);
  }
  const [visibleConversationCountByProject, setVisibleConversationCountByProject] = useState<Record<string, number>>({});
  /** 会话标题关键词只影响当前侧栏筛选，不写入持久设置。 */
  const [conversationSearchQuery, setConversationSearchQuery] = useState('');
  const [projectRenameTarget, setProjectRenameTarget] = useState<ProjectRecord | undefined>();
  const [projectRenameDraft, setProjectRenameDraft] = useState('');
  const [projectRenameBusy, setProjectRenameBusy] = useState(false);
  const [projectRenameError, setProjectRenameError] = useState<string | undefined>();
  /** 项目右键菜单关闭及重命名结束后返回名称行。 */
  const projectMenuAnchorRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const previousActiveProjectIdRef = useRef(props.activeProjectId);
  /** 滚动结束后隐藏滑块；计时器不参与列表渲染。 */
  const sidebarScrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** 只在实际滚动后短暂显示，滚轮、键盘与拖动共用同一入口。 */
  function handleSidebarScroll(event: UIEvent<HTMLElement>): void {
    /** 固定本次滚动容器，异步回调不持有事件对象。 */
    const list = event.currentTarget;
    clearTimeout(sidebarScrollIdleTimerRef.current);
    list.dataset.scrolling = 'true';
    sidebarScrollIdleTimerRef.current = setTimeout(() => {
      delete list.dataset.scrolling;
    }, 1000);
  }
  useEffect(() => {
    if (previousActiveProjectIdRef.current === props.activeProjectId) return;
    previousActiveProjectIdRef.current = props.activeProjectId;
    setVisibleConversationCountByProject({});
    setConversationSearchQuery('');
  }, [props.activeProjectId]);
  useEffect(() => {
    return () => {
      clearTimeout(sidebarScrollIdleTimerRef.current);
    };
  }, []);
  /** 整行切换项目展开偏好，收起时同时重置会话分页。 */
  const toggleProjectCollapsed = (projectId: string, expanded: boolean) => {
    if (expanded) {
      setVisibleConversationCountByProject((current) => {
        if (current[projectId] === undefined) return current;
        const next = { ...current };
        delete next[projectId];
        return next;
      });
    }
    props.onToggleProjectCollapsed(projectId);
  };
  /** 只关闭业务状态，焦点返回和退出动画均沿用共用菜单。 */
  const closeProjectContextMenu = () => setProjectContextMenu(null);
  /** 右键和键盘共用项目菜单，焦点与窗口边界由 MenuSurface 处理。 */
  const openProjectContextMenu = (projectId: string, position: { left: number; top: number }) => {
    projectMenuAnchorRefs.current.get(projectId)?.focus({ preventScroll: true });
    setProjectContextMenu({ projectId, position });
  };
  const copy = getLanguageCopy(props.appLanguage).sidebar;
  const zh = props.appLanguage === 'zh-CN';
  const showConversationNavigation = (props.activeNavTarget === 'projects' || props.activeNavTarget === 'conversations') && props.activeProjectSection === 'sessions';
  const scopeToCurrentProject = showConversationNavigation && Boolean(props.activeProjectId);
  /** 紧凑会话侧栏跟随顶部选中的项目。 */
  const scopedConversationGroups = scopeToCurrentProject ? props.conversationGroups.filter((group) => group.projectId === props.activeProjectId) : props.conversationGroups;
  const contextTitle =
    props.activeNavTarget === 'messages'
      ? zh
        ? '消息助理'
        : 'Message assistant'
      : props.activeNavTarget === 'schedule'
        ? zh
          ? '日程'
          : 'Schedule'
        : props.activeNavTarget === 'plan'
          ? zh
            ? '计划'
            : 'Plan'
          : props.activeNavTarget === 'automations'
            ? zh
              ? '自动化'
              : 'Automations'
            : props.activeNavTarget === 'skills'
              ? copy.skills
              : props.activeNavTarget === 'digital-employees'
                ? zh
                  ? '数字员工'
                  : 'Digital employees'
                : props.activeNavTarget === 'digital-teams'
                  ? zh
                    ? '数字团队'
                    : 'Digital teams'
                  : props.activeProjectSection === 'tasks'
                    ? zh
                      ? '任务'
                      : 'Tasks'
                    : props.activeProjectSection === 'code'
                      ? props.activeProjectCodeMode === 'git'
                        ? 'Git'
                        : zh
                          ? '源码'
                          : 'Source'
                      : zh
                        ? '会话'
                        : 'Conversations';
  const openProjectRenameDialog = (project: ProjectRecord) => {
    closeProjectContextMenu();
    setProjectRenameTarget(project);
    setProjectRenameDraft(project.name);
    setProjectRenameError(undefined);
  };
  const closeProjectRenameDialog = () => {
    if (projectRenameBusy) return;
    const projectId = projectRenameTarget?.id;
    setProjectRenameTarget(undefined);
    setProjectRenameDraft('');
    setProjectRenameError(undefined);
    if (projectId) window.requestAnimationFrame(() => projectMenuAnchorRefs.current.get(projectId)?.focus());
  };
  const submitProjectRename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!projectRenameTarget || projectRenameBusy) return;
    const displayName = projectRenameDraft.trim();
    if (!displayName) {
      setProjectRenameError(copy.renameRequired);
      return;
    }
    setProjectRenameBusy(true);
    setProjectRenameError(undefined);
    try {
      await props.onRenameProject(projectRenameTarget.id, displayName);
      const projectId = projectRenameTarget.id;
      setProjectRenameTarget(undefined);
      setProjectRenameDraft('');
      window.requestAnimationFrame(() => projectMenuAnchorRefs.current.get(projectId)?.focus());
    } catch (error) {
      setProjectRenameError(errorToLocalUiMessage(error, props.appLanguage));
    } finally {
      setProjectRenameBusy(false);
    }
  };
  /** 会话运行状态与其他会话分区展示；清除选择不属于可选值。 */
  const statusFilterOptions = [
    ...sidebarConversationRunStatusGroups.map(({ value }) => ({ value: `run:${value}`, label: copy.conversationRunStatusGroups[value], group: copy.conversationStatusFilterGroup })),
    { value: 'project', label: copy.projectConversationsOnly, group: copy.otherConversationFilterGroup },
  ];
  /** 忽略旧偏好中已移除的任务状态筛选项；未选择状态时显示全部会话。 */
  const activeStatusFilters = conversationStatusFilters.filter((value) => statusFilterOptions.some((option) => option.value === value));
  /** 任意维度已选择时，漏斗与清除操作同步显示已筛选。 */
  const hasStatusFilter = activeStatusFilters.length > 0;
  /** 仅看无关联任务会话时隐藏归属任务的会话。 */
  const hasProjectOnlyFilter = activeStatusFilters.includes('project');
  /** 运行状态独立多选，再与其他会话筛选取交集。 */
  const activeRunStatusFilters = activeStatusFilters.filter((value) => value.startsWith('run:'));
  /** 从当前权威投影派生所属分组，连接、等待等细分状态更新无需额外同步。 */
  function matchesConversationRunStatus(conversation: NativeConversationChoice): boolean {
    return (
      activeRunStatusFilters.length === 0 || activeRunStatusFilters.includes(`run:${sidebarConversationRunStatusGroup(taskRunStatusFromConversationTreeState(resolveConversationTreeRuntimeState(conversation, props.conversationStates)))}`)
    );
  }
  /** 关键词按界面展示的会话标题匹配，忽略大小写与首尾空白。 */
  const normalizedConversationSearch = conversationSearchQuery.trim().toLocaleLowerCase();
  const hasKeywordFilter = normalizedConversationSearch.length > 0;
  function matchesConversationKeyword(conversation: NativeConversationChoice, taskTitle?: string | null): boolean {
    return !hasKeywordFilter || conversationDisplayTitle(conversation.title, taskTitle, props.appLanguage).toLocaleLowerCase().includes(normalizedConversationSearch);
  }
  /** 状态筛选或同任务去重生效时，漏斗和空项目选项都反映当前筛选。 */
  const hasActiveConversationFilters = hasStatusFilter || hasKeywordFilter;
  const hasConversationFilter = hasActiveConversationFilters || latestConversationOnly;
  /** 已选状态只出现在漏斗悬停提示中，不额外占用侧栏空间。 */
  const statusFilterLabel = hasStatusFilter
    ? statusFilterOptions
        .filter((option) => activeStatusFilters.includes(option.value))
        .map((option) => option.label)
        .join(props.appLanguage === 'zh-CN' ? '、' : ', ')
    : copy.allConversations;
  /** 上游已按用户发起时间倒序；先取每个任务首条，再筛选运行状态和分页，避免旧会话重新出现。 */
  const filteredConversationGroups = scopedConversationGroups.map((group) => {
    return {
      ...group,
      conversations: group.conversations?.filter((conversation) => matchesConversationRunStatus(conversation) && matchesConversationKeyword(conversation)),
      tasks: (hasProjectOnlyFilter ? [] : group.tasks).map((task) => {
        const keywordMatches = task.conversations.filter((conversation) => matchesConversationKeyword(conversation, task.taskTitle));
        return {
          ...task,
          conversations: (latestConversationOnly ? keywordMatches.slice(0, 1) : keywordMatches).filter((conversation) => matchesConversationRunStatus(conversation)),
        };
      }),
    };
  });
  /** 空项目是否隐藏由独立显示选项决定；全部模式仍保留空项目。 */
  const visibleProjects = props.projects.filter((project) => {
    /** 列表与漏斗共用已筛选的数据，不能由被筛掉的会话撑起空项目。 */
    const group = filteredConversationGroups.find((candidate) => candidate.projectId === project.id);
    /** 项目直属会话与符合状态的任务会话。 */
    const conversations = [...(group?.conversations ?? []), ...(group?.tasks.flatMap((task) => task.conversations) ?? [])];
    return !(showConversationNavigation && hasConversationFilter && hideEmptyFilteredProjects && conversations.length === 0);
  });
  const enteringProjectIds = useNewItemMotionIds(props.projects.map((project) => project.id));
  /** macOS 的窗口按钮覆盖应用内容，Windows 的系统标题栏在内容区之外。 */
  const hasTrafficLights = isMacOSPlatform();
  /** 紧凑布局侧栏从隐藏标题栏下方的安全区开始。 */
  const titlebarProtectedSidebarStyle = {
    '--astra-hidden-titlebar-safe-top': '8px',
    '--astra-traffic-light-no-content-zone': hasTrafficLights ? '44px' : '0px',
    '--astra-sidebar-brand-inset': hasTrafficLights ? '84px' : '14px',
    paddingBlockStart: 'var(--astra-hidden-titlebar-safe-top, 44px)',
    paddingTop: 'var(--astra-hidden-titlebar-safe-top, 44px)',
  } as CSSProperties;
  const projectMenuPortalHost = typeof document === 'undefined' ? undefined : (document.querySelector<HTMLElement>('.macos-ai-app.astra-shell') ?? undefined);

  function clearStatusFilters() {
    updateConversationFilters({ conversationStatusFilters: [] });
    setConversationSearchQuery('');
    setVisibleConversationCountByProject({});
  }

  const conversationFilter = (
    <AstraSelect
      ariaLabel={copy.filterConversationsByTaskStatus}
      value={activeStatusFilters[0] ?? statusFilterOptions[0]!.value}
      selectedValues={activeStatusFilters}
      options={statusFilterOptions}
      onChange={(value) => {
        updateConversationFilters({ conversationStatusFilters: activeStatusFilters.includes(value) ? activeStatusFilters.filter((status) => status !== value) : [...activeStatusFilters, value] });
        setVisibleConversationCountByProject({});
      }}
      triggerIcon={<Funnel aria-hidden="true" weight={hasConversationFilter ? 'fill' : 'regular'} />}
      triggerClassName={`project-conversation-filter-button${hasConversationFilter ? ' is-filtered' : ''}`}
      triggerTooltip={
        hasConversationFilter
          ? [copy.conversationFilterTitle, statusFilterLabel, hasKeywordFilter && `${zh ? '搜索：' : 'Search: '}${conversationSearchQuery.trim()}`, latestConversationOnly && copy.latestConversationOnly].filter(Boolean).join(' · ')
          : copy.conversationFilterTitle
      }
      searchable={false}
      hideSelectedLabel
      popoverClassName="project-conversation-filter-popover"
      popoverMinWidth={248}
      header={
        <>
          <span className="project-conversation-filter-heading">
            <span>{copy.conversationFilterTitle}</span>
            <Button unstyled type="button" className="project-conversation-filter-clear" disabled={!hasActiveConversationFilters} onClick={clearStatusFilters}>
              {copy.clearConversationSelection}
            </Button>
          </span>
          <label className="astra-select-search-row project-conversation-filter-search-row">
            <span className="astra-select-search-icon" aria-hidden="true" />
            <input
              className="astra-select-search-input"
              type="search"
              value={conversationSearchQuery}
              aria-label={copy.searchConversationTitles}
              placeholder={copy.searchConversationTitles}
              onChange={(event) => {
                setConversationSearchQuery(event.currentTarget.value);
                setVisibleConversationCountByProject({});
              }}
            />
          </label>
        </>
      }
      footer={
        <>
          {!scopeToCurrentProject ? (
            <label className="project-conversation-filter-display" data-icon-tooltip={copy.hideEmptyFilteredProjects}>
              <span>{copy.hideEmptyFilteredProjectsLabel}</span>
              <span className="settings-switch-state">
                <input
                  className="native-switch-input"
                  type="checkbox"
                  role="switch"
                  aria-label={copy.hideEmptyFilteredProjects}
                  checked={hideEmptyFilteredProjects}
                  onChange={(event) => updateConversationFilters({ hideEmptyFilteredProjects: event.currentTarget.checked })}
                />
                <span className="native-switch-track" aria-hidden="true" />
              </span>
            </label>
          ) : null}
          <label className="project-conversation-filter-display">
            <span>{copy.latestConversationOnly}</span>
            <span className="settings-switch-state">
              <input
                className="native-switch-input"
                type="checkbox"
                role="switch"
                aria-label={copy.latestConversationOnly}
                checked={latestConversationOnly}
                onChange={(event) => {
                  updateConversationFilters({ latestConversationOnly: event.currentTarget.checked });
                  setVisibleConversationCountByProject({});
                }}
              />
              <span className="native-switch-track" aria-hidden="true" />
            </span>
          </label>
        </>
      }
      size="compact"
    />
  );
  function renderConversationGroup(group: ProjectConversationGroup) {
    return (
      <ProjectConversationTree
        key={group.projectId}
        groups={[group.projectId === temporaryWorkspaceId ? { ...group, projectName: copy.withoutProject } : group]}
        workItemGroups={props.conversationGroups}
        selectedConversationId={props.selectedConversationId}
        conversationStates={props.conversationStates}
        onSelectConversation={props.onSelectConversation}
        onPrepareConversation={props.onPrepareConversation}
        onStartWorkItemConversation={props.onStartWorkItemConversation}
        onBatchConversations={props.onBatchConversations}
        onArchiveConversation={props.onArchiveConversation}
        onCompleteTask={props.onCompleteTask}
        onRenameConversation={props.onRenameConversation}
        onAssignWorkItem={props.onAssignWorkItem}
        onMoveConversationToProject={props.onMoveConversationToProject}
        projects={props.projects.filter((project) => !isManagedWorkspaceId(project.id)).map((project) => ({ projectId: project.id, name: project.name, localPath: project.localPath }))}
        onDeleteConversation={props.onDeleteConversation}
        language={props.appLanguage}
        appearance={props.appearance}
        compactProjectLabel
        query={conversationSearchQuery}
        showEmptyState={scopeToCurrentProject}
        emptyState={
          scopeToCurrentProject && hasActiveConversationFilters ? (
            <>
              <span role="status">{copy.noConversationMatches}</span>
              <Button unstyled type="button" onClick={clearStatusFilters}>
                {copy.clearConversationSelection}
              </Button>
            </>
          ) : scopeToCurrentProject ? (
            <>
              <ChatCircleDots size={25} weight="duotone" aria-hidden="true" />
              <span>{zh ? '暂无对话记录' : 'No conversations yet'}</span>
            </>
          ) : undefined
        }
        visibleConversationCount={scopeToCurrentProject ? undefined : (visibleConversationCountByProject[group.projectId] ?? defaultVisibleConversationCount)}
        onShowMore={
          scopeToCurrentProject
            ? undefined
            : () =>
                setVisibleConversationCountByProject((current) => ({
                  ...current,
                  [group.projectId]: (current[group.projectId] ?? defaultVisibleConversationCount) + additionalVisibleConversationCount,
                }))
        }
      />
    );
  }

  return (
    <aside className="astra-sidebar ai-sidebar project-first-sidebar astra-titlebar-protected-source-list" aria-label={copy.ariaLabel} style={titlebarProtectedSidebarStyle}>
      <div className="project-window-control-reserved-space" aria-hidden="true" />
      <nav
        className="project-quick-actions codex-source-list-quick-actions project-context-actions"
        aria-label={props.activeNavTarget === 'knowledge' ? (zh ? '知识库' : 'Knowledge base') : contextTitle}
        data-compact-conversations={scopeToCurrentProject || undefined}
      >
        {showConversationNavigation ? (
          <Button unstyled type="button" className="project-quick-action" onClick={props.onCreateConversation} disabled={props.createProjectBusy}>
            <span className="project-quick-action-icon" aria-hidden="true">
              <NotePencilIcon size={18} aria-hidden="true" />
            </span>
            <span className="project-quick-action-label">{copy.newChat}</span>
          </Button>
        ) : null}
        {scopeToCurrentProject ? (
          <span className="project-sidebar-heading-actions">
            {conversationFilter}
            <Button unstyled type="button" className="project-conversation-search-button" aria-label={copy.searchMyMessages} data-icon-tooltip={copy.searchMyMessages} aria-haspopup="dialog" onClick={props.onOpenMessageSearch}>
              <WorkspaceIcon name="search" size={18} />
            </Button>
          </span>
        ) : null}
      </nav>
      {scopeToCurrentProject ? (
        <div className="project-sidebar-list project-sidebar-conversations project-sidebar-conversations-flat" onScroll={handleSidebarScroll}>
          {filteredConversationGroups[0] ? renderConversationGroup(filteredConversationGroups[0]) : null}
        </div>
      ) : (
        /* 项目分组保留新建入口，空列表也可直接创建项目。 */
        <section className="project-sidebar-list astra-source-list" role="navigation" data-source-list-keyboard="vertical" aria-label={copy.projectListLabel} onKeyDown={handleSourceListKeyboardNavigation} onScroll={handleSidebarScroll}>
          {/* 整栏切换分组，筛选和新建作为独立按钮覆盖在右侧。 */}
          <div className="project-quick-actions codex-source-list-quick-actions project-sidebar-group-header">
            <Button
              unstyled
              type="button"
              className="project-quick-action project-sidebar-group-toggle"
              aria-label={copy.projects}
              aria-expanded={projectsExpanded}
              aria-controls={projectsListId}
              onClick={() => setProjectsExpanded((value) => !value)}
            >
              <span className="project-quick-action-icon" aria-hidden="true">
                <WorkspaceIcon name="folders" />
              </span>
              <span className="project-quick-action-label">{copy.projects}</span>
            </Button>
            <span className="project-sidebar-heading-actions">
              {showConversationNavigation ? conversationFilter : null}
              <Button
                unstyled
                type="button"
                className="project-add-button"
                aria-label={copy.addProject}
                data-icon-tooltip={copy.addProject}
                onClick={props.onCreateProject}
                disabled={!props.canCreateProject}
                {...controlBusyProps(props.createProjectBusy)}
              >
                <Plus aria-hidden="true" weight="regular" />
              </Button>
            </span>
          </div>
          <Collapsible open={projectsExpanded} id={projectsListId}>
            {visibleProjects.length === 0 ? (
              <p className="project-search-empty-row" role="status">
                {hasConversationFilter ? copy.noConversationMatches : copy.noProjectMatches}
              </p>
            ) : (
              visibleProjects.map((project) => {
                /** 固定工作区身份用于识别未归入用户项目的会话。 */
                const managed = isManagedWorkspaceId(project.id);
                /** 侧栏标题和读屏名称共用当前语言的分组名称。 */
                const projectLabel = project.id === temporaryWorkspaceId ? copy.withoutProject : project.name;
                const isActiveProject =
                  project.id === props.activeProjectId &&
                  props.activeNavTarget !== 'settings' &&
                  props.activeNavTarget !== 'skills' &&
                  props.activeNavTarget !== 'digital-employees' &&
                  props.activeNavTarget !== 'digital-teams' &&
                  props.activeNavTarget !== 'plan' &&
                  props.activeNavTarget !== 'messages' &&
                  props.activeNavTarget !== 'schedule' &&
                  props.activeNavTarget !== 'knowledge' &&
                  props.activeNavTarget !== 'automations';
                const pinned = props.pinnedProjectIds.includes(project.id);
                const expanded = !props.collapsedProjectIds.includes(project.id);
                /** 保留关闭动画的视觉表面，输入入口只取当前业务菜单。 */
                const menuOpen = projectContextMenu?.projectId === project.id;
                const menuPosition = menuOpen ? projectContextMenu.position : undefined;
                const conversationGroup = filteredConversationGroups.find((group) => group.projectId === project.id);
                /** 每个项目的整行按钮与会话区域使用同一稳定关联。 */
                const projectConversationsId = `${projectsListId}-${project.id}`;
                const projectMorePopover =
                  menuOpen && menuPosition ? (
                    <MenuSurface
                      onClose={() => closeProjectContextMenu()}
                      id={`project-more-menu-${project.id}`}
                      className="astra-context-menu project-more-popover"
                      aria-label={`${project.name} ${copy.moreProjectActionsPrefix}`}
                      style={{ left: menuPosition.left, top: menuPosition.top }}
                    >
                      {/* 项目菜单提升到应用壳层，位置由右键或键盘触发行决定，避免被侧栏滚动容器横向裁剪。 */}
                      {showConversationNavigation ? (
                        <Button
                          unstyled
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            closeProjectContextMenu();
                            return props.onOpenProjectSection(project, 'sessions');
                          }}
                        >
                          <WorkspaceTasksIcon weight="regular" aria-hidden="true" />
                          <span>{copy.openProjectTasks}</span>
                        </Button>
                      ) : null}
                      <Button
                        unstyled
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          props.onTogglePinnedProject(project.id);
                          closeProjectContextMenu();
                        }}
                      >
                        {pinned ? <PushPinSlash weight="regular" aria-hidden="true" /> : <PushPin weight="regular" aria-hidden="true" />}
                        <span>{pinned ? copy.unpinProject : copy.pinProject}</span>
                      </Button>
                      <Button
                        unstyled
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          closeProjectContextMenu();
                          return props.onRevealProjectInFinder(project.localPath).catch(() => undefined);
                        }}
                      >
                        <FolderOpen weight="regular" aria-hidden="true" />
                        <span>{copy.revealProjectInFinder}</span>
                      </Button>
                      <Button unstyled type="button" role="menuitem" onClick={() => openProjectRenameDialog(project)}>
                        <PencilSimple weight="regular" aria-hidden="true" />
                        <span>{copy.renameProject}</span>
                      </Button>
                      <hr />
                      <ConfirmPopconfirm
                        title={zh ? `删除项目“${project.name}”？` : `Delete project “${project.name}”?`}
                        description={copy.deleteProjectHint}
                        okText={copy.deleteProject}
                        cancelText={zh ? '取消' : 'Cancel'}
                        onConfirm={() => {
                          props.onConfirmProjectDelete(project.id);
                          closeProjectContextMenu();
                        }}
                      >
                        <Button unstyled type="button" role="menuitem" className="project-menu-confirm-remove-action" data-danger>
                          <Trash aria-hidden="true" />
                          <span>{copy.deleteProject}</span>
                        </Button>
                      </ConfirmPopconfirm>
                    </MenuSurface>
                  ) : null;
                return (
                  <section
                    className="project-sidebar-item"
                    key={project.id}
                    aria-label={managed ? projectLabel : `${copy.projects}${copy.labelSeparator}${projectLabel}`}
                    data-motion-surface="list-item"
                    data-motion-state={enteringProjectIds.has(project.id) ? 'entering' : undefined}
                  >
                    <SourceListRow
                      rowProps={{
                        ref: (row) => {
                          /** 菜单关闭后返回整行按钮，继续支持键盘展开与收起。 */
                          const anchor = row?.querySelector<HTMLButtonElement>('.astra-source-list-row-main');
                          if (anchor) projectMenuAnchorRefs.current.set(project.id, anchor);
                          else projectMenuAnchorRefs.current.delete(project.id);
                        },
                        onContextMenu: (event) => {
                          if (managed) return;
                          event.preventDefault();
                          event.stopPropagation();
                          /** 整行的右边缘作为锚点，不遮挡项目名称。 */
                          const rect = event.currentTarget.getBoundingClientRect();
                          openProjectContextMenu(project.id, { left: rect.right + 6, top: rect.top });
                        },
                        onKeyDown: (event) => {
                          // 标准菜单键可替代右键；普通方向键仍由项目列表处理。
                          if (managed || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
                          event.preventDefault();
                          event.stopPropagation();
                          /** 键盘与右键在整行右侧的同一位置打开。 */
                          const rect = event.currentTarget.getBoundingClientRect();
                          openProjectContextMenu(project.id, { left: rect.right + 6, top: rect.top });
                        },
                      }}
                      level="root"
                      surface="fill"
                      expanded={showConversationNavigation ? expanded : undefined}
                      icon={<WorkspaceIcon name="folder" className="native-folder-icon astra-avatar-token" />}
                      label={<strong>{projectLabel}</strong>}
                      buttonProps={{
                        type: 'button',
                        tabIndex: isActiveProject ? 0 : -1,
                        'data-source-list-item': 'true',
                        'aria-label': managed ? projectLabel : `${zh ? '项目' : 'Project'}${copy.labelSeparator}${projectLabel}`,
                        'aria-current': isActiveProject ? 'true' : undefined,
                        'aria-haspopup': managed ? undefined : 'menu',
                        'aria-controls': showConversationNavigation ? projectConversationsId : menuOpen ? `project-more-menu-${project.id}` : undefined,
                        // 有会话子级的布局整行切换展开；纯项目导航布局继续进入项目。
                        onClick: () => {
                          if (showConversationNavigation) toggleProjectCollapsed(project.id, expanded);
                          else props.onOpenProjectSection(project, 'sessions');
                        },
                      }}
                      actions={managed ? undefined : projectMenuPortalHost ? createPortal(<MotionPresence>{projectMorePopover}</MotionPresence>, projectMenuPortalHost) : <MotionPresence>{projectMorePopover}</MotionPresence>}
                    />
                    {showConversationNavigation ? (
                      <Collapsible open={expanded} id={projectConversationsId} animateHeight heightMotionTiming={projectConversationHeightMotion}>
                        <div className="project-sidebar-conversations">{conversationGroup ? renderConversationGroup(conversationGroup) : null}</div>
                      </Collapsible>
                    ) : null}
                  </section>
                );
              })
            )}
          </Collapsible>
        </section>
      )}

      <footer className="project-sidebar-footer">
        <AutomaticUpdateIndicatorButton state={props.automaticUpdateIndicator} language={props.appLanguage} onOpen={props.onOpenAutomaticUpdate} />
        {/* 无项目时由底部提供全局入口。 */}
      </footer>
      <MotionPresence>
        {projectRenameTarget ? (
          <ProjectRenameDialog
            project={projectRenameTarget}
            draft={projectRenameDraft}
            busy={projectRenameBusy}
            error={projectRenameError}
            copy={copy}
            onDraftChange={(draft) => {
              setProjectRenameDraft(draft);
              if (projectRenameError) setProjectRenameError(undefined);
            }}
            onClose={closeProjectRenameDialog}
            onSubmit={(event) => submitProjectRename(event)}
          />
        ) : null}
      </MotionPresence>
    </aside>
  );
}

/** 侧栏只展示可用更新和处理进度；失败详情留在更新窗口，避免持续打扰工作。 */
export function AutomaticUpdateIndicatorButton(props: { state: AutomaticUpdateIndicatorState | null; language: AppLanguage; onOpen: () => void }) {
  if (!props.state || props.state.phase === 'idle' || props.state.phase === 'failed') return null;
  const zh = props.language === 'zh-CN';
  const version = props.state.latestVersion ?? props.state.currentVersion;
  const progress = props.state.progress === undefined ? null : `${Math.min(100, Math.floor(Math.max(0, props.state.progress) * 100))}%`;
  const label =
    props.state.phase === 'installing'
      ? zh
        ? `正在安装 Astra ${version}…`
        : `Installing Astra ${version}…`
      : props.state.phase === 'ready'
        ? zh
          ? `Astra ${version} 等待重启`
          : `Astra ${version} ready to restart`
        : props.state.phase === 'downloaded'
          ? zh
            ? `Astra ${version} 等待手动安装`
            : `Astra ${version} ready for manual installation`
          : props.state.phase === 'manual'
            ? zh
              ? `Astra ${version} · 下载新版`
              : `Astra ${version} · Download new version`
            : props.state.phase === 'retrying'
              ? zh
                ? `Astra ${version} 等待重试`
                : `Astra ${version} waiting to retry`
              : props.state.phase === 'preparing'
                ? zh
                  ? `正在下载 Astra ${version}${progress ? ` · ${progress}` : ''}`
                  : `Downloading Astra ${version}${progress ? ` · ${progress}` : ''}`
                : zh
                  ? `Astra ${version} 可用`
                  : `Astra ${version} available`;
  const icon =
    props.state.phase === 'installing' || props.state.phase === 'preparing' || props.state.phase === 'retrying' ? (
      <SpinnerGap className="automatic-update-indicator-spinner" aria-hidden="true" />
    ) : props.state.phase === 'ready' || props.state.phase === 'downloaded' ? (
      <CheckCircle aria-hidden="true" weight="fill" />
    ) : (
      <DownloadSimple aria-hidden="true" />
    );
  const actionHint = zh ? '点击查看更新日志' : 'View release notes';
  return (
    <section className="automatic-update-indicator" data-phase={props.state.phase} aria-live="polite" aria-atomic="true">
      <Button unstyled type="button" data-icon-tooltip={`${props.state.detail} ${actionHint}`} aria-label={zh ? `${label}。${props.state.detail} ${actionHint}` : `${label}. ${props.state.detail} ${actionHint}`} onClick={props.onOpen}>
        <span className="automatic-update-indicator-icon" aria-hidden="true">
          {icon}
        </span>
        <span>{label}</span>
      </Button>
    </section>
  );
}

export function InlineRecoveryPrompt(props: { title: string; body: string; actions: InlineRecoveryAction[]; className?: string }) {
  return (
    <section className={`project-inline-recovery-row ${props.className ?? ''}`} aria-label={props.title}>
      <span className="project-inline-recovery-copy">
        <strong>{props.title}</strong>
        {props.body ? <small>{props.body}</small> : null}
      </span>
      {props.actions.length > 0 ? (
        <span className="project-inline-recovery-command-rail">
          {props.actions.map((action) => (
            <Button unstyled key={action.label} type="button" onClick={action.onAction} disabled={action.disabled} {...controlBusyProps(action.busy === true)}>
              {action.label}
            </Button>
          ))}
        </span>
      ) : null}
    </section>
  );
}

export function formatRuntimeDefaultArgs(args: string[]): string {
  return args.join(' ');
}

export function formatRuntimeAdapterDetectionFacts(adapter: AiRuntimeAdapterDescriptor, status: AiRuntimeAdapterStatus | undefined, appLanguage: AppLanguage): string {
  const copy = getLanguageCopy(appLanguage).sessionWorkspace.runtimeDrawer;
  if (!status) return copy.adapterCapabilities(adapter.capabilities.join(' / '));
  // Adapter 检测字段直接来自真实探测结果；按当前应用语言格式化标签，但不翻译真实命令、模型 ID 或能力 ID。
  const modelConfiguration = status.modelConfiguration === 'user-configured' ? copy.adapterModelUserConfigured : status.modelConfiguration;
  return [
    status.resolvedCommandPath ?? adapter.command,
    copy.adapterVersion(status.version ?? copy.adapterVersionUnknown),
    status.checkedAt,
    copy.adapterAuthStatus(formatAdapterAuthStatus(status.authStatus, appLanguage)),
    copy.adapterModelConfig(modelConfiguration),
    copy.adapterCapabilities(status.capabilities.join(' / ')),
  ].join(' · ');
}

export function formatAdapterAuthStatus(status: AiRuntimeAdapterStatus['authStatus'], appLanguage: AppLanguage): string {
  const copy = getLanguageCopy(appLanguage).sessionWorkspace.runtimeDrawer;
  if (status === 'authenticated') return copy.adapterAuthAuthenticated;
  if (status === 'unauthenticated') return copy.adapterAuthUnauthenticated;
  return copy.adapterAuthUnknown;
}

export function formatGenericShellRisk(risk: GenericShellCommandRisk, copy: ReturnType<typeof getLanguageCopy>['sessionWorkspace']['runtimeDrawer']): GenericShellCommandRisk {
  if (risk.level === 'empty') {
    return {
      ...risk,
      label: copy.emptyShellCommand,
      reason: copy.genericShellCommandHelp,
    };
  }
  if (risk.level === 'critical') {
    return {
      ...risk,
      label: copy.criticalPhraseTitle,
      reason: copy.criticalPhraseHelp(GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE),
    };
  }
  return {
    ...risk,
    label: copy.confirmationStateTitle,
    reason: copy.genericShellCommandHelp,
  };
}

export function formatRuntimeConfirmationStatus(status: RuntimeConfirmationStatusState, copy: ReturnType<typeof getLanguageCopy>['sessionWorkspace']['runtimeDrawer']): string {
  if (status.kind === 'created') return copy.genericShellConfirmationCreated(status.confirmationId);
  if (status.kind === 'create_failed') return copy.genericShellConfirmationCreateFailed;
  if (status.kind === 'reject_failed') return copy.genericShellConfirmationRejectFailed;
  if (status.kind === 'rejected') return `${copy.rejectedTitle} · ${copy.rejectedHelp}`;
  if (status.kind === 'critical_phrase_required') return copy.genericShellCriticalPhraseRequired(GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE);
  if (status.kind === 'changed') return copy.genericShellChangedStatus;
  if (status.kind === 'consumed') return copy.genericShellConfirmationConsumed(status.confirmationId);
  if (status.kind === 'failed') return copy.genericShellConfirmationFailed;
  return copy.genericShellConfirmationIdle;
}

export function parseRuntimeDefaultArgsText(text: string): string[] {
  return text
    .split(/\s+/u)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 16);
}

export function formatRuntimeTerminalEnv(env: RuntimeSettings['terminalEnv']): string {
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

/** 连接资源和授权仍独立于工作偏好保存。 */
export interface ProjectConfigFormState {
  databaseConnectionName: string;
  allowShell: boolean;
  allowGitWrite: boolean;
}

/** 只读取项目资源，忽略历史独立偏好。 */
export function normalizeProjectConfig(config?: Partial<ProjectConfig>, projectId?: string): ProjectConfig | undefined {
  const resolvedProjectId = config?.projectId ?? projectId;
  if (!resolvedProjectId) return undefined;
  return {
    projectId: resolvedProjectId,
    vcs: { isGitRepository: config?.vcs?.isGitRepository ?? false, gitRoot: config?.vcs?.gitRoot ?? null },
    database: { connectionName: config?.database?.connectionName ?? null },
    security: { allowShell: config?.security?.allowShell ?? false, allowGitWrite: config?.security?.allowGitWrite ?? false },
  };
}

/** 将连接资源与授权转为现有操作表单。 */
export function toProjectConfigForm(config?: ProjectConfig): ProjectConfigFormState {
  return {
    databaseConnectionName: redactDatabaseConnectionName(config?.database.connectionName),
    allowShell: config?.security.allowShell ?? false,
    allowGitWrite: config?.security.allowGitWrite ?? false,
  };
}

export function parseNumericList(text: string): number[] {
  const seen = new Set<number>();
  return text
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isInteger(item) && item > 0)
    .filter((item) => {
      if (seen.has(item)) return false;
      seen.add(item);
      return true;
    });
}

export function isExternalDatabaseUri(value: string | null | undefined): boolean {
  return /^(?:postgresql?|mysql|mariadb):/iu.test(value?.trim() ?? '');
}

export function redactDatabaseConnectionName(value: string | null | undefined): string {
  const text = value?.trim() ?? '';
  if (!isExternalDatabaseUri(text)) return text;
  try {
    const url = new URL(text);
    if (url.password) url.password = '***';
    return url.toString();
  } catch {
    // URI 格式异常时仍要避免 user:password@ 片段直接出现在界面。
    return text.replace(/(:\/\/[^:@\s]+):[^@\s]+@/u, '$1:***@');
  }
}

export function normalizeLocalUiError(error?: LocalUiErrorSnapshot): LocalUiErrorSnapshot | undefined {
  if (!error) return undefined;
  return {
    action: error.action.trim() || 'renderer-action',
    message: redactLocalUiErrorMessage(error.message),
    occurredAt: error.occurredAt.trim() || new Date(0).toISOString(),
  };
}

export function errorToLocalUiMessage(error: unknown, language: AppLanguage): string {
  return formatVisibleApplicationError(error, language === 'zh-CN' ? 'zh-CN' : 'en');
}

export function redactLocalUiErrorMessage(message: string): string {
  return message
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gu, 'Bearer [REDACTED]')
    .replace(/\b(token|api[_-]?key|secret|password)=([^\s;&]+)/giu, '$1=[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}\b/gu, '[REDACTED]');
}

export function normalizeRuntimeSettings(settings?: Partial<RuntimeSettings>): RuntimeSettings {
  const defaultSettings: RuntimeSettings = {
    defaultAdapterId: 'codex',
    adapterModels: {},
    adapterDefaultArgs: {},
    adapterCliPaths: {},
    terminalEnv: {},
    /** 未设置时不向新终端发送命令。 */
    terminalStartupCommand: '',
    shell: { path: null, login: false },
    executionTimeoutSeconds: 3600,
    logRetentionDays: 30,
    autoConfirmationPolicy: 'never',
  };
  return {
    ...defaultSettings,
    ...settings,
    adapterModels: settings?.adapterModels ?? defaultSettings.adapterModels,
    adapterDefaultArgs: settings?.adapterDefaultArgs ?? defaultSettings.adapterDefaultArgs,
    adapterCliPaths: settings?.adapterCliPaths ?? defaultSettings.adapterCliPaths,
    terminalEnv: settings?.terminalEnv ?? defaultSettings.terminalEnv,
    shell: { ...defaultSettings.shell, ...settings?.shell },
  };
}

export function parseRuntimeTerminalEnvText(text: string): RuntimeSettings['terminalEnv'] {
  const env: RuntimeSettings['terminalEnv'] = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('=')) continue;
    const [key, ...valueParts] = trimmed.split('=');
    const name = key.trim();
    const value = valueParts.join('=').trim();
    // 只保存明确的键值对，避免把空变量写进真实 Runtime 子进程环境。
    if (!name || !value) continue;
    env[name] = value;
  }
  return env;
}

export function resolveRuntimeNormalizedLogPath(events: AiRuntimeTerminalEvent[]): string | undefined {
  const normalizedPath = events.find((event) => event.rawChunkPath?.endsWith('/terminal.normalized.log'))?.rawChunkPath;
  if (normalizedPath) return normalizedPath;
  const chunkPath = events.find((event) => event.rawChunkPath?.includes('/chunks/'))?.rawChunkPath;
  if (!chunkPath) return undefined;
  return chunkPath.replace(/\/chunks\/[^/]+$/u, '/terminal.normalized.log');
}

export function normalizeRuntimeSettingNumber(value: string, fallback: number, max = 20): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : fallback;
}
