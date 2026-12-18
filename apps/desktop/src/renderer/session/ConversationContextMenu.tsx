import { ChecksIcon as Checks } from '@phosphor-icons/react/dist/csr/Checks';
import { platformShortcutLabel } from '../platform.js';
/**
 * 会话右键菜单组件
 *
 * 提供会话列表项的上下文菜单，包含多选入口及单条操作。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArchiveIcon as Archive } from '@phosphor-icons/react/dist/csr/Archive';
import { CaretRightIcon as CaretRight } from '@phosphor-icons/react/dist/csr/CaretRight';
import { FolderIcon as Folder } from '@phosphor-icons/react/dist/csr/Folder';
import { FoldersIcon as Folders } from '@phosphor-icons/react/dist/csr/Folders';
import { MagnifyingGlassIcon as MagnifyingGlass } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { PencilSimpleIcon as PencilSimple } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import { MenuSurface, type MenuSubmenuAnchor } from '../ui/MenuSurface.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { Button } from '../ui/Button.js';
import { reportApplicationError } from '../ui/ApplicationErrorDialog.js';
import type { NativeConversationChoice } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { Form } from '../ui/Form.js';

/** 会话菜单使用会话界面的既有语言范围。 */
export type ConversationContextMenuLanguage = SessionUiLanguage;

/** 关联工作项时可选的事项摘要（任务/需求/bug）。 */
export interface ConversationWorkItemOption {
  workItemId: string;
  taskCode?: string;
  title: string;
  statusLabel?: string;
  /** 工作项所属项目，供跨项目关联时区分与搜索。 */
  projectName?: string;
}

/** 切换项目时可选的业务项目摘要。 */
export interface ConversationProjectOption {
  projectId: string;
  name: string;
  localPath?: string;
}

/** 菜单只接收真实可执行的会话操作。 */
export interface ConversationContextMenuProps {
  /** 触发菜单的会话 */
  conversation: NativeConversationChoice;
  /** 菜单打开状态 */
  open: boolean;
  /** 菜单位置 */
  position: { x: number; y: number };
  /** 关闭菜单 */
  onClose: () => void;
  /** 语言 */
  language: ConversationContextMenuLanguage;
  onBatch?: () => void;
  /** 归档会话 */
  onArchive?: (conversation: NativeConversationChoice) => void | Promise<void>;
  /** 取消归档 */
  onRestore?: (conversation: NativeConversationChoice) => void | Promise<void>;
  /** 重命名会话 */
  onRename?: (conversation: NativeConversationChoice, newTitle: string) => void | Promise<void>;
  /** 调整会话所属需求；null 表示移出需求。 */
  onAssignWorkItem?: (conversation: NativeConversationChoice, workItemId: string | null) => void | Promise<void>;
  /** 当前项目可选的工作项列表。 */
  workItems?: readonly ConversationWorkItemOption[];
  /** 会话当前关联的工作项；未关联时为 null。 */
  currentWorkItemId?: string | null;
  /** 切换会话所属项目；目标项目必须为业务项目。 */
  onMoveConversationToProject?: (conversation: NativeConversationChoice, projectId: string) => void | Promise<void>;
  /** 可切换的项目列表。 */
  projects?: readonly ConversationProjectOption[];
  /** 彻底删除会话 */
  onDelete?: (conversation: NativeConversationChoice) => void | Promise<void>;
}

