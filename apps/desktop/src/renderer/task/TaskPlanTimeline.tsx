import { Button, Empty, Tag } from '@skylight-f/tl-design';
import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { taskScheduleDate, taskScheduleDay, type TaskSchedule } from '@astra/shared';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { BugIcon } from '@phosphor-icons/react/dist/csr/Bug';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import { CheckSquareIcon } from '@phosphor-icons/react/dist/csr/CheckSquare';
import { formatPlanDate, formatPlanRange, type PlanDay, type PlanItem } from './taskPlanModel.js';

export type PlanTimelineRow = { item: PlanItem; nested: boolean; expandable?: boolean; collapsed?: boolean };

interface TimelineProps {
  language: 'zh-CN' | 'en-US';
  today: string;
  days: PlanDay[];
  rows: PlanTimelineRow[];
  onlyUnscheduled: boolean;
  unscheduled: PlanItem[];
  selectedId: string | null;
  completedStatusId: string;
  busyIds: ReadonlySet<string>;
  statusLabel(item: PlanItem): string;
  onSelect(item: PlanItem, trigger: HTMLElement): void;
  onToggle(id: string): void;
  onSave(item: PlanItem, schedule: TaskSchedule): Promise<boolean>;
}

export function TaskPlanTypeIcon({ kind }: { kind: PlanItem['kind'] }) {
  const Icon = kind === 'requirement' ? FileTextIcon : kind === 'defect' ? BugIcon : CheckSquareIcon;
  return <Icon className={'task-plan-kind task-plan-kind-' + kind} size={17} aria-hidden="true" />;
}

