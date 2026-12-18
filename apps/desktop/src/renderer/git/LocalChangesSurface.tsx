import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { ArrowsClockwiseIcon as ArrowsClockwise } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { CaretDownIcon as CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CaretRightIcon as CaretRight } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CheckCircleIcon as CheckCircle } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { DotsThreeIcon as DotsThree } from '@phosphor-icons/react/dist/csr/DotsThree';
import { FolderIcon as Folder } from '@phosphor-icons/react/dist/csr/Folder';
import { ListBulletsIcon as ListBullets } from '@phosphor-icons/react/dist/csr/ListBullets';
import { TreeStructureIcon as TreeStructure } from '@phosphor-icons/react/dist/csr/TreeStructure';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import type { GitDiffSummary, ProjectGitAction, ProjectGitRepositoryWorkbenchItem } from '../apiClient.js';
import { FileTypeIcon } from '../code/FileTypeIcon.js';
import type { FileStatus } from '../code/fileStatus.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import type { GitCommitModelOption } from '../features/git/gitApiClient.js';
import { Button } from '../ui/Button.js';
import { GitCommitGenerationSettingsButton } from './GitCommitGenerationSettings.js';
import type { GitCommitModelsClient } from './gitCommitModels.js';
import { GitFileStatusIcon, gitFileStatusCategory, gitFileStatusLabel } from './GitFileStatusIcon.js';
import { GitLocalLineChanges } from './GitLocalLineChanges.js';
import { GitPaneSeparator } from './GitPaneSeparator.js';
import type { BusyState, ExecutionOutcome } from './gitWorkbenchTypes.js';
import { SideBySideDiff } from './ProjectGitDiffViewer.js';
import { defaultPushTarget } from './GitRepositoryControls.js';

export type ChangeStage = 'staged' | 'unstaged';

export interface LocalChangeMenuTarget {
  kind: 'file' | 'directory' | 'stage';
  repositoryId: string;
  ref: string;
  stage: ChangeStage;
  paths?: string[];
}

interface ChangeTreeNode {
  name: string;
  path: string;
  children: Map<string, ChangeTreeNode>;
  file: boolean;
}

interface FileSelection {
  repositoryId: string;
  stage: ChangeStage;
  selectedPaths: string[];
  anchor: string | null;
}

/** 未合并和未跟踪文件只出现在未暂存侧，其余文件按真实索引与工作区状态分栏。 */
function localChangeStagePaths(repository: ProjectGitRepositoryWorkbenchItem): { staged: string[]; unstaged: string[] } {
  const conflicts = new Set(repository.snapshot.conflictFiles);
  const staged: string[] = [];
  const unstaged = new Set<string>();
  const known = new Set<string>();
  for (const file of repository.snapshot.fileStatuses) {
    known.add(file.path);
    if (conflicts.has(file.path)) {
      unstaged.add(file.path);
      continue;
    }
    if (file.indexStatus !== ' ' && file.indexStatus !== '?') staged.push(file.path);
    if (file.workingTreeStatus !== ' ' || file.indexStatus === '?') unstaged.add(file.path);
  }
  for (const path of conflicts) if (!known.has(path)) unstaged.add(path);
  return { staged, unstaged: [...unstaged] };
}

function pruneSelection(selectedPaths: readonly string[], orderedPaths: readonly string[]): string[] {
  const selected = new Set(selectedPaths);
  return [...new Set(orderedPaths)].filter((path) => selected.has(path));
}

/** 只更新界面多选；暂存、放弃等写操作仍需显式点击或右键触发。 */
function selectPaths(input: { orderedPaths: readonly string[]; selectedPaths: readonly string[]; anchor: string | null; clickedPath: string; range?: boolean; additive?: boolean }): { selectedPaths: string[]; anchor: string | null } {
  const ordered = [...new Set(input.orderedPaths)];
  const selectedPaths = pruneSelection(input.selectedPaths, ordered);
  const clickedIndex = ordered.indexOf(input.clickedPath);
  const anchorIndex = input.anchor === null ? -1 : ordered.indexOf(input.anchor);
  if (clickedIndex < 0) return { selectedPaths, anchor: anchorIndex < 0 ? null : input.anchor };
  if (input.range) {
    const start = anchorIndex < 0 ? clickedIndex : anchorIndex;
    const rangePaths = ordered.slice(Math.min(start, clickedIndex), Math.max(start, clickedIndex) + 1);
    return {
      selectedPaths: input.additive ? pruneSelection([...selectedPaths, ...rangePaths], ordered) : rangePaths,
      anchor: anchorIndex < 0 ? input.clickedPath : input.anchor,
    };
  }
  if (input.additive) {
    const toggled = selectedPaths.includes(input.clickedPath) ? selectedPaths.filter((path) => path !== input.clickedPath) : [...selectedPaths, input.clickedPath];
    return { selectedPaths: pruneSelection(toggled, ordered), anchor: input.clickedPath };
  }
  return { selectedPaths: [input.clickedPath], anchor: input.clickedPath };
}

function visibleFileRows(root: HTMLElement | null): HTMLButtonElement[] {
  return [...(root?.querySelectorAll<HTMLButtonElement>('[data-git-file-select]') ?? [])].filter((row) => !row.closest('details:not([open])') && row.checkVisibility());
}