/** 菜单与重命名弹窗的中英文文案。 */
const labels = {
  'zh-CN': {
    rename: '重命名',
    renameShortcut: platformShortcutLabel('⌥⌘R'),
    assign: '关联工作项',
    assignDialogTitle: '关联工作项',
    assignDialogDescription: '选择该会话关联的工作项（任务/需求/bug，可跨项目）；不关联时按时间平铺显示。',
    assignSearchPlaceholder: '搜索工作项',
    assignSearchLabel: '搜索工作项',
    assignNone: '不关联工作项',
    assignNoneHint: '按时间平铺显示',
    assignNoMatches: '没有匹配的工作项',
    assignEmpty: '还没有可关联的工作项',
    switchProject: '切换项目',
    switchProjectEmpty: '没有可用的项目',
    switchProjectCurrent: '当前项目',
    archive: '归档',
    archiveShortcut: platformShortcutLabel('⇧⌘A'),
    renameDialogTitle: '重命名会话',
    renameLabel: '标题',
    renamePlaceholder: '会话标题',
    renameCancel: '取消',
    renameSave: '保存',
    renameSaving: '保存中...',
    delete: '删除',
    deleteTitle: '删除会话',
    deleteDescription: '彻底删除该会话及本机保存的全部内容（附件、图片、工具结果、Skill 快照与变更记录），无法恢复。源目录文件和用量记录会保留。',
    deleteCancel: '取消',
    deleteConfirm: '确认删除',
    deleteDeleting: '删除中...',
  },
  'en-US': {
    rename: 'Rename',
    renameShortcut: platformShortcutLabel('⌥⌘R'),
    assign: 'Assign to work item',
    assignDialogTitle: 'Assign to work item',
    assignDialogDescription: 'Choose the work item (task/requirement/bug, across projects) for this conversation; unassigned conversations are listed by time.',
    assignSearchPlaceholder: 'Search work items',
    assignSearchLabel: 'Search work items',
    assignNone: 'No work item',
    assignNoneHint: 'List by time',
    assignNoMatches: 'No matching work items',
    assignEmpty: 'No work items to associate yet',
    switchProject: 'Switch project',
    switchProjectEmpty: 'No projects available',
    switchProjectCurrent: 'Current project',
    archive: 'Archive',
    archiveShortcut: platformShortcutLabel('⇧⌘A'),
    renameDialogTitle: 'Rename conversation',
    renameLabel: 'Title',
    renamePlaceholder: 'Conversation title',
    renameCancel: 'Cancel',
    renameSave: 'Save',
    renameSaving: 'Saving...',
    delete: 'Delete',
    deleteTitle: 'Delete conversation',
    deleteDescription:
      'Permanently delete this conversation and all its locally stored content (attachments, images, tool results, skill snapshots and change records). This cannot be undone. Source project files and usage records are kept.',
    deleteCancel: 'Cancel',
    deleteConfirm: 'Delete',
    deleteDeleting: 'Deleting...',
  },
} as const;

/**
 * 会话右键菜单
 */
