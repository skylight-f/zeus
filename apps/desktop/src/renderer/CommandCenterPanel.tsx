import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { MotionPresence, usePresenceOpen } from './ui/MotionPresence.js';
import { Fragment, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { commandDefinitionsQuery, invalidateCommandDefinitions } from './features/command-center/commandDefinitionsQuery.js';
import { createPortal } from 'react-dom';
import { ClockCounterClockwiseIcon as ClockCounterClockwise } from '@phosphor-icons/react/dist/csr/ClockCounterClockwise';
import { CheckIcon as CheckGlyph } from '@phosphor-icons/react/dist/csr/Check';
import { CircleNotchIcon as CircleNotch } from '@phosphor-icons/react/dist/csr/CircleNotch';
import { CaretDownIcon as CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CopyIcon as Copy } from '@phosphor-icons/react/dist/csr/Copy';
import { DownloadSimpleIcon as DownloadSimple } from '@phosphor-icons/react/dist/csr/DownloadSimple';
import { PencilSimpleIcon as PencilSimple } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { PlayIcon as Play } from '@phosphor-icons/react/dist/csr/Play';
import { PlusIcon as Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { StopIcon as Stop } from '@phosphor-icons/react/dist/csr/Stop';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import { TerminalWindowIcon as TerminalWindow } from '@phosphor-icons/react/dist/csr/TerminalWindow';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { formatAstraDateTime, commandKinds, commandNeedsHighRiskConfirmation, commandShells, type CommandKind, type CommandShell, type CommandRiskFlags, type JenkinsJobParameterSchema } from '@astra/shared';
import { AstraSelect } from './AstraSelect.js';
import { projectTerminalOutput } from '@astra/shared';
import { FileTypeIcon } from './code/FileTypeIcon.js';
import {
  isLikelyLocalServerConnectionError,
  AstraApiError,
  type CommandArtifact,
  type CommandDefinition,
  type CommandDefinitionInput,
  type CommandParameterDefinition,
  type CommandRun,
  type CommandRunDetail,
  type DashboardClient,
  type ProjectConfig,
  type ProjectRecord,
  type SaveProjectConfigRequest,
  type AstraRealtimeEvent,
} from './apiClient.js';
import { Button } from './ui/Button.js';
import { ModalPortal } from './ui/ModalPortal.js';
import { MenuSurface } from './ui/MenuSurface.js';
import { type ApplicationErrorLanguage, VisibleApplicationError } from './ui/ApplicationErrorDialog.js';
import { FormDialog } from './ui/FormDialog.js';
import { ConfirmPopconfirm } from './ui/ConfirmPopconfirm.js';
import './commandCenter.css';

export interface CommandCenterPanelProps {
  /** 项目弹窗的关闭入口；关闭显示层不终止后台运行。 */
  onClose?: () => void;
  /** 通知指定原执行身份，允许直接打开不在最近列表中的记录。 */
  initialRunId?: string;
  /** 只有准确执行详情已渲染时回传；收起或关闭后清除可见身份。 */
  onRunDetailVisible?: (run: CommandRun | null) => void;
  mode: 'settings' | 'project';
  projects?: ProjectRecord[];
  project?: ProjectRecord;
  client: DashboardClient;
  language: 'zh-CN' | 'en-US';
}

/** 工作台与独立交付窗口共用项目命令弹窗，可直接选择原执行记录。 */
export function ProjectCommandDialog(props: Omit<CommandCenterPanelProps, 'mode'> & { project: ProjectRecord; onClose: () => void }) {
  return (
    <ModalPortal role="dialog" aria-label={`${props.project.name} · ${props.language === 'zh-CN' ? '命令' : 'Commands'}`} rootClassName="project-command-portal" onDismiss={props.onClose}>
      <section className="astra-form-dialog project-command-dialog astra-solid-form-surface" data-modal-surface="dialog">
        <CommandCenterPanel {...props} mode="project" />
      </section>
    </ModalPortal>
  );
}

interface CommandDraft {
  kind: CommandKind;
  name: string;
  aliases: string;
  title: string;
  description: string;
  command: string;
  /** 保存解释器和正文，避免迁移后静默改变脚本语义。 */
  shell: CommandShell;
  timeoutSeconds: string;
  enabled: boolean;
  riskFlags: CommandRiskFlags;
  parameters: CommandParameterDefinition[];
  /** 编辑时选择的目标作用域：global 或目标项目 ID。 */
  scopeTarget: string;
}

interface CommandPermissionRequest {
  command: CommandDefinition;
  missingShell: boolean;
  missingGitWrite: boolean;
}

const emptyDraft: CommandDraft = {
  kind: 'shell',
  name: '',
  aliases: '',
  title: '',
  description: '',
  command: '',
  shell: typeof navigator !== 'undefined' && navigator.platform.startsWith('Win') ? 'powershell' : 'sh',
  timeoutSeconds: '300',
  enabled: true,
  riskFlags: { gitWrite: false, outsideProjectWrite: false, externalServiceWrite: false },
  parameters: [],
  scopeTarget: 'global',
};

const COMMAND_RUN_LOG_PAGE_SIZE = 1_000;
const MAX_DISPLAYED_COMMAND_RUN_LOGS = 2_000;
const MAX_DISPLAYED_COMMAND_RUN_LOG_BYTES = 4 * 1024 * 1024;
const COMMAND_RUN_LOG_FOLLOW_DISTANCE_PX = 24;
const COMMAND_RUN_COPY_SUCCESS_DURATION_MS = 2_000;
const COMMAND_RUN_POLL_INTERVAL_MS = 1_000;
const COMMAND_RUN_SYNC_STALE_MS = 3_000;
const COMMAND_RUN_EVENT_REFRESH_DELAY_MS = 100;
const UTF8_ENCODER = new TextEncoder();

/** 两份系统归档日志使用导出入口，其他文件使用输出文件入口。 */
const COMMAND_RUN_LOG_ARTIFACT_PATHS = new Set(['logs/terminal.raw.log', 'logs/terminal.normalized.log']);
/** 菜单按同一宽度对齐触发按钮，实际窗口边缘由共用菜单组件校正。 */
const COMMAND_RUN_FILE_MENU_WIDTH_PX = 280;

type CommandRunSyncState = 'syncing' | 'live' | 'stale';

/** 本次打开的命令历史及其已读分页区间。 */
interface CommandRunHistoryState {
  /** 用于标题和查找执行历史的命令定义或历史快照。 */
  command: CommandDefinition;
  /** 已读执行；从具体记录打开时先包含该记录。 */
  runs: CommandRun[];
  /** undefined 表示首页未读成功，null 表示已读到底。 */
  nextCursor: string | null | undefined;
  /** 当前请求身份，同时把滚动和点击合并成一次读取。 */
  request: symbol | null;
  /** 当前页的读取错误，保留游标供重试。 */
  error: unknown;
}

function CommandRunDurationValue(props: { run: CommandRun; zh: boolean }) {
  const shouldTick = props.run.status === 'running' && Boolean(props.run.startedAt) && !props.run.endedAt;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!shouldTick) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [shouldTick, props.run.startedAt]);

  return <span className="command-run-duration">{formatRunDuration(props.run, nowMs, props.zh)}</span>;
}

type CommandRunCopyState = 'idle' | 'copying' | 'copied' | 'too_large' | 'failed';

function constrainSelectionToContainer(container: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(container)) return;
  const constrained = range.cloneRange();
  if (!container.contains(constrained.startContainer)) constrained.setStart(container, 0);
  if (!container.contains(constrained.endContainer)) constrained.setEnd(container, container.childNodes.length);
  if (constrained.startContainer === range.startContainer && constrained.startOffset === range.startOffset && constrained.endContainer === range.endContainer && constrained.endOffset === range.endOffset) return;
  selection.removeAllRanges();
  selection.addRange(constrained);
}

function beginCommandRunLogSelection(event: ReactPointerEvent<HTMLPreElement>): void {
  if (event.button !== 0) return;
  const container = event.currentTarget;
  const finish = () => {
    window.removeEventListener('pointercancel', cancel, true);
    // Chromium 没有实现 user-select: contain；松开鼠标时把跨界选区夹回日志正文。
    constrainSelectionToContainer(container);
  };
  const cancel = () => window.removeEventListener('pointerup', finish, true);
  window.addEventListener('pointerup', finish, { capture: true, once: true });
  window.addEventListener('pointercancel', cancel, { capture: true, once: true });
}

