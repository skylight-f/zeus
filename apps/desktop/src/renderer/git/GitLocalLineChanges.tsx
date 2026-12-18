import { useEffect, useMemo, useRef, useState } from 'react';
import type { GitFileDiff, ProjectGitAction, ProjectGitRepositoryWorkbenchItem } from '../apiClient.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { GitContextMenu } from './GitContextMenu.js';
import { LocalDiffViewer, type GitDiffLineControls } from './LocalDiffViewer.js';
import { buildLineSelectionPatch, invertGitPatch, type LineSelection } from './localLinePatch.js';
import type { ExecutionOutcome } from './gitWorkbenchTypes.js';
import type { ChangeStage } from './LocalChangesSurface.js';

function pruneSelection(selectedPaths: readonly string[], orderedPaths: readonly string[]): string[] {
  const selected = new Set(selectedPaths);
  return [...new Set(orderedPaths)].filter((path) => selected.has(path));
}

function selectLines(input: { orderedPaths: readonly string[]; selectedPaths: readonly string[]; anchor: string | null; clickedPath: string; range?: boolean; additive?: boolean }): { selectedPaths: string[]; anchor: string | null } {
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

type LineOperation = 'stage' | 'unstage' | 'discard';
type ReadOnlyReason = 'filter' | 'file-type' | 'binary' | 'metadata';

/** 单个文件的逐行差异与操作条，支持逐行选择、区块操作和右键菜单。 */
export function GitLocalLineChanges(props: {
  repository: ProjectGitRepositoryWorkbenchItem;
  file: GitFileDiff;
  path: string;
  stage: ChangeStage;
  revision?: string;
  zh: boolean;
  busy: boolean;
  onExecute: (action: ProjectGitAction, label: string) => Promise<ExecutionOutcome>;
  onConfirm: (action: ProjectGitAction, title: string, description: string) => void;
}) {
  const text = (cn: string, en: string) => (props.zh ? cn : en);
  const identity = useMemo(
    () => JSON.stringify([props.repository.id, props.path, props.stage, props.revision ?? '', props.file.changeType, props.file.addedLines, props.file.deletedLines, props.file.hunks.map((hunk) => hunk.header).join('\u0001')]),
    [props.repository.id, props.path, props.stage, props.revision, props.file],
  );
  const readOnlyReason: ReadOnlyReason | undefined = props.file.isSubmodule
    ? 'file-type'
    : !props.file.hunks.length
      ? 'metadata'
      : props.file.changeType === 'renamed' || props.file.changeType === 'deleted' || (props.file.oldPath && props.file.newPath && props.file.oldPath !== props.file.newPath)
        ? 'file-type'
        : undefined;
  const [selection, setSelection] = useState<{ version: string; selectedPaths: string[]; anchor: string | null } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; keys: string[]; version: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const gate = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => setMenu(null), [identity]);
  const selected = selection && selection.version === identity ? selection.selectedPaths : [];
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const allKeys = useMemo(() => props.file.hunks.flatMap((hunk, hunkIndex) => hunk.lines.flatMap((line, index) => (['addition', 'deletion'].includes(line.type) ? [`${hunkIndex}:${index}`] : []))), [props.file]);
  const primary: LineOperation = props.stage === 'staged' ? 'unstage' : 'stage';
  const disabled = props.busy || pending || Boolean(error) || Boolean(readOnlyReason);

  const messages: Record<ReadOnlyReason, string> = {
    filter: text('文件使用 Git filter（如 LFS），请使用整文件操作。', 'This file uses a Git filter (such as LFS). Use whole-file actions.'),
    binary: text('二进制差异请使用整文件操作或外部工具。', 'Use whole-file actions or external tools for binary changes.'),
    'file-type': props.file.isSubmodule
      ? text('子模块的引用版本已变更，不支持按行操作。请在左侧文件列表中右键操作整个子模块。', 'The referenced submodule commit has changed. Line actions are unavailable; right-click the submodule in the file list for whole-entry actions.')
      : text('重命名、已删除或特殊文件不支持按行操作，请在左侧文件列表中右键处理整个条目。', 'Renamed, deleted or special files do not support line actions. Right-click the entry in the file list for whole-entry actions.'),
    metadata: text('该文件没有可逐行操作的文本差异，请使用整文件操作或外部工具。', 'This file has no actionable text diff. Use whole-file actions or external tools.'),
  };

  function selectionFor(keys: string[]): LineSelection[] {
    const picked = new Set(keys);
    return (
      props.file.hunks
        .map((hunk, hunkIndex) => ({
          hunk: hunkIndex,
          lines: hunk.lines.flatMap((line, lineIndex) => (['addition', 'deletion'].includes(line.type) && picked.has(`${hunkIndex}:${lineIndex}`) ? [lineIndex] : [])),
        }))
        .filter((row) => row.lines.length > 0) ?? []
    );
  }

  function actionFor(operation: LineOperation, keys: string[]): { action: ProjectGitAction; label: string } | null {
    if (disabled || !keys.length) return null;
    const selectedLines = selectionFor(keys);
    if (!selectedLines.length) return null;
    if (operation === 'stage') {
      const patch = buildLineSelectionPatch(props.file, selectedLines, false);
      if (!patch) return null;
      return { action: { type: 'apply_patch', patch, target: 'index' }, label: text('暂存所选行', 'Stage selected lines') };
    }
    if (operation === 'unstage') {
      const patch = buildLineSelectionPatch(props.file, selectedLines, true);
      if (!patch) return null;
      return { action: { type: 'apply_patch', patch, target: 'index' }, label: text('取消暂存所选行', 'Unstage selected lines') };
    }
    const forward = buildLineSelectionPatch(props.file, selectedLines, true);
    if (!forward) return null;
    return {
      action: { type: 'apply_patch', patch: invertGitPatch(forward), reverse: true, target: 'worktree' },
      label: text('放弃所选行', 'Discard selected lines'),
    };
  }

  async function execute(operation: LineOperation, keys: string[]): Promise<void> {
    const value = actionFor(operation, keys);
    if (!value || gate.current) return;
    gate.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await props.onExecute(value.action, value.label);
      if (alive.current && outcome === 'completed') {
        setSelection(null);
        setMenu(null);
      }
    } catch (cause) {
      if (alive.current) setError(cause);
    } finally {
      gate.current = false;
      if (alive.current) setPending(false);
    }
  }

  function discard(keys: string[]): void {
    const value = actionFor('discard', keys);
    if (!value) return;
    const all = keys.length === allKeys.length;
    const extra = props.file.changeType === 'added' && all ? text('所选内容覆盖全部新增行，未跟踪文件将被删除。', 'The selection covers every added line; the untracked file will be deleted.') : '';
    props.onConfirm(
      value.action,
      text('放弃所选行', 'Discard selected lines'),
      text(`将放弃“${props.path}”中选择的 ${keys.length} 条增删行，保留其他未选更改。${extra}`, `Discard ${keys.length} selected changed lines in “${props.path}”, retaining other changes. ${extra}`),
    );
    setMenu(null);
  }

  const controls: GitDiffLineControls = {
    selected: selectedSet,
    disabled,
    onSelect(hunk, line, event, order) {
      if (disabled) return;
      const clickedPath = `${hunk}:${line}`;
      setSelection((current) => ({
        version: identity,
        ...selectLines({
          orderedPaths: order,
          selectedPaths: current?.version === identity ? current.selectedPaths : [],
          anchor: current?.version === identity ? current.anchor : null,
          clickedPath,
          range: event.shiftKey,
          additive: event.ctrlKey || event.metaKey,
        }),
      }));
    },
    onContextMenu(event, hunk, line) {
      if (disabled) return;
      const key = `${hunk}:${line}`;
      const keys = selectedSet.has(key) ? selected : [key];
      if (!selectedSet.has(key)) setSelection({ version: identity, selectedPaths: keys, anchor: key });
      setMenu({ x: event.clientX, y: event.clientY, keys, version: identity });
    },
    onSelectAll() {
      if (!disabled) setSelection({ version: identity, selectedPaths: allKeys, anchor: allKeys[0] ?? null });
    },
    onClear() {
      setSelection(null);
    },
  };

  const toolbar = (
    <div className="git-lines-toolbar" aria-busy={pending}>
      <div className="git-lines-context">
        <p className="git-lines-status" role="status">
          {readOnlyReason ? messages[readOnlyReason] : text(`已选择 ${selected.length} 条增删行`, `${selected.length} changed lines selected`)}
        </p>
        {!readOnlyReason ? <small>{text('点击增删行；Shift 连选，Ctrl/⌘ 多选；右键操作。', 'Click changed lines; Shift for range, Ctrl/⌘ to toggle; right-click for actions.')}</small> : null}
      </div>
      {!readOnlyReason ? (
        <div className="git-lines-actions">
          <button type="button" disabled={disabled || !allKeys.length} onClick={controls.onSelectAll}>
            {text('全选更改行', 'Select changed lines')}
          </button>
          <button type="button" disabled={!selected.length || pending} onClick={controls.onClear}>
            {text('清除', 'Clear')}
          </button>
          <button type="button" data-primary disabled={disabled || !selected.length} onClick={() => void execute(primary, selected)}>
            {props.stage === 'staged' ? text('取消暂存所选行', 'Unstage selected lines') : text('暂存所选行', 'Stage selected lines')}
          </button>
          {props.stage === 'unstaged' ? (
            <button type="button" data-danger disabled={disabled || !selected.length} onClick={() => discard(selected)}>
              {text('放弃所选行…', 'Discard selected lines…')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  const hunkKeys = (index: number) => allKeys.filter((key) => key.startsWith(`${index}:`));

  return (
    <div className="git-line-changes">
      <LocalDiffViewer
        file={props.file}
        zh={props.zh}
        title={props.path}
        fill
        toolbar={toolbar}
        lineControls={readOnlyReason ? undefined : controls}
        hunkActionsDisabled={props.busy || pending}
        emptyMessage={
          error
            ? text('当前文件差异未能完整读取。', 'The current file diff could not be read completely.')
            : readOnlyReason
              ? messages[readOnlyReason]
              : text('当前文件没有可操作的文本更改。', 'No actionable text changes in the current file.')
        }
        onHunkAction={readOnlyReason ? undefined : (_file, _hunk, index) => void execute(primary, hunkKeys(index))}
        hunkActionLabel={props.stage === 'staged' ? text('取消暂存区块', 'Unstage hunk') : text('暂存区块', 'Stage hunk')}
        onHunkDiscard={readOnlyReason || props.stage !== 'unstaged' ? undefined : (_file, _hunk, index) => discard(hunkKeys(index))}
        hunkDiscardLabel={text('放弃区块…', 'Discard hunk…')}
      />
      {error ? (
        <div className="git-lines-error" role="alert">
          <VisibleApplicationError error={error} language={props.zh ? 'zh-CN' : 'en'} />
        </div>
      ) : null}
      {menu ? (
        <GitContextMenu
          x={menu.x}
          y={menu.y}
          title={text(`已选择 ${menu.keys.length} 条增删行`, `${menu.keys.length} changed lines selected`)}
          onClose={() => setMenu(null)}
          onError={(cause) => setError(cause)}
          items={[
            {
              label: primary === 'stage' ? text('暂存所选行', 'Stage selected lines') : text('取消暂存所选行', 'Unstage selected lines'),
              disabled: disabled || menu.version !== identity,
              run: () => execute(primary, menu.keys),
            },
            ...(props.stage === 'unstaged'
              ? [
                  {
                    label: text('放弃所选行…', 'Discard selected lines…'),
                    danger: true,
                    disabled: disabled || menu.version !== identity,
                    run: () => discard(menu.keys),
                  },
                ]
              : []),
            { label: text('全选更改行', 'Select changed lines'), separatorBefore: true, disabled, run: controls.onSelectAll },
            { label: text('清除选择', 'Clear selection'), run: controls.onClear },
          ]}
        />
      ) : null}
    </div>
  );
}
