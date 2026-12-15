import { Fragment, useCallback, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { AiRuntimeSession } from '../../apiClient.js';

/** 分屏只保存显示关系，解除分屏、隐藏面板都不停止后台进程。 */
export function useTerminalSplit(sessions: readonly AiRuntimeSession[], activeId: string | null) {
  const [pairs, setPairs] = useState<[string, string][]>([]);
  const pair = pairs.find((ids) => activeId && ids.includes(activeId) && ids.every((id) => sessions.some((session) => session.id === id)));
  const panes = (pair ?? [activeId]).flatMap((id) => sessions.find((session) => session.id === id) ?? []);

  const join = useCallback((first: string, second: string) => {
    setPairs((current) => [...current.filter((ids) => !ids.includes(first) && !ids.includes(second)), [first, second]]);
  }, []);

  function separate(id: string) {
    setPairs((current) => current.filter((ids) => !ids.includes(id)));
  }

  return { panes, pair, join, separate };
}

/** 两侧使用稳定的会话身份，切换焦点不重建 xterm、输入队列或输出订阅。 */
export function TerminalPanes(props: {
  panes: AiRuntimeSession[];
  activeId: string | null;
  stacked?: boolean;
  language: 'zh-CN' | 'en-US';
  onSelect: (id: string) => void;
  onFocusTerminal: () => void;
  children: (session: AiRuntimeSession) => ReactNode;
}) {
  const [share, setShare] = useState(50);
  const dragPointer = useRef<number | null>(null);
  const stacked = props.stacked;
  const split = props.panes.length === 2;
  function resize(value: number) {
    setShare(Math.max(20, Math.min(80, Math.round(value))));
  }

  function resizeFromPointer(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId !== dragPointer.current) return;
    const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
    const length = stacked ? bounds.height : bounds.width;
    if (length > 0) resize((100 * (stacked ? event.clientY - bounds.top : event.clientX - bounds.left)) / length);
  }

  return (
    <div className="astra-terminal-panes" data-stacked={stacked || undefined}>
      {props.panes.map((session, index) => (
        <Fragment key={session.id}>
          {index === 1 && (
            <div
              className="astra-terminal-divider"
              role="separator"
              tabIndex={0}
              aria-label={props.language === 'zh-CN' ? '调整终端分屏比例' : 'Resize terminal panes'}
              aria-orientation={stacked ? 'horizontal' : 'vertical'}
              aria-valuemin={20}
              aria-valuemax={80}
              aria-valuenow={share}
              onDoubleClick={() => setShare(50)}
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.stopPropagation();
                dragPointer.current = event.pointerId;
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={resizeFromPointer}
              onPointerUp={(event) => {
                if (dragPointer.current === event.pointerId) props.onFocusTerminal();
              }}
              onLostPointerCapture={() => {
                dragPointer.current = null;
              }}
              onKeyDown={(event) => {
                const decrease = stacked ? 'ArrowUp' : 'ArrowLeft';
                const increase = stacked ? 'ArrowDown' : 'ArrowRight';
                if (event.key !== decrease && event.key !== increase && event.key !== 'Enter') return;
                event.preventDefault();
                resize(event.key === 'Enter' ? 50 : share + (event.key === increase ? 5 : -5));
              }}
            />
          )}
          <div
            className="astra-terminal-pane"
            data-active={(split && session.id === props.activeId) || undefined}
            style={{ flexGrow: index === 0 ? share : 100 - share }}
            onFocusCapture={() => props.onSelect(session.id)}
            onPointerDownCapture={() => props.onSelect(session.id)}
          >
            {props.children(session)}
          </div>
        </Fragment>
      ))}
    </div>
  );
}
