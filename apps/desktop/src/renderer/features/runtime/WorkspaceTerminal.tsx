import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { isInteractiveShellSession, interactiveTerminalInitialSize } from '@astra/shared';
import type { AiRuntimeSession, AiRuntimeSessionStatus, AiRuntimeTerminalSnapshot, AstraRealtimeConnectionState, AstraRealtimeEvent, DashboardClient, ProjectRecord, StartRuntimeSessionRequest } from '../../apiClient.js';
import { isMacOSPlatform, platformShortcutLabel } from '../../platform.js';
import { ArrowClockwiseIcon as ArrowClockwise } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { CircleNotchIcon as CircleNotch } from '@phosphor-icons/react/dist/csr/CircleNotch';
import { StopIcon as Stop } from '@phosphor-icons/react/dist/csr/Stop';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { WorkspaceIcon } from '../../ui/WorkspaceIcon.js';
import { Button } from '../../ui/Button.js';
import { VisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import { TerminalPanes, useTerminalSplit } from './TerminalPanes.js';
import { ProjectTerminalPaneList, TerminalTabs } from './TerminalTabs.js';
import { observeTerminalTheme, terminalDisplayOptions } from './terminalPresentation.js';
import { TerminalSearchBar, TerminalSearchButton, useTerminalSearch } from './TerminalSearch.js';
import '../../commandCenter.css';

/** 终端面板状态持久化存储键前缀。 */
const TERMINAL_STATE_STORAGE_KEY_PREFIX = 'astra.terminal-panel-state.';
const maximumTerminalTabs = 8;
const minimumTerminalHeightShare = 25;
const maximumTerminalHeightShare = 70;
/** 容器停止变化后再同步 PTY，避免展开动画连续触发 Shell 重绘。 */
const terminalResizeSettleDelayMs = 80;
/** 首次测量最多等待这段时间，避免异常布局阻塞 Shell 启动。 */
const terminalInitialMeasureDeadlineMs = 500;
const maximumTerminalInputChunk = 32 * 1024;
const alternateScreenResetSequence = '\u001b[?1049h\u001b[2J\u001b[H';
const synchronizedOutputSequence = '\u001b[?2026h';

interface TerminalSurfaceHandle {
  write(event: AstraRealtimeEvent): void;
  refresh(reset: boolean): void;
}

type TerminalPanelPhase = { kind: 'loading' } | { kind: 'ready' } | { kind: 'unavailable'; reason: string } | { kind: 'failed'; message: string };

const terminalCopy = {
  'zh-CN': {
    panel: '项目终端',
    entry: '终端（⌘5 / Ctrl+`）',
    resize: '调整终端高度',
    closePanel: '收起终端',
    reconnect: '重新连接',
    stop: '结束会话',
    loading: '正在连接终端服务…',
    starting: '正在开启终端…',
    unavailableTitle: '交互式终端不可用',
    retry: '重试',
    startupFailed: '无法启动终端。',
    empty: '尚无终端会话',
  },
  'en-US': {
    panel: 'Project terminal',
    entry: 'Terminal (⌘5 / Ctrl+`)',
    resize: 'Resize terminal height',
    closePanel: 'Hide terminal',
    reconnect: 'Reconnect',
    stop: 'End session',
    loading: 'Connecting to the terminal service…',
    starting: 'Opening terminal…',
    unavailableTitle: 'Interactive terminal unavailable',
    retry: 'Retry',
    startupFailed: 'Unable to start the terminal.',
    empty: 'No terminal sessions',
  },
} as const;

/** 从本地存储读取终端面板状态。 */
function readTerminalPanelState(projectId: string): { heightShare: number } {
  try {
    const stored = window.localStorage.getItem(`${TERMINAL_STATE_STORAGE_KEY_PREFIX}${projectId}`);
    if (!stored) return { heightShare: 42 };
    const parsed = JSON.parse(stored);
    return {
      heightShare: typeof parsed.heightShare === 'number' ? Math.min(maximumTerminalHeightShare, Math.max(minimumTerminalHeightShare, parsed.heightShare)) : 42,
    };
  } catch {
    return { heightShare: 42 };
  }
}

/** 将终端面板状态保存到本地存储。 */
function saveTerminalPanelState(projectId: string, state: { heightShare: number }): void {
  try {
    window.localStorage.setItem(`${TERMINAL_STATE_STORAGE_KEY_PREFIX}${projectId}`, JSON.stringify(state));
  } catch {
    // 忽略存储失败
  }
}

/** 右侧项目入口打开独立终端底栏，同一项目内所有会话共用同一组终端。 */
export function WorkspaceTerminal(props: {
  project: ProjectRecord;
  client: DashboardClient;
  language: 'zh-CN' | 'en-US';
  dockHost: HTMLDivElement | null;
  /** 显示状态由工作区协调，避免与 Git 底栏重叠。 */ open: boolean;
  /** 打开或收起只改变显示，不更改后台进程。 */ onOpenChange(open: boolean): void;
}) {
  const copy = terminalCopy[props.language];
  const open = props.open;
  const [opened, setOpened] = useState(false);
  const [heightShare, setHeightShare] = useState(() => readTerminalPanelState(props.project.id).heightShare);
  const entryRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [phase, setPhase] = useState<TerminalPanelPhase>({ kind: 'loading' });
  const [sessions, setSessions] = useState<AiRuntimeSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const split = useTerminalSplit(sessions, selectedId);
  const [focusRequest, setFocusRequest] = useState(0);
  const search = useTerminalSearch(selectedId, open, focusRequest);
  const [started, setStarted] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [connections, setConnections] = useState<Record<string, number>>({});
  const [newTabRequested, setNewTabRequested] = useState(false);
  const selected = sessions.find((session) => session.id === selectedId);
  const [bodyHost, setBodyHost] = useState<HTMLDivElement | null>(null);
  const loadRevisionRef = useRef(0);
  const startInFlightRef = useRef(false);
  const closeInFlightRef = useRef(false);
  const autoStartAttemptRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const surfacesRef = useRef(new Map<string, TerminalSurfaceHandle>());
  const sessionSizesRef = useRef(new Map<string, { cols: number; rows: number }>());
  const closedIdsRef = useRef(new Set<string>());
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const shellRef = useRef<{ command: string; args: string[] } | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const onOpenChangeRef = useRef(props.onOpenChange);
  onOpenChangeRef.current = props.onOpenChange;
  const terminalReturnFocusRef = useRef<HTMLElement | null>(null);
  const hideRef = useRef<() => void>(() => {});

  useEffect(() => {
    const savedState = readTerminalPanelState(props.project.id);
    setHeightShare(savedState.heightShare);
  }, [props.project.id]);

  useEffect(() => {
    saveTerminalPanelState(props.project.id, { heightShare });
  }, [props.project.id, heightShare]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (open) setOpened(true);
  }, [open]);

  const registerSurface = useCallback((id: string, surface: TerminalSurfaceHandle | null): void => {
    if (surface) surfacesRef.current.set(id, surface);
    else surfacesRef.current.delete(id);
  }, []);

  const rememberTerminalSize = useCallback((sessionId: string, size: { cols: number; rows: number }): void => {
    sessionSizesRef.current.set(sessionId, size);
  }, []);

  const refreshSessions = useCallback(async (): Promise<void> => {
    try {
      const items = await props.client.loadRuntimeSessions({ projectId: props.project.id });
      if (!mountedRef.current) return;
      const terminals = items
        .filter((session) => session.projectId === props.project.id && isInteractiveShellSession(session) && terminalSessionCanReattach(session.status) && !session.archived && !session.deletedAt && !closedIdsRef.current.has(session.id))
        .slice(0, maximumTerminalTabs)
        .reverse();
      setSessions((current) => {
        const known = new Set(current.map((session) => session.id));
        const additions = terminals.filter((session) => !known.has(session.id));
        if (!additions.length) return current;
        return [...additions, ...current].slice(0, maximumTerminalTabs);
      });
      setSelectedId((current) => current ?? terminals.find((session) => session.status === 'running')?.id ?? terminals[0]?.id ?? null);
    } catch {
      // 列表刷新失败保留现有标签，下一次连接或打开面板再同步。
    }
  }, [props.client, props.project.id]);

  const loadPanel = useCallback(async (): Promise<void> => {
    const revision = ++loadRevisionRef.current;
    setPhase({ kind: 'loading' });
    setError(null);
    try {
      const [status, items] = await Promise.all([props.client.loadRuntimeStatus(), props.client.loadRuntimeSessions({ projectId: props.project.id })]);
      if (revision !== loadRevisionRef.current) return;
      if (status.terminal?.provider !== 'node-pty' || !status.terminal.pty.available || !status.terminal.shell) {
        shellRef.current = null;
        setPhase({ kind: 'unavailable', reason: status.terminal?.pty.reason ?? copy.unavailableTitle });
        return;
      }
      shellRef.current = status.terminal.shell;
      const terminals = items
        .filter((session) => session.projectId === props.project.id && isInteractiveShellSession(session) && terminalSessionCanReattach(session.status) && !session.archived && !session.deletedAt && !closedIdsRef.current.has(session.id))
        .slice(0, maximumTerminalTabs)
        .reverse();
      setSessions(terminals);
      setSelectedId((current) => (current && terminals.some((session) => session.id === current) ? current : ((terminals.find((session) => session.status === 'running') ?? terminals[0])?.id ?? null)));
      setPhase({ kind: 'ready' });
    } catch (loadError) {
      if (revision !== loadRevisionRef.current) return;
      setPhase({ kind: 'failed', message: terminalErrorMessage(loadError, props.language, copy.startupFailed) });
    }
  }, [copy.startupFailed, copy.unavailableTitle, props.client, props.language, props.project.id]);

  useEffect(() => {
    void loadPanel();
    return () => {
      loadRevisionRef.current += 1;
    };
  }, [loadPanel]);

  useEffect(() => {
    if (!open) return;
    void refreshSessions();
  }, [open, refreshSessions]);

  useEffect(() => {
    let wasDisconnected = false;
    const unsubscribe = props.client.subscribeEvents(
      (event) => {
        const sessionId = typeof event.payload.sessionId === 'string' ? event.payload.sessionId : null;
        if (event.type === 'runtime.session.output' || event.type === 'runtime.session.error') {
          if (sessionId) surfacesRef.current.get(sessionId)?.write(event);
          return;
        }
        if (event.type === 'runtime.session.ended' || event.type === 'runtime.session.stopped') {
          if (!sessionId) return;
          const status = runtimeStatusValue(event.payload.status);
          const exitCode = runtimeExitCode(event.payload.exitCode);
          setSessions((current) =>
            current.map((session) =>
              session.id === sessionId
                ? {
                    ...session,
                    status: status ?? session.status,
                    exitCode: exitCode === undefined ? session.exitCode : exitCode,
                    endedAt: typeof event.payload.endedAt === 'string' ? event.payload.endedAt : session.endedAt,
                  }
                : session,
            ),
          );
          return;
        }
        if (event.type === 'runtime.session.created' && event.payload.projectId === props.project.id) void refreshSessions();
      },
      (state: AstraRealtimeConnectionState) => {
        if (state !== 'connected') {
          wasDisconnected = true;
          return;
        }
        if (!wasDisconnected) return;
        wasDisconnected = false;
        void refreshSessions();
        for (const surface of surfacesRef.current.values()) surface.refresh(true);
      },
    );
    return () => unsubscribe?.();
  }, [props.client, props.project.id, refreshSessions]);

  /** 启动前从当前布局测量字符网格，避免 PTY 首屏使用错误列数。 */
  async function start(splitFrom?: string): Promise<void> {
    if (startInFlightRef.current || closeInFlightRef.current || sessions.length >= maximumTerminalTabs || phase.kind !== 'ready') return;
    if (!shellRef.current) return;
    startInFlightRef.current = true;
    setStarted(true);
    setError(null);
    try {
      const config = await props.client.loadProjectConfig(props.project.id);
      if (!config.security.allowShell) {
        await props.client.saveProjectConfig(props.project.id, {
          database: config.database,
          security: { ...config.security, allowShell: true },
        });
      }
      const terminalSize = await measureTerminalSize(bodyHost, splitFrom ? 'bottom' : undefined);
      const request: Omit<StartRuntimeSessionRequest, 'confirmationId'> = {
        projectId: props.project.id,
        ...shellRef.current,
        cols: terminalSize.cols,
        rows: terminalSize.rows,
      };
      const confirmation = await props.client.createRuntimeConfirmation({ action: 'start_generic_session', reason: '用户点击开启项目终端', session: request });
      const confirmed = await props.client.confirmRuntimeOperation(confirmation.id);
      const session = await props.client.startRuntimeSession({ ...request, confirmationId: confirmed.id });
      if (!mountedRef.current) return;
      sessionSizesRef.current.set(session.id, terminalSize);
      setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
      if (splitFrom) split.join(splitFrom, session.id);
      setSelectedId(session.id);
    } catch (failure) {
      if (mountedRef.current) setError(failure);
    } finally {
      startInFlightRef.current = false;
      if (mountedRef.current) setStarted(false);
    }
  }

  useEffect(() => {
    if (!open || phase.kind !== 'ready' || startInFlightRef.current) return;
    if (newTabRequested) {
      setNewTabRequested(false);
      if (sessions.length < maximumTerminalTabs) void start();
      return;
    }
    if (sessions.length > 0 || autoStartAttemptRef.current === props.project.id) return;
    autoStartAttemptRef.current = props.project.id;
    void start();
    // start 的闭包随会话列表与阶段变化，这里只由首次打开、空列表和新建快捷键触发。
  }, [open, phase, sessions.length, newTabRequested, props.project.id]);

  useEffect(() => {
    if (open) setFocusRequest((current) => current + 1);
  }, [open]);

  function hide(): void {
    props.onOpenChange(false);
    const target = terminalReturnFocusRef.current;
    terminalReturnFocusRef.current = null;
    if (target?.isConnected && target.getClientRects().length && !target.closest('[inert], [hidden], [aria-hidden="true"]')) target.focus({ preventScroll: true });
    else entryRef.current?.focus();
  }
  hideRef.current = hide;

  function show(): void {
    if (phase.kind === 'loading' || started) return;
    terminalReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpened(true);
    props.onOpenChange(true);
  }

  /** 重新连接只重建显示端并从快照回放，不重启后台进程。 */
  function reconnect(): void {
    if (!selected) return;
    setError(null);
    setConnections((current) => ({ ...current, [selected.id]: (current[selected.id] ?? 0) + 1 }));
  }

  /** 结束会话只停止进程及进程树，已产生的输出仍可查看。 */
  async function stop(): Promise<void> {
    if (!selected || stopping || closingId) return;
    setStopping(true);
    setError(null);
    try {
      const session = await props.client.stopRuntimeSession(selected.id);
      setSessions((current) => current.map((item) => (item.id === session.id ? session : item)));
    } catch (failure) {
      if (mountedRef.current) setError(failure);
    } finally {
      if (mountedRef.current) setStopping(false);
    }
  }

  /** 只有顶部组标签传入整组身份。右侧分栏与原生快捷键仍只关闭单个终端。 */
  async function closeTab(session: AiRuntimeSession, groupIds?: readonly string[]): Promise<void> {
    if (startInFlightRef.current || closeInFlightRef.current || stopping) return;
    closeInFlightRef.current = true;
    setClosingId(session.id);
    setError(null);
    try {
      const ids = groupIds ?? [session.id];
      const closed = new Set<string>();
      for (const id of ids) {
        const target = sessionsRef.current.find((item) => item.id === id);
        try {
          if (target && ['running', 'orphan_detected'].includes(target.status)) await props.client.stopRuntimeSession(id);
          closed.add(id);
        } catch (failure) {
          setError(failure);
        }
      }
      if (!closed.size) return;
      const group = split.groups.find((members) => members.includes(session.id)) ?? [session.id];
      const position = group.indexOf(session.id);
      const sibling = [...group.slice(position), ...group.slice(0, position).reverse()].find((id) => !closed.has(id));
      const displayed = sessionsRef.current.filter((item) => !split.groups.some((members) => members.indexOf(item.id) > 0));
      const index = displayed.findIndex((item) => item.id === group[0]);
      const neighbor = displayed[index + 1] ?? displayed[index - 1];
      for (const id of closed) {
        closedIdsRef.current.add(id);
        sessionSizesRef.current.delete(id);
        split.separate(id);
      }
      const next = sessionsRef.current.filter((item) => !closed.has(item.id));
      setSessions((current) => current.filter((item) => !closed.has(item.id)));
      setSelectedId((current) => (current && closed.has(current) ? (sibling ?? neighbor?.id ?? next[0]?.id ?? null) : current));
      if (!next.length) {
        autoStartAttemptRef.current = null;
        hide();
      }
    } finally {
      closeInFlightRef.current = false;
      if (mountedRef.current) setClosingId(null);
    }
  }

  /** 根据工作区高度调整分屏比例，保留上方页面的操作空间。 */
  function resize(clientY: number): void {
    const rect = props.dockHost?.getBoundingClientRect();
    if (rect?.height) setHeightShare(Math.min(maximumTerminalHeightShare, Math.max(minimumTerminalHeightShare, ((rect.bottom - clientY) / rect.height) * 100)));
  }

  useEffect(() => {
    function toggleFromKeyboard(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      if (document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
      /** 数字快捷键与按钮使用同一入口及忙碌保护，不把按键传给 Shell。 */
      const projectShortcut = isMacOSPlatform() ? event.metaKey && !event.ctrlKey && !event.shiftKey && event.key === '5' : event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === '5';
      const sessionShortcut = event.ctrlKey && !event.metaKey && (event.code === 'Backquote' || event.key === '`');
      if (!projectShortcut && !sessionShortcut) return;
      if (projectShortcut) {
        if (event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        entryRef.current?.click();
        return;
      }
      const inside = event.target instanceof Element && Boolean(event.target.closest('.project-terminal'));
      /** 面板内的新建标签组合键交给 TerminalTabs 处理。 */
      if (inside && event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (openRef.current) {
        if (inside) {
          hideRef.current();
          return;
        }
        if (event.shiftKey) setNewTabRequested(true);
        setFocusRequest((current) => current + 1);
        return;
      }
      terminalReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (event.shiftKey) setNewTabRequested(true);
      onOpenChangeRef.current(true);
    }
    window.addEventListener('keydown', toggleFromKeyboard, true);
    return () => window.removeEventListener('keydown', toggleFromKeyboard, true);
  }, []);

  const panelStyle = { height: open ? `${heightShare}%` : 0 } as CSSProperties;
  const newDisabled = started || Boolean(closingId) || stopping || phase.kind !== 'ready' || sessions.length >= maximumTerminalTabs;
  const closeDisabled = started || Boolean(closingId) || stopping;

  return (
    <>
      <Button
        unstyled
        ref={entryRef}
        type="button"
        className={open ? 'is-active' : ''}
        data-project-tool="terminal"
        aria-label={platformShortcutLabel(copy.entry)}
        data-icon-tooltip={platformShortcutLabel(copy.entry)}
        aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+5 Control+\``}
        aria-controls={panelId}
        onClick={() => (open ? hide() : show())}
        disabled={phase.kind === 'loading' || started}
        aria-expanded={open}
      >
        <WorkspaceIcon name="terminal" size={20} weight="duotone" />
      </Button>
      {opened && props.dockHost
        ? createPortal(
            <section
              className="project-terminal"
              data-astra-primitive="overlay"
              aria-label={copy.panel}
              tabIndex={-1}
              aria-hidden={!open}
              inert={!open}
              data-open={open}
              data-terminal-search-open={search.open || undefined}
              onKeyDownCapture={search.onKeyDownCapture}
              style={panelStyle}
            >
              <div
                className="project-terminal-resizer"
                role="separator"
                aria-label={copy.resize}
                aria-orientation="horizontal"
                aria-valuemin={minimumTerminalHeightShare}
                aria-valuemax={maximumTerminalHeightShare}
                aria-valuenow={Math.round(heightShare)}
                tabIndex={0}
                onDoubleClick={() => setHeightShare(42)}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  resize(event.clientY);
                }}
                onPointerMove={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.clientY);
                }}
                onPointerUp={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                }}
                onPointerCancel={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                }}
                onKeyDown={(event) => {
                  if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                  event.preventDefault();
                  setHeightShare((current) => Math.min(maximumTerminalHeightShare, Math.max(minimumTerminalHeightShare, current + (event.key === 'ArrowUp' ? 2 : -2))));
                }}
              />
              <header className="astra-terminal-toolbar">
                <TerminalTabs
                  sessions={sessions}
                  activeId={selectedId}
                  panelId={panelId}
                  language={props.language}
                  visible={open}
                  starting={started && !closingId && !selected}
                  newDisabled={newDisabled}
                  closingId={closingId}
                  closeDisabled={closeDisabled}
                  groups={split.groups}
                  group={split.group}
                  onSplit={() => selected && void start(selected.id)}
                  onDetach={() => {
                    if (selected) split.separate(selected.id);
                    search.focus();
                  }}
                  onFocusTerminal={search.focus}
                  onSelect={setSelectedId}
                  onNew={() => void start()}
                  onClose={closeTab}
                />
                <TerminalSearchButton search={search} language={props.language} />
                {selected ? (
                  <>
                    <Button unstyled className="astra-terminal-action" type="button" data-icon-tooltip={copy.reconnect} aria-label={copy.reconnect} disabled={Boolean(closingId)} onClick={reconnect}>
                      <ArrowClockwise aria-hidden="true" />
                    </Button>
                    <Button
                      unstyled
                      className="astra-terminal-action"
                      type="button"
                      data-icon-tooltip={copy.stop}
                      aria-label={copy.stop}
                      disabled={stopping || closeDisabled || !['running', 'orphan_detected'].includes(selected.status)}
                      onClick={() => void stop()}
                    >
                      <Stop aria-hidden="true" />
                    </Button>
                  </>
                ) : null}
                <Button unstyled className="astra-terminal-action" type="button" data-icon-tooltip={copy.closePanel} aria-label={copy.closePanel} onClick={hide}>
                  <X aria-hidden="true" />
                </Button>
              </header>
              <TerminalSearchBar search={search} language={props.language} />
              <div ref={setBodyHost} className="project-terminal-content" role="tabpanel" id={panelId} aria-labelledby={selectedId ? `${panelId}-${split.group?.[0] ?? selectedId}` : undefined}>
                {error != null ? (
                  <p role="alert" className="project-terminal-message">
                    <VisibleApplicationError error={error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
                  </p>
                ) : null}
                {phase.kind === 'loading' ? (
                  <p role="status">{copy.loading}</p>
                ) : phase.kind === 'unavailable' || phase.kind === 'failed' ? (
                  <p role="status">
                    {phase.kind === 'unavailable' ? `${copy.unavailableTitle}${phase.reason ? `：${phase.reason}` : ''}` : phase.message}
                    <Button unstyled type="button" className="project-terminal-retry" onClick={() => void loadPanel()}>
                      {copy.retry}
                    </Button>
                  </p>
                ) : sessions.length > 0 && selected ? (
                  <div className="project-terminal-workspace">
                    <TerminalPanes panes={split.panes} activeId={selectedId} language={props.language} onSelect={setSelectedId} onFocusTerminal={search.focus}>
                      {(session) => (
                        <TerminalViewport
                          key={`${session.id}:${connections[session.id] ?? 0}`}
                          client={props.client}
                          language={props.language}
                          session={session}
                          initialSize={sessionSizesRef.current.get(session.id) ?? interactiveTerminalInitialSize}
                          registerSurface={registerSurface}
                          bindSearch={search.bind}
                          onSizeChange={rememberTerminalSize}
                          onStatusChange={(status) => updateSessionStatus(session.id, status)}
                          onError={setError}
                        />
                      )}
                    </TerminalPanes>
                    {split.group && (
                      <ProjectTerminalPaneList
                        sessions={split.panes}
                        activeId={selectedId}
                        language={props.language}
                        closingId={closingId}
                        closeDisabled={closeDisabled}
                        onSelect={setSelectedId}
                        onFocusTerminal={search.focus}
                        onClose={closeTab}
                      />
                    )}
                  </div>
                ) : (
                  <p role="status">
                    {started ? (
                      <>
                        <CircleNotch className="astra-terminal-spinner" aria-hidden="true" />
                        {copy.starting}
                      </>
                    ) : (
                      copy.empty
                    )}
                  </p>
                )}
              </div>
            </section>,
            props.dockHost,
          )
        : null}
    </>
  );

  function updateSessionStatus(sessionId: string, status: AiRuntimeSessionStatus): void {
    setSessions((current) => current.map((session) => (session.id === sessionId && session.status !== status ? { ...session, status } : session)));
  }
}

