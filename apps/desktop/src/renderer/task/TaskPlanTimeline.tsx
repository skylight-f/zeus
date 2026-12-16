import { Button, Empty, Popconfirm, Tag } from '@skylight-f/tl-design';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { taskScheduleDate, taskScheduleDay, type TaskSchedule } from '@astra/shared';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';
import { formatPlanDate, formatPlanRange, planDays, type planPeriod, type PlanKind } from './taskPlanModel.js';

export interface PlanTimelineItem {
  id: string;
  title: string;
  code?: string;
  kind: PlanKind;
  parentId?: string;
  schedule: TaskSchedule | null;
  status: string;
  statusId?: string;
  complete?: boolean;
  busy?: boolean;
  sourceUrl?: string;
  onOpen(trigger: HTMLElement): void;
  onEdit?(): void;
  onDelete?(): void;
  onSave?(schedule: TaskSchedule): Promise<boolean>;
}

export type PlanTimelineRow = { item: PlanTimelineItem; nested: boolean; expandable?: boolean; collapsed?: boolean };

interface TimelineProps {
  language: 'zh-CN' | 'en-US';
  today: string;
  period: ReturnType<typeof planPeriod>;
  onRangeChange(range: { first: number; last: number }): void;
  rows: PlanTimelineRow[];
  fitFirst: number | null;
  onlyUnscheduled: boolean;
  unscheduled: PlanTimelineItem[];
  selectedId: string | null;
  onToggle(id: string): void;
}

export function TaskPlanTypeTag({ kind, language, label }: { kind: PlanKind; language: TimelineProps['language']; label?: string }) {
  const zh = language === 'zh-CN';
  const text = label ?? (kind === 'requirement' ? (zh ? '需求' : 'Requirement') : kind === 'defect' ? 'Bug' : zh ? '任务' : 'Task');
  return (
    <Tag variant="outlined" color={kind === 'requirement' ? 'blue' : kind === 'defect' ? 'error' : undefined} className={'task-plan-kind task-plan-kind-' + kind}>
      {text}
    </Tag>
  );
}

/** 计划表格与甘特图的状态标签沿用 tl-design 的描边语义色。 */
export function planStatusTagColor(statusId?: string): 'success' | 'processing' | 'error' | undefined {
  if (statusId === 'completed') return 'success';
  if (statusId === 'blocked') return 'error';
  if (statusId === 'in_development' || statusId === 'in_testing' || statusId === 'awaiting_acceptance') return 'processing';
  return undefined;
}

export function TaskPlanEditAction({ title, language, remote, onEdit }: { title: string; language: TimelineProps['language']; remote?: boolean; onEdit(trigger: HTMLElement): void }) {
  const label = remote ? (language === 'zh-CN' ? '去禅道编辑' : 'Edit in ZenTao') : language === 'zh-CN' ? '编辑' : 'Edit';
  return (
    <Button type="text" size="small" className="task-plan-text-action" aria-label={label + ' ' + title} onClick={(event) => onEdit(event.currentTarget)}>
      {label}
    </Button>
  );
}

/** 表格与甘特图共用的操作列：编辑常驻，本地任务另有轻量气泡删除确认。 */
export function TaskPlanRowActions({ title, language, remote, onEdit, onDelete }: { title: string; language: TimelineProps['language']; remote?: boolean; onEdit(trigger: HTMLElement): void; onDelete?(): void }) {
  const edit = <TaskPlanEditAction title={title} language={language} remote={remote} onEdit={onEdit} />;
  if (!onDelete) return edit;
  const zh = language === 'zh-CN';
  return (
    <span className="task-plan-row-actions">
      {edit}
      <Popconfirm
        title={zh ? `删除“${title}”？` : `Delete “${title}”?`}
        description={zh ? '删除后该任务会从计划中移除；如有子任务，它们会保留为顶层任务。' : 'The task will be removed; its direct children, if any, become top-level tasks.'}
        okText={zh ? '删除' : 'Delete'}
        cancelText={zh ? '取消' : 'Cancel'}
        okType="danger"
        placement="topRight"
        onConfirm={onDelete}
      >
        <Button type="text" size="small" className="task-plan-text-action task-plan-delete-action" aria-label={(zh ? '删除 ' : 'Delete ') + title}>
          <TrashIcon size={14} aria-hidden="true" />
        </Button>
      </Popconfirm>
    </span>
  );
}

