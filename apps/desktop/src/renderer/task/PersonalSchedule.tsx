import { useState, useRef, useEffect, useLayoutEffect, type ReactNode, type PointerEvent, type CSSProperties } from 'react';
import { taskScheduleDate, taskScheduleDay } from '@astra/shared';
import { CaretLeftIcon } from '@phosphor-icons/react/dist/csr/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowCounterClockwise';
import { FlagIcon } from '@phosphor-icons/react/dist/csr/Flag';
import { Input, Select, Button } from '@skylight-f/tl-design';
import { TaskPlanTypeTag } from './TaskPlanTimeline.js';
import { planPeriod, todayForPlan, formatPlanRange, type PlanKind } from './taskPlanModel.js';
import {
  adjust,
  setHours,
  span,
  workFor,
  pendingWork,
  scheduleGroupName,
  validHours,
  hasPlannedWork,
  sharedWork,
  type Adjustment,
  type ScheduleData,
  type ScheduleItem,
  type Project,
  type ScheduleState,
  type Work,
  type scheduleIdentity,
} from './personalScheduleModel.js';
import { PersonalScheduleDialog, workName, type DialogState } from './PersonalScheduleDialogs.js';
import './personal-schedule.css';

interface Props {
  zh: boolean;
  items: ScheduleItem[];
  projects: readonly Project[];
  schedule: ScheduleState;
  directory: Map<string, string>;
  identity: ReturnType<typeof scheduleIdentity>;
  loading: boolean;
  scopeFields: ReactNode;
}
type Gesture = { lastDelta?: number; pointer: number; item: ScheduleItem; works: Work[]; mode: Adjustment; day: number; x: number; top: number; start: number; positions: number[] };
const dateLabel = (d: number) => taskScheduleDate(d).slice(5).replace('-', '/');
const weekdayWidth = 72;
const initialPastWeeks = 2;
const initialFutureWeeks = 6;
const extendWeeks = 4;
const isWeekendDay = (d: number) => {
  const day = new Date(taskScheduleDate(d) + 'T00:00:00Z').getUTCDay();
  return day === 0 || day === 6;
};
const dayWidth = () => weekdayWidth;
const daysWidth = (from: number, to: number) => {
  let width = 0;
  for (let d = from; d < to; d++) width += dayWidth();
  return width;
};
const tint = (index: number) => ({ '--ps-color': ['var(--astra-accent)', '#16877c', '#8155cc', '#bc7026', '#3378b9'][index % 5] }) as CSSProperties;
function difference(data: ScheduleData, item: ScheduleItem, work: Work[]): ScheduleData {
  const entries = { ...data.entries };
  if (!entries[item.id]?.manual && work.length === 1 && !work[0].project && !hasPlannedWork(work[0])) delete entries[item.id];
  else entries[item.id] = { ...entries[item.id], item, work };
  return { ...data, entries };
}
export function PersonalSchedule({ zh, items, projects, schedule, directory, identity, scopeFields, loading }: Props) {
  const { data } = schedule;
  const [initial] = useState(() => {
    const first = planPeriod(todayForPlan(), 'week').first;
    return { first, rangeStart: first - initialPastWeeks * 7, rangeEnd: first + (initialFutureWeeks + 1) * 7 - 1 };
  });
  const [weekStart, setWeekStart] = useState(initial.first);
  const [dateRange, setDateRange] = useState(() => ({ start: initial.rangeStart, end: initial.rangeEnd }));
  const dateRangeRef = useRef(dateRange);
  dateRangeRef.current = dateRange;
  const pendingScrollTargetDay = useRef<number | null>(initial.first);
  const pendingScrollLeftDelta = useRef(0);
  const scrollFrame = useRef<number | null>(null);
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<PlanKind | ''>('');
  const [hidden, setHidden] = useState(new Set<string>());
  const [side, setSide] = useState(true);
  const [quickDay, setQuickDay] = useState<number | null>(null);
  const [quickHours, setQuickHours] = useState(1);
  const [pendingLimit, setPendingLimit] = useState(60);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [preview, setPreview] = useState<{ next: ScheduleData; label: string; left: number; top: number; warn: boolean } | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const board = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppress = useRef(false);
  const backlog = useRef<{ item: ScheduleItem; work: Work; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const today = taskScheduleDay(todayForPlan())!;
  const weekEnd = weekStart + 6;
  const chosenDay = quickDay ?? today;
  const quickLabel = chosenDay === today ? (zh ? '今天' : 'Today') : dateLabel(chosenDay);
  const days = Array.from({ length: dateRange.end - dateRange.start + 1 }, (_, k) => dateRange.start + k);
  const current = preview?.next ?? data;
  const active = items.filter((i) => !data.ignored[i.group]);
  const groups = new Map(directory);
  for (const i of items) if (i.group.startsWith('zt:')) groups.set(i.group, i.groupName);
  for (const [id, name] of Object.entries(data.ignored)) if (Array.from(identity.accounts.keys()).some((key) => id.startsWith(identity.prefix(key)))) groups.set(id, name);
  const options = new Map(active.map((i) => [i.group, scheduleGroupName(i, zh)]));
  const selected = options.has(project) ? project : '';
  const codes = projects.map((p) => ({ value: p.id, label: p.name }));
  codes.push({ value: sharedWork, label: zh ? '跨端联调' : 'Integration' });
  const filtered = active.filter((i) => (!selected || i.group === selected) && (!kind || i.kind === kind) && (!query.trim() || (i.code + ' ' + i.title + ' ' + i.groupName).toLowerCase().includes(query.trim().toLowerCase())));
  const shown = (item: ScheduleItem) => workFor(item, current).filter((w) => !code || w.project === code);
  const pending = filtered
    .map((item) => {
      const rows = shown(item);
      return { item, rows, remaining: pendingWork(item, rows) };
    })
    .filter(({ remaining }) => remaining.length);
  const pendingCount = pending.reduce((sum, group) => sum + group.remaining.length, 0);
  const daily = new Map<number, number>();
  for (const item of filtered) {
    for (const row of shown(item)) {
      for (const [date, hours] of Object.entries(row.hours)) daily.set(+date, (daily.get(+date) ?? 0) + hours);
    }
  }
  const weekHours = Array.from({ length: 7 }, (_, i) => daily.get(weekStart + i) ?? 0).reduce((a, b) => a + b, 0);
  const formatHours = (n: number) => Number(n.toFixed(2)) + 'h';
  const unresolved = filtered.filter((item) => {
    const rows = workFor(item, current);
    return rows.length > 1 && rows.some((w) => !w.project) && shown(item).length > 0;
  });
  const lanes = new Map<string, ScheduleItem[]>();
  for (const item of filtered) {
    const rows = shown(item),
      range = span(rows);
    if (!rows.length) continue;
    const visible = range && range.start <= dateRange.end && range.end >= dateRange.start;
    const original = item.start != null && item.end != null ? item.start <= dateRange.end && item.end >= dateRange.start : days.includes(item.end ?? item.start ?? NaN);
    if (!visible && (!original || item.complete)) continue;
    if (!lanes.has(item.group)) lanes.set(item.group, []);
    lanes.get(item.group)!.push(item);
  }
  function cancel() {
    gesture.current = null;
    if (backlog.current) {
      dragged.current = true;
      setMessage(zh ? '拖动已取消，也可点日期表头选择排期日' : 'Drag cancelled. Select a date in the header instead.');
    }
    backlog.current = null;
    setTarget(null);
    setPreview(null);
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (gesture.current || backlog.current)) {
        suppress.current = true;
        cancel();
      }
    };
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', cancel);
    };
  }, []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 3600);
    return () => clearTimeout(timer);
  }, [message]);
  useEffect(
    () => () => {
      if (scrollFrame.current != null) cancelAnimationFrame(scrollFrame.current);
    },
    [],
  );
  function firstVisibleDay(el: HTMLElement) {
    const label = el.querySelector<HTMLElement>('.ps-head > div:first-child');
    const cutoff = (label?.getBoundingClientRect().right ?? el.getBoundingClientRect().left) + 1;
    const cells = Array.from(el.querySelectorAll<HTMLElement>('.ps-day'));
    const index = cells.findIndex((cell) => cell.getBoundingClientRect().right > cutoff);
    return index >= 0 ? dateRangeRef.current.start + index : null;
  }
  function extendRange(leftDays: number, rightDays: number) {
    const current = dateRangeRef.current;
    if (!leftDays && !rightDays) return;
    const next = { start: current.start - leftDays, end: current.end + rightDays };
    dateRangeRef.current = next;
    if (leftDays) pendingScrollLeftDelta.current += daysWidth(next.start, current.start);
    setDateRange(next);
  }
  function scrollToWeek(day: number) {
    const target = planPeriod(taskScheduleDate(day), 'week').first;
    const current = dateRangeRef.current;
    const pad = extendWeeks * 7;
    const left = target < current.start + 7 ? Math.max(pad, current.start - target + pad) : 0;
    const right = target + 6 > current.end - 7 ? Math.max(pad, target + 6 - current.end + pad) : 0;
    if (left || right) {
      const next = { start: current.start - left, end: current.end + right };
      dateRangeRef.current = next;
      pendingScrollLeftDelta.current = 0;
      pendingScrollTargetDay.current = target;
      setDateRange(next);
    } else {
      pendingScrollTargetDay.current = null;
      const el = board.current;
      if (el) el.scrollLeft = daysWidth(current.start, target);
    }
    setWeekStart(target);
  }
  function handleBoardScroll() {
    if (scrollFrame.current != null) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      const el = board.current;
      if (!el) return;
      const visible = firstVisibleDay(el);
      if (visible != null) {
        const monday = planPeriod(taskScheduleDate(visible), 'week').first;
        setWeekStart((prev) => (prev === monday ? prev : monday));
      }
      const edge = 180;
      const leftDays = el.scrollLeft < edge ? extendWeeks * 7 : 0;
      const rightDays = el.scrollWidth - el.scrollLeft - el.clientWidth < edge ? extendWeeks * 7 : 0;
      if (leftDays || rightDays) extendRange(leftDays, rightDays);
    });
  }
  useLayoutEffect(() => {
    const el = board.current;
    if (!el) return;
    if (pendingScrollLeftDelta.current) {
      el.scrollLeft += pendingScrollLeftDelta.current;
      pendingScrollLeftDelta.current = 0;
      return;
    }
    const target = pendingScrollTargetDay.current;
    if (target == null || target < dateRange.start || target > dateRange.end) return;
    pendingScrollTargetDay.current = null;
    el.scrollLeft = daysWidth(dateRange.start, target);
  }, [dateRange.start, dateRange.end]);
  function save(next: ScheduleData) {
    if (schedule.save(next)) {
      setDialog(null);
      setMessage(zh ? '已保存到本机' : 'Saved locally');
      return true;
    }
    setDialog(null);
    return false;
  }
  function warnings(item: ScheduleItem, work: Work[]) {
    const prior = workFor(item, data),
      range = span(work);
    const warnings: string[] = [];
    if (item.end != null && range && range.end > item.end && range.end > (span(prior)?.end ?? -Infinity)) warnings.push((zh ? '超过原截止日 ' : 'Past deadline ') + dateLabel(item.end));
    return warnings;
  }
  function change(item: ScheduleItem, work: Work[]) {
    if (!validHours(work)) {
      setMessage(zh ? '同一项目单日投入超过 24 小时，调整未保存' : 'Change rejected: over 24 hours per project per day');
      return;
    }
    const next = difference(data, item, work);
    const problems = warnings(item, work);
    const apply = () => {
      if (!save(next)) return;
      const range = span(work);
      if (range && (range.start > dateRangeRef.current.end || range.end < dateRangeRef.current.start)) scrollToWeek(range.start);
      setHidden((prev) => {
        const open = new Set(prev);
        open.delete(item.id);
        open.delete(item.group);
        return open;
      });
    };
    if (problems.length) setDialog({ type: 'confirm', message: problems.join(' · '), apply });
    else apply();
  }
  function quickSchedule(item: ScheduleItem, work: Work, day: number) {
    const rows = workFor(item, data);
    const target = rows.find((row) => row.project === work.project);
    if (!target || hasPlannedWork(target)) return;
    change(
      item,
      rows.map((row) => (row === target ? setHours(row, day, quickHours) : row)),
    );
    if (day < weekStart || day > weekEnd) scrollToWeek(planPeriod(taskScheduleDate(day), 'week').first);
  }
  function edit(item: ScheduleItem, work: Work, d?: number) {
    const day =
      d ??
      days.find((x) => x >= weekStart && x <= weekEnd && work.hours[x]) ??
      Object.keys(work.hours)
        .map(Number)
        .sort((a, b) => a - b)[0] ??
      (today >= weekStart && today <= weekEnd ? today : weekStart);
    setDialog({ type: 'edit', item, work, day });
  }
  function toggle(key: string) {
    const next = new Set(hidden);
    if (!next.delete(key)) next.add(key);
    setHidden(next);
  }
  function shift(item: ScheduleItem, works: Work[], mode: Adjustment, delta: number) {
    const adjusted = adjust(works, mode, delta);
    return workFor(item, data).map((w) => adjusted.find((a) => a.project === w.project) ?? w);
  }
  function columns() {
    return Array.from(board.current?.querySelectorAll<HTMLElement>('.ps-day') ?? [], (el) => el.getBoundingClientRect());
  }
  function dayAt(x: number) {
    const label = board.current?.querySelector('.ps-head > div:first-child');
    if (label && x < label.getBoundingClientRect().right) return undefined;
    const index = columns().findIndex((r) => r.left <= x && x < r.right);
    return index >= 0 ? dateRangeRef.current.start + index : undefined;
  }
  function movePending(event: MouseEvent, done: boolean) {
    const origin = backlog.current;
    if (!origin) return;

    const { item, work } = origin;
    const { clientX: x, clientY: y } = event;
    if (Math.hypot(x - origin.x, y - origin.y) > 5) dragged.current = true;
    const rect = board.current?.getBoundingClientRect();
    const day = dragged.current && rect && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom ? dayAt(x) : undefined;
    if (done) {
      backlog.current = null;
      setTarget(null);
      if (day != null) quickSchedule(item, work, day);
      else if (dragged.current) setMessage(zh ? '请拖到日期列，或点击表头选择日期' : 'Drop on a day or select a date in the header');
    } else setTarget(day ?? null);
  }
  // 按下和松开位于不同面板，统一按窗口内的最终落点处理。
  useEffect(() => {
    const move = (event: MouseEvent) => movePending(event, false);
    const release = (event: MouseEvent) => movePending(event, true);
    const reset = () => {
      if (backlog.current) cancel();
    };
    window.addEventListener('mousedown', reset, true);
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', release, true);
    return () => {
      window.removeEventListener('mousedown', reset, true);
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', release, true);
    };
  });
  function begin(event: PointerEvent<HTMLButtonElement>, item: ScheduleItem, works: Work[], mode: Adjustment) {
    if (!event.isPrimary || event.button !== 0) return;
    suppress.current = false;
    const start = dateRangeRef.current.start;
    const range = span(works)!;
    const day = mode === 'move' ? (dayAt(event.clientX) ?? start) : range[mode];
    const positions = columns().map((rect) => (mode === 'move' ? (rect.left + rect.right) / 2 : mode === 'start' ? rect.left : rect.right));
    gesture.current = { pointer: event.pointerId, item, works, mode, day, x: event.clientX, top: event.currentTarget.getBoundingClientRect().top, start, positions };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function movement(event: PointerEvent<HTMLDivElement>, done: boolean) {
    const state = gesture.current;
    if (!state || state.pointer !== event.pointerId) return;
    const { item, works, mode, day, positions, top, start } = state;
    const index = day - start;
    if (index < 0 || index >= positions.length) return;
    const dx = event.clientX - state.x;
    if (Math.abs(dx) > 4) suppress.current = true;
    const x = positions[index] + dx;
    let k = 0;
    while (k < positions.length - 1 && x > (positions[k] + positions[k + 1]) / 2) k++;
    if (mode !== 'move' && k === positions.length - 1 && x > positions[positions.length - 1]) k += Math.round((x - positions[positions.length - 1]) / dayWidth());
    if (mode !== 'move' && k === 0 && x < positions[0]) k -= Math.round((positions[0] - x) / dayWidth());
    const delta = start + k - day;
    if (!done) {
      if (!suppress.current || state.lastDelta === delta) return;
      state.lastDelta = delta;
    }
    const work = shift(item, works, mode, delta);
    const range = span(work.filter((w) => works.some((v) => v.project === w.project)))!;
    if (done) {
      cancel();
      if (delta && suppress.current) change(item, work);
      return;
    }
    const warn = warnings(item, work);
    setPreview({ next: difference(data, item, work), left: event.clientX, top, label: dateLabel(range.start) + ' – ' + dateLabel(range.end) + (warn.length ? ' · ' + warn[0] : ''), warn: !!warn.length });
  }
  function bar(item: ScheduleItem, works: Work[], summary: boolean) {
    const range = span(works);
    if (!range || range.end < dateRange.start || range.start > dateRange.end) return null;
    const { start, end } = range;
    const name = summary || !works[0].project ? item.title : workName(works[0], projects, zh);
    const total = works.reduce((sum, w) => sum + Object.values(w.hours).reduce((a, b) => a + b, 0), 0);
    const label = name + ' · ' + dateLabel(start) + ' – ' + dateLabel(end) + ' · ' + formatHours(total);
    const handle = (mode: 'start' | 'end') => {
      if (!days.includes(range[mode]) && !(gesture.current?.mode === mode && gesture.current.item.id === item.id)) return null;
      const text = mode === 'start' ? (zh ? '开始日期' : 'Start date') : zh ? '结束日期' : 'End date';
      return (
        <button
          key={mode}
          className={'ps-edge ' + mode}
          aria-label={name + ' ' + text + ' ' + dateLabel(range[mode])}
          title={text + (zh ? ' · 拖动或按左右键' : ' · Drag or use arrow keys')}
          onPointerDown={(e) => begin(e, item, works, mode)}
          onKeyDown={(e) => {
            if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
            e.preventDefault();
            change(item, shift(item, works, mode, e.key === 'ArrowLeft' ? -1 : 1));
          }}
        />
      );
    };
    return (
      <div
        className={'ps-bar' + (summary ? ' ps-summary' : '') + (item.end != null && end > item.end ? ' ps-late' : '')}
        style={{ gridColumn: Math.max(start, dateRange.start) - dateRange.start + 2 + ' / ' + (Math.min(end, dateRange.end) - dateRange.start + 3) }}
        data-left={start < dateRange.start || undefined}
        data-right={end > dateRange.end || undefined}
      >
        <button
          title={label}
          className="ps-bar-body"
          aria-label={label}
          onPointerDown={(e) => {
            if (!summary) begin(e, item, works, 'move');
          }}
          onClick={(e) => {
            if (summary) return toggle(item.id);
            if (!suppress.current || !e.detail) edit(item, works[0], e.detail ? dayAt(e.clientX) : undefined);
          }}
        >
          {total > 0 && <span>{formatHours(total)}</span>}
        </button>
        {handle('start')}
        {handle('end')}
      </div>
    );
  }
  function row(item: ScheduleItem, works: Work[], summary: boolean, childRow = false) {
    const w = works[0],
      child = !summary && childRow;
    const open = !hidden.has(item.id);
    const name = child ? workName(w, projects, zh) : item.title;
    const split = () => setDialog({ type: 'split', item });
    const planned = works.filter(hasPlannedWork).length;
    const progress = !planned ? (zh ? '尚未排期' : 'Unscheduled') : planned === works.length ? (zh ? '全部已排期' : 'Fully scheduled') : (zh ? '已排期 ' : 'Scheduled ') + planned + '/' + works.length;
    const dates = w.start == null ? (item.complete ? (zh ? '已完成' : 'Completed') : zh ? '待安排' : 'Pending') : dateLabel(w.start) + (w.end !== w.start && w.end != null ? ' – ' + dateLabel(w.end) : '');
    const color = child
      ? w.project === sharedWork
        ? 2
        : Math.max(
            0,
            projects.findIndex((p) => p.id === w.project),
          )
      : 0;
    return (
      <div key={summary ? item.id : JSON.stringify([item.id, w.project])} className={'ps-grid ps-row' + (child ? ' ps-child' : '')} style={tint(color)}>
        <div className="ps-name">
          <button title={name} onClick={() => (summary ? toggle(item.id) : edit(item, w))} aria-expanded={summary ? open : undefined}>
            {summary ? open ? <CaretDownIcon /> : <CaretRightIcon /> : child ? <i /> : <TaskPlanTypeTag kind={item.kind} language={zh ? 'zh-CN' : 'en-US'} />}
            <span>
              <b>{name}</b>
              {child ? (
                <small>{w.project ? dates : (zh ? '归属待确认 · ' : 'Review assignment · ') + dates}</small>
              ) : (
                <small>{[item.code, item.priority, item.complete ? (zh ? '已完成' : 'Completed') : progress, item.end != null ? (zh ? '截止 ' : 'Due ') + dateLabel(item.end) : ''].filter(Boolean).join(' · ')}</small>
              )}
            </span>
          </button>
          {!child && (
            <button className="ps-link" onClick={split}>
              {zh ? '分配项目' : 'Assign'}
            </button>
          )}
        </div>
        {days.map((d, k) => {
          const reference = !child && item.start != null && item.end != null && d >= item.start && d <= item.end;
          return (
            <div className="ps-cell" key={d} style={{ gridColumn: k + 2 }} data-today={d === today || undefined} data-active={target === d || undefined} data-weekend={isWeekendDay(d) || undefined}>
              {!summary && (
                <button aria-label={name + ' ' + taskScheduleDate(d)} onClick={() => edit(item, w, d)}>
                  +
                </button>
              )}
              {reference && <span className="ps-reference" />}
              {!child && item.end === d && (
                <span className="ps-deadline" title={zh ? '原始截止日' : 'Original deadline'}>
                  <FlagIcon size={13} />
                  {zh ? '截止' : 'Due'}
                </span>
              )}
            </div>
          );
        })}
        {bar(item, works, summary)}
      </div>
    );
  }
  const ignored = Array.from(groups.keys()).filter((k) => data.ignored[k]).length;
  const counts = Array.from(lanes.values()).flat().length;
  const gridTemplate = `var(--label) repeat(${days.length}, ${weekdayWidth}px)`;
  return (
    <section className="ps" aria-label={zh ? '我的排期' : 'My schedule'}>
      <div className="task-plan-toolbar ps-tools">
        <Input type="search" className="task-plan-search" aria-label={zh ? '搜索编号或标题' : 'Search by ID or title'} placeholder={zh ? '搜索编号或标题' : 'Search by ID or title'} value={query} onChange={(e) => setQuery(e.target.value)} />
        <Select
          showSearch
          optionFilterProp="label"
          aria-label={zh ? '项目分组' : 'Project group'}
          value={selected}
          onChange={setProject}
          options={[{ value: '', label: zh ? '全部项目分组' : 'All groups' }, ...Array.from(options, ([value, label]) => ({ value, label }))]}
        />
        <Select showSearch optionFilterProp="label" aria-label={zh ? '代码项目' : 'Code project'} value={code} onChange={setCode} options={[{ value: '', label: zh ? '全部代码项目' : 'All code projects' }, ...codes]} />
        <Select<PlanKind | ''>
          aria-label={zh ? '类型' : 'Type'}
          value={kind}
          onChange={setKind}
          options={[
            { value: '', label: zh ? '全部类型' : 'All types' },
            { value: 'requirement', label: zh ? '需求' : 'Requirement' },
            { value: 'task', label: zh ? '任务' : 'Task' },
            { value: 'defect', label: 'Bug' },
          ]}
        />
        {scopeFields}
      </div>
      <div className="ps-line ps-nav">
        <Button aria-label={zh ? '上一周' : 'Previous week'} onClick={() => scrollToWeek(weekStart - 7)}>
          <CaretLeftIcon />
        </Button>
        <Button aria-label={zh ? '下一周' : 'Next week'} onClick={() => scrollToWeek(weekStart + 7)}>
          <CaretRightIcon />
        </Button>
        <strong>{formatPlanRange({ startDate: taskScheduleDate(weekStart), endDate: taskScheduleDate(weekEnd) }, zh ? 'zh-CN' : 'en-US', true)}</strong>
        <Button
          onClick={() => {
            setQuickDay(null);
            scrollToWeek(planPeriod(todayForPlan(), 'week').first);
          }}
        >
          {zh ? '本周' : 'This week'}
        </Button>
        <div className="ps-right" />
        <Button onClick={() => setDialog({ type: 'scope' })}>
          {zh ? '排期范围' : 'Scope'}
          {ignored ? ' · ' + (zh ? '已忽略 ' : 'Ignored ') + ignored : ''}
        </Button>
        <Button aria-pressed={side} onClick={() => setSide(!side)}>
          {zh ? '待安排' : 'Pending'} {pendingCount}
        </Button>
        <Button
          title={zh ? '撤销' : 'Undo'}
          aria-label={zh ? '撤销' : 'Undo'}
          disabled={!schedule.canUndo}
          onClick={() => {
            if (schedule.undo()) setMessage(zh ? '已撤销' : 'Undone');
          }}
        >
          <ArrowCounterClockwiseIcon /> {zh ? '撤销' : 'Undo'}
        </Button>
      </div>
      {schedule.failed && (
        <div role="alert" className="ps-warn">
          {zh ? '本机排期读取或保存失败，未覆盖已有记录。' : 'Unable to read or save this schedule. Existing records are unchanged.'}
        </div>
      )}
      {unresolved.length > 0 && (
        <div className="ps-line ps-warn">
          {zh ? '有历史排期需要确认代码项目' : 'Review historical allocations'}
          {unresolved.map((item) => (
            <button key={item.id} onClick={() => setDialog({ type: 'split', item })}>
              {item.code} {item.title}
            </button>
          ))}
        </div>
      )}
      <div className="ps-frame">
        <div
          className="ps-board"
          ref={board}
          style={{ '--ps-columns': gridTemplate } as CSSProperties}
          onScroll={handleBoardScroll}
          onPointerMove={(e) => movement(e, false)}
          onPointerUp={(e) => movement(e, true)}
          onPointerCancel={() => {
            if (gesture.current) cancel();
          }}
          onLostPointerCapture={() => {
            if (gesture.current) cancel();
          }}
        >
          <div className="ps-grid ps-head">
            <div>
              <strong>
                {zh ? '本周投入' : 'Week total'} · {formatHours(weekHours)}
              </strong>
              <small>{zh ? '筛选范围内' : 'Filtered'}</small>
            </div>
            {days.map((d) => {
              const dow = new Date(taskScheduleDate(d) + 'T00:00:00Z').getUTCDay();
              const weekend = dow === 0 || dow === 6;
              return (
                <button
                  type="button"
                  key={d}
                  className="ps-day"
                  title={zh ? '设为快捷排期日' : 'Select quick scheduling date'}
                  aria-label={(zh ? '快捷排期日 ' : 'Quick date ') + taskScheduleDate(d) + ' · ' + formatHours(daily.get(d) ?? 0)}
                  aria-pressed={chosenDay === d}
                  onClick={() => {
                    setQuickDay(d === today ? null : d);
                    setSide(true);
                  }}
                  data-today={d === today || undefined}
                  data-weekend={weekend || undefined}
                  data-active={target === d || undefined}
                >
                  <span>{d === today ? (zh ? '今天' : 'Today') : zh ? '周' + '日一二三四五六'[dow] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow]}</span> <b>{Number(taskScheduleDate(d).slice(-2))}</b>
                  <small data-over={(daily.get(d) ?? 0) > data.limit || undefined}>{target === d ? '+' + formatHours(quickHours) : daily.has(d) ? formatHours(daily.get(d)!) : '—'}</small>
                </button>
              );
            })}
          </div>
          {Array.from(lanes, ([id, rows]) => (
            <section key={id} className="ps-lane">
              <div className="ps-group ps-line">
                <button onClick={() => toggle(id)} aria-expanded={!hidden.has(id)}>
                  {hidden.has(id) ? <CaretRightIcon /> : <CaretDownIcon />}
                  <b>{scheduleGroupName(rows[0], zh)}</b>
                  <small>{rows.length}</small>
                </button>
                {groups.has(id) && (
                  <button className="ps-ignore" onClick={() => setDialog({ type: 'scope', exclude: id })}>
                    {zh ? '忽略项目' : 'Ignore project'}
                  </button>
                )}
              </div>
              {!hidden.has(id) &&
                rows.map((item) => {
                  const works = shown(item),
                    split = works.some((w) => !!w.project);
                  return (
                    <div key={item.id}>
                      {row(item, works, split)}
                      {split && !hidden.has(item.id) && works.map((w) => row(item, [w], false, true))}
                    </div>
                  );
                })}
            </section>
          ))}
          {!counts && (
            <div className="ps-empty ps-board-empty">
              {loading ? (zh ? '读取事项中…' : 'Loading…') : pending.length ? (zh ? '点击表头选择日期，再从待安排中快速排期' : 'Choose a pending item to schedule') : zh ? '本周暂无匹配的排期' : 'No matching schedule this week'}
            </div>
          )}
        </div>
        {side && (
          <aside>
            <div className="ps-queue-head">
              <div className="ps-line">
                <strong>
                  {zh ? '待安排' : 'Pending'} · {pendingCount}
                </strong>
                <small className="ps-right">
                  {pending.length} {zh ? '个事项' : 'items'}
                </small>
              </div>
              <div className="ps-line ps-presets" role="group" aria-label={zh ? '快捷排期工时' : 'Quick hours'}>
                <small>{zh ? '快捷工时' : 'Quick'}</small>
                {[1, 2, 4, 8].map((h) => (
                  <button key={h} aria-pressed={quickHours === h} onClick={() => setQuickHours(h)}>
                    {h}h
                  </button>
                ))}
              </div>
              <div className="ps-line">
                <small>{zh ? '点表头选日期，拖到日期列或点项目自定义' : 'Pick a header date, drag to a day or edit a project'}</small>
                {chosenDay !== today && (
                  <button
                    className="ps-reset"
                    onClick={() => {
                      setQuickDay(null);
                      scrollToWeek(planPeriod(taskScheduleDate(today), 'week').first);
                    }}
                  >
                    {zh ? '回到今天' : 'Today'}
                  </button>
                )}
              </div>
            </div>
            {pending.slice(0, pendingLimit).map(({ item, rows, remaining }) => (
              <article className="ps-card" key={item.id}>
                <small>
                  <TaskPlanTypeTag kind={item.kind} language={zh ? 'zh-CN' : 'en-US'} /> {item.code} {item.priority}
                  {item.end != null && (
                    <span className="ps-right" data-over={item.end < today || undefined}>
                      {dateLabel(item.end)} {zh ? '截止' : 'Due'}
                    </span>
                  )}
                </small>
                <b>{item.title}</b>
                <div className="ps-line">
                  <small>{rows.length > 1 ? (zh ? '已排期 ' : 'Scheduled ') + (rows.length - remaining.length) + '/' + rows.length : scheduleGroupName(item, zh)}</small>
                  <button className="ps-right ps-assign" onClick={() => setDialog({ type: 'split', item })}>
                    {zh ? '分配项目' : 'Assign'}
                  </button>
                </div>
                {remaining.map((work) => {
                  const name = workName(work, projects, zh);
                  return (
                    <div key={work.project} className="ps-line ps-queue-row">
                      <button
                        className="ps-plan"
                        title={zh ? '点击选择日期和工时，或拖到日期列' : 'Choose date and hours or drag onto a day'}
                        aria-label={(zh ? '安排 ' : 'Schedule ') + item.title + ' · ' + name}
                        onClick={(e) => {
                          if (!e.detail || !dragged.current) edit(item, work);
                        }}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          dragged.current = false;
                          backlog.current = { item, work, x: e.clientX, y: e.clientY };
                        }}
                      >
                        <span aria-hidden="true">⠿</span>
                        <span>{name}</span>
                      </button>
                      <button className="ps-quick" aria-label={item.title + ' · ' + name + ' ' + quickLabel + ' ' + formatHours(quickHours)} onClick={() => quickSchedule(item, work, chosenDay)}>
                        {quickLabel} +{formatHours(quickHours)}
                      </button>
                    </div>
                  );
                })}
              </article>
            ))}
            {pending.length > pendingLimit && (
              <Button onClick={() => setPendingLimit(pendingLimit + 60)}>
                {zh ? '显示更多' : 'Show more'} ({pendingLimit}/{pending.length})
              </Button>
            )}
            {!pending.length && <div className="ps-empty">{zh ? '暂无待安排工作' : 'Nothing pending'}</div>}
          </aside>
        )}
      </div>
      <div className="ps-line ps-key">
        <i />
        {zh ? '个人投入' : 'Allocation'}
        <i />
        {zh ? '原始日期范围' : 'Original dates'}
        <FlagIcon />
        {zh ? '截止日' : 'Deadline'}
        <span className="ps-right">{zh ? '拖两端改起止 · 拖中间平移 · 点击改日期' : 'Drag edges to resize · Drag to move · Click to change date'}</span>
      </div>
      {target != null && (
        <div className="ps-toast">
          {taskScheduleDate(target)} · +{formatHours(quickHours)}
        </div>
      )}
      {preview && (
        <div className="ps-toast" style={{ left: Math.min(window.innerWidth - 140, Math.max(140, preview.left)), top: Math.max(10, preview.top - 48) }} data-over={preview.warn || undefined}>
          {preview.label}
        </div>
      )}
      {message && !preview && target == null && (
        <div role="status" className="ps-toast">
          {message}
        </div>
      )}
      {dialog && (
        <PersonalScheduleDialog
          key={
            'item' in dialog
              ? `${dialog.type}:${dialog.item.id}:${workFor(dialog.item, data)
                  .map((work) => work.project)
                  .join(',')}`
              : dialog.type
          }
          state={dialog}
          items={items}
          groups={groups}
          projects={projects}
          data={data}
          zh={zh}
          close={() => setDialog(null)}
          change={change}
          save={save}
          split={(item) => setDialog({ type: 'split', item })}
        />
      )}
    </section>
  );
}
