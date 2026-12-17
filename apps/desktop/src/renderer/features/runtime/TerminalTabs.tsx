import { useEffect, useRef } from 'react';
import { CircleNotchIcon as CircleNotch } from '@phosphor-icons/react/dist/csr/CircleNotch';
import { ColumnsIcon as Columns } from '@phosphor-icons/react/dist/csr/Columns';
import { UniteIcon as Unite } from '@phosphor-icons/react/dist/csr/Unite';
import { isMacOSPlatform } from '../../platform.js';
import { PlusIcon as Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { TerminalIcon as TerminalGlyph } from '@phosphor-icons/react/dist/csr/Terminal';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import type { AiRuntimeSession } from '../../apiClient.js';
import './terminal.css';
import { Button } from '../../ui/Button.js';

/** 标签只呈现真实会话状态，生命周期和权限由调用入口管理。 */
interface TerminalTabsProps {
  /** 保持入口已有的显示顺序。 */
  sessions: readonly AiRuntimeSession[];
  /** 当前选中的后台会话身份。 */
  activeId: string | null;
  /** 与输出面板关联的唯一标识。 */
  panelId: string;
  /** 标签与操作提示的语言。 */
  language: 'zh-CN' | 'en-US';
  /** 隐藏面板时不触发滚动。 */
  visible: boolean;
  /** 新建期间显示进度。 */
  starting: boolean;
  /** 权限、忙碌或数量上限阻止新增。 */
  newDisabled: boolean;
  /** 当前关闭中的标签显示进度。 */
  closingId: string | null;
  /** 防止并发关闭与其他启停操作冲突。 */
  closeDisabled: boolean;
  /** 选择标签，输入和输出仍由入口处理。 */
  onSelect: (id: string) => void;
  /** 由入口新建终端。 */
  onNew: () => void;
  group?: string[];
  onDetach?: () => void;
  /** 项目终端按组显示，会话终端仍逐个显示。 */
  groups?: string[][];
  stacked?: boolean;
  onSplit: () => void;
  onFocusTerminal: () => void;
  /** 由入口决定结束进程或移除已结束标签。 */
  onClose: (session: AiRuntimeSession, groupIds?: readonly string[]) => void;
}

/** 两个入口共用会话式标签：目录名、状态点、独立关闭和紧随其后的新增按钮。 */
export function TerminalTabs(props: TerminalTabsProps) {
  /** 当前语言只影响文案，不影响终端身份。 */
  const zh = props.language === 'zh-CN';
  const newLabel = zh ? '新建终端' : 'New terminal';
  const detachLabel = zh ? '将当前分栏移至独立标签' : 'Move current pane to a separate tab';
  const unsplit = props.group && !props.onDetach;
  const splitLabel = unsplit ? (zh ? '取消分屏，保留两个终端' : 'Unsplit and keep both terminals') : zh ? '拆分终端' : 'Split terminal';
  const splitDisabled = !props.activeId || (unsplit ? props.closeDisabled : props.newDisabled);
  /** 选中标签变化后让它进入可视区域。 */
  const selectedRef = useRef<HTMLButtonElement>(null);
  /** 两个终端入口共用焦点归属和原生关闭动作。 */
  const tabsRef = useRef<HTMLDivElement>(null);
  /** 轮询和操作回调更新只替换数据，不撤销已登记的原生焦点归属。 */
  const currentPropsRef = useRef(props);
  currentPropsRef.current = props;
  useEffect(() => {
    if (!props.visible) return;
    /** 面板包含标签与终端输入区，点击任意位置都切换快捷键归属。 */
    const panel = tabsRef.current?.closest<HTMLElement>('.session-terminal-panel, .project-terminal');
    if (!panel) return;
    /** 记录本面板是否曾取得焦点，避免覆盖其他工作面的通知。 */
    let active = false;
    /** 冒泡阶段在会话父容器通知之后更新终端归属。 */
    const updateActivity = (event?: Event): void => {
      /** 初次挂载读取当前焦点；后续采用真实事件目标。 */
      const target = event?.target ?? document.activeElement;
      /** 仅当前可见面板消费快捷键。 */
      const next = target instanceof Node && panel.contains(target);
      // 焦点在两个终端面板之间移动时，旧面板不得撤销新面板的原生归属。
      if (next || active) notifyTerminalActivity(target);
      active = next;
    };
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      const create = event.ctrlKey && !event.metaKey && event.shiftKey && event.code === 'Backquote';
      const split = isMacOSPlatform() ? event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === 'Backslash' : event.ctrlKey && !event.metaKey && event.shiftKey && event.code === 'Digit5';
      if (!create && !split) return;
      event.preventDefault();
      event.stopPropagation();
      const current = currentPropsRef.current;
      if (event.repeat || current.newDisabled) return;
      if (create) current.onNew();
      else if (current.activeId && (!current.group || current.onDetach)) current.onSplit();
    }
    panel.addEventListener('keydown', shortcut, true);
    document.addEventListener('focusin', updateActivity);
    document.addEventListener('pointerdown', updateActivity);
    updateActivity();
    /** 关闭复用标签按钮的流程和并发门禁。 */
    const unsubscribe = window.astra?.onNativeCloseActiveTerminalTab?.(() => {
      /** 关闭读取最新列表和并发门禁，订阅本身保持稳定。 */
      const current = currentPropsRef.current;
      if (!active || current.closeDisabled) return;
      /** 只关闭当前选中的后台会话。 */
      const session = current.sessions.find((item) => item.id === current.activeId);
      if (session) current.onClose(session);
    });
    return () => {
      panel.removeEventListener('keydown', shortcut, true);
      document.removeEventListener('focusin', updateActivity);
      document.removeEventListener('pointerdown', updateActivity);
      unsubscribe?.();
      if (active) notifyTerminalActivity(document.activeElement);
    };
  }, [props.visible]);
  /** 同目录的多个终端按当前显示顺序编号。 */
  const nameCounts = new Map<string, number>();
  const tabs = props.groups ? props.sessions.filter((session) => !props.groups?.some((ids) => ids.indexOf(session.id) > 0)) : props.sessions;
  useEffect(() => {
    if (props.visible) selectedRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [props.visible, props.activeId]);

  return (
    <>
      <div
        ref={tabsRef}
        onWheel={(event) => {
          const strip = event.currentTarget;
          if (!event.ctrlKey && !event.shiftKey && !event.deltaX && strip.scrollWidth > strip.clientWidth) strip.scrollLeft += event.deltaY;
        }}
        className="astra-terminal-tabs"
        role="tablist"
        aria-label={props.groups ? (zh ? '终端组' : 'Terminal groups') : zh ? '终端' : 'Terminal'}
      >
        {tabs.map((session, index) => {
          /** 路径最后一段作为短标题，完整路径保留在悬浮提示。 */
          const base =
            session.cwd
              .split(/[\\/]+/u)
              .filter(Boolean)
              .at(-1) ?? 'terminal';
          /** 当前目录名已出现的次数。 */
          const count = (nameCounts.get(base) ?? 0) + 1;
          nameCounts.set(base, count);
          /** 多个同名目录添加序号，避免标签完全相同。 */
          const title = count > 1 ? `${base} ${count}` : base;
          /** 当前标签决定高亮与键盘入口。 */
          const grouped = props.groups?.find(([left]) => left === session.id);
          const active = session.id === props.activeId || (Boolean(grouped) && props.group?.[0] === session.id);
          /** 关闭状态使用文字和图标同时呈现。 */
          const closeLabel = grouped ? (zh ? `关闭终端组 ${title} 的全部 ${grouped.length} 个终端` : `Close all ${grouped.length} terminals in ${title}`) : `${zh ? '关闭终端标签' : 'Close terminal tab'}: ${title}`;
          return (
            <div key={session.id} className="astra-terminal-tab-shell" data-active={active || undefined} data-paired={props.group?.includes(session.id) || undefined} role="presentation">
              <Button
                data-busy-behavior="background"
                unstyled
                ref={active ? selectedRef : undefined}
                type="button"
                role="tab"
                id={`${props.panelId}-${session.id}`}
                aria-controls={props.panelId}
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                data-icon-tooltip={session.cwd}
                className="astra-terminal-tab"
                onClick={() => (active ? props.onFocusTerminal() : props.onSelect(session.id))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    if (active) props.onFocusTerminal();
                    else props.onSelect(session.id);
                    return;
                  }
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  /** 方向键循环选择，首尾键直接定位边界。 */
                  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
                  /** 仅聚焦标签按钮，不把独立关闭按钮计入顺序。 */
                  const buttons = event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                  buttons?.[nextIndex]?.focus();
                }}
              >
                {grouped ? <Columns aria-hidden="true" /> : <TerminalGlyph aria-hidden="true" />}
                <span>
                  <span>{base}</span>
                  {count > 1 && <span> {count}</span>}
                </span>
                {!grouped && <TerminalStatus session={session} zh={zh} />}
              </Button>
              <Button unstyled className="astra-terminal-tab-close" type="button" aria-label={closeLabel} data-icon-tooltip={closeLabel} disabled={props.closeDisabled} onClick={() => props.onClose(session, grouped)}>
                {props.closingId === session.id ? <CircleNotch aria-hidden="true" className="astra-terminal-spinner" /> : <X aria-hidden="true" />}
              </Button>
            </div>
          );
        })}
      </div>
      <Button
        unstyled
        className="astra-terminal-action"
        type="button"
        aria-label={newLabel}
        data-icon-tooltip={newLabel + ' (Ctrl+Shift+`)'}
        disabled={props.newDisabled}
        onClick={(event) => {
          if (event.altKey && props.activeId && (!props.group || props.onDetach)) props.onSplit();
          else props.onNew();
        }}
      >
        {props.starting ? <CircleNotch aria-hidden="true" className="astra-terminal-spinner" /> : <Plus aria-hidden="true" />}
      </Button>
      <Button
        unstyled
        className="astra-terminal-action"
        type="button"
        aria-label={splitLabel}
        data-icon-tooltip={unsplit ? splitLabel : splitLabel + (isMacOSPlatform() ? ' (⌘\\)' : ' (Ctrl+Shift+5)')}
        disabled={splitDisabled}
        onClick={props.onSplit}
      >
        {unsplit ? <Unite aria-hidden="true" /> : <Columns aria-hidden="true" style={props.stacked ? { transform: 'rotate(90deg)' } : undefined} />}
      </Button>
      {props.group && props.onDetach && (
        <Button unstyled type="button" className="astra-terminal-action" aria-label={detachLabel} data-icon-tooltip={detachLabel} disabled={props.closeDisabled} onClick={props.onDetach}>
          <Unite aria-hidden="true" />
        </Button>
      )}
    </>
  );
}