function useTimelineScroll({ period, onRangeChange, fitFirst }: TimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [firstDay, setFirstDay] = useState(period.first - period.length);
  const previousPeriod = useRef(period);
  const count = period.length * 3;

  useLayoutEffect(() => {
    const scroller = scrollRef.current!;
    const header = headerRef.current!;
    let origin = period.first - period.length;
    let dayWidth = 0;
    let visibleDays = 0;
    // 手动切换时段优先。数据重新出现或首次布局重放时，仍按未完成事项定位。
    const manualNavigation = previousPeriod.current !== period;
    previousPeriod.current = period;
    let position = period.first;

    function syncRange() {
      if (!dayWidth) return;
      const previous = Math.round(position);
      position = origin + scroller.scrollLeft / dayWidth;
      const first = Math.round(position);
      if (first === previous) return;
      const range = { first, last: first + visibleDays - 1 };

      // 前后各预留一个时段。换入下一段日期和恢复滚动位置必须在同一帧完成。
      const offset = first - origin - period.length;
      if (Math.abs(offset) >= period.length / 2) {
        origin += offset;
        flushSync(() => {
          setFirstDay(origin);
          onRangeChange(range);
        });
        scroller.scrollLeft = (position - origin) * dayWidth;
      } else {
        onRangeChange(range);
      }
    }

    function measure() {
      const width = header.getBoundingClientRect().width;
      const available = scroller.clientWidth - (scroller.scrollWidth - width);
      if (width <= 0 || available <= 0 || width / count === dayWidth) return;
      const initial = !dayWidth;
      dayWidth = width / count;
      visibleDays = Math.round(available / dayWidth);
      if (initial && !manualNavigation && fitFirst !== null) {
        position = fitFirst;
      } else if (initial && period.focus >= position + visibleDays) {
        position = period.focus - Math.floor(visibleDays / 2);
      }
      const first = Math.round(position);
      origin = first - period.length;
      setFirstDay(origin);
      scroller.scrollLeft = (position - origin) * dayWidth;
      onRangeChange({ first, last: first + visibleDays - 1 });
    }

    function scrollHeader(event: WheelEvent) {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      scroller.scrollLeft += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : dayWidth);
    }

    function scrollByKey(event: KeyboardEvent) {
      if (!dayWidth || event.target !== scroller || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const step = event.shiftKey ? visibleDays : 1;
      const column = Math.round(scroller.scrollLeft / dayWidth);
      scroller.scrollLeft = (column + (event.key === 'ArrowLeft' ? -step : step)) * dayWidth;
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    scroller.addEventListener('scroll', syncRange);
    scroller.addEventListener('keydown', scrollByKey);
    header.addEventListener('wheel', scrollHeader, { passive: false });
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', syncRange);
      scroller.removeEventListener('keydown', scrollByKey);
      header.removeEventListener('wheel', scrollHeader);
    };
  }, [count, period, onRangeChange, fitFirst]);

  const days = useMemo(() => planDays(firstDay, count), [firstDay, count]);
  return { scrollRef, headerRef, days, firstDay, lastDay: firstDay + count - 1 };
}