function displayPathParts(path: string, flat: boolean): { name: string; directory: string } {
  const index = flat ? path.lastIndexOf('/') : -1;
  return { name: path.slice(index + 1), directory: index > 0 ? path.slice(0, index) : '' };
}

function buildChangeTree(paths: string[]): ChangeTreeNode {
  const root: ChangeTreeNode = { name: '', path: '', children: new Map(), file: false };
  for (const path of [...paths].sort((left, right) => left.localeCompare(right))) {
    let current = root;
    const parts = path.split('/').filter(Boolean);
    parts.forEach((part, index) => {
      const childPath = parts.slice(0, index + 1).join('/');
      const next = current.children.get(part) ?? { name: part, path: childPath, children: new Map<string, ChangeTreeNode>(), file: index === parts.length - 1 };
      current.children.set(part, next);
      current = next;
    });
  }
  return root;
}

export function LocalChangesSurface(props: {
  projectId: string;
  zh: boolean;
  query: string;
  commitRequest: number;
  previewRevision?: string;
  subtree: { repositoryId: string; path: string } | null;
  onClearSubtree: () => void;
  repositories: ProjectGitRepositoryWorkbenchItem[];
  selectedRepository: ProjectGitRepositoryWorkbenchItem | null;
  selectedFilePath: string;
  selectedFileStage: ChangeStage;
  busy: BusyState;
  modelsClient: GitCommitModelsClient;
  onSelectRepository: (repositoryId: string) => void;
  onSelectFile: (path: string, stage: ChangeStage) => void;
  loadFileDiff: (repositoryId: string, path: string, stage: ChangeStage) => Promise<GitDiffSummary>;
  onOpenDiff: (repository: ProjectGitRepositoryWorkbenchItem, filePath: string, options?: { stage?: 'combined' | ChangeStage }) => void;
  onFileMenu: (target: LocalChangeMenuTarget, position: { x: number; y: number }, anchor?: HTMLElement) => void;
  onExecute: (repository: ProjectGitRepositoryWorkbenchItem, action: ProjectGitAction, label: string) => Promise<ExecutionOutcome>;
  onConfirmAction: (repository: ProjectGitRepositoryWorkbenchItem, action: ProjectGitAction, title: string, description: string, danger: boolean) => void;
  onCommit: () => void;
  onResolveConflicts: (repositoryId: string) => void;
  commitDrafts: Record<string, string>;
  onCommitMessageChange: (repositoryId: string, message: string) => void;
  commitModels: GitCommitModelOption[];
  commitModelRef: string;
  commitModelsLoading: boolean;
  commitModelsError: string;
  onSelectCommitModel: (modelRef: string) => void;
  onRefreshCommitModels: () => void;
  generatingCommitFor: string | null;
  generationFeedback?: string;
  onGenerateCommitMessage: (repository: ProjectGitRepositoryWorkbenchItem) => Promise<void>;
  onStopCommitGeneration: () => void;
}) {
  const committingRef = useRef(false);
  const [fileView, setFileView] = useState<'tree' | 'flat'>(() => {
    try {
      return localStorage.getItem('zeus.git.file-view.v1') === 'tree' ? 'tree' : 'flat';
    } catch {
      return 'flat';
    }
  });
  const [editingRepository, setEditingRepository] = useState<string | null>(null);
  const [pushSelection, setPushSelection] = useState<string | null>(null);
  const [fileSelection, setFileSelection] = useState<FileSelection | null>(null);
  const commitInputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (props.commitRequest && props.selectedRepository) setEditingRepository(props.selectedRepository.id);
  }, [props.commitRequest]);
  const repository = props.selectedRepository;
  const commitActive = Boolean(repository && editingRepository === repository.id);
  useEffect(() => {
    if (commitActive) commitInputRef.current?.focus();
  }, [commitActive]);
  const pushTarget = repository && !repository.snapshot.detached && repository.snapshot.remotes.length ? defaultPushTarget(repository) : null;
  const pushRef = pushTarget?.remote ? `${pushTarget.remote}/${pushTarget.targetBranch}` : null;
  const pushKey = repository && pushTarget?.remote ? JSON.stringify([repository.id, repository.snapshot.branch, pushTarget]) : null;
  const pushAfterCommit = pushKey !== null && pushSelection === pushKey;
  useEffect(() => {
    setPushSelection(null);
  }, [repository?.id, repository?.snapshot.branch]);

  const conflicts = useMemo(() => new Set(repository?.snapshot.conflictFiles ?? []), [repository?.snapshot.conflictFiles]);
  const stagePaths = useMemo(() => (repository ? localChangeStagePaths(repository) : { staged: [], unstaged: [] }), [repository]);
  const matchesSubtree = (path: string) => !props.subtree || props.subtree.repositoryId !== repository?.id || path === props.subtree.path || path.startsWith(`${props.subtree.path}/`);
  const matchesFilter = (path: string) => matchesSubtree(path) && path.toLocaleLowerCase().includes(props.query.trim().toLocaleLowerCase());
  const visibleStageFiles = {
    staged: stagePaths.staged.filter(matchesFilter),
    unstaged: stagePaths.unstaged.filter(matchesFilter),
  };
  const visibleChangeCount = new Set([...visibleStageFiles.staged, ...visibleStageFiles.unstaged]).size;
  const emptyVisibleChanges = Boolean(repository && visibleChangeCount === 0);
  const workspaceClean = Boolean(repository && repository.snapshot.fileStatuses.length === 0 && conflicts.size === 0);
  const selectedRows = fileSelection && fileSelection.repositoryId === repository?.id ? pruneSelection(fileSelection.selectedPaths, visibleStageFiles[fileSelection.stage]) : [];
  const visibleFilesKey = JSON.stringify(visibleStageFiles);
  useEffect(() => {
    setFileSelection((current) => {
      if (!current || current.repositoryId !== repository?.id) return null;
      const paths = visibleStageFiles[current.stage];
      const selected = pruneSelection(current.selectedPaths, paths);
      const anchor = current.anchor && paths.includes(current.anchor) ? current.anchor : null;
      return selected.join('\0') === current.selectedPaths.join('\0') && anchor === current.anchor ? current : { ...current, selectedPaths: selected, anchor };
    });
  }, [repository?.id, visibleFilesKey]);

  const draft = repository ? props.commitDrafts[repository.id] : undefined;
  const message = draft ?? '';
  const stagedCount = stagePaths.staged.length;
  const merging = repository?.snapshot.integrationState === 'merge';
  const hasCommitContents = stagedCount > 0 || merging;
  const commitLabel = merging ? (props.zh ? '提交合并' : 'Commit merge') : props.zh ? '提交已暂存变更' : 'Commit staged changes';
  const commitHint = conflicts.size > 0 ? (props.zh ? '请先解决冲突' : 'Resolve conflicts before committing') : !hasCommitContents ? (props.zh ? '请先暂存要提交的文件' : 'Stage files before committing') : null;
  const generating = props.generatingCommitFor === repository?.id;
  const canCommit = Boolean(repository && !conflicts.size && hasCommitContents && message.trim() && !props.busy && !generating);

  async function commitCurrentRepository(): Promise<void> {
    if (!repository || !canCommit || committingRef.current) return;
    committingRef.current = true;
    try {
      const outcome = await props.onExecute(repository, { type: 'commit', message: message.trim(), expectedBranch: repository.snapshot.branch, expectedHeadSha: repository.snapshot.headSha }, commitLabel);
      if (outcome !== 'completed') return;
      props.onCommitMessageChange(repository.id, '');
      if (pushAfterCommit && pushTarget?.remote) {
        await props.onExecute(repository, { type: 'push', remote: pushTarget.remote, sourceBranch: repository.snapshot.branch, targetBranch: pushTarget.targetBranch }, props.zh ? '推送提交' : 'Push commits');
      }
      setEditingRepository(null);
    } finally {
      committingRef.current = false;
    }
  }

  function selectRepositoryFile(path: string, stage: ChangeStage): void {
    if (!repository) return;
    props.onSelectRepository(repository.id);
    props.onSelectFile(path, stage);
  }

  function selectFileRows(event: ReactMouseEvent | ReactKeyboardEvent, path: string, stage: ChangeStage, orderedPaths: string[]): void {
    if (!repository) return;
    const current = fileSelection?.repositoryId === repository.id && fileSelection.stage === stage ? fileSelection : null;
    const next = selectPaths({
      orderedPaths,
      selectedPaths: current?.selectedPaths ?? [],
      anchor: current?.anchor ?? null,
      clickedPath: path,
      range: event.shiftKey,
      additive: event.ctrlKey || event.metaKey,
    });
    setFileSelection({ ...next, repositoryId: repository.id, stage });
    selectRepositoryFile(path, stage);
  }

  function openFileMenu(target: LocalChangeMenuTarget, position: { x: number; y: number }, anchor?: HTMLElement): void {
    if (target.paths) {
      const paths = [...new Set(target.paths)];
      if (!paths.length) return;
      if (paths.length > 1 && target.kind === 'file' && repository) {
        setFileSelection({ repositoryId: repository.id, stage: target.stage, selectedPaths: paths, anchor: paths[0] ?? null });
      }
    }
    props.onFileMenu(target, position, anchor);
  }

  function handleRowKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || !target.hasAttribute('data-git-file-select')) return;
    event.preventDefault();
    const rows = visibleFileRows(event.currentTarget);
    const index = rows.indexOf(target);
    if (index < 0) return;
    const next = rows[index + (event.key === 'ArrowUp' ? -1 : 1)];
    if (!next) return;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    next.click();
  }

  const selectedStatus = repository?.snapshot.fileStatuses.find((file) => file.path === props.selectedFilePath);
  const fileStatus: FileStatus | undefined = conflicts.has(props.selectedFilePath) ? 'conflict' : selectedStatus?.category === 'untracked' ? 'untracked' : selectedStatus?.category;
  const selectedIsConflict = Boolean(repository && conflicts.has(props.selectedFilePath));
  const skipDiffFetch = Boolean(repository && props.selectedFilePath && (selectedIsConflict || selectedStatus?.category === 'untracked'));
  /** 工作台快照不携带补丁正文，选中文件按真实暂存范围单独读取。 */
  const [diffRetry, setDiffRetry] = useState(0);
  const diffKey = repository && props.selectedFilePath && !skipDiffFetch ? JSON.stringify([repository.id, props.selectedFilePath, props.selectedFileStage, props.previewRevision ?? '', diffRetry]) : '';
  const [diffState, setDiffState] = useState<{ key: string; diff: GitDiffSummary | null; loading: boolean; error: unknown }>({
    key: '',
    diff: null,
    loading: false,
    error: null,
  });
  useEffect(() => {
    if (!diffKey || !repository || !props.selectedFilePath) {
      setDiffState({ key: '', diff: null, loading: false, error: null });
      return;
    }
    let active = true;
    setDiffState({ key: diffKey, diff: null, loading: true, error: null });
    void props
      .loadFileDiff(repository.id, props.selectedFilePath, props.selectedFileStage)
      .then((diff) => {
        if (active) setDiffState({ key: diffKey, diff, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (active) setDiffState({ key: diffKey, diff: null, loading: false, error });
      });
    return () => {
      active = false;
    };
  }, [diffKey]);
  const currentDiff = diffState.key === diffKey ? diffState : null;
  const diffLoading = Boolean(diffKey && currentDiff?.loading);
  const diffError = diffKey && currentDiff?.error ? currentDiff.error : null;
  const selectedDiff =
    currentDiff?.diff?.fileDiffs.find((file) => (file.newPath === props.selectedFilePath || file.oldPath === props.selectedFilePath) && matchesSubtree(file.newPath || file.oldPath)) ?? currentDiff?.diff?.fileDiffs[0] ?? null;
  const hasTextPatch = Boolean(selectedDiff && selectedDiff.hunks.length > 0);

  return (
    <div className="project-git-changes-layout project-git-navigator-layout" data-commit-active={commitActive}>
      <aside className="project-git-change-tree" data-empty={emptyVisibleChanges || undefined} onKeyDown={handleRowKeyDown}>
        {repository && conflicts.size > 0 ? (
          <section className="project-git-conflict-files" aria-label={props.zh ? '冲突文件' : 'Conflicted files'}>
            <header>
              <WarningCircle aria-hidden="true" />
              <strong>{props.zh ? `冲突文件 (${conflicts.size})` : `Conflicts (${conflicts.size})`}</strong>
              <Button variant="secondary" size="compact" disabled={props.busy !== null} onClick={() => props.onResolveConflicts(repository.id)}>
                {props.zh ? '处理冲突' : 'Resolve'}
              </Button>
            </header>
            {[...conflicts].map((path) => (
              <Button unstyled type="button" key={path} className={path === props.selectedFilePath ? 'is-current' : ''} onClick={() => selectRepositoryFile(path, 'unstaged')} data-icon-tooltip={path}>
                <FileTypeIcon path={path} />
                <span data-file-status="conflict">{path}</span>
              </Button>
            ))}
          </section>
        ) : null}
        <header>
          <strong>{props.zh ? '变更文件' : 'Changed files'}</strong>
          <span className="project-git-file-view-control" data-icon-tooltip={fileView === 'flat' ? (props.zh ? '平铺结构' : 'Flat view') : props.zh ? '树状结构' : 'Tree view'}>
            {fileView === 'flat' ? <ListBullets aria-hidden="true" /> : <TreeStructure aria-hidden="true" />}
            <CaretDown aria-hidden="true" />
            <select
              className="project-git-file-view-select"
              aria-label={props.zh ? `文件显示方式：${fileView === 'flat' ? '平铺结构' : '树状结构'}` : `File view: ${fileView === 'flat' ? 'Flat view' : 'Tree view'}`}
              value={fileView}
              disabled={!repository || visibleChangeCount === 0}
              onChange={(event) => {
                const next = event.currentTarget.value === 'flat' ? 'flat' : 'tree';
                setFileView(next);
                try {
                  localStorage.setItem('zeus.git.file-view.v1', next);
                } catch {
                  /* 存储不可用时保留当前会话选择。 */
                }
              }}
            >
              <option value="tree">{props.zh ? '树状结构' : 'Tree view'}</option>
              <option value="flat">{props.zh ? '平铺结构' : 'Flat view'}</option>
            </select>
          </span>
          <span>{visibleChangeCount}</span>
          {props.subtree?.repositoryId === repository?.id ? (
            <button type="button" onClick={props.onClearSubtree}>
              {props.zh ? '清除目录筛选' : 'Clear folder filter'}
            </button>
          ) : null}
        </header>
        <p className="project-git-file-selection-status" role="status" aria-live="polite">
          {selectedRows.length
            ? props.zh
              ? `已选择 ${selectedRows.length} 个文件 · 右键批量操作`
              : `${selectedRows.length} files selected · Right-click for actions`
            : props.zh
              ? 'Shift 连选 · Ctrl / ⌘ 多选'
              : 'Shift for range · Ctrl / ⌘ to select multiple'}
        </p>
        {emptyVisibleChanges ? (
          <div className="project-git-clean-state" role="status">
            <span className="project-git-empty-symbol">
              <CheckCircle aria-hidden="true" />
            </span>
            <strong>{workspaceClean ? (props.zh ? '工作区干净' : 'Working tree clean') : props.zh ? '没有匹配的更改' : 'No matching changes'}</strong>
            <span>{workspaceClean ? (props.zh ? '没有待暂存或提交的文件。' : 'There are no files to stage or commit.') : props.zh ? '调整文件或目录筛选可查看其他更改。' : 'Adjust the file or folder filter to view other changes.'}</span>
          </div>
        ) : (
          <div className="project-git-stage-panels">
            {(['staged', 'unstaged'] as const).map((stage) => {
              const files = visibleStageFiles[stage];
              const title = stage === 'staged' ? (props.zh ? '已暂存' : 'Staged') : props.zh ? '未暂存' : 'Unstaged';
              return (
                <Fragment key={stage}>
                  {stage === 'unstaged' ? <GitPaneSeparator name="stages" label={props.zh ? '调整已暂存与未暂存区域高度' : 'Resize staged and unstaged panels'} axis="y" initial={50} min={15} max={85} /> : null}
                  <section className="project-git-stage-panel" aria-label={title}>
                    <header
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!repository) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        openFileMenu({ kind: 'stage', repositoryId: repository.id, ref: title, stage, paths: files }, { x: event.clientX || rect.left, y: event.clientY || rect.bottom + 4 });
                      }}
                    >
                      <label className="project-git-stage-select-all">
                        <input
                          type="checkbox"
                          checked={stage === 'staged' && files.length > 0}
                          disabled={!repository || !files.length || props.busy !== null}
                          aria-label={stage === 'staged' ? (props.zh ? '取消暂存全部显示文件' : 'Unstage all displayed files') : props.zh ? '暂存全部显示文件' : 'Stage all displayed files'}
                          data-icon-tooltip={stage === 'staged' ? (props.zh ? '取消暂存全部显示文件' : 'Unstage all displayed files') : props.zh ? '暂存全部显示文件' : 'Stage all displayed files'}
                          onChange={() => {
                            if (repository && files.length && !props.busy)
                              void props.onExecute(
                                repository,
                                { type: stage === 'staged' ? 'unstage' : 'stage', paths: files },
                                stage === 'staged' ? (props.zh ? '取消暂存全部显示文件' : 'Unstage all displayed files') : props.zh ? '暂存全部显示文件' : 'Stage all displayed files',
                              );
                          }}
                        />
                        <strong>{title}</strong>
                      </label>
                      <span>{files.length}</span>
                    </header>
                    <div className="project-git-stage-scroll">
                      {repository && files.length > 0 ? (
                        <ChangeDirectoryTree
                          view={fileView}
                          files={files}
                          stage={stage}
                          repository={repository}
                          busy={props.busy}
                          zh={props.zh}
                          selectedPaths={fileSelection?.stage === stage && fileSelection.repositoryId === repository.id ? selectedRows : []}
                          onSelectRows={selectFileRows}
                          onVisiblePathsChange={(nextStage, orderedPaths) => {
                            setFileSelection((current) => {
                              if (!current || current.repositoryId !== repository.id || current.stage !== nextStage) return current;
                              const nextSelected = pruneSelection(current.selectedPaths, orderedPaths);
                              const anchor = current.anchor && orderedPaths.includes(current.anchor) ? current.anchor : null;
                              return nextSelected.join('\0') === current.selectedPaths.join('\0') && anchor === current.anchor ? current : { ...current, selectedPaths: nextSelected, anchor };
                            });
                          }}
                          onOpenDiff={props.onOpenDiff}
                          onFileMenu={(target, position, anchor) => openFileMenu(target, position, anchor)}
                          onExecute={props.onExecute}
                        />
                      ) : (
                        <p className="project-git-stage-empty">{stage === 'staged' ? (props.zh ? '暂无已暂存文件' : 'No staged files') : props.zh ? '暂无未暂存文件' : 'No unstaged files'}</p>
                      )}
                    </div>
                  </section>
                </Fragment>
              );
            })}
          </div>
        )}
      </aside>
      <GitPaneSeparator name="files" label={props.zh ? '调整文件列表宽度' : 'Resize file list'} initial={30} min={15} max={65} />
      <main className="project-git-change-diff">
        {emptyVisibleChanges ? (
          <div className="project-git-change-diff-empty" role="status">
            <span className="project-git-empty-symbol">
              <CheckCircle aria-hidden="true" />
            </span>
            <strong>{workspaceClean ? (props.zh ? '当前分支没有本地更改' : 'No local changes on this branch') : props.zh ? '当前目录没有可比较的变更' : 'No comparable changes in this folder'}</strong>
            <span>
              {workspaceClean
                ? props.zh
                  ? '修改文件后，可在这里逐项查看差异。'
                  : 'Edit a file to inspect its diff here.'
                : props.zh
                  ? '清除目录筛选，或选择其他目录查看差异。'
                  : 'Clear the folder filter or select another folder to inspect changes.'}
            </span>
          </div>
        ) : repository && props.selectedFilePath ? (
          diffLoading ? (
            <p className="project-git-empty-copy" role="status">
              {props.zh ? '正在读取当前文件差异…' : 'Loading the current file diff…'}
            </p>
          ) : diffError ? (
            <div className="project-git-change-diff-empty" role="alert">
              <strong>{props.zh ? '无法读取当前文件差异' : 'Could not load the current file diff'}</strong>
              <span>{formatVisibleApplicationError(diffError, props.zh ? 'zh-CN' : 'en')}</span>
              <Button variant="secondary" size="compact" onClick={() => setDiffRetry((value) => value + 1)}>
                {props.zh ? '重新读取' : 'Retry'}
              </Button>
            </div>
          ) : hasTextPatch && selectedDiff ? (
            <GitLocalLineChanges
              key={`${repository.id}:${props.selectedFilePath}:${props.selectedFileStage}`}
              repository={repository}
              file={selectedDiff}
              path={props.selectedFilePath}
              stage={props.selectedFileStage}
              revision={props.previewRevision}
              zh={props.zh}
              busy={props.busy !== null}
              onExecute={(action, label) => props.onExecute(repository, action, label)}
              onConfirm={(action, title, description) => props.onConfirmAction(repository, action, title, description, true)}
            />
          ) : (
            <SideBySideDiff
              fileStatus={fileStatus}
              previewRequest={{ kind: 'project-git', projectId: props.projectId, repositoryId: repository.id, path: props.selectedFilePath, stage: props.selectedFileStage }}
              revision={props.previewRevision}
              diff={selectedDiff ? { isRepository: true, files: [selectedDiff.newPath || selectedDiff.oldPath], diffText: currentDiff?.diff?.diffText ?? '', fileDiffs: [selectedDiff] } : null}
              zh={props.zh}
              title={props.selectedFilePath}
            />
          )
        ) : (
          <p className="project-git-empty-copy">{props.zh ? '选择一个文件查看差异。' : 'Select a file to inspect its diff.'}</p>
        )}
      </main>
      {commitActive ? (
        <>
          <GitPaneSeparator name="commit" label={props.zh ? '调整提交区域高度' : 'Resize commit panel'} axis="y" initial={65} min={25} max={85} />
          <aside className="project-git-commit-rail project-git-commit-composer">
            <div className="project-git-commit-summary" role="status">
              <strong>{repository?.name ?? (props.zh ? '请选择仓库' : 'Select a repository')}</strong>
              <small>{merging ? (props.zh ? '合并提交' : 'Merge commit') : props.zh ? `${stagedCount} 个已暂存文件 · 仅提交当前仓库` : `${stagedCount} staged files · Current repository only`}</small>
              {commitHint ? <small>{commitHint}</small> : null}
            </div>
            <div className="project-git-commit-message">
              <div className="project-git-commit-message-heading">
                <label htmlFor="project-git-commit-message">{props.zh ? '提交说明' : 'Commit message'}</label>
                <div className="project-git-commit-generation-controls">
                  <small className="project-git-commit-generation-feedback" role="status" data-icon-tooltip={props.commitModelsError || undefined}>
                    {!props.commitModelsLoading && !props.commitModels.length
                      ? props.zh
                        ? '暂无可用模型，请在设置中配置模型连接后刷新。'
                        : 'No models available. Configure a model connection in Settings, then refresh.'
                      : props.generationFeedback || props.commitModelsError}
                  </small>
                  <select
                    aria-label={props.zh ? '生成提交说明的模型' : 'Commit message model'}
                    value={props.commitModelRef}
                    disabled={props.commitModelsLoading || props.generatingCommitFor !== null || props.commitModels.length === 0}
                    onChange={(event) => props.onSelectCommitModel(event.currentTarget.value)}
                  >
                    {!props.commitModelRef ? <option value="">{props.commitModelsLoading ? (props.zh ? '正在加载模型…' : 'Loading models…') : props.zh ? '没有可用模型' : 'No available models'}</option> : null}
                    {props.commitModels.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    disabled={props.commitModelsLoading || props.generatingCommitFor !== null}
                    onClick={props.onRefreshCommitModels}
                    data-icon-tooltip={props.zh ? '刷新模型列表' : 'Refresh models'}
                    aria-label={props.zh ? '刷新模型列表' : 'Refresh models'}
                  >
                    <ArrowsClockwise aria-hidden="true" />
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={!generating && (!repository || stagedCount === 0 || props.busy !== null || props.generatingCommitFor !== null || props.commitModelsLoading || !props.commitModelRef)}
                    onClick={() => {
                      if (generating) props.onStopCommitGeneration();
                      else if (repository) void props.onGenerateCommitMessage(repository);
                    }}
                  >
                    {generating ? (props.zh ? '停止生成' : 'Stop generating') : props.zh ? 'AI 生成' : 'Generate with AI'}
                  </Button>
                  <GitCommitGenerationSettingsButton client={props.modelsClient} projectId={props.projectId} zh={props.zh} disabled={props.busy !== null || generating} />
                </div>
              </div>
              <textarea
                ref={commitInputRef}
                id="project-git-commit-message"
                value={message}
                rows={3}
                placeholder={props.zh ? '简要描述本次修改，可换行补充详情' : 'Describe this change; add details on subsequent lines'}
                disabled={!repository || props.busy !== null || generating}
                onChange={(event) => {
                  if (repository) props.onCommitMessageChange(repository.id, event.currentTarget.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !event.nativeEvent.isComposing && !props.busy && !generating) {
                    event.preventDefault();
                    setEditingRepository(null);
                  }
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void commitCurrentRepository();
                  }
                }}
              />
            </div>
            <div className="project-git-commit-actions">
              {props.repositories.length > 1 ? (
                <Button variant="secondary" onClick={props.onCommit} disabled={props.busy !== null}>
                  {props.zh ? '多仓库提交…' : 'Commit across repositories…'}
                </Button>
              ) : null}
              <label
                className="project-git-commit-push-option"
                title={pushRef ? `${pushRef}${pushTarget ? '' : ''}` : props.zh ? '请先配置远程与分支推送目标；游离 HEAD 无法自动推送。' : 'Configure a remote and branch target first; detached HEAD cannot be pushed automatically.'}
              >
                <input type="checkbox" checked={pushAfterCommit} disabled={!pushRef || props.busy !== null || generating} onChange={(event) => setPushSelection(event.currentTarget.checked ? pushKey : null)} />
                <span>{props.zh ? '提交后推送' : 'Push after commit'}</span>
                {pushRef ? <code>{pushRef}</code> : <small>{props.zh ? '暂无可用目标' : 'No target available'}</small>}
              </label>
              <Button variant="secondary" disabled={props.busy !== null || generating} onClick={() => setEditingRepository(null)}>
                {props.zh ? '取消' : 'Cancel'}
              </Button>
              <Button variant="primary" onClick={() => void commitCurrentRepository()} disabled={!canCommit} busy={props.busy?.action === 'commit' || props.busy?.action === 'push'}>
                {pushAfterCommit ? (props.zh ? '提交并推送' : 'Commit and push') : commitLabel}
              </Button>
            </div>
          </aside>
        </>
      ) : (
        <aside className="project-git-commit-collapsed">
          <span data-icon-tooltip={repository?.name}>{repository?.name ?? (props.zh ? '提交' : 'Commit')}</span>
          <button
            type="button"
            disabled={!repository || (workspaceClean && !merging)}
            aria-label={workspaceClean && !merging ? (props.zh ? '当前仓库没有可提交的变更' : 'No changes to commit in this repository') : props.zh ? '展开提交说明编辑区' : 'Expand commit message editor'}
            onClick={() => {
              if (repository) setEditingRepository(repository.id);
            }}
          >
            {message.split(/\r?\n/u)[0] ||
              (workspaceClean && !merging
                ? props.zh
                  ? '工作区干净'
                  : 'Working tree clean'
                : hasCommitContents
                  ? props.zh
                    ? '填写提交说明…'
                    : 'Enter a commit message…'
                  : props.zh
                    ? '先暂存文件，再填写提交说明…'
                    : 'Stage files before entering a commit message…')}
          </button>
        </aside>
      )}
    </div>
  );
}