/** xterm 按事件游标增量渲染，键盘输入及尺寸变更通过同一有序队列发送。 */
function TerminalViewport(props: {
  client: DashboardClient;
  language: 'zh-CN' | 'en-US';
  session: AiRuntimeSession;
  initialSize: { cols: number; rows: number };
  registerSurface: (id: string, surface: TerminalSurfaceHandle | null) => void;
  bindSearch: ReturnType<typeof useTerminalSearch>['bind'];
  onSizeChange: (sessionId: string, size: { cols: number; rows: number }) => void;
  onStatusChange: (status: AiRuntimeSessionStatus) => void;
  onError: (error: unknown) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<import('@xterm/xterm').Terminal | null>(null);
  const initialSizeRef = useRef(props.initialSize);
  const onErrorRef = useRef(props.onError);
  const onStatusChangeRef = useRef(props.onStatusChange);
  const onSizeChangeRef = useRef(props.onSizeChange);
  onErrorRef.current = props.onError;
  onStatusChangeRef.current = props.onStatusChange;
  onSizeChangeRef.current = props.onSizeChange;
  const sessionStatusRef = useRef(props.session.status);
  sessionStatusRef.current = props.session.status;
  const languageRef = useRef(props.language);
  languageRef.current = props.language;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let disposeSearch: (() => void) | undefined;
    let resizeFrame: number | null = null;
    let disposeBindings: (() => void) | undefined;
    let refreshRunning = false;
    let refreshPending = false;
    let refreshPendingReset = false;
    let hydrating = true;
    let coldTuiRedrawPending = false;
    let redrawTimer: number | null = null;
    let pendingResize: { cols: number; rows: number } | null = null;
    let resizeSettleTimer: number | null = null;
    const initialSize = initialSizeRef.current;
    let lastSentResize: { cols: number; rows: number } | null = initialSize;
    const bufferedEvents: AstraRealtimeEvent[] = [];
    const seenLogIds = new Set<string>();
    const io = createTerminalIoPump(props.client, props.session.id, (ioError) => {
      if (!disposed) onErrorRef.current(ioError);
    });

    void Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')])
      .then(([{ Terminal }, { FitAddon }]) => {
        if (disposed || !hostRef.current) return;
        const terminal = new Terminal({
          ...terminalDisplayOptions,
          allowTransparency: false,
          convertEol: false,
          disableStdin: !terminalSessionIsLive(sessionStatusRef.current),
          rows: initialSize.rows,
          cols: initialSize.cols,
          scrollback: 10_000,
        });
        const fitAddon = new FitAddon();
        terminal.loadAddon(fitAddon);
        terminalRef.current = terminal;
        terminal.open(hostRef.current);
        terminal.textarea?.setAttribute('aria-label', languageRef.current === 'zh-CN' ? '终端输入' : 'Terminal input');
        disposeSearch = props.bindSearch(props.session.id, terminal);
        const dataSubscription = terminal.onData((value) => {
          if (terminal.options.disableStdin) return;
          flushPendingResize();
          io.input(value);
        });
        const resizeObserver = new ResizeObserver(() => scheduleFit());
        resizeObserver.observe(hostRef.current);
        const disposeTheme = observeTerminalTheme(terminal, hostRef.current);

        const surface: TerminalSurfaceHandle = {
          write: (event) => {
            if (hydrating) {
              bufferedEvents.push(event);
              return;
            }
            writeRealtimeEvent(terminal, event, seenLogIds);
          },
          refresh: (reset) => void refresh(reset),
        };
        props.registerSurface(props.session.id, surface);

        function cancelPendingResize(): void {
          if (resizeSettleTimer !== null) window.clearTimeout(resizeSettleTimer);
          resizeSettleTimer = null;
          pendingResize = null;
        }

        function flushPendingResize(): void {
          if (resizeSettleTimer !== null) window.clearTimeout(resizeSettleTimer);
          resizeSettleTimer = null;
          const next = pendingResize;
          pendingResize = null;
          if (!next || (lastSentResize?.cols === next.cols && lastSentResize.rows === next.rows)) return;
          lastSentResize = next;
          io.resize(next);
        }

        function schedulePtyResize(size: { cols: number; rows: number }): void {
          pendingResize = size;
          if (resizeSettleTimer !== null) window.clearTimeout(resizeSettleTimer);
          resizeSettleTimer = window.setTimeout(flushPendingResize, terminalResizeSettleDelayMs);
        }

        function scheduleFit(): void {
          if (hydrating) return;
          if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = null;
            if (!host || host.closest('[inert]') || host.clientWidth === 0 || host.clientHeight === 0) {
              cancelPendingResize();
              return;
            }
            const proposed = fitAddon.proposeDimensions();
            if (!proposed) return;
            if (proposed.cols !== terminal.cols || proposed.rows !== terminal.rows) fitAddon.fit();
            if (coldTuiRedrawPending) {
              coldTuiRedrawPending = false;
              bufferedEvents.length = 0;
              cancelPendingResize();
              redrawTimer = requestLiveTerminalRedraw(terminal, io, () => disposed);
              return;
            }
            const next = { cols: terminal.cols, rows: terminal.rows };
            onSizeChangeRef.current(props.session.id, next);
            if (lastSentResize?.cols === next.cols && lastSentResize.rows === next.rows) {
              cancelPendingResize();
              return;
            }
            schedulePtyResize(next);
          });
        }

        async function refresh(reset: boolean): Promise<void> {
          if (refreshRunning) {
            refreshPending = true;
            refreshPendingReset = refreshPendingReset || reset;
            return;
          }
          refreshRunning = true;
          try {
            const snapshot = await props.client.loadRuntimeTerminalSnapshot(props.session.id);
            if (disposed) return;
            if (reset) {
              terminal.reset();
              seenLogIds.clear();
            }
            if (reset && terminalSnapshotNeedsLiveRedraw(snapshot)) {
              rememberTerminalSnapshotLogs(snapshot, seenLogIds);
              await writeTerminalText(terminal, alternateScreenResetSequence);
              coldTuiRedrawPending = true;
            } else {
              const replayedSize = await writeTerminalSnapshot(terminal, snapshot, seenLogIds);
              if (replayedSize) lastSentResize = replayedSize;
            }
            onStatusChangeRef.current(snapshot.status);
            hydrating = false;
            scheduleFit();
          } catch (refreshError) {
            if (!disposed) onErrorRef.current(refreshError);
          } finally {
            refreshRunning = false;
            if (refreshPending && !disposed) {
              refreshPending = false;
              const nextReset = refreshPendingReset;
              refreshPendingReset = false;
              void refresh(nextReset);
            }
          }
        }

        async function finishHydration(): Promise<void> {
          if (coldTuiRedrawPending) {
            bufferedEvents.length = 0;
          } else {
            while (bufferedEvents.length > 0) {
              for (const event of bufferedEvents.splice(0)) writeRealtimeEvent(terminal, event, seenLogIds);
              await flushTerminalWrites(terminal);
              if (disposed) return;
            }
          }
          hydrating = false;
          scheduleFit();
        }

        void refresh(true).finally(() => {
          if (disposed) return;
          void finishHydration();
        });
        disposeBindings = () => {
          dataSubscription.dispose();
          resizeObserver.disconnect();
          disposeTheme();
        };
      })
      .catch((loadError) => {
        if (!disposed) onErrorRef.current(loadError);
      });

    return () => {
      disposed = true;
      props.registerSurface(props.session.id, null);
      disposeSearch?.();
      disposeBindings?.();
      io.dispose();
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      if (resizeSettleTimer !== null) window.clearTimeout(resizeSettleTimer);
      if (redrawTimer !== null) window.clearTimeout(redrawTimer);
      terminalRef.current?.dispose();
      terminalRef.current = null;
    };
  }, [props.client, props.session.id, props.bindSearch]);

  useEffect(() => {
    if (terminalRef.current) terminalRef.current.options.disableStdin = !terminalSessionIsLive(props.session.status);
  }, [props.session.status]);

  return <div ref={hostRef} className="astra-terminal-screen" aria-label={props.language === 'zh-CN' ? '终端' : 'Terminal'} data-terminal-status={props.session.status} />;
}