export function TaskPlanTimeline(props: TimelineProps) {
  const zh = props.language === 'zh-CN';
  const firstDate = props.days[0]!.date;
  const lastDate = props.days.at(-1)!.date;
  const firstDay = taskScheduleDay(firstDate)!;
  const lastDay = taskScheduleDay(lastDate)!;
  const columns = { '--plan-days': props.days.length } as CSSProperties;

  function dayCells(header: boolean) {
    return props.days.map(({ date, weekend }, index) => (
      <span key={date} className="task-plan-day" style={{ gridColumn: index + 1 }} data-weekend={weekend || undefined} data-today={date === props.today || undefined} aria-hidden={!header || undefined}>
        {header ? (
          <>
            {date === props.today ? <small>{zh ? '今天' : 'Today'}</small> : null}
            {props.days.length === 7 ? formatPlanDate(date, props.language, true) : date.slice(-2)}
          </>
        ) : null}
      </span>
    ));
  }

  return (
    <div className="task-plan-scroll task-plan-timeline-scroll" tabIndex={0} aria-label={zh ? '排期时间轴' : 'Schedule timeline'}>
      <div className="task-plan-timeline" role="table" aria-label={zh ? '甘特图' : 'Gantt chart'} style={columns}>
        <div className="task-plan-chart-row task-plan-chart-header" role="row">
          <div className="task-plan-frozen" role="presentation">
            <span role="columnheader">{zh ? '事项' : 'Item'}</span>
            <span role="columnheader">{zh ? '状态' : 'Status'}</span>
          </div>
          <div className="task-plan-days" role="columnheader">
            {dayCells(true)}
          </div>
        </div>
        {props.rows.map(({ item, nested, expandable, collapsed }) => {
          const { task, schedule } = item;
          const selected = task.id === props.selectedId;
          return (
            <div className="task-plan-chart-row" data-selected={selected || undefined} role="row" key={task.id}>
              <div className="task-plan-frozen" role="presentation">
                <div className="task-plan-item-cell" data-nested={nested || undefined} role="cell">
                  {expandable ? (
                    <Button type="text" aria-label={task.title} aria-expanded={!collapsed} className="task-plan-chevron" onClick={() => props.onToggle(task.id)}>
                      {collapsed ? <CaretRightIcon size={13} /> : <CaretDownIcon size={13} />}
                    </Button>
                  ) : (
                    <span className="task-plan-chevron-spacer" aria-hidden="true" />
                  )}
                  <TaskPlanTypeIcon kind={item.kind} />
                  <Button type="text" className="task-plan-item-title" title={task.title} aria-haspopup="dialog" onClick={(event) => props.onSelect(item, event.currentTarget)}>
                    {task.taskCode ? <small>{task.taskCode}</small> : null}
                    <span>{task.title}</span>
                  </Button>
                </div>
                <Tag variant="filled" role="cell" className="task-plan-status" data-status={task.managementStatus}>
                  {props.statusLabel(item)}
                </Tag>
              </div>
              <div className="task-plan-days" role="cell">
                {dayCells(false)}
                {schedule && schedule.startDate <= lastDate && schedule.endDate >= firstDate ? (
                  <ScheduleBar
                    item={item}
                    schedule={schedule}
                    language={props.language}
                    firstDay={firstDay}
                    lastDay={lastDay}
                    selected={selected}
                    complete={task.managementStatus === props.completedStatusId}
                    busy={props.busyIds.has(task.id)}
                    onSelect={(trigger) => props.onSelect(item, trigger)}
                    onSave={(dates) => props.onSave(item, dates)}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
        {props.rows.length === 0 && !props.onlyUnscheduled ? <Empty className="task-plan-empty-chart" image={Empty.PRESENTED_IMAGE_SIMPLE} description={zh ? '当前时段没有已排期事项' : 'No scheduled items in this period'} /> : null}
        {props.onlyUnscheduled && !props.unscheduled.length ? <Empty className="task-plan-empty-chart" image={Empty.PRESENTED_IMAGE_SIMPLE} description={zh ? '没有未排期事项' : 'No unscheduled items'} /> : null}
        {props.unscheduled.length ? (
          <section className="task-plan-backlog" aria-label={zh ? '未排期' : 'Unscheduled'}>
            <h3>{zh ? '未排期' : 'Unscheduled'}</h3>
            {props.unscheduled.map((item) => (
              <div className="task-plan-chart-row" data-selected={item.task.id === props.selectedId || undefined} key={item.task.id}>
                <div className="task-plan-frozen">
                  <div className="task-plan-item-cell">
                    <span className="task-plan-chevron-spacer" aria-hidden="true" />
                    <TaskPlanTypeIcon kind={item.kind} />
                    <Button type="text" className="task-plan-item-title" title={item.task.title} aria-haspopup="dialog" onClick={(event) => props.onSelect(item, event.currentTarget)}>
                      {item.task.taskCode ? <small>{item.task.taskCode}</small> : null}
                      <span>{item.task.title}</span>
                    </Button>
                  </div>
                  <Tag variant="filled" className="task-plan-status" data-status={item.task.managementStatus}>
                    {props.statusLabel(item)}
                  </Tag>
                </div>
                <Button type="text" className="task-plan-text-action" aria-haspopup="dialog" onClick={(event) => props.onSelect(item, event.currentTarget)}>
                  {zh ? '安排日期' : 'Schedule'}
                </Button>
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
  item: PlanItem;
  schedule: TaskSchedule;
  language: TimelineProps['language'];
  firstDay: number;
  lastDay: number;
  selected: boolean;
  complete: boolean;
  busy: boolean;
  onSelect(trigger: HTMLElement): void;
  onSave(schedule: TaskSchedule): Promise<boolean>;
}

function ScheduleBar({ item, schedule, language, firstDay, lastDay, selected, complete, busy, onSelect, onSave }: ScheduleBarProps) {
  const start = taskScheduleDay(schedule.startDate)!;
  const end = taskScheduleDay(schedule.endDate)!;
  const [preview, setPreview] = useState<{ start: number; end: number } | null>(null);
  const drag = useRef<{ pointerId: number; x: number; dayWidth: number; mode: DragMode; start: number; end: number; startDate: number; endDate: number } | null>(null);
  const clickedAfterDrag = useRef(false);
  const draggable = Boolean(item.task.schedule) && !busy;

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
      void onSave({ startDate: taskScheduleDate(current.start), endDate: taskScheduleDate(current.end) });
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
      data-complete={complete || undefined}
      data-draggable={draggable || undefined}
      data-derived={!item.task.schedule || undefined}
      data-dragging={Boolean(preview) || undefined}
      title={item.task.title + ' · ' + dates}
      aria-label={item.task.title + ' · ' + dates}
      disabled={busy}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={(event) => finishPointer(event, true)}
      onPointerCancel={(event) => finishPointer(event, false)}
      onLostPointerCapture={(event) => finishPointer(event, false)}
      onClick={(event) => {
        if (!clickedAfterDrag.current || event.detail === 0) onSelect(event.currentTarget);
        clickedAfterDrag.current = false;
      }}
    >
      {draggable && displayStart >= firstDay ? <span className="task-plan-bar-handle" data-edge="start" data-selected={selected || undefined} aria-hidden="true" /> : null}
      <span className="task-plan-bar-label">{dates}</span>
      {draggable && displayEnd <= lastDay ? <span className="task-plan-bar-handle" data-edge="end" data-selected={selected || undefined} aria-hidden="true" /> : null}
    </Button>
  );
}