function ChangeDirectoryTree(props: {
  view: 'tree' | 'flat';
  files: string[];
  stage: ChangeStage;
  repository: ProjectGitRepositoryWorkbenchItem;
  busy: BusyState;
  zh: boolean;
  selectedPaths: string[];
  onSelectRows: (event: ReactMouseEvent | ReactKeyboardEvent, path: string, stage: ChangeStage, orderedPaths: string[]) => void;
  onVisiblePathsChange: (stage: ChangeStage, orderedPaths: string[]) => void;
  onOpenDiff: (repository: ProjectGitRepositoryWorkbenchItem, filePath: string, options?: { stage?: 'combined' | ChangeStage }) => void;
  onFileMenu: (target: LocalChangeMenuTarget, position: { x: number; y: number }, anchor?: HTMLElement) => void;
  onExecute: (repository: ProjectGitRepositoryWorkbenchItem, action: ProjectGitAction, label: string) => Promise<ExecutionOutcome>;
}) {
  const root = useRef<HTMLDivElement>(null);
  function orderedPaths(): string[] {
    return [...(root.current?.querySelectorAll<HTMLButtonElement>('[data-git-file-select]') ?? [])]
      .filter((row) => !row.closest('details:not([open])') && row.checkVisibility())
      .map((row) => row.dataset.gitFilePath ?? '')
      .filter(Boolean);
  }
  const groups = useMemo(() => {
    const untrackedPaths = new Set(props.repository.snapshot.fileStatuses.filter((file) => file.category === 'untracked').map((file) => file.path));
    return [false, true].map((untracked) => {
      const paths = props.files.filter((path) => untrackedPaths.has(path) === untracked);
      return {
        untracked,
        count: paths.length,
        nodes: props.view === 'flat' ? [...paths].sort((a, b) => a.localeCompare(b)).map((path): ChangeTreeNode => ({ name: path, path, file: true, children: new Map() })) : [...buildChangeTree(paths).children.values()],
      };
    });
  }, [props.files, props.view, props.repository.snapshot.fileStatuses]);
  return (
    <div ref={root} className="project-git-change-directory-tree" role="group" aria-label={props.zh ? '更改文件多选列表' : 'Changed file selection'}>
      {groups
        .filter((group) => group.count > 0)
        .map((group) => {
          const entries = group.nodes.map((node) => <ChangeTreeEntry key={node.path} node={node} depth={0} {...props} orderedPaths={orderedPaths} onTreeToggle={() => props.onVisiblePathsChange(props.stage, orderedPaths())} />);
          return group.untracked ? (
            <details key="untracked" className="project-git-change-folder" open onToggle={() => props.onVisiblePathsChange(props.stage, orderedPaths())}>
              <summary>
                <CaretRight aria-hidden="true" />
                <Folder aria-hidden="true" />
                <span>{props.zh ? '未跟踪文件' : 'Unversioned Files'}</span>
                <small>{group.count}</small>
              </summary>
              {entries}
            </details>
          ) : (
            <Fragment key="tracked">{entries}</Fragment>
          );
        })}
    </div>
  );
}