/** 等待终端内容区停止变化，覆盖首次展开动画。 */
function waitForTerminalLayout(container: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    let settleTimer: number | null = null;
    let deadlineTimer: number | null = null;
    const observer = new ResizeObserver(scheduleFinish);
    function finish(): void {
      observer.disconnect();
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      if (deadlineTimer !== null) window.clearTimeout(deadlineTimer);
      resolve();
    }
    function scheduleFinish(): void {
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(finish, terminalResizeSettleDelayMs);
    }
    observer.observe(container);
    scheduleFinish();
    deadlineTimer = window.setTimeout(finish, terminalInitialMeasureDeadlineMs);
  });
}

/** 在创建 PTY 前用真实 xterm 字体与边框测出首屏字符网格。 */
async function measureTerminalSize(container: HTMLElement | null, splitPosition?: 'bottom'): Promise<{ cols: number; rows: number }> {
  if (!container) return interactiveTerminalInitialSize;
  await waitForTerminalLayout(container);
  const bounds = container.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return interactiveTerminalInitialSize;
  await document.fonts.ready;
  const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
  const host = document.createElement('div');
  host.className = 'astra-terminal-screen';
  host.style.position = 'fixed';
  host.style.left = '-10000px';
  host.style.top = '0';
  host.style.width = `${Math.round(splitPosition === 'bottom' ? (bounds.width - 11) / 2 : bounds.width)}px`;
  host.style.height = `${Math.round(bounds.height)}px`;
  host.style.visibility = 'hidden';
  host.style.pointerEvents = 'none';
  document.body.append(host);
  const terminal = new Terminal({
    ...terminalDisplayOptions,
    allowTransparency: false,
    rows: interactiveTerminalInitialSize.rows,
    cols: interactiveTerminalInitialSize.cols,
  });
  const fitAddon = new FitAddon();
  try {
    terminal.loadAddon(fitAddon);
    terminal.open(host);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const proposed = fitAddon.proposeDimensions();
    return proposed && proposed.cols > 0 && proposed.rows > 0 ? proposed : interactiveTerminalInitialSize;
  } finally {
    terminal.dispose();
    host.remove();
  }
}