/** 所有终端面板按真实焦点同步窗口归属，隐藏或退出中的表面不接收关闭动作。 */
function notifyTerminalActivity(target: EventTarget | null): void {
  /** 只接受终端表面内部的元素，忽略页面与原生窗口之外的焦点。 */
  const panel = target instanceof Element ? target.closest('.session-terminal-panel, .project-terminal') : null;
  window.astra?.notifyTerminalActivity?.(Boolean(panel && panel.isConnected && !panel.closest('[inert], [aria-hidden="true"]')));
}

function TerminalStatus({ session, zh }: { session: AiRuntimeSession; zh: boolean }) {
  /** 后台状态对应完整的可访问文字。 */
  const statusLabels = {
    running: zh ? '运行中' : 'Running',
    stopped: zh ? '已停止' : 'Stopped',
    exited: zh ? '已退出' : 'Exited',
    failed: zh ? '失败' : 'Failed',
    orphan_detected: zh ? '待清理' : 'Needs cleanup',
    lost: zh ? '已断开' : 'Disconnected',
  };
  const label = statusLabels[session.status];
  return <i data-status={session.status} aria-label={label} data-icon-tooltip={label} />;
}

export function ProjectTerminalPaneList(props: Pick<TerminalTabsProps, 'sessions' | 'activeId' | 'language' | 'closingId' | 'closeDisabled' | 'onSelect' | 'onFocusTerminal' | 'onClose'>) {
  const zh = props.language === 'zh-CN';
  const selectedRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [props.activeId]);
  return (
    <aside className="project-terminal-pane-list" aria-label={zh ? '当前组分栏' : 'Group panes'}>
      {props.sessions.map((session, index) => {
        const active = session.id === props.activeId;
        const shell = session.command.split(/[\\/]/u).at(-1);
        const name = (zh ? `第 ${index + 1} 栏` : `Pane ${index + 1}`) + ' ' + shell;
        const close = (zh ? '关闭' : 'Close ') + name;
        return (
          <div key={session.id} ref={active ? selectedRow : undefined} className="astra-terminal-tab-shell" data-active={active || undefined}>
            <Button unstyled type="button" className="astra-terminal-tab" aria-label={name} aria-pressed={active} data-icon-tooltip={session.cwd} onClick={() => (active ? props.onFocusTerminal() : props.onSelect(session.id))}>
              <TerminalGlyph aria-hidden="true" />
              <span>
                {index + 1} · {shell}
              </span>
              <TerminalStatus session={session} zh={zh} />
            </Button>
            <Button unstyled type="button" className="astra-terminal-tab-close" aria-label={close} data-icon-tooltip={close} disabled={props.closeDisabled} onClick={() => props.onClose(session)}>
              {props.closingId === session.id ? <CircleNotch aria-hidden="true" className="astra-terminal-spinner" /> : <X aria-hidden="true" />}
            </Button>
          </div>
        );
      })}
    </aside>
  );
}