function ChangeTreeEntry(
  props: Parameters<typeof ChangeDirectoryTree>[0] & {
    node: ChangeTreeNode;
    depth: number;
    orderedPaths: () => string[];
    onTreeToggle: () => void;
  },
) {
  const { node, depth } = props;
  if (!node.file) {
    const descendantPaths = props.files.filter((path) => path === node.path || path.startsWith(`${node.path}/`));
    return (
      <details className="project-git-change-folder" open onToggle={props.onTreeToggle}>
        <summary
          data-git-context={JSON.stringify({ kind: 'directory', repositoryId: props.repository.id, ref: node.path, stage: props.stage })}
          style={{ paddingLeft: `${depth * 13 + 6}px` }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            props.onFileMenu({ kind: 'directory', repositoryId: props.repository.id, ref: node.path, stage: props.stage, paths: descendantPaths }, { x: event.clientX || rect.left, y: event.clientY || rect.bottom + 4 });
          }}
        >
          <CaretRight aria-hidden="true" />
          <Folder aria-hidden="true" />
          <span>{node.name}</span>
        </summary>
        {Array.from(node.children.values()).map((child) => (
          <ChangeTreeEntry key={child.path} {...props} node={child} depth={depth + 1} />
        ))}
      </details>
    );
  }
  const selected = props.selectedPaths.includes(node.path);
  const checked = props.stage === 'staged';
  const status = props.repository.snapshot.fileStatuses.find((file) => file.path === node.path);
  const conflicted = props.repository.snapshot.conflictFiles.includes(node.path);
  const category = conflicted ? 'conflict' : gitFileStatusCategory(status, props.stage);
  const statusLabel = gitFileStatusLabel(category, props.zh);
  const { name: fileName, directory } = displayPathParts(node.name, props.view === 'flat');
  const submodule = status?.isSubmodule || props.repository.snapshot.submodules?.some((item) => item.path === node.path);
  const openContextMenu = (event: ReactMouseEvent, anchor?: HTMLElement) => {
    event.preventDefault();
    event.stopPropagation();
    const ordered = props.orderedPaths();
    const currentSelection = props.selectedPaths.includes(node.path) ? pruneSelection(props.selectedPaths, ordered) : [];
    const paths = currentSelection.length ? currentSelection : [node.path];
    if (!currentSelection.length) props.onSelectRows(event, node.path, props.stage, ordered);
    const rect = anchor?.getBoundingClientRect();
    props.onFileMenu({ kind: 'file', repositoryId: props.repository.id, ref: node.path, stage: props.stage, paths }, { x: event.clientX || rect?.left || 0, y: event.clientY || (rect?.bottom ?? 0) + 4 }, anchor);
  };
  return (
    <div
      className={`project-git-change-file-row${selected ? ' is-current' : ''}`}
      data-git-file-path={node.path}
      data-git-context={JSON.stringify({ kind: 'file', repositoryId: props.repository.id, ref: node.path, stage: props.stage })}
      onContextMenu={(event) => openContextMenu(event)}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={props.busy !== null}
        title={conflicted ? (props.zh ? '暂存磁盘上的合并结果并标记为已解决' : 'Stage the merge result on disk and mark it resolved') : undefined}
        aria-label={checked ? (props.zh ? `取消暂存 ${node.path}` : `Unstage ${node.path}`) : props.zh ? `暂存 ${node.path}` : `Stage ${node.path}`}
        onChange={() =>
          void props.onExecute(props.repository, checked ? { type: 'unstage', paths: [node.path] } : { type: 'stage', paths: [node.path] }, checked ? (props.zh ? '取消暂存文件' : 'Unstage file') : props.zh ? '暂存文件' : 'Stage file')
        }
      />
      <button
        type="button"
        className="project-git-change-file-main"
        data-git-file-select
        data-git-file-path={node.path}
        title={`${node.path} · ${statusLabel}`}
        aria-label={`${statusLabel} ${node.path}`}
        aria-pressed={selected}
        style={{ marginLeft: `${depth * 13}px` }}
        onClick={(event) => props.onSelectRows(event, node.path, props.stage, props.orderedPaths())}
        onKeyDown={(event) => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          props.onFileMenu(
            { kind: 'file', repositoryId: props.repository.id, ref: node.path, stage: props.stage, paths: props.selectedPaths.includes(node.path) ? props.selectedPaths : [node.path] },
            { x: rect.left, y: rect.bottom + 4 },
            event.currentTarget,
          );
        }}
        onDoubleClick={(event) => {
          if (!event.shiftKey && !event.ctrlKey && !event.metaKey) props.onOpenDiff(props.repository, node.path, { stage: props.stage });
        }}
      >
        {submodule && !conflicted ? <Folder aria-hidden="true" /> : <GitFileStatusIcon category={category} zh={props.zh} />}
        <span className="project-git-change-file-label">
          <strong>{fileName}</strong>
          {directory ? <small>{directory}</small> : null}
        </span>
      </button>
      <button
        type="button"
        className="project-git-file-actions"
        aria-label={props.zh ? `${node.path} · 文件操作` : `${node.path} · File actions`}
        title={props.zh ? '文件操作' : 'File actions'}
        aria-haspopup="menu"
        onClick={(event) => openContextMenu(event, event.currentTarget)}
      >
        <DotsThree aria-hidden="true" />
      </button>
    </div>
  );
}