function createTerminalIoPump(
  client: Pick<DashboardClient, 'sendRuntimeInput' | 'resizeRuntimeSession'>,
  sessionId: string,
  onError: (error: unknown) => void,
): {
  input(value: string): void;
  resize(size: { cols: number; rows: number }): void;
  dispose(): void;
} {
  type Operation = { kind: 'input'; value: string } | { kind: 'resize'; value: { cols: number; rows: number } };
  const operations: Operation[] = [];
  let draining = false;
  let disposed = false;
  let scheduledDrain: number | null = null;

  const scheduleDrain = (immediate = false): void => {
    if (draining || disposed || scheduledDrain !== null) return;
    scheduledDrain = window.setTimeout(
      () => {
        scheduledDrain = null;
        void drain();
      },
      immediate ? 0 : 8,
    );
  };

  const drain = async (): Promise<void> => {
    if (draining || disposed) return;
    draining = true;
    try {
      while (!disposed && operations.length > 0) {
        const operation = operations.shift()!;
        try {
          if (operation.kind === 'input') await client.sendRuntimeInput(sessionId, operation.value);
          else await client.resizeRuntimeSession(sessionId, operation.value);
        } catch (error) {
          onError(error);
        }
      }
    } finally {
      draining = false;
      if (!disposed && operations.length > 0) scheduleDrain(true);
    }
  };

  return {
    input(value) {
      if (disposed || !value) return;
      for (let offset = 0; offset < value.length; offset += maximumTerminalInputChunk) {
        const chunk = value.slice(offset, offset + maximumTerminalInputChunk);
        const tail = operations.at(-1);
        if (tail?.kind === 'input' && tail.value.length + chunk.length <= maximumTerminalInputChunk) tail.value += chunk;
        else operations.push({ kind: 'input', value: chunk });
      }
      scheduleDrain(value.includes('\r') || value.includes('\n'));
    },
    resize(size) {
      if (disposed) return;
      const tail = operations.at(-1);
      if (tail?.kind === 'resize') tail.value = size;
      else operations.push({ kind: 'resize', value: size });
      scheduleDrain();
    },
    dispose() {
      disposed = true;
      operations.length = 0;
      if (scheduledDrain !== null) window.clearTimeout(scheduledDrain);
    },
  };
}