export function TaskPlanTimeline(props: TimelineProps) {
  const zh = props.language === 'zh-CN';
  const { scrollRef, headerRef, days, firstDay, lastDay } = useTimelineScroll(props);
  const firstDate = days[0]!.date;
  const lastDate = days.at(-1)!.date;
  const columns = { '--plan-days': days.length, '--plan-period': props.period.length } as CSSProperties;

  function itemTitle(item: PlanTimelineItem) {
    return (
      <Button type="text" className="task-plan-item-title" title={item.title} aria-haspopup={item.sourceUrl ? undefined : 'dialog'} onClick={(event) => item.onOpen(event.currentTarget)}>
        {item.code ? <small>{item.code}</small> : null}
        <span>{item.title}</span>
      </Button>
    );
  }

  function itemStatus(item: PlanTimelineItem) {
    return (
      <Tag variant="outlined" color={planStatusTagColor(item.statusId)} role="cell" className="task-plan-status">
        {item.status}
      </Tag>
    );
  }

  function itemActions(item: PlanTimelineItem) {
    return (
      <div className="task-plan-chart-actions" role="cell">
        <TaskPlanRowActions title={item.title} language={props.language} remote={Boolean(item.sourceUrl)} onEdit={item.onEdit ?? item.onOpen} onDelete={item.onDelete} />
      </div>
    );
  }

  const dayCells = useMemo(() => {
    const month = new Intl.DateTimeFormat(props.language, { month: 'short', timeZone: 'UTC' });
    function cells(header: boolean) {
      return days.map(({ date, weekend }, index) => (
        <span key={date} className="task-plan-day" title={header ? date : undefined} style={{ gridColumn: index + 1 }} data-weekend={weekend || undefined} data-today={date === props.today || undefined} aria-hidden={!header || undefined}>
          {header ? (
            <>
              {date === props.today ? <small>{zh ? '今天' : 'Today'}</small> : date.endsWith('-01') ? <span className="task-plan-month">{month.format(new Date(date))}</span> : null}
              {props.period.scale === 'week' ? formatPlanDate(date, props.language, true) : date.slice(-2)}
            </>
          ) : null}
        </span>
      ));
    }
    return { header: cells(true), row: cells(false) };
  }, [days, props.language, props.period.scale, props.today, zh]);

  return (
    <div ref={scrollRef} className="task-plan-scroll task-plan-timeline-scroll" tabIndex={0} role="region" aria-label={zh ? '排期时间轴' : 'Schedule timeline'}>
      <div className="task-plan-timeline" data-scale={props.period.scale} role="table" aria-label={zh ? '甘特图' : 'Gantt chart'} style={columns}>
        <div className="task-plan-chart-row task-plan-chart-header" role="row">
          <div className="task-plan-frozen" role="presentation">
            <span role="columnheader">{zh ? '事项' : 'Item'}</span>
            <span role="columnheader">{zh ? '状态' : 'Status'}</span>
          </div>
          <div ref={headerRef} className="task-plan-days" role="columnheader">
            {dayCells.header}
          </div>
          <span className="task-plan-chart-actions" role="columnheader">
            {zh ? '操作' : 'Actions'}
          </span>
        </div>
        {props.rows.map(({ item, nested, expandable, collapsed }) => {
          const { schedule } = item;
          const selected = item.id === props.selectedId;
          return (
            <div className="task-plan-chart-row" data-selected={selected || undefined} role="row" key={item.id}>
              <div className="task-plan-frozen" role="presentation">
                <div className="task-plan-item-cell" data-nested={nested || undefined} role="cell">
                  {expandable ? (
                    <Button type="text" aria-label={item.title} aria-expanded={!collapsed} className="task-plan-chevron" onClick={() => props.onToggle(item.id)}>
                      {collapsed ? <CaretRightIcon size={13} /> : <CaretDownIcon size={13} />}
                    </Button>
                  ) : (
                    <span className="task-plan-chevron-spacer" aria-hidden="true" />
                  )}
                  <TaskPlanTypeTag kind={item.kind} language={props.language} />
                  {itemTitle(item)}
                </div>
                {itemStatus(item)}
              </div>
              <div className="task-plan-days" role="cell">
                {dayCells.row}
                {schedule && schedule.startDate <= lastDate && schedule.endDate >= firstDate ? <ScheduleBar item={item} schedule={schedule} language={props.language} firstDay={firstDay} lastDay={lastDay} selected={selected} /> : null}
              </div>
              {itemActions(item)}
            </div>
          );
        })}
        {props.rows.length === 0 && !props.onlyUnscheduled ? <Empty className="task-plan-empty-chart" image={Empty.PRESENTED_IMAGE_SIMPLE} description={zh ? '当前没有已排期的事项' : 'No scheduled items'} /> : null}
        {props.onlyUnscheduled && !props.unscheduled.length ? <Empty className="task-plan-empty-chart" image={Empty.PRESENTED_IMAGE_SIMPLE} description={zh ? '没有未排期事项' : 'No unscheduled items'} /> : null}
        {props.unscheduled.length ? (
          <section className="task-plan-backlog" aria-label={zh ? '未排期' : 'Unscheduled'}>
            <h3>{zh ? '未排期' : 'Unscheduled'}</h3>
            {props.unscheduled.map((item) => (
              <div className="task-plan-chart-row" role="row" data-selected={item.id === props.selectedId || undefined} key={item.id}>
                <div className="task-plan-frozen" role="presentation">
                  <div className="task-plan-item-cell" role="cell">
                    <span className="task-plan-chevron-spacer" aria-hidden="true" />
                    <TaskPlanTypeTag kind={item.kind} language={props.language} />
                    {itemTitle(item)}
                  </div>
                  {itemStatus(item)}
                </div>
                <div role="cell" />
                {itemActions(item)}
              </div>
            ))}
          </section>
        ) : null}
      </div>
    </div>
  );
}

