import { Fragment, useCallback, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { AiRuntimeSession } from '../../apiClient.js';

/** 分屏只保存显示关系，解除分屏、隐藏面板都不停止后台进程。 */
export function useTerminalSplit(sessions: readonly AiRuntimeSession[], activeId: string | null) {
  const [groups, setGroups] = useState<string[][]>([]);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const validGroups = groups.map((ids) => ids.filter((id) => byId.has(id))).filter((ids) => ids.length > 1);
  const group = validGroups.find((ids) => activeId && ids.includes(activeId));
  const panes = (group ?? (activeId ? [activeId] : [])).flatMap((id) => byId.get(id) ?? []);

  const join = useCallback((source: string, created: string) => {
    setGroups((current) => {
      const existing = current.find((ids) => ids.includes(source));
      if (!existing) return [...current, [source, created]];
      return current.map((ids) => (ids === existing ? [...ids, created] : ids));
    });
  }, []);

  function separate(id: string) {
    setGroups((current) => current.map((ids) => ids.filter((member) => member !== id)).filter((ids) => ids.length > 1));
  }

  return { panes, group, groups: validGroups, join, separate };
}

/** 各栏使用稳定的会话身份，切换焦点不重建 xterm、输入队列或输出订阅。 */
export function TerminalPanes(props: {
  panes: AiRuntimeSession[];
  activeId: string | null;
  stacked?: boolean;
  language: 'zh-CN' | 'en-US';
  onSelect: (id: string) => void;
  onFocusTerminal: () => void;
  children: (session: AiRuntimeSession) => ReactNode;
}) {
  const [weights, setWeights] = useState<Record<string, number>>({});
  const dragPointer = useRef<number | null>(null);
  const activePane = useRef<HTMLDivElement>(null);
  const stacked = props.stacked;
  const split = props.panes.length > 1;
  const weight = (index: number) => weights[props.panes[index].id] ?? 1;

  const totalWeight = props.panes.reduce((sum, _, index) => sum + weight(index), 0);

  useLayoutEffect(() => {
    if (split && !stacked) activePane.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [props.activeId, props.panes.length, split, stacked]);

  // 每条分隔线只调整相邻两栏，保留其他栏的宽度。
  function resize(index: number, value: number) {
    const fraction = Math.max(20, Math.min(80, value)) / 100;
    const total = weight(index - 1) + weight(index);
    setWeights({ ...weights, [props.panes[index - 1].id]: total * fraction, [props.panes[index].id]: total * (1 - fraction) });
  }

  function resizeFromPointer(event: PointerEvent<HTMLDivElement>, index: number) {
    if (event.pointerId !== dragPointer.current) return;
    const before = event.currentTarget.previousElementSibling?.getBoundingClientRect();
    const after = event.currentTarget.nextElementSibling?.getBoundingClientRect();
    if (!before || !after) return;
    const length = stacked ? after.bottom - before.top : after.right - before.left;
    if (length > 0) resize(index, (100 * (stacked ? event.clientY - before.top : event.clientX - before.left)) / length);
  }

  return (
    <div className="astra-terminal-panes" data-stacked={stacked || undefined}>
      {props.panes.map((session, index) => {
        const share = index ? Math.round((100 * weight(index - 1)) / (weight(index - 1) + weight(index))) : 0;
        return (
          <Fragment key={session.id}>
            {index > 0 && (
              <div
                className="astra-terminal-divider"
                role="separator"
                tabIndex={0}
                aria-label={props.language === 'zh-CN' ? '调整终端分屏比例' : 'Resize terminal panes'}
                aria-orientation={stacked ? 'horizontal' : 'vertical'}
                aria-valuemin={20}
                aria-valuemax={80}
                aria-valuenow={share}
                onDoubleClick={() => resize(index, 50)}
                onMouseDown={(event) => event.preventDefault()}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  dragPointer.current = event.pointerId;
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={(event) => resizeFromPointer(event, index)}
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
                  resize(index, event.key === 'Enter' ? 50 : share + (event.key === increase ? 5 : -5));
                }}
              />
            )}
            <div
              className="astra-terminal-pane"
              data-active={(split && session.id === props.activeId) || undefined}
              ref={session.id === props.activeId ? activePane : undefined}
              style={{ flexGrow: (100 * weight(index)) / totalWeight }}
              onFocusCapture={() => props.onSelect(session.id)}
              onPointerDownCapture={() => props.onSelect(session.id)}
            >
              {props.children(session)}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