/** 写入终端首屏快照，并等待 xterm 完成 ANSI 解析。 */
async function writeTerminalSnapshot(terminal: import('@xterm/xterm').Terminal, snapshot: AiRuntimeTerminalSnapshot, seenLogIds: Set<string>): Promise<{ cols: number; rows: number } | null> {
  if (snapshot.replay && snapshot.replay.length > 0) {
    rememberTerminalSnapshotLogs(snapshot, seenLogIds);
    let replayedSize: { cols: number; rows: number } | null = null;
    for (const operation of snapshot.replay) {
      if (operation.kind === 'resize') {
        replayedSize = { cols: operation.cols, rows: operation.rows };
        terminal.resize(operation.cols, operation.rows);
      } else if (operation.text) await writeTerminalText(terminal, operation.text);
    }
    terminal.options.disableStdin = !terminalSessionIsLive(snapshot.status);
    return replayedSize;
  }
  const chunks: string[] = [];
  for (const log of snapshot.logs) {
    if (seenLogIds.has(log.id)) continue;
    seenLogIds.add(log.id);
    if (log.stream === 'system') continue;
    chunks.push(log.text);
  }
  if (chunks.length > 0) await writeTerminalText(terminal, chunks.join(''));
  terminal.options.disableStdin = !terminalSessionIsLive(snapshot.status);
  return null;
}