type DragMode = 'move' | 'start' | 'end';

interface ScheduleBarProps {
  item: PlanTimelineItem;
  schedule: TaskSchedule;
  language: TimelineProps['language'];
  firstDay: number;
  lastDay: number;
  selected: boolean;
}

function ScheduleBar({ item, schedule, language, firstDay, lastDay, selected }: ScheduleBarProps) {
  const start = taskScheduleDay(schedule.startDate)!;
  const end = taskScheduleDay(schedule.endDate)!;
  const [preview, setPreview] = useState<{ start: number; end: number } | null>(null);
  const drag = useRef<{ pointerId: number; x: number; dayWidth: number; mode: DragMode; start: number; end: number; startDate: number; endDate: number } | null>(null);
  const clickedAfterDrag = useRef(false);
  const draggable = Boolean(item.onSave) && !item.busy;

  function pointerDown(event: PointerEvent<HTMLElement>) {
    clickedAfterDrag.current = false;
    if (!draggable || event.button !== 0 || !event.isPrimary || !event.currentTarget.parentElement) return;
    const edge = (event.target as HTMLElement).dataset.edge;
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      dayWidth: event.currentTarget.parentElement.clientWidth / (lastDay - firstDay + 1),
      mode: edge === 'start' || edge === 'end' ? edge : 'move',
      start,
      end,
      startDate: start,
      endDate: end,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent<HTMLElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || !current.dayWidth) return;
    const delta = Math.round((event.clientX - current.x) / current.dayWidth);
    const nextStart = current.mode === 'end' ? current.startDate : current.mode === 'start' ? Math.min(current.endDate, current.startDate + delta) : current.startDate + delta;
    const nextEnd = current.mode === 'start' ? current.endDate : current.mode === 'end' ? Math.max(current.startDate, current.endDate + delta) : current.endDate + delta;
    if (current.start === nextStart && current.end === nextEnd) return;
    current.start = nextStart;
    current.end = nextEnd;
    clickedAfterDrag.current = true;
    setPreview({ start: nextStart, end: nextEnd });
  }

  function finishPointer(event: PointerEvent<HTMLElement>, save: boolean) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (save && !clickedAfterDrag.current) pointerMove(event);
    drag.current = null;
    setPreview(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (save && (current.start !== current.startDate || current.end !== current.endDate)) {
      void item.onSave?.({ startDate: taskScheduleDate(current.start), endDate: taskScheduleDate(current.end) });
    }
  }

  const displayStart = preview?.start ?? start;
  const displayEnd = preview?.end ?? end;
  const offset = (day: number) => Math.min(lastDay, Math.max(firstDay, day)) - firstDay + 1;
  const dates = formatPlanRange({ startDate: taskScheduleDate(displayStart), endDate: taskScheduleDate(displayEnd) }, language);
  return (
    <Button
      type="text"
      className="task-plan-bar"
      style={{ gridColumn: offset(displayStart) + ' / ' + (offset(displayEnd) + 1) }}
      data-kind={item.kind}
      data-complete={item.complete || undefined}
      data-draggable={draggable || undefined}
      data-derived={(!item.onSave && !item.sourceUrl) || undefined}
      data-dragging={Boolean(preview) || undefined}
      title={item.title + ' · ' + dates}
      aria-label={item.title + ' · ' + dates}
      disabled={item.busy}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={(event) => finishPointer(event, true)}
      onPointerCancel={(event) => finishPointer(event, false)}
      onLostPointerCapture={(event) => finishPointer(event, false)}
      onClick={(event) => {
        if (!clickedAfterDrag.current || event.detail === 0) item.onOpen(event.currentTarget);
        clickedAfterDrag.current = false;
      }}
    >
      {draggable && displayStart >= firstDay ? <span className="task-plan-bar-handle" data-edge="start" data-selected={selected || undefined} aria-hidden="true" /> : null}
      <span className="task-plan-bar-label">{dates}</span>
      {draggable && displayEnd <= lastDay ? <span className="task-plan-bar-handle" data-edge="end" data-selected={selected || undefined} aria-hidden="true" /> : null}
    </Button>
  );
}
