import { ColumnsIcon as Columns } from '@phosphor-icons/react/dist/csr/Columns';
import { RowsIcon as Rows } from '@phosphor-icons/react/dist/csr/Rows';
import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { GitDiffHunk, GitFileDiff } from '../apiClient.js';
import { alignedDiffRows, type DiffCell } from './gitLocalDiffRows.js';
import { GitPaneSeparator } from './GitPaneSeparator.js';
import './gitLocalDiff.css';

type DiffViewMode = 'side-by-side' | 'unified';
type DiffLayout = DiffViewMode | 'added' | 'deleted';

export interface GitDiffLineControls {
  selected: ReadonlySet<string>;
  disabled: boolean;
  onSelect(hunk: number, line: number, event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, order: string[]): void;
  onContextMenu(event: ReactMouseEvent, hunk: number, line: number): void;
  onSelectAll(): void;
  onClear(): void;
}

function DiffFileHeading({ title }: { title: string }) {
  const separator = title.lastIndexOf('/');
  return (
    <div className="project-git-diff-file-heading" title={title}>
      {separator > 0 ? <span>{title.slice(0, separator)}</span> : null}
      <strong>{title.slice(separator + 1)}</strong>
    </div>
  );
}

/** 本地变更页的差异阅读器：按区块展示变更前后内容，并承载逐行与逐块操作。 */
export function LocalDiffViewer(props: {
  file: GitFileDiff;
  zh: boolean;
  title: string;
  toolbar?: ReactNode;
  emptyMessage?: string;
  lineControls?: GitDiffLineControls;
  fill?: boolean;
  hunkActionsDisabled?: boolean;
  onHunkAction?: (file: GitFileDiff, hunk: GitDiffHunk, index: number) => void;
  hunkActionLabel?: string;
  onHunkDiscard?: (file: GitFileDiff, hunk: GitDiffHunk, index: number) => void;
  hunkDiscardLabel?: string;
}) {
  const { file } = props;
  const [preferredMode, setPreferredMode] = useState<DiffViewMode>('side-by-side');
  const columns = useRef<HTMLDivElement>(null);
  const hunks = useRef<HTMLDivElement>(null);
  const [columnBounds, setColumnBounds] = useState({ min: 15, max: 85 });
  const changeType = file.changeType;
  const singleSided = changeType === 'added' || changeType === 'deleted';
  const layout: DiffLayout = singleSided ? changeType : preferredMode;
  const sideBySide = layout === 'side-by-side';
  const order = useMemo(
    () =>
      file.hunks.flatMap((hunk, hunkIndex) =>
        !sideBySide
          ? hunk.lines.flatMap((line, index) => (['addition', 'deletion'].includes(line.type) ? [`${hunkIndex}:${index}`] : []))
          : alignedDiffRows(hunk).flatMap((row) => [row.left, row.right].flatMap((cell) => (['addition', 'deletion'].includes(cell.kind) && cell.lineIndex !== undefined ? [`${hunkIndex}:${cell.lineIndex}`] : []))),
      ),
    [file, sideBySide],
  );
  useLayoutEffect(() => {
    const container = columns.current;
    const content = hunks.current;
    if (!sideBySide || !container || !content) return;
    const measure = () => {
      container.style.setProperty('--local-git-diff-scrollbar', `${Math.max(0, content.offsetWidth - content.clientWidth)}px`);
      const width = container.getBoundingClientRect().width;
      if (width <= 0) return;
      const dividerWidth = container.querySelector<HTMLElement>('.git-separator-diff-columns')?.offsetWidth ?? 1;
      const columnsWidth = Math.max(0, width - dividerWidth);
      const sideMinimum = Math.min(120, columnsWidth / 2);
      const next = { min: Math.max(15, (sideMinimum / width) * 100), max: Math.min(85, ((columnsWidth - sideMinimum) / width) * 100) };
      setColumnBounds((current) => (Math.abs(current.min - next.min) < 0.1 && Math.abs(current.max - next.max) < 0.1 ? current : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    measure();
    return () => {
      observer.disconnect();
      container.style.removeProperty('--local-git-diff-scrollbar');
    };
  }, [file, sideBySide]);
  if (file.hunks.length === 0) {
    return (
      <section className={`project-git-diff-preview project-git-local-diff${props.fill ? ' is-fill' : ''}`}>
        <header>
          <DiffFileHeading title={props.title} />
        </header>
        {props.toolbar}
        <p className="project-git-empty-copy">{props.emptyMessage ?? fileDiffEmptyMessage(file, props.zh)}</p>
      </section>
    );
  }
  const { oldPath, newPath } = file;
  return (
    <section className={`project-git-diff-preview project-git-local-diff${props.fill ? ' is-fill' : ''}`} aria-label={props.zh ? '文件差异' : 'File diff'}>
      <header>
        <DiffFileHeading title={props.title} />
        <span className="project-git-diff-stat">+{file.addedLines}</span>
        <em className="project-git-diff-stat">-{file.deletedLines}</em>
        {!singleSided ? (
          <span className="project-git-diff-mode" aria-label={props.zh ? '差异布局' : 'Diff layout'}>
            <button type="button" className={sideBySide ? 'is-active' : ''} aria-pressed={sideBySide} onClick={() => setPreferredMode('side-by-side')} title={props.zh ? '左右两栏' : 'Side-by-side'}>
              <Columns aria-hidden="true" />
            </button>
            <button type="button" className={layout === 'unified' ? 'is-active' : ''} aria-pressed={layout === 'unified'} onClick={() => setPreferredMode('unified')} title={props.zh ? '统一视图' : 'Unified'}>
              <Rows aria-hidden="true" />
            </button>
          </span>
        ) : null}
      </header>
      {props.toolbar}
      <div ref={columns} className="project-git-diff-side-by-side">
        {sideBySide ? (
          <div className="project-git-diff-side-head">
            <div className="project-git-diff-side-label">
              <strong>{props.zh ? '变更前' : 'Before'}</strong>
              {oldPath !== newPath ? <code title={oldPath}>{oldPath}</code> : null}
            </div>
            <GitPaneSeparator name="diff-columns" target=".project-git-diff-side-by-side" label={props.zh ? '调整变更前后差异列宽度' : 'Resize before and after diff columns'} initial={50} min={columnBounds.min} max={columnBounds.max} />
            <div className="project-git-diff-side-label">
              <strong>{props.zh ? '变更后' : 'After'}</strong>
              {oldPath !== newPath ? <code title={newPath}>{newPath}</code> : null}
            </div>
          </div>
        ) : null}
        <div ref={hunks} className="project-git-diff-hunks" role="region" tabIndex={0} aria-label={props.zh ? '差异区块' : 'Diff hunks'}>
          {file.hunks.map((hunk, index) => (
            <TextHunkSection
              key={`${hunk.header}:${index}`}
              file={file}
              hunk={hunk}
              index={index}
              layout={layout}
              zh={props.zh}
              actionsDisabled={props.hunkActionsDisabled === true}
              onAction={props.onHunkAction}
              actionLabel={props.hunkActionLabel}
              onDiscard={props.onHunkDiscard}
              discardLabel={props.hunkDiscardLabel}
              lineControls={props.lineControls}
              order={order}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function TextHunkSection(props: {
  file: GitFileDiff;
  hunk: GitDiffHunk;
  index: number;
  layout: DiffLayout;
  zh: boolean;
  actionsDisabled: boolean;
  onAction?: (file: GitFileDiff, hunk: GitDiffHunk, index: number) => void;
  actionLabel?: string;
  onDiscard?: (file: GitFileDiff, hunk: GitDiffHunk, index: number) => void;
  discardLabel?: string;
  lineControls?: GitDiffLineControls;
  order: string[];
}) {
  return (
    <section className="project-git-diff-hunk" aria-label={`${props.zh ? '区块' : 'Hunk'} ${props.index + 1}`}>
      <header className="project-git-diff-hunk-header">
        <span>
          <strong>
            {props.zh ? '区块' : 'Hunk'} {props.index + 1}
          </strong>
          <small title={props.hunk.header}>{hunkRangeLabel(props.hunk, props.layout, props.zh)}</small>
        </span>
        {props.onAction || props.onDiscard ? (
          <span className="project-git-diff-hunk-commands">
            {props.onAction ? (
              <button type="button" disabled={props.actionsDisabled} onClick={() => props.onAction?.(props.file, props.hunk, props.index)}>
                {props.actionLabel ?? (props.zh ? '应用区块' : 'Apply hunk')}
              </button>
            ) : null}
            {props.onDiscard ? (
              <button type="button" className="is-danger" disabled={props.actionsDisabled} onClick={() => props.onDiscard?.(props.file, props.hunk, props.index)}>
                {props.discardLabel ?? (props.zh ? '放弃区块' : 'Discard hunk')}
              </button>
            ) : null}
          </span>
        ) : null}
      </header>
      <TextHunkDiff hunk={props.hunk} layout={props.layout} zh={props.zh} lineControls={props.lineControls} hunkIndex={props.index} order={props.order} />
    </section>
  );
}

function TextHunkDiff(props: { hunk: GitDiffHunk; layout: DiffLayout; zh: boolean; lineControls?: GitDiffLineControls; hunkIndex: number; order: string[] }) {
  const compareVersions = props.layout === 'side-by-side' || props.layout === 'unified';
  const rows = useMemo(() => (compareVersions ? alignedDiffRows(props.hunk) : []), [props.hunk, compareVersions]);
  const paneLabels = {
    added: props.zh ? '新增文件内容' : 'Added file contents',
    deleted: props.zh ? '删除前的文件内容' : 'Deleted file contents',
    unified: props.zh ? '统一差异' : 'Unified diff',
  };
  const highlightedLines = useMemo(
    () => ({
      left: new Map(rows.flatMap((row) => (row.left.number !== null && row.left.highlight ? [[row.left.number, row.left.highlight] as const] : []))),
      right: new Map(rows.flatMap((row) => (row.right.number !== null && row.right.highlight ? [[row.right.number, row.right.highlight] as const] : []))),
    }),
    [rows],
  );
  return (
    <div className={`project-git-diff-hunk-body astragit-text-diff is-${props.layout}`}>
      {props.layout !== 'side-by-side' ? (
        <div className="astragit-diff-pane" role="region" tabIndex={0} aria-label={paneLabels[props.layout]}>
          <div className="astragit-diff-lines">
            {props.hunk.lines.map((line, index) => {
              const cell: DiffCell = { lineIndex: index, content: line.content, number: props.layout === 'added' ? line.newLineNumber : line.oldLineNumber, kind: line.type };
              cell.highlight =
                line.type === 'deletion' && line.oldLineNumber !== null ? highlightedLines.left.get(line.oldLineNumber) : line.type === 'addition' && line.newLineNumber !== null ? highlightedLines.right.get(line.newLineNumber) : undefined;
              return <TextDiffLine key={index} cell={cell} unified={props.layout === 'unified'} newNumber={line.newLineNumber} controls={props.lineControls} hunkIndex={props.hunkIndex} order={props.order} zh={props.zh} />;
            })}
          </div>
        </div>
      ) : (
        (['left', 'right'] as const).map((side) => (
          <div key={side} className={`astragit-diff-pane is-${side}`} role="region" tabIndex={0} aria-label={side === 'left' ? (props.zh ? '变更前' : 'Before changes') : props.zh ? '变更后' : 'After changes'}>
            <div className="astragit-diff-lines">
              {rows.map((row, index) => (
                <TextDiffLine
                  key={index}
                  cell={row[side]}
                  pairedLineIndex={row[side].kind === 'empty' ? row[side === 'left' ? 'right' : 'left'].lineIndex : undefined}
                  controls={props.lineControls}
                  hunkIndex={props.hunkIndex}
                  order={props.order}
                  zh={props.zh}
                />
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function TextDiffLine(props: { cell: DiffCell; pairedLineIndex?: number; unified?: boolean; newNumber?: number | null; controls?: GitDiffLineControls; hunkIndex: number; order: string[]; zh: boolean }) {
  const { cell, controls, hunkIndex, order } = props;
  const selectable = Boolean(controls && cell.lineIndex !== undefined && ['addition', 'deletion'].includes(cell.kind));
  const lineIndex = selectable ? cell.lineIndex : props.pairedLineIndex;
  const key = `${hunkIndex}:${lineIndex}`;
  const interactive = Boolean(controls && !controls.disabled && lineIndex !== undefined);
  const selected = Boolean(lineIndex !== undefined && controls?.selected.has(key));
  const number = cell.number ?? props.newNumber;
  const numberButton = selectable ? (
    <button
      type="button"
      className="astragit-diff-line-number git-line-select"
      data-line-key={key}
      disabled={props.controls!.disabled}
      aria-pressed={selected}
      aria-label={`${props.zh ? '选择' : 'Select'} ${cell.kind === 'addition' ? '+' : '−'} ${number}`}
      onClick={(event) => {
        event.stopPropagation();
        controls!.onSelect(hunkIndex, lineIndex!, event, order);
      }}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
          event.preventDefault();
          event.stopPropagation();
          props.controls!.onSelectAll();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          props.controls!.onClear();
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          const next = props.order[props.order.indexOf(key) + (event.key === 'ArrowUp' ? -1 : 1)];
          if (!next) return;
          event.preventDefault();
          const [hunk, line] = next.split(':').map(Number);
          event.currentTarget.closest('.project-git-diff-preview')?.querySelector<HTMLButtonElement>(`[data-line-key="${next}"]`)?.focus();
          if (event.shiftKey && !props.controls!.selected.size) props.controls!.onSelect(props.hunkIndex, cell.lineIndex!, { shiftKey: false, ctrlKey: false, metaKey: false }, props.order);
          if (!event.ctrlKey && !event.metaKey) props.controls!.onSelect(hunk!, line!, event, props.order);
        }
      }}
    >
      {number}
    </button>
  ) : null;
  return (
    <div
      className={`astragit-diff-line is-${cell.kind}`}
      data-line-selected={selected || undefined}
      data-line-interactive={interactive || undefined}
      onClick={
        interactive
          ? (event) => {
              const selection = event.currentTarget.ownerDocument.getSelection();
              if (event.detail > 1 || (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true))) return;
              event.currentTarget.closest('.project-git-diff-preview')?.querySelector<HTMLButtonElement>(`[data-line-key="${key}"]`)?.focus({ preventScroll: true });
              controls!.onSelect(hunkIndex, lineIndex!, event, order);
            }
          : undefined
      }
      onContextMenu={
        interactive
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              controls!.onContextMenu(event, hunkIndex, lineIndex!);
            }
          : undefined
      }
    >
      {selectable && (!props.unified || cell.kind === 'deletion') ? (
        numberButton
      ) : (
        <span className="astragit-diff-line-number" aria-hidden="true">
          {cell.number}
        </span>
      )}
      {props.unified ? (
        selectable && cell.kind === 'addition' ? (
          numberButton
        ) : (
          <span className="astragit-diff-line-number" aria-hidden="true">
            {props.newNumber}
          </span>
        )
      ) : null}
      <span className="astragit-diff-line-sign" aria-hidden="true">
        {cell.kind === 'addition' ? '+' : cell.kind === 'deletion' ? '−' : ' '}
      </span>
      <code>
        {cell.highlight ? (
          <>
            {cell.highlight.before}
            <mark>{cell.highlight.changed}</mark>
            {cell.highlight.after}
          </>
        ) : (
          cell.content
        )}
      </code>
    </div>
  );
}

function hunkRangeLabel(hunk: GitDiffHunk, layout: DiffLayout, zh: boolean): string {
  const oldRange = formatHunkRange(hunk.oldStart, hunk.oldLines, zh);
  const newRange = formatHunkRange(hunk.newStart, hunk.newLines, zh);
  if (layout === 'added') return zh ? `新增行 ${newRange}` : `Added lines ${newRange}`;
  if (layout === 'deleted') return zh ? `删除行 ${oldRange}` : `Deleted lines ${oldRange}`;
  return zh ? `原始行 ${oldRange} → 新行 ${newRange}` : `Old ${oldRange} → new ${newRange}`;
}

function formatHunkRange(start: number, lines: number, zh: boolean): string {
  if (lines === 0) return zh ? '空' : 'empty';
  return lines === 1 ? String(start) : `${start}–${start + lines - 1}`;
}

function fileDiffEmptyMessage(file: { changeType: string; isBinary?: boolean }, zh: boolean): string {
  if (file.isBinary) return zh ? '二进制文件无法显示文本差异，可使用外部工具比较。' : 'Binary contents cannot be displayed as a text diff. Compare with an external tool.';
  if (file.changeType === 'added') return zh ? '新增文件，暂无逐行差异。' : 'Added file with no line diff.';
  if (file.changeType === 'deleted') return zh ? '已删除文件，暂无逐行差异。' : 'Deleted file with no line diff.';
  if (file.changeType === 'renamed') return zh ? '重命名文件，内容可能未变化。' : 'Renamed file with no content change.';
  return zh ? '没有可展示的文本差异。' : 'No text diff to display.';
}