function writeTerminalText(terminal: import('@xterm/xterm').Terminal, text: string): Promise<void> {
  return new Promise((resolve) => terminal.write(text, resolve));
}

function flushTerminalWrites(terminal: import('@xterm/xterm').Terminal): Promise<void> {
  return writeTerminalText(terminal, '');
}

function rememberTerminalSnapshotLogs(snapshot: AiRuntimeTerminalSnapshot, seenLogIds: Set<string>): void {
  for (const log of snapshot.logs) seenLogIds.add(log.id);
}

function terminalSnapshotNeedsLiveRedraw(snapshot: AiRuntimeTerminalSnapshot): boolean {
  if (snapshot.status !== 'running' || !snapshot.logsTruncated) return false;
  return snapshot.logs.some((log) => log.stream !== 'system' && (log.text.includes(synchronizedOutputSequence) || log.text.includes('\u001b[?1049h') || log.text.includes('\u001b[?1047h')));
}

function requestLiveTerminalRedraw(terminal: import('@xterm/xterm').Terminal, io: { resize(size: { cols: number; rows: number }): void }, disposed: () => boolean): number | null {
  const cols = terminal.cols;
  const rows = terminal.rows;
  if (cols <= 1 || rows <= 2) {
    io.resize({ cols, rows });
    return null;
  }
  const transientRows = rows - 1;
  terminal.resize(cols, transientRows);
  io.resize({ cols, rows: transientRows });
  return window.setTimeout(() => {
    if (disposed()) return;
    terminal.write(alternateScreenResetSequence, () => {
      if (disposed()) return;
      terminal.resize(cols, rows);
      io.resize({ cols, rows });
    });
  }, 250);
}