/** 文件操作按需展开，不占用终端正文；复用菜单的关闭、定位和键盘规则。 */
function CommandRunFileActions(props: { artifacts: CommandArtifact[]; client: DashboardClient; zh: boolean }) {
  /** 原始输出与整理日志均可独立导出，避免丢失排查所需信息。 */
  const logArtifacts = props.artifacts.filter((artifact) => COMMAND_RUN_LOG_ARTIFACT_PATHS.has(artifact.relativePath));
  /** 命令显式生成的文件使用独立入口，数量不包含系统日志。 */
  const outputArtifacts = props.artifacts.filter((artifact) => !COMMAND_RUN_LOG_ARTIFACT_PATHS.has(artifact.relativePath));
  /** 菜单定位同时记录所属入口，切换记录时随终端一起重建。 */
  const [menu, setMenu] = useState<{ kind: 'logs' | 'files'; left: number; top: number } | null>(null);
  /** 菜单留在当前弹窗的门户根内，避免被终端裁切或被焦点隔离排除。 */
  const menuHostRef = useRef<HTMLElement | null>(null);
  /** 同一菜单的触发器与读屏名称共享稳定标识。 */
  const menuId = useId();
  /** 读取文件期间禁止重复提交，失败后保留原选项供重试。 */
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  /** 文件读取失败直接在菜单内显示，不改变运行状态或打开新弹窗。 */
  const [downloadFailed, setDownloadFailed] = useState(false);
  /** 当前入口只呈现对应文件，不为每次打开重复请求列表。 */
  const visibleArtifacts = menu?.kind === 'logs' ? logArtifacts : outputArtifacts;

  /** 按按钮位置打开菜单，首次打开才创建浮层。 */
  function openMenu(kind: 'logs' | 'files', trigger: HTMLButtonElement): void {
    if (menu?.kind === kind) {
      setMenu(null);
      return;
    }
    /** 优先复用所属弹窗的门户，确保菜单仍在当前模态操作范围内。 */
    menuHostRef.current = trigger.closest<HTMLElement>('.astra-modal-portal-root') ?? document.body;
    /** 浮层宽度与定位使用同一配置。 */
    const bounds = trigger.getBoundingClientRect();
    setDownloadFailed(false);
    setMenu({ kind, left: bounds.right - COMMAND_RUN_FILE_MENU_WIDTH_PX, top: bounds.bottom + 6 });
  }

  /** 下载归档的完整文件，不使用当前界面截取的日志内容。 */
  async function downloadArtifact(artifact: CommandArtifact): Promise<void> {
    if (downloadingId) return;
    setDownloadingId(artifact.id);
    setDownloadFailed(false);
    try {
      /** 现有内容接口保留文件授权、类型和原始字节。 */
      const blob = await props.client.loadCommandArtifact(artifact.id);
      /** 临时地址只服务本次下载，不在历史记录中累积缓存。 */
      const url = URL.createObjectURL(blob);
      try {
        /** 浏览器和 Electron 使用原生下载流程，文件名保留原始扩展名。 */
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = artifact.relativePath.split('/').at(-1) || artifact.relativePath;
        anchor.click();
      } finally {
        // 下一轮事件循环释放地址，让原生下载有机会接管文件。
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      }
      setMenu(null);
    } catch {
      setDownloadFailed(true);
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <>
      {logArtifacts.length > 0 ? (
        <Button
          unstyled
          type="button"
          className="command-run-log-action"
          aria-haspopup="menu"
          aria-expanded={menu?.kind === 'logs'}
          aria-controls={menu?.kind === 'logs' ? menuId : undefined}
          disabled={Boolean(downloadingId)}
          onClick={(event) => openMenu('logs', event.currentTarget)}
        >
          <DownloadSimple aria-hidden="true" />
          <span>{props.zh ? '导出日志' : 'Export logs'}</span>
          <CaretDown aria-hidden="true" />
        </Button>
      ) : null}
      {outputArtifacts.length > 0 ? (
        <Button
          unstyled
          type="button"
          className="command-run-log-action"
          aria-haspopup="menu"
          aria-expanded={menu?.kind === 'files'}
          aria-controls={menu?.kind === 'files' ? menuId : undefined}
          disabled={Boolean(downloadingId)}
          onClick={(event) => openMenu('files', event.currentTarget)}
        >
          <span>
            {props.zh ? '输出文件' : 'Output files'} ({outputArtifacts.length})
          </span>
          <CaretDown aria-hidden="true" />
        </Button>
      ) : null}
      <MotionPresence>
        {menu && menuHostRef.current
          ? createPortal(
              <MenuSurface
                id={menuId}
                className="command-run-file-menu"
                aria-label={menu.kind === 'logs' ? (props.zh ? '导出日志' : 'Export logs') : props.zh ? '输出文件' : 'Output files'}
                style={{ left: menu.left, top: menu.top, width: COMMAND_RUN_FILE_MENU_WIDTH_PX }}
                onClose={() => setMenu(null)}
              >
                {visibleArtifacts.map((artifact) => (
                  <Button
                    unstyled
                    key={artifact.id}
                    type="button"
                    role="menuitem"
                    disabled={Boolean(downloadingId)}
                    aria-busy={downloadingId === artifact.id || undefined}
                    data-icon-tooltip={artifact.relativePath}
                    onClick={() => downloadArtifact(artifact)}
                  >
                    {downloadingId === artifact.id ? <CircleNotch className="command-run-copy-spinner" aria-hidden="true" /> : <DownloadSimple aria-hidden="true" />}
                    <span>
                      <strong>{menu.kind === 'logs' ? (artifact.relativePath === 'logs/terminal.raw.log' ? (props.zh ? '原始日志' : 'Raw logs') : props.zh ? '整理日志' : 'Formatted logs') : artifact.relativePath}</strong>
                      <small>{downloadingId === artifact.id ? (props.zh ? '正在导出…' : 'Exporting…') : formatBytes(artifact.byteLength)}</small>
                    </span>
                  </Button>
                ))}
                {downloadFailed ? <p role="alert">{props.zh ? '导出失败，请重试。' : 'Export failed. Please try again.'}</p> : null}
              </MenuSurface>,
              menuHostRef.current,
            )
          : null}
      </MotionPresence>
    </>
  );
}

/** 运行说明并入终端，正文保留独立滚动、尾部跟随、完整复制与文件导出。 */
function CommandRunLog(props: {
  runId: string;
  /** 运行目录随日志展示，完整路径保留在悬浮提示中。 */
  cwd: string;
  content: string;
  ariaLabel: string;
  hasLogs: boolean;
  failureReason: string | null;
  artifacts: CommandArtifact[];
  client: DashboardClient;
  zh: boolean;
}) {
  /** 正文容器只负责日志滚动和选区。 */
  const containerRef = useRef<HTMLPreElement>(null);
  /** 切换记录时重新定位到日志尾部。 */
  const followedRunIdRef = useRef(props.runId);
  /** 用户上滚后暂停跟随，回到底部时恢复。 */
  const shouldFollowLatestRef = useRef(true);
  /** 复制反馈独立于运行状态。 */
  const [copyState, setCopyState] = useState<CommandRunCopyState>('idle');

  useEffect(() => {
    if (copyState !== 'copied') return undefined;
    const timer = window.setTimeout(() => setCopyState('idle'), COMMAND_RUN_COPY_SUCCESS_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (followedRunIdRef.current !== props.runId) {
      followedRunIdRef.current = props.runId;
      shouldFollowLatestRef.current = true;
    }
    if (shouldFollowLatestRef.current) container.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
  }, [props.content, props.runId]);

  useEffect(() => {
    /** 窗口和折叠内容改变终端尺寸时，延续用户当前的尾部跟随选择。 */
    const container = containerRef.current;
    if (!container) return;
    /** 观察实际正文尺寸，覆盖折叠动画和窗口缩放。 */
    const resizeObserver = new ResizeObserver(() => {
      if (shouldFollowLatestRef.current) container.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
    });
    resizeObserver.observe(container);
    return () => resizeObserver.disconnect();
  }, []);

  /** 按复制状态展示可访问名称和明确的恢复提示。 */
  const copyLabel =
    copyState === 'copying'
      ? props.zh
        ? '正在复制…'
        : 'Copying…'
      : copyState === 'copied'
        ? props.zh
          ? '已复制'
          : 'Copied'
        : copyState === 'too_large'
          ? props.zh
            ? '日志过大，请导出'
            : 'Too large; export logs'
          : copyState === 'failed'
            ? props.zh
              ? '复制失败，请重试'
              : 'Copy failed; retry'
            : props.zh
              ? '复制全部日志'
              : 'Copy all logs';

  /** 复制服务端完整输出，不把当前展示预算当作完整日志。 */
  async function copyCompleteLog(): Promise<void> {
    if (!props.hasLogs || copyState === 'copying') return;
    setCopyState('copying');
    try {
      const output = await props.client.loadCommandRunTerminalOutput(props.runId);
      if (!output.content || !(await writeCommandRunClipboard(output.content))) throw new Error('Clipboard write failed');
      setCopyState('copied');
    } catch (error) {
      setCopyState(error instanceof AstraApiError && error.error === 'ASTRA_COMMAND_RUN_LOG_COPY_TOO_LARGE' ? 'too_large' : 'failed');
    }
  }

  return (
    <section className="command-run-log-shell" aria-label={props.ariaLabel}>
      <header className="command-run-log-toolbar">
        <strong>
          <TerminalWindow aria-hidden="true" />
          {props.ariaLabel}
        </strong>
        <span className="command-run-log-cwd" data-icon-tooltip={props.cwd}>
          <FileTypeIcon path={props.cwd} kind="directory" size={14} />
          <span>{props.cwd}</span>
        </span>
        <div className="command-run-log-actions">
          <Button
            unstyled
            className="command-run-log-action"
            type="button"
            disabled={!props.hasLogs || copyState === 'copying'}
            aria-busy={copyState === 'copying' || undefined}
            data-copy-state={copyState}
            aria-label={copyLabel}
            data-icon-tooltip={copyLabel}
            onClick={() => copyCompleteLog()}
          >
            {copyState === 'copying' ? (
              <CircleNotch className="command-run-copy-spinner" aria-hidden="true" />
            ) : copyState === 'copied' ? (
              <CheckGlyph aria-hidden="true" />
            ) : copyState === 'too_large' || copyState === 'failed' ? (
              <WarningCircle aria-hidden="true" />
            ) : (
              <Copy aria-hidden="true" />
            )}
            <span>{copyState === 'idle' ? (props.zh ? '复制日志' : 'Copy logs') : copyLabel}</span>
          </Button>
          <CommandRunFileActions artifacts={props.artifacts} client={props.client} zh={props.zh} />
        </div>
      </header>
      {props.failureReason ? (
        <details className="command-run-failure">
          <summary>
            <WarningCircle aria-hidden="true" />
            <span className="command-run-failure-preview">{props.failureReason}</span>
            <span className="command-run-disclosure-label">
              {props.zh ? '详情' : 'Details'}
              <CaretDown aria-hidden="true" />
            </span>
          </summary>
          <pre tabIndex={0}>{props.failureReason}</pre>
        </details>
      ) : null}
      <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {copyState === 'idle' ? '' : copyLabel}
      </span>
      <pre
        ref={containerRef}
        className="command-run-log"
        tabIndex={0}
        onPointerDown={beginCommandRunLogSelection}
        onScroll={(event) => {
          const container = event.currentTarget;
          const distanceFromBottom = Math.max(0, container.scrollHeight - container.clientHeight - container.scrollTop);
          // 用户主动上滚时保留历史阅读位置；手动回到底部后恢复跟随。
          shouldFollowLatestRef.current = distanceFromBottom <= COMMAND_RUN_LOG_FOLLOW_DISTANCE_PX;
        }}
      >
        {props.content}
      </pre>
    </section>
  );
}

async function writeCommandRunClipboard(content: string): Promise<boolean> {
  try {
    const result = await window.astra?.writeClipboardText?.(content);
    if (result?.written) return true;
  } catch {
    // Electron 原生桥不可用时再尝试 Web Clipboard API。
  }
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(content);
    return true;
  } catch {
    return false;
  }
}

export function CommandCenterPanel(props: CommandCenterPanelProps) {
  const zh = props.language === 'zh-CN';
  /** 共用错误组件使用 en 读取英文文案。 */
  const errorLanguage: ApplicationErrorLanguage = zh ? 'zh-CN' : 'en';
  /** 历史只读取当前项目的执行。 */
  const projectId = props.project?.id;
  /** 已读目录立即展示；不同项目和客户端的在途结果互不回填。 */
  const definitionsQuery = useMemo(() => commandDefinitionsQuery(props.client, props.mode, props.project?.id), [props.client, props.mode, props.project?.id]);
  const definitionsSnapshot = useSyncExternalStore(definitionsQuery.subscribe, definitionsQuery.getSnapshot);
  const settings = props.mode === 'settings';
  const [createScope, setCreateScope] = useState('global');
  const scopeLabels = new Map<string, string>([['global', zh ? '全局' : 'Global'], ...(props.projects ?? []).map((project) => [project.id, project.name] as const)]);
  /** 项目弹窗只展示全局和当前项目两个可迁移目标。 */
  const editScopeLabels = props.project
    ? new Map<string, string>([
        ['global', zh ? '全局' : 'Global'],
        [props.project.id, props.project.name],
      ])
    : scopeLabels;

  const scopeLabel = (command: CommandDefinition) => scopeLabels.get(command.projectId ?? 'global') ?? command.projectId ?? 'global';
  const commands = useMemo(() => {
    const items = definitionsSnapshot.value ?? [];
    if (!settings) return items;
    const order = new Map(props.projects?.map((project, index) => [project.id, index]));
    const rank = (id: string | null) => (id === null ? -1 : (order.get(id) ?? Number.MAX_SAFE_INTEGER));
    return [...items].sort((a, b) => rank(a.projectId) - rank(b.projectId) || (a.projectId ?? '').localeCompare(b.projectId ?? ''));
  }, [definitionsSnapshot.value, props.projects, settings]);
  const loading = definitionsSnapshot.loading;
  const currentDefinitionsQuery = useRef(definitionsQuery);
  currentDefinitionsQuery.current = definitionsQuery;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<CommandDefinition | 'new' | null>(null);
  const [draft, setDraft] = useState<CommandDraft>(emptyDraft);
  const [permissionRequest, setPermissionRequest] = useState<CommandPermissionRequest | null>(null);
  const [runningCommand, setRunningCommand] = useState<CommandDefinition | null>(null);
  const [runParameters, setRunParameters] = useState<Record<string, string | number | boolean>>({});
  /** 历史状态为 null 时弹窗关闭。 */
  const [history, setHistory] = useState<CommandRunHistoryState | null>(null);
  /** 请求和执行回执之间共用最新历史状态，避免 React 渲染前重复翻页。 */
  const currentHistory = useRef<CommandRunHistoryState | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<CommandRunDetail | null>(null);
  const [runSyncState, setRunSyncState] = useState<CommandRunSyncState>('syncing');
  const runLogCursorRef = useRef<{ runId: string | null; nextSeq: number }>({ runId: null, nextSeq: 0 });
  /** 通知和交付入口按原执行 ID 打开一次，关闭后轮询不得重新打开。 */
  const initialRunToOpen = useRef<string | null>(props.initialRunId ?? null);

  const canMaintain = settings || Boolean(props.project);
  /** 当前选中的执行决定详情是否需要实时更新。 */
  const selectedRun = history?.runs.find((run) => run.id === selectedRunId);
  const selectedRunIsActive = selectedRun?.status === 'running';
  const selectedRuntimeSessionId = selectedRun?.runtimeSessionId ?? null;
  const projectedRunLogContent = useMemo(() => {
    if (!runDetail) return '';
    const raw = `${runDetail.logsTruncated ? (zh ? '…仅显示最新日志，完整历史已保存在 Runtime 日志中。\n' : '…Showing recent logs only. The complete history remains in Runtime logs.\n') : ''}${joinRuntimeLogEntries(runDetail.logs)}`;
    return projectTerminalOutput(raw);
  }, [runDetail, zh]);

  useEffect(() => {
    setError(null);
    setBusy(false);
    setEditing(null);
    void definitionsQuery.load().catch(() => undefined);
  }, [definitionsQuery]);

  /** 同步更新请求判定依据和用于渲染的历史状态。 */
  const commitHistory = useCallback(function commitHistory(next: CommandRunHistoryState | null): void {
    currentHistory.current = next;
    setHistory(next);
  }, []);

  /** 首次读取、翻页和失败重试都使用当前历史的游标。 */
  const loadHistoryPage = useCallback(
    async function loadHistoryPage(): Promise<void> {
      /** 每次请求固定使用开始时的项目、命令和游标。 */
      const current = currentHistory.current;
      if (!projectId || !current || current.request || current.nextCursor === null || currentDefinitionsQuery.current !== definitionsQuery) return;
      /** 关闭或重新打开命令后，旧响应不能提交。 */
      const request = Symbol();
      commitHistory({ ...current, request, error: null });
      try {
        /** 服务端按命令筛选后返回一页和下页游标。 */
        const page = await props.client.loadCommandRunHistory(projectId, current.command.id, current.nextCursor);
        /** 读取期间执行详情或停止回执可能已经更新了记录。 */
        const pending = currentHistory.current;
        if (pending?.request !== request || currentDefinitionsQuery.current !== definitionsQuery) return;
        /** 保持已读顺序并追加较早的记录，合并直接打开的同一条执行。 */
        const byId = new Map(pending.runs.map((run) => [run.id, run]));
        for (const run of page.items) {
          /** 详情中的较新状态优先于历史页中的快照。 */
          const known = byId.get(run.id);
          if (!known || known.updatedAt < run.updatedAt) byId.set(run.id, run);
        }
        commitHistory({ ...pending, runs: [...byId.values()], nextCursor: page.nextCursor, request: null });
        if (current.nextCursor === undefined) setSelectedRunId((selected) => selected ?? page.items[0]?.id ?? null);
      } catch (loadError) {
        /** 出错时保留已读记录和发生失败的游标。 */
        const pending = currentHistory.current;
        if (pending?.request === request && currentDefinitionsQuery.current === definitionsQuery) commitHistory({ ...pending, request: null, error: loadError });
      }
    },
    [commitHistory, definitionsQuery, props.client, projectId],
  );

  /** 进入历史时先呈现已知执行，再读取当前命令的第一页。 */
  const showRunHistory = useCallback(
    function showRunHistory(command: CommandDefinition, run?: CommandRun): void {
      initialRunToOpen.current = null;
      commitHistory({ command, runs: run ? [run] : [], nextCursor: undefined, request: null, error: null });
      setSelectedRunId(run?.id ?? null);
      void loadHistoryPage();
    },
    [commitHistory, loadHistoryPage],
  );

  /** 把单条执行的详情或停止回执写回列表，保留已经加载的分页。 */
  const updateHistoryRun = useCallback(
    function updateHistoryRun(run: CommandRun): void {
      /** 翻页响应会继续使用本次更新后的历史状态。 */
      const current = currentHistory.current;
      /** 仅更新本次打开已显示的执行。 */
      const known = current?.runs.find((item) => item.id === run.id);
      if (!current || !known || known.updatedAt > run.updatedAt || commandRunStateMatches(known, run)) return;
      commitHistory({ ...current, runs: current.runs.map((item) => (item.id === run.id ? run : item)) });
    },
    [commitHistory],
  );

  /** 项目或直达入口切换时，旧历史和旧请求一并失效。 */
  useEffect(() => {
    initialRunToOpen.current = props.initialRunId ?? null;
    commitHistory(null);
    setSelectedRunId(initialRunToOpen.current);
    return () => {
      initialRunToOpen.current = null;
      currentHistory.current = null;
    };
  }, [commitHistory, definitionsQuery, props.initialRunId]);

  useEffect(() => {
    if (!selectedRunId) {
      setRunDetail(null);
      setRunSyncState('syncing');
      runLogCursorRef.current = { runId: null, nextSeq: 0 };
      return;
    }
    if (runLogCursorRef.current.runId !== selectedRunId) {
      runLogCursorRef.current = { runId: selectedRunId, nextSeq: 0 };
      setRunDetail((current) => (current?.run.id === selectedRunId ? current : null));
    }
    let active = true;
    let loading = false;
    let refreshQueued = false;
    let eventRefreshTimer: number | undefined;
    let staleTimer: number | undefined;

    const clearStaleTimer = () => {
      if (staleTimer === undefined) return;
      window.clearTimeout(staleTimer);
      staleTimer = undefined;
    };

    const scheduleLoad = (delay = COMMAND_RUN_EVENT_REFRESH_DELAY_MS) => {
      if (!active || eventRefreshTimer !== undefined) return;
      eventRefreshTimer = window.setTimeout(() => {
        eventRefreshTimer = undefined;
        void load();
      }, delay);
    };

    const load = async () => {
      if (loading) {
        refreshQueued = true;
        return;
      }
      loading = true;
      refreshQueued = false;
      if (selectedRunIsActive) {
        staleTimer = window.setTimeout(() => {
          if (active && loading) setRunSyncState('stale');
        }, COMMAND_RUN_SYNC_STALE_MS);
      }
      try {
        const requestedAfterSeq = runLogCursorRef.current.runId === selectedRunId ? runLogCursorRef.current.nextSeq : 0;
        const loadTail = !selectedRunIsActive && requestedAfterSeq === 0;
        let detail = await props.client.loadCommandRun(selectedRunId, {
          afterSeq: requestedAfterSeq,
          logLimit: loadTail ? MAX_DISPLAYED_COMMAND_RUN_LOGS : COMMAND_RUN_LOG_PAGE_SIZE,
          tail: loadTail,
        });
        if (!active) return;
        let skippedHistoricalLogs = Boolean(detail.logsTruncated) || (detail.hasMoreLogs && detail.nextSeq <= requestedAfterSeq);
        if (detail.run.status !== 'running' && !loadTail && detail.hasMoreLogs) {
          // 终态只重取一次展示预算内的尾部，禁止无间隔追赶整段积压历史。
          detail = await props.client.loadCommandRun(selectedRunId, {
            afterSeq: 0,
            logLimit: MAX_DISPLAYED_COMMAND_RUN_LOGS,
            tail: true,
          });
          if (!active) return;
          skippedHistoricalLogs = true;
        }
        runLogCursorRef.current = { runId: selectedRunId, nextSeq: detail.nextSeq };
        setRunDetail((current) => mergeCommandRunDetail(current, detail, skippedHistoricalLogs));
        if (initialRunToOpen.current === detail.run.id) {
          // 已删除的命令也能通过执行时快照查看原结果。
          showRunHistory(detail.run.commandSnapshot, detail.run);
        } else {
          updateHistoryRun(detail.run);
        }
        setRunSyncState('live');
      } catch (loadError) {
        if (active) {
          if (isLikelyLocalServerConnectionError(loadError)) setRunSyncState('stale');
          else {
            setRunSyncState('live');
            setError(loadError);
          }
        }
      } finally {
        clearStaleTimer();
        loading = false;
        if (active && refreshQueued) scheduleLoad(0);
      }
    };
    void load();
    const pollTimer = selectedRunIsActive ? window.setInterval(() => void load(), COMMAND_RUN_POLL_INTERVAL_MS) : undefined;
    const unsubscribe = selectedRunIsActive
      ? props.client.subscribeEvents(
          (event) => {
            if (commandRunRealtimeEventMatches(event, selectedRunId, selectedRuntimeSessionId)) scheduleLoad();
          },
          (state) => {
            if (!active) return;
            if (state === 'reconnecting') setRunSyncState('stale');
            else if (state === 'connected') scheduleLoad(0);
          },
        )
      : undefined;
    return () => {
      active = false;
      if (eventRefreshTimer !== undefined) window.clearTimeout(eventRefreshTimer);
      clearStaleTimer();
      if (pollTimer) window.clearInterval(pollTimer);
      unsubscribe?.();
    };
  }, [props.client, props.initialRunId, selectedRunId, selectedRunIsActive, selectedRuntimeSessionId, showRunHistory, updateHistoryRun]);

  /** 只在原命令历史窗口已经打开时回传可见详情。 */
  const historyCommandId = history?.command.id;
  // 详情完成渲染后才回传可见身份，关闭或切换时立即撤销回执。
  useEffect(() => {
    if (!historyCommandId || !runDetail || runDetail.run.id !== selectedRunId) return;
    props.onRunDetailVisible?.(runDetail.run);
    return () => props.onRunDetailVisible?.(null);
  }, [historyCommandId, runDetail?.run, selectedRunId, props.onRunDetailVisible]);

  async function reloadCommands(): Promise<void> {
    await definitionsQuery.load(true);
  }

  /** 从命令目录或新执行回执进入历史，清理上一次查看的详情。 */
  function openRunHistory(command: CommandDefinition, run?: CommandRun): void {
    if (!props.project || currentDefinitionsQuery.current !== definitionsQuery) return;
    setError(null);
    setRunDetail(null);
    setRunSyncState('syncing');
    runLogCursorRef.current = { runId: null, nextSeq: 0 };
    showRunHistory(command, run);
  }

  /** 关闭历史即撤销本次读取的回写资格。 */
  function closeRunHistory(): void {
    initialRunToOpen.current = null;
    commitHistory(null);
    setError(null);
    setSelectedRunId(null);
    setRunDetail(null);
    setRunSyncState('syncing');
  }

  function selectHistoryRun(runId: string): void {
    if (runId === selectedRunId) return;
    setSelectedRunId(runId);
    setError(null);
    setRunSyncState('syncing');
    setRunDetail((current) => (current?.run.id === runId ? current : null));
  }

  function openCreate(): void {
    setDraft({ ...emptyDraft, riskFlags: { ...emptyDraft.riskFlags }, parameters: [], scopeTarget: settings ? 'global' : (props.project?.id ?? 'global') });
    setCreateScope(settings ? 'global' : (props.project?.id ?? 'global'));
    setEditing('new');
    setError(null);
  }

  function openEdit(command: CommandDefinition): void {
    setDraft({
      kind: usesJenkins(command) ? 'jenkins' : 'shell',
      name: command.name,
      aliases: command.aliases.join(', '),
      title: command.title,
      description: command.description,
      command: command.command,
      shell: command.shell ?? 'sh',
      timeoutSeconds: String(command.timeoutSeconds),
      enabled: command.enabled,
      riskFlags: { ...command.riskFlags },
      parameters: command.parameters.map((parameter) => ({ ...parameter })),
      scopeTarget: command.projectId ?? 'global',
    });
    setEditing(command);
    setError(null);
  }

  async function saveDefinition(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!editing || busy) return;
    const input = draftToInput(draft);
    setBusy(true);
    setError(null);
    try {
      /** 保存回执已包含定义，目录补读不再阻塞编辑器关闭。 */
      let saved: CommandDefinition | undefined;
      if (editing === 'new') {
        const target = createScope;
        if (target === 'global') saved = await props.client.createGlobalCommand(input);
        else if (target) saved = await props.client.createProjectCommand(target, input);
      } else {
        const targetScope: CommandDefinition['scope'] = draft.scopeTarget === 'global' ? 'global' : 'project';
        const targetProjectId = targetScope === 'global' ? null : draft.scopeTarget;
        const patch = { ...input, scope: targetScope, projectId: targetProjectId };
        if (editing.scope === 'global') saved = await props.client.updateGlobalCommand(editing.id, patch, editing.revision);
        else if (editing.projectId) saved = await props.client.updateProjectCommand(editing.projectId, editing.id, patch, editing.revision);
      }
      if (!saved) throw new Error(zh ? '请选择命令所属项目。' : 'Select a project for this command.');
      invalidateCommandDefinitions(props.client);
      definitionsQuery.set([saved, ...(definitionsQuery.getSnapshot().value ?? []).filter((command) => command.id !== saved.id)]);
      void reloadCommands().catch(() => undefined);
      if (currentDefinitionsQuery.current !== definitionsQuery) return;
      setEditing(null);
      setNotice(zh ? '命令定义已保存。' : 'Command definition saved.');
    } catch (saveError) {
      /** 断连后的写入结果可能尚未回传，旧目录不能继续被视为新鲜数据。 */
      invalidateCommandDefinitions(props.client);
      void reloadCommands().catch(() => undefined);
      if (currentDefinitionsQuery.current === definitionsQuery) setError(saveError);
    } finally {
      if (currentDefinitionsQuery.current === definitionsQuery) setBusy(false);
    }
  }

  async function removeCommand(command: CommandDefinition): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (command.scope === 'global') await props.client.deleteGlobalCommand(command.id, command.revision);
      else if (command.projectId) await props.client.deleteProjectCommand(command.projectId, command.id, command.revision);
      invalidateCommandDefinitions(props.client);
      definitionsQuery.set((definitionsQuery.getSnapshot().value ?? []).filter((item) => item.id !== command.id));
      void reloadCommands().catch(() => undefined);
      if (currentDefinitionsQuery.current !== definitionsQuery) return;
      setNotice(zh ? '命令定义已删除，历史记录仍保留。' : 'Command deleted; history remains available.');
    } catch (deleteError) {
      invalidateCommandDefinitions(props.client);
      void reloadCommands().catch(() => undefined);
      if (currentDefinitionsQuery.current === definitionsQuery) setError(deleteError);
    } finally {
      if (currentDefinitionsQuery.current === definitionsQuery) setBusy(false);
    }
  }

  function showRunConfirmation(command: CommandDefinition): void {
    const initialValues: Record<string, string | number | boolean> = {};
    for (const parameter of command.parameters) {
      if (parameter.defaultValue !== undefined) initialValues[parameter.key] = parameter.defaultValue;
      else if (parameter.type === 'boolean') initialValues[parameter.key] = false;
      else initialValues[parameter.key] = '';
    }
    setRunParameters(initialValues);
    setRunningCommand(command);
    setError(null);
  }

  async function openRun(command: CommandDefinition): Promise<void> {
    if (!props.project || busy) return;
    setBusy(true);
    setError(null);
    try {
      const config = await props.client.loadProjectConfig(props.project.id);
      if (currentDefinitionsQuery.current !== definitionsQuery) return;
      const missingShell = !config.security.allowShell;
      const missingGitWrite = command.riskFlags.gitWrite && !config.security.allowGitWrite;
      if (missingShell || missingGitWrite) {
        setPermissionRequest({ command, missingShell, missingGitWrite });
        return;
      }
      showRunConfirmation(command);
    } catch (loadError) {
      if (currentDefinitionsQuery.current === definitionsQuery) setError(loadError);
    } finally {
      if (currentDefinitionsQuery.current === definitionsQuery) setBusy(false);
    }
  }

  async function enablePermissionsAndContinue(): Promise<void> {
    if (!permissionRequest || !props.project || busy) return;
    setBusy(true);
    setError(null);
    try {
      const config = await props.client.loadProjectConfig(props.project.id);
      const input = projectConfigWithCommandPermissions(config, permissionRequest.command);
      await props.client.saveProjectConfig(props.project.id, input);
      if (currentDefinitionsQuery.current !== definitionsQuery) return;
      const command = permissionRequest.command;
      setPermissionRequest(null);
      showRunConfirmation(command);
      setNotice(zh ? '已开启所需项目权限，请确认本次运行。' : 'Required project permissions enabled. Confirm this run to continue.');
    } catch (saveError) {
      if (currentDefinitionsQuery.current === definitionsQuery) setError(saveError);
    } finally {
      if (currentDefinitionsQuery.current === definitionsQuery) setBusy(false);
    }
  }

  async function submitRun(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!runningCommand || !props.project || busy) return;
    setBusy(true);
    setError(null);
    try {
      const confirmation = await props.client.createCommandConfirmation(props.project.id, runningCommand.id, {
        parameters: runParameters,
        trigger: 'desktop',
      });
      const run = await props.client.startCommandRun(props.project.id, runningCommand.id, {
        runId: confirmation.runId,
        confirmationId: confirmation.id,
        parameters: runParameters,
      });
      const command = runningCommand;
      if (currentDefinitionsQuery.current !== definitionsQuery) return;
      setRunningCommand(null);
      openRunHistory(command, run);
      setNotice(zh ? `已启动 ${command.title}。` : `${command.title} started.`);
    } catch (runError) {
      if (currentDefinitionsQuery.current !== definitionsQuery) return;
      setError(runError);
    } finally {
      if (currentDefinitionsQuery.current === definitionsQuery) setBusy(false);
    }
  }

  /** 停止回执只更新这一条执行，已加载的历史页和当前选择继续保留。 */
  async function stopRun(run: CommandRun): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      /** 停止接口返回这条执行的最新状态。 */
      const stopped = await props.client.stopCommandRun(run.id);
      if (currentDefinitionsQuery.current !== definitionsQuery) return;
      updateHistoryRun(stopped);
      setRunDetail((current) => (current?.run.id === stopped.id && current.run.updatedAt <= stopped.updatedAt ? { ...current, run: stopped } : current));
    } catch (stopError) {
      if (currentDefinitionsQuery.current === definitionsQuery) setError(stopError);
    } finally {
      if (currentDefinitionsQuery.current === definitionsQuery) setBusy(false);
    }
  }

  /** 项目已由工作区导航标明，页面标题只说明当前操作。 */
  const heading = zh ? '命令' : 'Commands';
  /** 等待回执或读取历史的错误在当前弹窗内显示。 */
  const panelError = (editing || runningCommand || history ? null : error) ?? definitionsSnapshot.error;

  return (
    <div className="command-center-workspace">
      <section className="command-center" aria-labelledby="command-center-title">
        <header className="command-center-header">
          <span>
            <h2 id="command-center-title">{props.onClose && props.project ? `${props.project.name} · ${heading}` : heading}</h2>
            {settings ? <p>{zh ? '管理全局命令和所有项目的命令' : 'Manage global commands and commands for all projects'}</p> : null}
          </span>
          <div className="command-center-header-actions">
            {!props.onClose ? (
              <Button variant="primary" onClick={openCreate} disabled={!canMaintain || busy}>
                <Plus aria-hidden="true" />
                {zh ? '新建命令' : 'New command'}
              </Button>
            ) : null}
            {props.onClose ? (
              <Button type="button" className="astra-form-dialog-close" disabled={busy} onClick={props.onClose} aria-label={zh ? '关闭命令' : 'Close commands'} data-icon-tooltip={zh ? '关闭命令' : 'Close commands'}>
                <X aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </header>

        <div className="command-center-live" role="status" aria-live="polite">
          {notice ? <span>{notice}</span> : null}
        </div>
        {panelError ? (
          <p className="command-center-empty" role="alert">
            <VisibleApplicationError error={panelError} language={errorLanguage} />
          </p>
        ) : null}

        <section className="command-definition-list" aria-label={zh ? '命令定义列表' : 'Command definitions'}>
          {!definitionsSnapshot.hasValue && (loading || !definitionsSnapshot.error) ? (
            <p className="command-center-empty">{zh ? '正在加载命令…' : 'Loading commands…'}</p>
          ) : commands.length === 0 ? (
            definitionsSnapshot.error ? null : (
              <p className="command-center-empty">{zh ? '尚未配置命令。' : 'No commands configured.'}</p>
            )
          ) : (
            commands.map((command, index) => {
              const jenkins = usesJenkins(command);
              const editable = canMaintain && (command.scope === 'global' || Boolean(command.projectId));
              return (
                <Fragment key={command.id}>
                  {settings && (index === 0 || commands[index - 1]?.projectId !== command.projectId) ? <h3 className="command-scope-heading">{scopeLabel(command)}</h3> : null}
                  <article className="command-definition-row" data-enabled={command.enabled ? 'true' : 'false'}>
                    <details className="command-definition-copy">
                      <summary className="command-definition-title">
                        <CaretDown aria-hidden="true" />
                        <strong>{command.title}</strong>
                        <small className="command-kind-tag" data-kind={jenkins ? 'jenkins' : 'shell'}>
                          {jenkins ? 'Jenkins' : zh ? '本地' : 'Local'}
                        </small>
                        <small>{command.scope === 'global' ? (zh ? '全局' : 'Global') : zh ? '项目' : 'Project'}</small>
                        {!command.enabled ? <small>{zh ? '已停用' : 'Disabled'}</small> : null}
                      </summary>
                      <CommandDefinitionDetails command={command} zh={zh} />
                    </details>
                    <span className="command-definition-actions">
                      {props.mode === 'project' ? (
                        <>
                          <Button
                            data-busy-behavior="background"
                            unstyled
                            type="button"
                            className="command-definition-icon-action"
                            onClick={() => openRunHistory(command)}
                            disabled={!props.project || busy}
                            aria-label={`${zh ? '查看执行历史' : 'View run history'} ${command.title}`}
                            data-icon-tooltip={zh ? '查看执行历史' : 'View run history'}
                          >
                            <ClockCounterClockwise aria-hidden="true" />
                          </Button>
                          <Button size="compact" onClick={() => openRun(command)} disabled={!command.enabled || !props.project || busy} aria-label={`${zh ? '运行' : 'Run'} ${command.title}`}>
                            <Play aria-hidden="true" />
                            {zh ? '运行' : 'Run'}
                          </Button>
                        </>
                      ) : null}
                      <span className="command-definition-management">
                        {editable ? (
                          <>
                            <Button
                              unstyled
                              data-icon-tooltip={`${zh ? '编辑命令' : 'Edit command'} ${command.title}`}
                              type="button"
                              className="command-definition-icon-action"
                              onClick={() => openEdit(command)}
                              disabled={busy}
                              aria-label={`${zh ? '编辑' : 'Edit'} ${command.title}`}
                            >
                              <PencilSimple aria-hidden="true" />
                            </Button>
                            <ConfirmPopconfirm
                              title={zh ? `删除“${command.title}”？` : `Delete “${command.title}”?`}
                              description={zh ? '命令定义删除后无法恢复，历史执行记录仍会保留。' : 'The command definition will be removed. Run history remains available.'}
                              okText={zh ? '删除' : 'Delete'}
                              cancelText={zh ? '取消' : 'Cancel'}
                              disabled={busy}
                              onConfirm={() => void removeCommand(command)}
                            >
                              <Button
                                unstyled
                                data-icon-tooltip={`${zh ? '删除命令' : 'Delete command'} ${command.title}`}
                                type="button"
                                className="command-definition-icon-action"
                                data-danger="true"
                                disabled={busy}
                                aria-label={`${zh ? '删除' : 'Delete'} ${command.title}`}
                              >
                                <Trash aria-hidden="true" />
                              </Button>
                            </ConfirmPopconfirm>
                          </>
                        ) : null}
                      </span>
                    </span>
                  </article>
                </Fragment>
              );
            })
          )}
        </section>

        <MotionPresence>
          {editing ? (
            <CommandDefinitionModal
              draft={draft}
              busy={busy}
              error={error}
              language={errorLanguage}
              title={editing === 'new' ? (zh ? '新建命令' : 'New command') : (zh ? '编辑命令' : 'Edit command') + (settings ? ' · ' + scopeLabel(editing) : '')}
              scopePicker={
                (settings && editing === 'new') || editing !== null ? (
                  <div className="wide">
                    <span>{zh ? '适用范围' : 'Scope'}</span>
                    <AstraSelect<string>
                      ariaLabel={zh ? '适用范围' : 'Scope'}
                      size="regular"
                      value={editing === 'new' ? createScope : draft.scopeTarget}
                      options={Array.from(editing === 'new' && settings ? scopeLabels : editScopeLabels, ([value, label]) => ({ value, label }))}
                      onChange={(value) => {
                        if (editing === 'new') setCreateScope(value);
                        else setDraft((current) => ({ ...current, scopeTarget: value }));
                      }}
                      disabled={busy}
                    />
                  </div>
                ) : null
              }
              creating={editing === 'new'}
              onChange={setDraft}
              onClose={() => setEditing(null)}
              onSubmit={(event) => saveDefinition(event)}
            />
          ) : null}
        </MotionPresence>

        <MotionPresence>
          {permissionRequest && props.project ? (
            <CommandPermissionModal request={permissionRequest} project={props.project} busy={busy} language={props.language} onClose={() => setPermissionRequest(null)} onContinue={() => enablePermissionsAndContinue()} />
          ) : null}
        </MotionPresence>

        <MotionPresence>
          {runningCommand && props.project ? (
            <CommandRunModal
              command={runningCommand}
              project={props.project}
              values={runParameters}
              busy={busy}
              error={error}
              language={errorLanguage}
              client={props.client}
              onValuesChange={setRunParameters}
              onClose={() => setRunningCommand(null)}
              onSubmit={(event) => submitRun(event)}
            />
          ) : null}
        </MotionPresence>

        <MotionPresence>
          {history && props.project ? (
            <CommandRunHistoryModal
              history={history}
              project={props.project}
              selectedRunId={selectedRunId}
              runDetail={runDetail}
              syncState={runSyncState}
              projectedRunLogContent={projectedRunLogContent}
              client={props.client}
              busy={busy}
              error={editing || runningCommand ? null : error}
              language={errorLanguage}
              onClose={closeRunHistory}
              onLoadPage={loadHistoryPage}
              onSelectRun={selectHistoryRun}
              onStopRun={(run) => stopRun(run)}
            />
          ) : null}
        </MotionPresence>
        {props.onClose ? (
          <footer className="command-center-footer">
            <Button type="button" onClick={props.onClose} disabled={busy}>
              {zh ? '关闭' : 'Close'}
            </Button>
            <Button variant="primary" onClick={openCreate} disabled={!canMaintain || busy}>
              <Plus aria-hidden="true" />
              {zh ? '新建命令' : 'New command'}
            </Button>
          </footer>
        ) : null}
      </section>
    </div>
  );
}

/** 兼容尚未记录命令类型的内置 Jenkins 命令。 */
function usesJenkins(command: CommandDefinition): boolean {
  return command.kind === 'jenkins' || command.id === 'builtin_jenkins-build' || command.name === 'jenkins-build';
}

/** 完整说明与技术配置按需展开，列表和运行确认共用一处展示。 */
function CommandDefinitionDetails(props: { command: CommandDefinition; zh: boolean }) {
  return (
    <div className="command-definition-details">
      {props.command.description ? <p>{props.command.description}</p> : null}
      {usesJenkins(props.command) ? null : <code>{props.command.command}</code>}
      <dl>
        <div>
          <dt>{props.zh ? '类型' : 'Type'}</dt>
          <dd>{usesJenkins(props.command) ? 'Jenkins' : props.zh ? '本地命令' : 'Local command'}</dd>
        </div>
        {usesJenkins(props.command) ? null : (
          <div>
            <dt>{props.zh ? '解释器' : 'Shell'}</dt>
            <dd>{props.command.shell ?? 'sh'}</dd>
          </div>
        )}
        <div>
          <dt>{props.zh ? '名称' : 'Name'}</dt>
          <dd>{props.command.name}</dd>
        </div>
        {props.command.aliases.length > 0 ? (
          <div>
            <dt>{props.zh ? '别名' : 'Aliases'}</dt>
            <dd>{props.command.aliases.join(', ')}</dd>
          </div>
        ) : null}
        <div>
          <dt>{props.zh ? '超时' : 'Timeout'}</dt>
          <dd>{props.command.timeoutSeconds}s</dd>
        </div>
      </dl>
    </div>
  );
}

/** 历史列表与终端分别滚动，运行说明随终端展示。 */
/** 显示单个命令的执行列表和选中的详情。 */
function CommandRunHistoryModal(props: {
  history: CommandRunHistoryState;
  project: ProjectRecord;
  selectedRunId: string | null;
  runDetail: CommandRunDetail | null;
  syncState: CommandRunSyncState;
  projectedRunLogContent: string;
  client: DashboardClient;
  busy: boolean;
  /** 读取执行详情或请求停止失败时在执行窗口内展示原错误。 */
  error: unknown;
  language: ApplicationErrorLanguage;
  onClose: () => void;
  /** 读取尚未加载的页面，失败时重读同一个游标。 */
  onLoadPage: () => void;
  onSelectRun: (runId: string) => void;
  onStopRun: (run: CommandRun) => void;
}) {
  /** 文案跟随当前界面语言。 */
  const zh = props.language === 'zh-CN';
  /** 执行列表和分页提示由同一个命令历史驱动。 */
  const { command, runs, nextCursor, request, error: historyError } = props.history;
  /** 统计列表中已读取的运行中记录。 */
  const activeRunCount = runs.filter((run) => run.status === 'running').length;
  /** 关闭动画期间停止观察旧列表。 */
  const open = usePresenceOpen();
  /** 分页只观察历史列表，详情和终端日志可独立滚动。 */
  const listRef = useRef<HTMLUListElement>(null);
  /** 靠近列表末尾时读取较早的记录。 */
  const pageEndRef = useRef<HTMLLIElement>(null);
  /** 首次读取失败后可将焦点留在稳定的弹窗控件上。 */
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open || !nextCursor || request || historyError || !listRef.current || !pageEndRef.current || typeof IntersectionObserver === 'undefined') return;
    /** 同时覆盖宽窗口的纵向列表和窄窗口的横向列表，提前 160 像素读取。 */
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) props.onLoadPage();
      },
      { root: listRef.current, rootMargin: '160px' },
    );
    observer.observe(pageEndRef.current);
    return () => observer.disconnect();
  }, [historyError, nextCursor, open, props.onLoadPage, request]);

  /** 键盘翻页后从已读区末尾继续导航，按钮消失时焦点仍留在弹窗内。 */
  function loadPageFromButton(event: ReactMouseEvent<HTMLButtonElement>): void {
    if (request) return;
    if (event.currentTarget.matches(':focus-visible')) {
      /** 首次读取失败时没有历史项，焦点返回关闭按钮。 */
      const lastRunButton = pageEndRef.current?.previousElementSibling?.querySelector('button');
      (lastRunButton ?? closeRef.current)?.focus({ preventScroll: true });
    }
    props.onLoadPage();
  }

  /** 可用鼠标或键盘翻页，失败后保留同一个入口重试。 */
  const pageControls = (
    <>
      {historyError ? (
        <p className="command-dialog-error" role="alert">
          <VisibleApplicationError error={historyError} language={props.language} />
        </p>
      ) : null}
      <Button size="compact" data-busy-behavior="background" aria-disabled={request !== null || undefined} aria-busy={request !== null || undefined} onClick={loadPageFromButton}>
        {request ? (zh ? '正在读取…' : 'Loading…') : historyError ? (zh ? '重试读取' : 'Retry loading') : zh ? '加载更多' : 'Load more'}
      </Button>
    </>
  );
  /** 运行中的命令保留真实连接状态。 */
  const activeRunSyncState = props.runDetail?.run.status === 'running' ? props.syncState : 'live';
  /** 未确认实时状态时禁止停止，避免提交结果不明确的操作。 */
  const stopUnavailable = activeRunSyncState !== 'live';
  /** 当前记录的状态在详情标题旁展示，避免重复占用统计卡片。 */
  const selectedStatus = props.runDetail ? commandRunStatusPresentation(props.runDetail.run, props.runDetail.run.id, props.syncState, zh) : null;
  /** 执行详情和停止错误显示在详情区。 */
  const visibleError = props.error ? (
    <p className="command-dialog-error" role="alert">
      <VisibleApplicationError error={props.error} language={props.language} />
    </p>
  ) : null;
  /** 项目与命令信息跟随历史列表，空列表也保留当前上下文。 */
  const context = (
    <span className="command-run-context" title={`${props.project.name} · ${command.name}`}>
      <strong>{props.project.name}</strong>
      <code>{command.name}</code>
    </span>
  );
  return (
    <ModalPortal rootClassName="command-modal-portal-root" backdropClassName="command-modal-backdrop" dismissDisabled={props.busy} onDismiss={props.onClose} role="dialog" aria-labelledby="command-history-modal-title">
      <div className="astra-form-dialog command-history-dialog astra-solid-form-surface" data-modal-surface="dialog">
        <header>
          <h2 id="command-history-modal-title">{zh ? `${command.title} · 执行历史` : `${command.title} · Run history`}</h2>
          <Button ref={closeRef} type="button" className="astra-form-dialog-close" aria-label={zh ? '关闭执行历史' : 'Close run history'} onClick={props.onClose} disabled={props.busy}>
            <X aria-hidden="true" />
          </Button>
        </header>
        <div className="astra-form-fields command-history-fields">
          <div className="command-history-modal-body">
            {runs.length === 0 ? (
              <div className="command-history-empty">
                {context}
                {historyError ? (
                  <div className="command-center-empty command-run-pagination">{pageControls}</div>
                ) : nextCursor === undefined ? (
                  <p className="command-center-empty" role="status">
                    {zh ? '正在读取执行记录…' : 'Loading run records…'}
                  </p>
                ) : (
                  <p className="command-center-empty">{zh ? '此命令在当前项目中尚无执行记录。' : 'This command has no run history in the current project.'}</p>
                )}
              </div>
            ) : (
              <div className="command-run-layout">
                <aside className="command-run-sidebar">
                  <div className="command-run-sidebar-head">
                    {context}
                    {activeRunCount > 0 ? <span className="command-run-running-count">{zh ? `${activeRunCount} 条运行中` : `${activeRunCount} running`}</span> : null}
                  </div>
                  <ul ref={listRef} className="command-run-list" aria-label={zh ? '执行记录' : 'Run records'} aria-busy={request !== null || undefined} tabIndex={0}>
                    {runs.map((run) => {
                      /** 历史记录同步展示运行状态与连接状态。 */
                      const status = commandRunStatusPresentation(run, props.selectedRunId, props.syncState, zh);
                      return (
                        <li key={run.id}>
                          <Button unstyled type="button" aria-pressed={props.selectedRunId === run.id} className={props.selectedRunId === run.id ? 'selected' : ''} onClick={() => props.onSelectRun(run.id)}>
                            <span>
                              <strong>{formatRunTime(run.createdAt)}</strong>
                              <small>
                                {zh ? '耗时' : 'Duration'} <CommandRunDurationValue run={run} zh={zh} />
                              </small>
                            </span>
                            <span className={`command-run-status ${status.className}`}>{status.label}</span>
                          </Button>
                        </li>
                      );
                    })}
                    {nextCursor !== null ? (
                      <li ref={pageEndRef}>
                        <div className="command-run-pagination">{pageControls}</div>
                      </li>
                    ) : null}
                  </ul>
                </aside>
                {props.runDetail ? (
                  <section className="command-run-detail" aria-label={zh ? '执行详情' : 'Run details'}>
                    {visibleError}
                    {activeRunSyncState === 'stale' ? (
                      <p className="command-run-sync-warning" role="status" aria-live="polite">
                        <WarningCircle aria-hidden="true" />
                        <span>
                          <strong>{zh ? '连接中断，命令可能仍在执行。' : 'Connection lost; the command may still be running.'}</strong>
                          <small>{zh ? '正在重新连接，连接恢复后会更新日志和命令状态。' : 'Reconnecting. Logs and command status will update when the connection returns.'}</small>
                        </span>
                      </p>
                    ) : null}
                    <div className="command-run-summary">
                      <dl>
                        <div>
                          <dt>{zh ? '实际耗时' : 'Duration'}</dt>
                          <dd>
                            <CommandRunDurationValue run={props.runDetail.run} zh={zh} />
                          </dd>
                        </div>
                        <div>
                          <dt>{zh ? '超时上限' : 'Timeout limit'}</dt>
                          <dd>{props.runDetail.run.timeoutSeconds}s</dd>
                        </div>
                        <div>
                          <dt>{zh ? '退出码' : 'Exit code'}</dt>
                          <dd>{props.runDetail.run.exitCode ?? '—'}</dd>
                        </div>
                      </dl>
                      <div className="command-run-detail-actions">
                        {selectedStatus ? <span className={`command-run-status ${selectedStatus.className}`}>{selectedStatus.label}</span> : null}
                        {props.runDetail.run.status === 'running' ? (
                          <Button
                            variant="danger"
                            size="compact"
                            onClick={() => props.onStopRun(props.runDetail!.run)}
                            disabled={props.busy || stopUnavailable}
                            title={stopUnavailable ? (zh ? '连接恢复并确认命令状态后才能停止。' : 'Stop is available after the connection recovers and the run state is confirmed.') : undefined}
                          >
                            <Stop aria-hidden="true" />
                            {zh ? '停止' : 'Stop'}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    <CommandRunLog
                      key={props.runDetail.run.id}
                      runId={props.runDetail.run.id}
                      cwd={props.runDetail.run.cwd}
                      ariaLabel={zh ? '终端日志' : 'Terminal logs'}
                      content={props.runDetail.logs.length > 0 ? props.projectedRunLogContent : zh ? '暂无日志。' : 'No logs yet.'}
                      hasLogs={props.runDetail.logTotal > 0}
                      failureReason={props.runDetail.run.failureReason}
                      artifacts={props.runDetail.artifacts}
                      client={props.client}
                      zh={zh}
                    />
                  </section>
                ) : (
                  (visibleError ?? (
                    <p className="command-center-empty" role="status">
                      {props.syncState === 'stale'
                        ? zh
                          ? '连接中断，执行状态待确认。'
                          : 'Connection lost. Run status is unconfirmed.'
                        : props.selectedRunId
                          ? zh
                            ? '正在读取执行详情…'
                            : 'Loading run details…'
                          : zh
                            ? '选择一条记录查看执行详情。'
                            : 'Select a run to view its details.'}
                    </p>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
        <footer>
          <Button type="button" onClick={props.onClose} disabled={props.busy}>
            {zh ? '关闭' : 'Close'}
          </Button>
        </footer>
      </div>
    </ModalPortal>
  );
}

function CommandDefinitionModal(props: {
  creating: boolean;
  scopePicker: React.ReactNode;
  draft: CommandDraft;
  title: string;
  busy: boolean;
  /** 保存失败时在编辑内容旁显示错误。 */
  error: unknown;
  language: ApplicationErrorLanguage;
  onChange: (draft: CommandDraft) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const zh = props.language === 'zh-CN';
  /** 可用性开关组与标题建立唯一关联。 */
  const availabilityId = useId();
  const update = <K extends keyof CommandDraft>(key: K, value: CommandDraft[K]) => props.onChange({ ...props.draft, [key]: value });
  const updateParameter = (index: number, patch: Partial<CommandParameterDefinition>) =>
    update(
      'parameters',
      props.draft.parameters.map((parameter, parameterIndex) => (parameterIndex === index ? { ...parameter, ...patch } : parameter)),
    );
  const jenkins = props.draft.kind === 'jenkins';
  const jenkinsJobParameter = props.draft.parameters.find((parameter) => parameter.key === 'JENKINS_JOB');
  const jenkinsJobDefault = typeof jenkinsJobParameter?.defaultValue === 'string' ? jenkinsJobParameter.defaultValue : '';

  function changeKind(kind: CommandKind): void {
    if (kind === props.draft.kind) return;
    if (kind === 'jenkins') {
      const template = jenkinsCommandTemplate();
      props.onChange({
        ...props.draft,
        kind: 'jenkins',
        shell: template.shell,
        command: template.command,
        timeoutSeconds: props.draft.timeoutSeconds === String(emptyDraft.timeoutSeconds) ? '3600' : props.draft.timeoutSeconds,
        riskFlags: { ...props.draft.riskFlags, externalServiceWrite: true },
        parameters: ensureJenkinsParameters(props.draft.parameters),
      });
      return;
    }
    props.onChange({
      ...props.draft,
      kind: 'shell',
      command: isJenkinsCommandTemplate(props.draft.command) ? '' : props.draft.command,
      riskFlags: { ...props.draft.riskFlags, externalServiceWrite: false },
    });
  }

  function updateJenkinsJobDefault(value: string): void {
    update(
      'parameters',
      ensureJenkinsParameters(props.draft.parameters).map((parameter) => (parameter.key === 'JENKINS_JOB' ? { ...parameter, defaultValue: value || undefined } : parameter)),
    );
  }

  return (
    <FormDialog
      className="command-editor-dialog"
      title={props.title}
      description={
        jenkins
          ? zh
            ? 'Jenkins 命令通过已保存的 Jenkins 实例执行流水线。可设置默认流水线链接，运行时自动解析构建参数。'
            : 'Jenkins commands run a pipeline through a saved Jenkins instance. Set a default pipeline link; build parameters are parsed at run time.'
          : zh
            ? '命令在目标项目目录中执行。解释器与脚本一起保存，切换解释器不会自动转换脚本。'
            : 'Commands run in the project folder. The shell is saved with the script; changing it does not convert the script.'
      }
      zh={zh}
      busy={props.busy}
      submitLabel={zh ? '保存命令' : 'Save command'}
      submitBusyLabel={zh ? '保存中…' : 'Saving…'}
      onClose={props.onClose}
      onSubmit={props.onSubmit}
    >
      {props.error ? (
        <p className="command-dialog-error" role="alert">
          <VisibleApplicationError error={props.error} language={props.language} />
        </p>
      ) : null}
      <div className="command-editor-grid">
        {props.scopePicker}
        {props.creating ? (
          <div>
            <span>{zh ? '命令类型' : 'Command type'}</span>
            <AstraSelect<CommandKind>
              ariaLabel={zh ? '命令类型' : 'Command type'}
              size="regular"
              value={props.draft.kind}
              options={commandKinds.map((kind) => ({ value: kind, label: kind === 'jenkins' ? 'Jenkins' : zh ? '本地命令' : 'Local command' }))}
              onChange={changeKind}
              disabled={props.busy}
            />
          </div>
        ) : null}
        <label>
          {zh ? '名称' : 'Name'}
          <input autoFocus required value={props.draft.name} onChange={(event) => update('name', event.currentTarget.value)} placeholder="my-command" />
        </label>
        <label>
          {zh ? '标题' : 'Title'}
          <input required maxLength={80} value={props.draft.title} onChange={(event) => update('title', event.currentTarget.value)} />
        </label>
        <label>
          {zh ? '别名（逗号分隔）' : 'Aliases (comma separated)'}
          <input value={props.draft.aliases} onChange={(event) => update('aliases', event.currentTarget.value)} />
        </label>
        <label>
          {zh ? '说明' : 'Description'}
          <input maxLength={400} value={props.draft.description} onChange={(event) => update('description', event.currentTarget.value)} />
        </label>
        {jenkins ? (
          <label className="wide">
            {zh ? 'Jenkins 流水线链接（可选）' : 'Jenkins pipeline link (optional)'}
            <input maxLength={1024} value={jenkinsJobDefault} placeholder="http://jenkins.example.com/job/my-job/build" onChange={(event) => updateJenkinsJobDefault(event.currentTarget.value)} />
            <small>{zh ? '打开运行窗口时自动读取该流水线的构建参数。' : 'Build parameters load automatically when the run dialog opens.'}</small>
          </label>
        ) : (
          <>
            <label className="wide">
              {zh ? '命令' : 'Command'}
              {/* 可执行命令保留原始缩进和内容。 */}
              <textarea data-markdown-lists="off" required maxLength={1024} rows={4} value={props.draft.command} onChange={(event) => update('command', event.currentTarget.value)} />
            </label>
            <div>
              <span>{zh ? '命令解释器' : 'Command shell'}</span>
              <AstraSelect<CommandShell>
                ariaLabel={zh ? '命令解释器' : 'Command shell'}
                size="regular"
                value={props.draft.shell}
                options={commandShells.map((shell) => ({ value: shell, label: shell === 'powershell' ? 'Windows PowerShell' : shell }))}
                onChange={(shell) => update('shell', shell)}
                disabled={props.busy}
              />
            </div>
          </>
        )}
        <label>
          {zh ? '超时（秒）' : 'Timeout (seconds)'}
          <input required type="number" min={5} max={3600} value={props.draft.timeoutSeconds} onChange={(event) => update('timeoutSeconds', event.currentTarget.value)} />
        </label>
      </div>
      <div className="command-editor-switches" role="group" aria-labelledby={availabilityId}>
        <span className="command-editor-switches-label" id={availabilityId}>
          {zh ? '可用性与风险' : 'Availability and risk'}
        </span>
        <Check label={zh ? '启用命令' : 'Enable command'} checked={props.draft.enabled} onChange={(checked) => update('enabled', checked)} />
        {jenkins ? (
          <span className="command-editor-switches-label">{zh ? 'Jenkins 构建会写入外部 Jenkins 服务，运行前需要确认。' : 'Jenkins builds write to the external Jenkins service and require confirmation before running.'}</span>
        ) : (
          <>
            <Check label={zh ? 'Git 写入' : 'Git write'} checked={props.draft.riskFlags.gitWrite} onChange={(checked) => update('riskFlags', { ...props.draft.riskFlags, gitWrite: checked })} />
            <Check label={zh ? '项目外写入' : 'Outside-project write'} checked={props.draft.riskFlags.outsideProjectWrite} onChange={(checked) => update('riskFlags', { ...props.draft.riskFlags, outsideProjectWrite: checked })} />
            <Check label={zh ? '外部服务写入' : 'External service write'} checked={props.draft.riskFlags.externalServiceWrite} onChange={(checked) => update('riskFlags', { ...props.draft.riskFlags, externalServiceWrite: checked })} />
          </>
        )}
      </div>
      {jenkins ? (
        <section className="command-parameter-editor" aria-labelledby="command-parameter-heading">
          <header>
            <span>
              <strong id="command-parameter-heading">{zh ? 'Jenkins 构建参数' : 'Jenkins build parameters'}</strong>
              <small>{zh ? '保存链接后，点击运行即可选择 Jenkins 返回的参数。链接留空时，运行前再指定流水线。' : 'Save a link to load parameters automatically, or leave it blank to choose a pipeline at run time.'}</small>
            </span>
          </header>
        </section>
      ) : (
        <section className="command-parameter-editor" aria-labelledby="command-parameter-heading">
          <header>
            <span>
              <strong id="command-parameter-heading">{zh ? '运行参数' : 'Run parameters'}</strong>
              <small>{zh ? '参数以环境变量注入；ASTRA_* 为保留名称。' : 'Parameters are injected as environment variables; ASTRA_* is reserved.'}</small>
            </span>
            <Button size="compact" onClick={() => update('parameters', [...props.draft.parameters, newParameter()])}>
              <Plus aria-hidden="true" />
              {zh ? '添加参数' : 'Add parameter'}
            </Button>
          </header>
          {props.draft.parameters.map((parameter, index) => (
            <fieldset className="command-parameter-row" key={index}>
              <legend>{zh ? `参数 ${index + 1}` : `Parameter ${index + 1}`}</legend>
              <label>
                {zh ? '环境变量' : 'Environment key'}
                <input required value={parameter.key} onChange={(event) => updateParameter(index, { key: event.currentTarget.value.toLocaleUpperCase() })} placeholder="DEPTH" />
              </label>
              <label>
                {zh ? '标签' : 'Label'}
                <input required value={parameter.label} onChange={(event) => updateParameter(index, { label: event.currentTarget.value })} />
              </label>
              <label>
                {zh ? '类型' : 'Type'}
                <select value={parameter.type} onChange={(event) => updateParameter(index, { type: event.currentTarget.value as CommandParameterDefinition['type'], defaultValue: undefined })}>
                  <option value="string">string</option>
                  <option value="number">number</option>
                  <option value="boolean">boolean</option>
                </select>
              </label>
              <label>
                {zh ? '默认值' : 'Default value'}
                {parameter.type === 'boolean' ? (
                  <select
                    value={parameter.defaultValue === undefined ? '' : parameter.defaultValue ? 'true' : 'false'}
                    disabled={parameter.sensitive}
                    onChange={(event) => updateParameter(index, { defaultValue: event.currentTarget.value === '' ? undefined : event.currentTarget.value === 'true' })}
                  >
                    <option value="">{zh ? '无' : 'None'}</option>
                    <option value="true">true</option>
                    <option value="false">false</option>
                  </select>
                ) : (
                  <input
                    type={parameter.type === 'number' ? 'number' : 'text'}
                    step={parameter.type === 'number' ? 'any' : undefined}
                    disabled={parameter.sensitive}
                    value={parameter.defaultValue === undefined ? '' : String(parameter.defaultValue)}
                    onChange={(event) => updateParameter(index, { defaultValue: event.currentTarget.value === '' ? undefined : parameter.type === 'number' ? Number(event.currentTarget.value) : event.currentTarget.value })}
                  />
                )}
              </label>
              <label className="wide">
                {zh ? '说明' : 'Description'}
                <input maxLength={200} value={parameter.description} onChange={(event) => updateParameter(index, { description: event.currentTarget.value })} />
              </label>
              <span className="command-parameter-flags">
                <Check label={zh ? '必填' : 'Required'} checked={parameter.required} onChange={(checked) => updateParameter(index, { required: checked })} />
                <Check label={zh ? '敏感' : 'Sensitive'} checked={parameter.sensitive} onChange={(checked) => updateParameter(index, { sensitive: checked, defaultValue: checked ? undefined : parameter.defaultValue })} />
                <Button
                  size="compact"
                  variant="danger"
                  onClick={() =>
                    update(
                      'parameters',
                      props.draft.parameters.filter((_, parameterIndex) => parameterIndex !== index),
                    )
                  }
                >
                  <Trash aria-hidden="true" />
                  {zh ? '移除' : 'Remove'}
                </Button>
              </span>
            </fieldset>
          ))}
        </section>
      )}
    </FormDialog>
  );
}

function CommandPermissionModal(props: { request: CommandPermissionRequest; project: ProjectRecord; busy: boolean; language: 'zh-CN' | 'en-US'; onClose: () => void; onContinue: () => void | Promise<void> }) {
  const zh = props.language === 'zh-CN';
  return (
    <FormDialog
      className="command-permission-dialog"
      title={zh ? '开启项目命令权限' : 'Enable project command permissions'}
      description={zh ? '运行此命令前需要开启下列项目权限。权限会保存到当前项目，但不会因此立即执行命令。' : 'This command needs the following project permissions. They will be saved for this project, but the command will not run yet.'}
      zh={zh}
      busy={props.busy}
      submitLabel={zh ? '开启并继续' : 'Enable and continue'}
      submitVariant={props.request.missingGitWrite ? 'danger' : 'primary'}
      onClose={props.onClose}
      onSubmit={(event) => {
        event.preventDefault();
        return props.onContinue();
      }}
    >
      <p className="command-permission-context">
        {props.project.name} · {props.request.command.title}
      </p>
      <ul>
        {props.request.missingShell ? (
          <li>
            <strong>Shell</strong>
            <span>{zh ? '允许任务在当前项目中执行终端命令。' : 'Allow tasks to run terminal commands in this project.'}</span>
          </li>
        ) : null}
        {props.request.missingGitWrite ? (
          <li>
            <strong>{zh ? 'Git 写操作' : 'Git write'}</strong>
            <span>{zh ? '允许此项目中的命令执行 Git 写操作。' : 'Allow commands in this project to perform Git writes.'}</span>
          </li>
        ) : null}
      </ul>
      <p className="command-permission-next-step">{zh ? '开启后还需确认运行。' : 'Confirm the run after enabling.'}</p>
    </FormDialog>
  );
}

/** 运行确认只填写必填参数，技术配置与字段说明按需查看。 */
function CommandRunModal(props: {
  command: CommandDefinition;
  project: ProjectRecord;
  values: Record<string, string | number | boolean>;
  busy: boolean;
  /** 启动失败时在确认参数的同一界面显示错误。 */
  error: unknown;
  language: ApplicationErrorLanguage;
  client: Pick<DashboardClient, 'inspectJenkinsJobParameters' | 'loadJenkinsInstances'>;
  onValuesChange: (values: Record<string, string | number | boolean>) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  /** 当前界面的显示语言。 */
  const zh = props.language === 'zh-CN';
  /** 高风险命令保留醒目的运行按钮和具体影响。 */
  const highRisk = commandNeedsHighRiskConfirmation(props.command.riskFlags);
  /** 仅展示本次命令实际声明的风险范围。 */
  const riskLabels = commandRiskLabels(props.command.riskFlags, zh);
  /** 展示全部声明的参数，必填项仍由浏览器和提交校验强制；可选参数使用定义或调用方提供的初始值。 */
  const parameters = props.command.parameters;
  /** 控件和说明使用同一弹窗内的唯一标识建立可访问关联。 */
  const fieldPrefix = useId();
  /** 整分钟超时使用易读单位，其余仍显示精确秒数。 */
  const timeoutLabel = props.command.timeoutSeconds % 60 === 0 ? `${props.command.timeoutSeconds / 60}${zh ? ' 分钟' : ' min'}` : `${props.command.timeoutSeconds}${zh ? ' 秒' : ' s'}`;
  const isJenkinsCommand = usesJenkins(props.command);
  const jenkinsJobValue = typeof props.values.JENKINS_JOB === 'string' ? props.values.JENKINS_JOB.trim() : '';
  const savedJob = parameters.find((parameter) => parameter.key === 'JENKINS_JOB')?.defaultValue;
  const boundJob = isJenkinsCommand && typeof savedJob === 'string' && Boolean(savedJob.trim());
  const [jenkinsSchema, setJenkinsSchema] = useState<JenkinsJobParameterSchema | null>(null);
  const [jenkinsParameterValues, setJenkinsParameterValues] = useState<Record<string, string | string[]>>({});
  const [jenkinsParsing, setJenkinsParsing] = useState(false);
  const [jenkinsParseError, setJenkinsParseError] = useState<unknown>(null);
  const [jenkinsParseMessage, setJenkinsParseMessage] = useState<string | null>(null);

  const open = usePresenceOpen();
  const instance = String(props.values.JENKINS_INSTANCE ?? '').trim();
  const [reload, setReload] = useState(0);
  const resolved = useRef<{ job: string; instance: string; reload: number } | null>(null);
  const currentValues = useEffectEvent(() => props.values);

  useEffect(() => {
    if (!isJenkinsCommand || !open) return;
    // 解析后会把链接回填为实例和 Job 路径，避免回填触发第二次请求。
    const previous = resolved.current;
    if (previous?.job === jenkinsJobValue && previous.instance === instance && previous.reload === reload) return;
    resolved.current = null;
    setJenkinsSchema(null);
    setJenkinsParameterValues({});
    setJenkinsParseMessage(null);
    setJenkinsParseError(null);
    const values = currentValues();
    if (previous && values.JENKINS_PARAMETERS) props.onValuesChange({ ...values, JENKINS_PARAMETERS: '' });
    setJenkinsParsing(Boolean(jenkinsJobValue));
    if (!jenkinsJobValue) return;

    let cancelled = false;
    async function parseJenkinsLink(): Promise<void> {
      try {
        let url = jenkinsJobValue;
        if (!/^https?:\/\//i.test(url)) {
          const instances = await props.client.loadJenkinsInstances();
          if (cancelled) return;
          const selected = instance ? instances.find((item) => item.id === instance || item.baseUrl === instance.replace(/\/+$/, '')) : instances.length === 1 ? instances[0] : undefined;
          if (!selected) throw new Error(zh ? '请指定已保存的 Jenkins 实例，或填写完整的 Job 链接。' : 'Specify a saved Jenkins instance or enter a full job URL.');
          const path = url
            .split('/')
            .filter(Boolean)
            .map((part) => 'job/' + encodeURIComponent(part))
            .join('/');
          url = selected.baseUrl + '/' + path;
        }
        const schema = await props.client.inspectJenkinsJobParameters(url);
        if (cancelled) return;
        resolved.current = { job: schema.jobPath, instance: schema.baseUrl, reload };
        if (schema.parameters.length === 0) {
          setJenkinsSchema(null);
          setJenkinsParameterValues({});
          props.onValuesChange({ ...currentValues(), JENKINS_JOB: schema.jobPath, JENKINS_INSTANCE: schema.baseUrl });
          setJenkinsParseMessage(zh ? `已识别 Job「${schema.jobPath}」，但 Jenkins 未返回参数定义，可继续手动填写参数。` : `Job "${schema.jobPath}" found, but Jenkins returned no parameter definitions. Manual parameters remain available.`);
          return;
        }
        const initial: Record<string, string | string[]> = {};
        for (const parameter of schema.parameters) {
          if (parameter.type === 'boolean') initial[parameter.name] = parameter.defaultValue === 'true' ? 'true' : 'false';
          else if (parameter.multiple) initial[parameter.name] = parameter.defaultValues?.length ? [...parameter.defaultValues] : parameter.defaultValue ? [parameter.defaultValue] : [];
          else initial[parameter.name] = parameter.defaultValue ?? (parameter.type === 'choice' ? (parameter.choices[0] ?? '') : '');
        }
        setJenkinsSchema(schema);
        setJenkinsParameterValues(initial);
        props.onValuesChange({
          ...currentValues(),
          JENKINS_JOB: schema.jobPath,
          JENKINS_INSTANCE: schema.baseUrl,
          BASE_VERSION: '',
          APP_VERSION: '',
          JENKINS_PARAMETERS: JSON.stringify(initial),
        });
        setJenkinsParseMessage(zh ? `已解析 ${schema.parameters.length} 个构建参数，默认值来自 Jenkins。` : `Loaded ${schema.parameters.length} build parameters using Jenkins defaults.`);
      } catch (error) {
        if (cancelled) return;
        setJenkinsSchema(null);
        setJenkinsParseError(error);
      } finally {
        if (!cancelled) setJenkinsParsing(false);
      }
    }

    const timer = window.setTimeout(() => void parseJenkinsLink(), boundJob ? 0 : 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isJenkinsCommand, boundJob, open, instance, jenkinsJobValue, reload, props.client, props.onValuesChange, zh]);

  function updateJenkinsParameter(name: string, value: string | string[]): void {
    const next = { ...jenkinsParameterValues, [name]: value };
    setJenkinsParameterValues(next);
    props.onValuesChange({ ...props.values, JENKINS_PARAMETERS: JSON.stringify(next) });
  }

  const waitingForJob = boundJob && !jenkinsSchema && !jenkinsParseMessage;
  const displayedParameters = parameters.filter(({ key }) => {
    if (!isJenkinsCommand) return true;
    if (boundJob && (key === 'JENKINS_JOB' || key === 'JENKINS_INSTANCE')) return false;
    return !(waitingForJob || jenkinsParsing || jenkinsSchema) || !['BASE_VERSION', 'APP_VERSION', 'JENKINS_PARAMETERS'].includes(key);
  });
  return (
    <FormDialog
      className="command-run-dialog"
      title={props.command.title}
      zh={zh}
      busy={props.busy}
      submitDisabled={jenkinsParsing || waitingForJob}
      submitLabel={zh ? '运行' : 'Run'}
      submitBusyLabel={zh ? '启动中…' : 'Starting…'}
      submitVariant={highRisk ? 'danger' : 'primary'}
      onClose={props.onClose}
      onSubmit={props.onSubmit}
    >
      {props.error ? (
        <p className="command-dialog-error" role="alert">
          <VisibleApplicationError error={props.error} language={props.language} />
        </p>
      ) : null}
      <div className="command-run-context">
        <FileTypeIcon path={props.project.localPath} kind="directory" />
        <span data-icon-tooltip={props.project.localPath} aria-label={`${zh ? '项目目录' : 'Project directory'} ${props.project.localPath}`}>
          {props.project.localPath}
        </span>
        <small data-icon-tooltip={zh ? '超时上限' : 'Timeout limit'}>{timeoutLabel}</small>
      </div>
      {boundJob && !jenkinsSchema ? (
        <div className="command-run-jenkins-parse-row" role="status">
          {jenkinsParseError ? (
            <>
              <VisibleApplicationError error={jenkinsParseError} language={props.language} />
              <Button type="button" variant="secondary" size="compact" onClick={() => setReload((value) => value + 1)}>
                {zh ? '重试' : 'Retry'}
              </Button>
            </>
          ) : (
            (jenkinsParseMessage ?? (zh ? '正在读取 Jenkins 构建参数…' : 'Loading Jenkins build parameters…'))
          )}
        </div>
      ) : null}
      {displayedParameters.length > 0 ? (
        <div className="command-run-parameters">
          {displayedParameters.map((parameter, index) => (
            <div className="command-run-parameter" data-type={parameter.type} key={parameter.key}>
              <div className="command-run-parameter-heading">
                <label htmlFor={`${fieldPrefix}-${index}`}>
                  {parameter.label}
                  {parameter.required ? (
                    <span className="command-run-required" aria-label={zh ? '必填' : 'Required'}>
                      {' '}
                      *
                    </span>
                  ) : null}
                </label>
                {parameter.description ? (
                  <p className="command-parameter-help" id={`${fieldPrefix}-${index}-help`}>
                    {parameter.description}
                  </p>
                ) : null}
              </div>
              {parameter.type === 'boolean' ? (
                <input
                  id={`${fieldPrefix}-${index}`}
                  aria-describedby={parameter.description ? `${fieldPrefix}-${index}-help` : undefined}
                  autoFocus={index === 0}
                  type="checkbox"
                  checked={Boolean(props.values[parameter.key])}
                  onChange={(event) => props.onValuesChange({ ...props.values, [parameter.key]: event.currentTarget.checked })}
                />
              ) : (
                <input
                  id={`${fieldPrefix}-${index}`}
                  aria-describedby={parameter.description ? `${fieldPrefix}-${index}-help` : undefined}
                  autoFocus={index === 0}
                  required={parameter.required}
                  type={parameter.sensitive ? 'password' : parameter.type === 'number' ? 'number' : 'text'}
                  step={parameter.type === 'number' ? 'any' : undefined}
                  value={String(props.values[parameter.key] ?? '')}
                  onChange={(event) => props.onValuesChange({ ...props.values, [parameter.key]: parameter.type === 'number' && event.currentTarget.value !== '' ? Number(event.currentTarget.value) : event.currentTarget.value })}
                />
              )}
              {isJenkinsCommand && parameter.key === 'JENKINS_JOB' ? (
                <>
                  <div className="command-run-jenkins-parse-row">
                    <Button
                      type="button"
                      variant="secondary"
                      size="compact"
                      busyLabel={zh ? '正在解析…' : 'Loading…'}
                      onClick={() => setReload((value) => value + 1)}
                      disabled={props.busy || jenkinsParsing || !jenkinsJobValue}
                      busy={jenkinsParsing}
                    >
                      {zh ? '解析构建参数' : 'Load parameters'}
                    </Button>
                    <span className="command-run-jenkins-parse-hint">{zh ? '填写 Job 链接或名称后自动读取参数，必要时可重新解析。' : 'Parameters load automatically for a job link or name. Reload if needed.'}</span>
                  </div>
                  {jenkinsParseError ? (
                    <p className="command-dialog-error" role="alert">
                      <VisibleApplicationError error={jenkinsParseError} language={props.language} />
                    </p>
                  ) : null}
                  {jenkinsParseMessage ? <p className="command-parameter-help command-run-jenkins-parse-message">{jenkinsParseMessage}</p> : null}
                </>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {isJenkinsCommand && jenkinsSchema ? (
        <section className="command-run-jenkins-parameters" aria-label={zh ? 'Jenkins 构建参数' : 'Jenkins build parameters'}>
          <header>
            <strong>{zh ? 'Jenkins 构建参数' : 'Jenkins build parameters'}</strong>
            <small>{jenkinsSchema.jobPath}</small>
          </header>
          <div className="command-run-parameters">
            {jenkinsSchema.parameters.map((parameter, index) => {
              const inputId = `${fieldPrefix}-jenkins-${index}`;
              const describedBy = parameter.description ? `${inputId}-help` : undefined;
              const value = jenkinsParameterValues[parameter.name];
              const singleValue = Array.isArray(value) ? (value[0] ?? '') : String(value ?? '');
              const multipleValue = Array.isArray(value) ? value : [];
              return (
                <div className="command-run-parameter" data-type={parameter.type} key={parameter.name}>
                  <div className="command-run-parameter-heading">
                    <label htmlFor={inputId}>{parameter.name}</label>
                    {parameter.description ? (
                      <p className="command-parameter-help" id={`${inputId}-help`}>
                        {parameter.description}
                      </p>
                    ) : null}
                  </div>
                  {parameter.type === 'boolean' ? (
                    <input id={inputId} type="checkbox" aria-describedby={describedBy} checked={singleValue === 'true'} onChange={(event) => updateJenkinsParameter(parameter.name, event.currentTarget.checked ? 'true' : 'false')} />
                  ) : parameter.type === 'choice' ? (
                    <select
                      id={inputId}
                      className="command-run-choice"
                      aria-describedby={describedBy}
                      size={parameter.multiple ? Math.min(6, Math.max(2, parameter.choices.length)) : undefined}
                      multiple={parameter.multiple}
                      value={parameter.multiple ? multipleValue : singleValue}
                      onChange={(event) => {
                        if (parameter.multiple)
                          updateJenkinsParameter(
                            parameter.name,
                            Array.from(event.currentTarget.selectedOptions).map((option) => option.value),
                          );
                        else updateJenkinsParameter(parameter.name, event.currentTarget.value);
                      }}
                    >
                      {parameter.choices.map((choice, choiceIndex) => (
                        <option key={`${parameter.name}-${choiceIndex}`} value={choice}>
                          {choice}
                        </option>
                      ))}
                    </select>
                  ) : parameter.type === 'password' ? (
                    <input id={inputId} type="password" autoComplete="off" aria-describedby={describedBy} value={singleValue} onChange={(event) => updateJenkinsParameter(parameter.name, event.currentTarget.value)} />
                  ) : parameter.type === 'text' ? (
                    <textarea id={inputId} rows={4} aria-describedby={describedBy} value={singleValue} onChange={(event) => updateJenkinsParameter(parameter.name, event.currentTarget.value)} />
                  ) : (
                    <input id={inputId} type="text" aria-describedby={describedBy} value={singleValue} onChange={(event) => updateJenkinsParameter(parameter.name, event.currentTarget.value)} />
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
      <details className="command-run-details">
        <summary>
          <CaretDown aria-hidden="true" />
          {zh ? '命令详情' : 'Command details'}
        </summary>
        <CommandDefinitionDetails command={props.command} zh={zh} />
      </details>
      {highRisk ? (
        <p className="command-run-risk" id={`${fieldPrefix}-risk`}>
          <WarningCircle aria-hidden="true" />
          <span>
            {zh ? '涉及：' : 'Includes: '}
            {riskLabels.join(zh ? '、' : ', ')}
          </span>
        </p>
      ) : null}
    </FormDialog>
  );
}

function Check(props: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="command-check">
      <input type="checkbox" checked={props.checked} onChange={(event) => props.onChange(event.currentTarget.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

function newParameter(): CommandParameterDefinition {
  return { key: '', label: '', description: '', type: 'string', required: false, sensitive: false };
}

/** 与随包 Jenkins Runner 入口保持一致的隐藏执行模板；编辑器中不要求用户填写。 */
function jenkinsCommandTemplate(): { shell: CommandShell; command: string } {
  const windows = typeof navigator !== 'undefined' && navigator.platform.startsWith('Win');
  return windows
    ? { shell: 'powershell', command: `$env:ELECTRON_RUN_AS_NODE='1'; & $env:ASTRA_BUILTIN_NODE $env:ASTRA_BUILTIN_JENKINS; exit $LASTEXITCODE` }
    : { shell: 'sh', command: `ELECTRON_RUN_AS_NODE=1 "$ASTRA_BUILTIN_NODE" "$ASTRA_BUILTIN_JENKINS"` };
}

function isJenkinsCommandTemplate(command: string): boolean {
  const trimmed = command.trim();
  return trimmed === jenkinsCommandTemplate().command || trimmed === jenkinsCommandTemplateWithShell('powershell').command;
}

function jenkinsCommandTemplateWithShell(shell: CommandShell): { shell: CommandShell; command: string } {
  return shell === 'powershell'
    ? { shell: 'powershell', command: `$env:ELECTRON_RUN_AS_NODE='1'; & $env:ASTRA_BUILTIN_NODE $env:ASTRA_BUILTIN_JENKINS; exit $LASTEXITCODE` }
    : { shell: 'sh', command: `ELECTRON_RUN_AS_NODE=1 "$ASTRA_BUILTIN_NODE" "$ASTRA_BUILTIN_JENKINS"` };
}

function ensureJenkinsParameters(parameters: CommandParameterDefinition[]): CommandParameterDefinition[] {
  const required: CommandParameterDefinition[] = [
    { key: 'JENKINS_INSTANCE', label: 'Jenkins 实例', description: '可填写已保存的 Jenkins 实例地址或 ID；只有一个实例时可留空。', type: 'string', required: false, sensitive: false },
    { key: 'JENKINS_JOB', label: 'Jenkins Job', description: '粘贴 Jenkins 流水线链接或填写 Job 名称，自动读取构建参数。', type: 'string', required: true, sensitive: false },
    { key: 'JENKINS_PARAMETERS', label: '其他构建参数', description: '动态解析的参数会保存在这里；未解析时可用 key=value;key2=value2 手动填写。', type: 'string', required: false, sensitive: false },
  ];
  const existingKeys = new Set(parameters.map((parameter) => parameter.key));
  return [...parameters, ...required.filter((parameter) => !existingKeys.has(parameter.key))];
}

function draftToInput(draft: CommandDraft): CommandDefinitionInput {
  const jenkins = draft.kind === 'jenkins';
  const template = jenkinsCommandTemplate();
  return {
    kind: draft.kind,
    name: draft.name.trim(),
    aliases: draft.aliases
      .split(',')
      .map((alias) => alias.trim())
      .filter(Boolean),
    title: draft.title.trim(),
    description: draft.description.trim(),
    command: jenkins ? template.command : draft.command.trim(),
    shell: jenkins ? template.shell : draft.shell,
    timeoutSeconds: Number(draft.timeoutSeconds),
    enabled: draft.enabled,
    riskFlags: jenkins ? { ...draft.riskFlags, externalServiceWrite: true } : draft.riskFlags,
    parameters: (jenkins ? ensureJenkinsParameters(draft.parameters) : draft.parameters).map((parameter) => ({ ...parameter, key: parameter.key.trim(), label: parameter.label.trim(), description: parameter.description.trim() })),
  };
}

function projectConfigWithCommandPermissions(config: ProjectConfig, command: CommandDefinition): SaveProjectConfigRequest {
  return {
    database: config.database,
    security: {
      allowShell: true,
      allowGitWrite: config.security.allowGitWrite || command.riskFlags.gitWrite,
    },
  };
}

function commandRiskLabels(riskFlags: CommandRiskFlags, zh: boolean): string[] {
  const labels: string[] = [];
  if (riskFlags.gitWrite) labels.push(zh ? 'Git 写操作' : 'Git write');
  if (riskFlags.outsideProjectWrite) labels.push(zh ? '写入项目目录之外' : 'Write outside the project');
  if (riskFlags.externalServiceWrite) labels.push(zh ? '写入外部服务' : 'Write to an external service');
  return labels;
}

function commandRunRealtimeEventMatches(event: AstraRealtimeEvent, runId: string, runtimeSessionId: string | null): boolean {
  return event.payload.runId === runId || (runtimeSessionId !== null && (event.payload.sessionId === runtimeSessionId || event.payload.runtimeSessionId === runtimeSessionId));
}

function commandRunStatusPresentation(run: CommandRun, selectedRunId: string | null, syncState: CommandRunSyncState, zh: boolean): { label: string; className: string } {
  if (run.id === selectedRunId && run.status === 'running') {
    if (syncState === 'stale') return { label: zh ? '连接中断' : 'Disconnected', className: 'status-stale' };
    if (syncState === 'syncing') return { label: zh ? '正在同步' : 'Synchronizing', className: 'status-syncing' };
  }
  return { label: runStatusLabel(run.status, zh), className: `status-${run.status}` };
}

function runStatusLabel(status: CommandRun['status'], zh: boolean): string {
  const labels: Record<CommandRun['status'], [string, string]> = {
    pending_confirmation: ['待确认', 'Pending'],
    starting: ['启动中', 'Starting'],
    running: ['运行中', 'Running'],
    stopping: ['停止中', 'Stopping'],
    succeeded: ['成功', 'Succeeded'],
    failed: ['失败', 'Failed'],
    timed_out: ['超时', 'Timed out'],
    cancelled: ['已取消', 'Cancelled'],
    rejected: ['已拒绝', 'Rejected'],
  };
  return labels[status][zh ? 0 : 1];
}

function mergeCommandRunDetail(current: CommandRunDetail | null, incoming: CommandRunDetail, skippedHistoricalLogs: boolean): CommandRunDetail {
  const canAppend = current?.run.id === incoming.run.id && incoming.afterSeq > 0;
  const combinedLogs = canAppend ? [...current.logs, ...incoming.logs] : incoming.logs;
  const boundedLogs = boundDisplayedCommandRunLogs(combinedLogs);
  const logsTruncated = Boolean(current?.logsTruncated) || skippedHistoricalLogs || boundedLogs.truncated;
  const logs = boundedLogs.items;
  if (!skippedHistoricalLogs && incoming.logs.length === 0 && current && commandRunDetailMetadataMatches(current, incoming) && current.logTotal === incoming.logTotal && current.hasMoreLogs === incoming.hasMoreLogs) {
    return current;
  }
  return { ...incoming, logs, logsTruncated };
}

function commandRunDetailMetadataMatches(left: CommandRunDetail, right: CommandRunDetail): boolean {
  if (!commandRunStateMatches(left.run, right.run)) return false;
  if (left.runtimeSession?.status !== right.runtimeSession?.status || left.runtimeSession?.endedAt !== right.runtimeSession?.endedAt || left.runtimeSession?.exitCode !== right.runtimeSession?.exitCode) return false;
  if (left.artifacts.length !== right.artifacts.length) return false;
  return left.artifacts.every((artifact, index) => {
    const candidate = right.artifacts[index];
    return candidate?.id === artifact.id && candidate.byteLength === artifact.byteLength && candidate.relativePath === artifact.relativePath;
  });
}

function commandRunStateMatches(left: CommandRun, right: CommandRun): boolean {
  return (
    left.updatedAt === right.updatedAt &&
    left.status === right.status &&
    left.runtimeSessionId === right.runtimeSessionId &&
    left.startedAt === right.startedAt &&
    left.endedAt === right.endedAt &&
    left.exitCode === right.exitCode &&
    left.failureReason === right.failureReason
  );
}

function boundDisplayedCommandRunLogs(logs: CommandRunDetail['logs']): { items: CommandRunDetail['logs']; truncated: boolean } {
  const items: CommandRunDetail['logs'] = [];
  let usedBytes = 0;
  let truncated = logs.length > MAX_DISPLAYED_COMMAND_RUN_LOGS;
  for (let index = logs.length - 1; index >= 0 && items.length < MAX_DISPLAYED_COMMAND_RUN_LOGS; index -= 1) {
    const log = logs[index]!;
    const bytes = UTF8_ENCODER.encode(log.text).byteLength;
    if (bytes > MAX_DISPLAYED_COMMAND_RUN_LOG_BYTES || usedBytes + bytes > MAX_DISPLAYED_COMMAND_RUN_LOG_BYTES) {
      truncated = true;
      continue;
    }
    items.push(log);
    usedBytes += bytes;
  }
  items.reverse();
  return { items, truncated };
}

function joinRuntimeLogEntries(logs: CommandRunDetail['logs']): string {
  let output = '';
  for (const log of logs) {
    if (log.stream !== 'system') {
      output += log.text;
      continue;
    }
    if (output && !output.endsWith('\n') && !output.endsWith('\r')) output += '\n';
    output += log.text;
    if (!output.endsWith('\n')) output += '\n';
  }
  return output;
}

function formatRunTime(value: string): string {
  return formatAstraDateTime(value, undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function formatRunDuration(run: CommandRun, nowMs: number, zh: boolean): string {
  if (!run.startedAt) return zh ? '未启动' : 'Not started';
  const startedAtMs = Date.parse(run.startedAt);
  const endedAtMs = run.endedAt ? Date.parse(run.endedAt) : nowMs;
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) return '—';

  const totalSeconds = Math.floor(Math.max(0, endedAtMs - startedAtMs) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