export function ConversationContextMenu(props: ConversationContextMenuProps) {
  const { conversation, open, position, onClose, language, onArchive, onRestore, onRename, onAssignWorkItem, onMoveConversationToProject, onDelete } = props;

  /** 当前语言下的菜单文案。 */
  const copy = labels[language];
  /** 标题编辑的弹窗、草稿和保存状态。 */
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  /** 用户尚未保存的标题。 */
  const [renameDraft, setRenameDraft] = useState(conversation.title);
  /** 保存期间禁止重复提交和离开。 */
  const [renameBusy, setRenameBusy] = useState(false);
  /** 弹窗进入后定位标题输入框。 */
  const renameInputRef = useRef<HTMLInputElement>(null);
  /** 删除确认弹窗状态与提交保护。 */
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deletePending = useRef(false);
  /** 需求归属弹窗的筛选、选择和提交状态。 */
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignSelection, setAssignSelection] = useState<string | null>(null);
  const [assignFilter, setAssignFilter] = useState('');
  const assignPending = useRef(false);
  const assignSearchRef = useRef<HTMLInputElement>(null);
  const workItemOptions = props.workItems ?? [];
  const normalizedAssignFilter = assignFilter.trim().toLocaleLowerCase();
  const filteredWorkItems = workItemOptions.filter((workItem) => !normalizedAssignFilter || `${workItem.projectName ?? ''} ${workItem.taskCode ?? ''} ${workItem.title}`.toLocaleLowerCase().includes(normalizedAssignFilter));
  /** 切换项目级联子菜单状态。 */
  const [projectSubmenu, setProjectSubmenu] = useState<MenuSubmenuAnchor | null>(null);
  const projectPending = useRef(false);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const projectOptions = props.projects ?? [];

  // 打开重命名对话框时聚焦输入框
  useEffect(() => {
    if (!renameDialogOpen) return;
    const frame = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [renameDialogOpen]);

  // 打开需求归属弹窗时聚焦搜索框
  useEffect(() => {
    if (!assignDialogOpen) return;
    const frame = window.requestAnimationFrame(() => assignSearchRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [assignDialogOpen]);

  // 对话关闭时重置重命名状态
  useEffect(() => {
    if (!open) {
      setRenameDialogOpen(false);
      setRenameDraft(conversation.title);
      setDeleteDialogOpen(false);
      setDeleteBusy(false);
      deletePending.current = false;
      setAssignDialogOpen(false);
      setAssignBusy(false);
      setAssignSelection(null);
      setAssignFilter('');
      assignPending.current = false;
      setProjectSubmenu(null);
      projectPending.current = false;
    }
  }, [open, conversation.title]);

  /** 保存真实会话标题，失败后保留草稿供重试。 */
  function handleRenameSubmit(event: FormEvent<HTMLFormElement>): void | Promise<void> {
    event.preventDefault();
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === conversation.title || !onRename) {
      setRenameDialogOpen(false);
      return;
    }
    setRenameBusy(true);
    return Promise.resolve(onRename(conversation, trimmed))
      .then(() => {
        setRenameDialogOpen(false);
        onClose();
      })
      .catch((error: unknown) => {
        // 保存失败时保留输入，错误由现有全局弹窗呈现。
        reportApplicationError(error, { language: language === 'zh-CN' ? 'zh-CN' : 'en' });
      })
      .finally(() => {
        setRenameBusy(false);
      });
  }

  /** 取消本次标题编辑。 */
  function handleRenameCancel(): void {
    setRenameDialogOpen(false);
    setRenameDraft(conversation.title);
  }

  // 菜单项点击处理
  function handleRename(): void {
    setRenameDraft(conversation.title);
    setRenameDialogOpen(true);
  }

  /** 打开删除确认弹窗。 */
  function handleDelete(): void {
    setDeleteDialogOpen(true);
  }

  /** 打开需求归属弹窗，默认选中当前所属需求。 */
  function handleAssignOpen(): void {
    setAssignSelection(props.currentWorkItemId ?? null);
    setAssignFilter('');
    setAssignDialogOpen(true);
  }

  function handleAssignCancel(): void {
    if (assignBusy) return;
    setAssignDialogOpen(false);
    setAssignFilter('');
  }

  /** 保存需求归属；失败时保留弹窗，错误由全局弹窗呈现。 */
  function handleAssignSubmit(event: FormEvent<HTMLFormElement>): void | Promise<void> {
    event.preventDefault();
    if (assignPending.current || !onAssignWorkItem) return;
    const nextWorkItemId = assignSelection;
    if (nextWorkItemId === (conversation.workItemId ?? null)) {
      setAssignDialogOpen(false);
      onClose();
      return;
    }
    assignPending.current = true;
    setAssignBusy(true);
    return Promise.resolve(onAssignWorkItem(conversation, nextWorkItemId))
      .then(() => {
        setAssignDialogOpen(false);
        onClose();
      })
      .catch((error: unknown) => {
        reportApplicationError(error, { language: language === 'zh-CN' ? 'zh-CN' : 'en' });
      })
      .finally(() => {
        assignPending.current = false;
        setAssignBusy(false);
      });
  }

  /** 打开项目子菜单，避免把项目选择压缩成省略号或弹窗。 */
  function openProjectSubmenu(row: HTMLElement): void {
    const parent = contextMenuRef.current;
    if (!parent || !onMoveConversationToProject) return;
    setProjectSubmenu((current) => (current?.row === row ? current : { row, parent }));
  }

  function toggleProjectSubmenu(row: HTMLElement): void {
    if (projectSubmenu?.row === row) setProjectSubmenu(null);
    else openProjectSubmenu(row);
  }

  /** 选择项目后立即关闭菜单；失败仍由全局弹窗呈现真实原因。 */
  function handleProjectSelect(projectId: string): void {
    if (projectPending.current || !onMoveConversationToProject) return;
    if (projectId === conversation.projectId) {
      setProjectSubmenu(null);
      onClose();
      return;
    }
    projectPending.current = true;
    setProjectSubmenu(null);
    onClose();
    void Promise.resolve(onMoveConversationToProject(conversation, projectId))
      .catch((error: unknown) => {
        reportApplicationError(error, { language: language === 'zh-CN' ? 'zh-CN' : 'en' });
      })
      .finally(() => {
        projectPending.current = false;
      });
  }

  /** 确认删除；失败时保留弹窗，错误由全局弹窗呈现。 */
  function handleDeleteSubmit(event: FormEvent<HTMLFormElement>): void | Promise<void> {
    event.preventDefault();
    if (deletePending.current || !onDelete) return;
    deletePending.current = true;
    setDeleteBusy(true);
    return Promise.resolve(onDelete(conversation))
      .then(() => {
        setDeleteDialogOpen(false);
        onClose();
      })
      .catch((error: unknown) => {
        reportApplicationError(error, { language: language === 'zh-CN' ? 'zh-CN' : 'en' });
      })
      .finally(() => {
        deletePending.current = false;
        setDeleteBusy(false);
      });
  }

  /** 调用已接入的归档或恢复入口。 */
  function handleArchive(): void | Promise<void> {
    /** 菜单立即关闭，完成回执仍交给调用方观察。 */
    const completion = conversation.archived ? onRestore?.(conversation) : onArchive?.(conversation);
    onClose();
    return completion;
  }

  if (!open) return null;

  /** 和项目菜单一样挂到应用壳层，避免会话列表的折叠和滚动容器裁剪浮层。 */
  const menuPortalHost = document.querySelector<HTMLElement>('.macos-ai-app.astra-shell') ?? document.body;
  return (
    <>
      {createPortal(
        <MenuSurface ref={contextMenuRef} onClose={onClose} style={{ left: position.x, top: position.y }} className="astra-context-menu conversation-context-menu" aria-label={language === 'zh-CN' ? '会话操作' : 'Conversation actions'}>
          {/* 重命名 */}
          {onRename ? (
            <Button unstyled type="button" role="menuitem" onClick={handleRename}>
              <PencilSimple aria-hidden="true" />
              <span>{copy.rename}</span>
              <kbd>{copy.renameShortcut}</kbd>
            </Button>
          ) : null}

          <hr />

          {/* 切换项目：级联项目子菜单 */}
          {onMoveConversationToProject ? (
            <Button
              unstyled
              type="button"
              role="menuitem"
              className="conversation-context-menu-submenu"
              aria-haspopup="menu"
              aria-expanded={projectSubmenu !== null}
              onMouseEnter={(event) => openProjectSubmenu(event.currentTarget)}
              onClick={(event) => toggleProjectSubmenu(event.currentTarget)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowRight' || event.defaultPrevented) return;
                event.preventDefault();
                event.stopPropagation();
                openProjectSubmenu(event.currentTarget);
              }}
            >
              <Folders aria-hidden="true" />
              <span>{copy.switchProject}</span>
              <CaretRight aria-hidden="true" />
            </Button>
          ) : null}

          {/* 归属到需求 */}
          <Button unstyled type="button" role="menuitem" onClick={handleAssignOpen}>
            <Folder aria-hidden="true" />
            <span>{copy.assign}</span>
          </Button>

          <hr />

          {/* 归档/取消归档 */}
          {(onArchive || onRestore) && (
            <Button unstyled type="button" role="menuitem" onClick={handleArchive}>
              <Archive aria-hidden="true" />
              <span>{conversation.archived ? copy.archive.replace('归档', '取消归档').replace('Archive', 'Restore') : copy.archive}</span>
              <kbd>{copy.archiveShortcut}</kbd>
            </Button>
          )}

          {props.onBatch && (
            <Button
              unstyled
              type="button"
              role="menuitem"
              onClick={() => {
                props.onBatch?.();
                onClose();
              }}
            >
              <Checks aria-hidden="true" />
              <span>{language === 'zh-CN' ? '批量操作' : 'Select multiple'}</span>
            </Button>
          )}

          {/* 彻底删除，与其余操作分隔 */}
          {onDelete ? (
            <>
              <hr />
              <Button unstyled type="button" role="menuitem" className="conversation-context-menu-danger" onClick={handleDelete}>
                <Trash aria-hidden="true" />
                <span>{copy.delete}</span>
              </Button>
            </>
          ) : null}
        </MenuSurface>,
        menuPortalHost,
      )}

      {/* 切换项目子菜单 */}
      {projectSubmenu && onMoveConversationToProject
        ? createPortal(
            <MenuSurface
              onClose={() => setProjectSubmenu(null)}
              submenuAnchor={projectSubmenu}
              style={{ left: 0, top: 0 }}
              className="astra-context-menu conversation-context-menu conversation-project-submenu"
              aria-label={copy.switchProject}
            >
              {projectOptions.length === 0 ? (
                <p className="conversation-project-submenu-empty">{copy.switchProjectEmpty}</p>
              ) : (
                projectOptions.map((project) => {
                  const current = project.projectId === conversation.projectId;
                  return (
                    <Button
                      key={project.projectId}
                      unstyled
                      type="button"
                      role="menuitem"
                      aria-current={current ? 'true' : undefined}
                      disabled={current}
                      title={project.localPath || undefined}
                      onClick={() => handleProjectSelect(project.projectId)}
                    >
                      <Folder aria-hidden="true" />
                      <span>{project.name}</span>
                      {current ? <kbd>{copy.switchProjectCurrent}</kbd> : null}
                    </Button>
                  );
                })
              )}
            </MenuSurface>,
            menuPortalHost,
          )
        : null}

      {/* 重命名对话框 */}
      {renameDialogOpen && (
        <ModalPortal
          rootClassName="conversation-rename-dialog-portal-root"
          backdropClassName="conversation-rename-dialog-backdrop"
          dismissDisabled={renameBusy}
          onDismiss={handleRenameCancel}
          role="dialog"
          aria-labelledby="conversation-rename-dialog-title"
        >
          <Form className="conversation-rename-dialog astra-solid-form-surface" onSubmit={handleRenameSubmit}>
            <header className="conversation-rename-dialog-header">
              <strong id="conversation-rename-dialog-title">{copy.renameDialogTitle}</strong>
            </header>
            <div className="conversation-rename-dialog-body">
              <label htmlFor="conversation-rename-input">{copy.renameLabel}</label>
              <input ref={renameInputRef} id="conversation-rename-input" value={renameDraft} placeholder={copy.renamePlaceholder} onChange={(event) => setRenameDraft(event.currentTarget.value)} disabled={renameBusy} />
            </div>
            <footer className="conversation-rename-dialog-footer">
              <Button variant="secondary" size="regular" onClick={handleRenameCancel} disabled={renameBusy}>
                {copy.renameCancel}
              </Button>
              <Button type="submit" variant="primary" size="regular" busy={renameBusy} disabled={!renameDraft.trim() || renameBusy}>
                {renameBusy ? copy.renameSaving : copy.renameSave}
              </Button>
            </footer>
          </Form>
        </ModalPortal>
      )}

      {/* 切换项目对话框 */}
      {projectDialogOpen && (
        <ModalPortal
          rootClassName="conversation-rename-dialog-portal-root"
          backdropClassName="conversation-rename-dialog-backdrop"
          dismissDisabled={projectBusy}
          onDismiss={handleProjectCancel}
          role="dialog"
          aria-labelledby="conversation-project-dialog-title"
          aria-describedby="conversation-project-dialog-description"
        >
          <Form className="conversation-rename-dialog conversation-assign-dialog astra-solid-form-surface" onSubmit={handleProjectSubmit}>
            <header className="conversation-rename-dialog-header">
              <strong id="conversation-project-dialog-title">{copy.switchProjectDialogTitle}</strong>
              <small id="conversation-project-dialog-description">{copy.switchProjectDialogDescription}</small>
            </header>
            <div className="conversation-rename-dialog-body">
              <div className="conversation-assign-search">
                <MagnifyingGlass aria-hidden="true" />
                <input
                  ref={projectSearchRef}
                  id="conversation-project-search"
                  value={projectFilter}
                  placeholder={copy.switchProjectSearchPlaceholder}
                  aria-label={copy.switchProjectSearchLabel}
                  spellCheck={false}
                  disabled={projectBusy}
                  onChange={(event) => setProjectFilter(event.currentTarget.value)}
                />
              </div>
              <div className="conversation-assign-options" role="radiogroup" aria-label={copy.switchProjectDialogTitle}>
                {filteredProjects.map((project) => {
                  const selected = projectSelection === project.projectId;
                  const current = conversation.projectId === project.projectId;
                  return (
                    <button
                      key={project.projectId}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`conversation-assign-option${selected ? ' is-selected' : ''}`}
                      disabled={projectBusy}
                      onClick={() => setProjectSelection(project.projectId)}
                    >
                      <span className="conversation-assign-option-title">{project.name}</span>
                      {current || project.localPath ? <small className="conversation-assign-option-meta">{[current ? copy.switchProjectCurrent : null, project.localPath].filter(Boolean).join(' · ')}</small> : null}
                    </button>
                  );
                })}
                {projectOptions.length === 0 ? <p className="conversation-assign-empty">{copy.switchProjectEmpty}</p> : filteredProjects.length === 0 ? <p className="conversation-assign-empty">{copy.switchProjectNoMatches}</p> : null}
              </div>
            </div>
            <footer className="conversation-rename-dialog-footer">
              <Button variant="secondary" size="regular" onClick={handleProjectCancel} disabled={projectBusy}>
                {copy.renameCancel}
              </Button>
              <Button type="submit" variant="primary" size="regular" busy={projectBusy} disabled={!projectSelection || projectSelection === conversation.projectId || projectBusy}>
                {projectBusy ? copy.renameSaving : copy.renameSave}
              </Button>
            </footer>
          </Form>
        </ModalPortal>
      )}

      {/* 归属到需求对话框 */}
      {assignDialogOpen && (
        <ModalPortal
          rootClassName="conversation-rename-dialog-portal-root"
          backdropClassName="conversation-rename-dialog-backdrop"
          dismissDisabled={assignBusy}
          onDismiss={handleAssignCancel}
          role="dialog"
          aria-labelledby="conversation-assign-dialog-title"
          aria-describedby="conversation-assign-dialog-description"
        >
          <Form className="conversation-rename-dialog conversation-assign-dialog astra-solid-form-surface" onSubmit={handleAssignSubmit}>
            <header className="conversation-rename-dialog-header">
              <strong id="conversation-assign-dialog-title">{copy.assignDialogTitle}</strong>
              <small id="conversation-assign-dialog-description">{copy.assignDialogDescription}</small>
            </header>
            <div className="conversation-rename-dialog-body">
              <div className="conversation-assign-search">
                <MagnifyingGlass aria-hidden="true" />
                <input
                  ref={assignSearchRef}
                  id="conversation-assign-search"
                  value={assignFilter}
                  placeholder={copy.assignSearchPlaceholder}
                  aria-label={copy.assignSearchLabel}
                  spellCheck={false}
                  disabled={assignBusy}
                  onChange={(event) => setAssignFilter(event.currentTarget.value)}
                />
              </div>
              <div className="conversation-assign-options" role="radiogroup" aria-label={copy.assignDialogTitle}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={assignSelection === null}
                  className={`conversation-assign-option${assignSelection === null ? ' is-selected' : ''}`}
                  disabled={assignBusy}
                  onClick={() => setAssignSelection(null)}
                >
                  <span className="conversation-assign-option-title">{copy.assignNone}</span>
                  <small className="conversation-assign-option-meta">{copy.assignNoneHint}</small>
                </button>
                {filteredWorkItems.map((workItem) => {
                  const selected = assignSelection === workItem.workItemId;
                  return (
                    <button
                      key={workItem.workItemId}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`conversation-assign-option${selected ? ' is-selected' : ''}`}
                      disabled={assignBusy}
                      onClick={() => setAssignSelection(workItem.workItemId)}
                    >
                      <span className="conversation-assign-option-title">{workItem.title}</span>
                      {workItem.projectName || workItem.taskCode || workItem.statusLabel ? (
                        <small className="conversation-assign-option-meta">{[workItem.projectName, workItem.taskCode, workItem.statusLabel].filter(Boolean).join(' · ')}</small>
                      ) : null}
                    </button>
                  );
                })}
                {workItemOptions.length === 0 ? <p className="conversation-assign-empty">{copy.assignEmpty}</p> : filteredWorkItems.length === 0 ? <p className="conversation-assign-empty">{copy.assignNoMatches}</p> : null}
              </div>
            </div>
            <footer className="conversation-rename-dialog-footer">
              <Button variant="secondary" size="regular" onClick={handleAssignCancel} disabled={assignBusy}>
                {copy.renameCancel}
              </Button>
              <Button type="submit" variant="primary" size="regular" busy={assignBusy} disabled={assignBusy}>
                {assignBusy ? copy.renameSaving : copy.renameSave}
              </Button>
            </footer>
          </Form>
        </ModalPortal>
      )}

      {/* 删除确认对话框 */}
      {deleteDialogOpen && (
        <ModalPortal
          rootClassName="conversation-rename-dialog-portal-root"
          backdropClassName="conversation-rename-dialog-backdrop"
          dismissDisabled={deleteBusy}
          onDismiss={() => {
            if (!deleteBusy) setDeleteDialogOpen(false);
          }}
          role="alertdialog"
          aria-labelledby="conversation-delete-dialog-title"
          aria-describedby="conversation-delete-dialog-description"
        >
          <Form className="conversation-rename-dialog astra-solid-form-surface" onSubmit={handleDeleteSubmit}>
            <header className="conversation-rename-dialog-header">
              <strong id="conversation-delete-dialog-title">{copy.deleteTitle}</strong>
            </header>
            <div className="conversation-rename-dialog-body">
              <p id="conversation-delete-dialog-description">{copy.deleteDescription}</p>
            </div>
            <footer className="conversation-rename-dialog-footer">
              <Button variant="secondary" size="regular" onClick={() => setDeleteDialogOpen(false)} disabled={deleteBusy}>
                {copy.deleteCancel}
              </Button>
              <Button type="submit" variant="danger" size="regular" busy={deleteBusy} disabled={deleteBusy}>
                {deleteBusy ? copy.deleteDeleting : copy.deleteConfirm}
              </Button>
            </footer>
          </Form>
        </ModalPortal>
      )}
    </>
  );
}