function writeRealtimeEvent(terminal: import('@xterm/xterm').Terminal, event: AstraRealtimeEvent, seenLogIds: Set<string>): void {
  const logId = typeof event.payload.logId === 'string' ? event.payload.logId : null;
  if (logId && seenLogIds.has(logId)) return;
  if (logId) seenLogIds.add(logId);
  const text = typeof event.payload.terminalText === 'string' ? event.payload.terminalText : typeof event.payload.text === 'string' ? event.payload.text : '';
  if (text) terminal.write(text);
}

function runtimeStatusValue(value: unknown): AiRuntimeSessionStatus | null {
  return value === 'running' || value === 'exited' || value === 'failed' || value === 'stopped' || value === 'orphan_detected' || value === 'lost' ? value : null;
}

function runtimeExitCode(value: unknown): number | null | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : value === null ? null : undefined;
}

function terminalSessionIsLive(status: AiRuntimeSessionStatus): boolean {
  return status === 'running';
}

function terminalSessionCanReattach(status: AiRuntimeSessionStatus): boolean {
  return status === 'running' || status === 'orphan_detected';
}

function terminalErrorMessage(error: unknown, language: 'zh-CN' | 'en-US', fallback: string): string {
  const code = error && typeof error === 'object' && 'error' in error && typeof error.error === 'string' ? error.error : null;
  if (code === 'ASTRA_RUNTIME_SHELL_PERMISSION_REQUIRED') {
    return language === 'zh-CN' ? '请先允许此项目使用 Shell，再启动终端。' : 'Allow Shell for this project before starting a terminal.';
  }
  if (code === 'ASTRA_RUNTIME_CWD_OUTSIDE_PROJECT') {
    return language === 'zh-CN' ? '当前工作目录不在项目范围内，无法启动终端。' : 'The working folder is outside the project, so the terminal cannot start.';
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}
