import { useState, useRef, useEffect, type ReactNode, type PointerEvent, type CSSProperties } from 'react';
import { taskScheduleDate, taskScheduleDay } from '@astra/shared';
import { CaretLeftIcon } from '@phosphor-icons/react/dist/csr/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowCounterClockwise';
import { FlagIcon } from '@phosphor-icons/react/dist/csr/Flag';
import { Input, Select, Button } from '@skylight-f/tl-design';
import { TaskPlanTypeIcon } from './TaskPlanTimeline.js';
import { planPeriod, todayForPlan, formatPlanRange, type PlanKind } from './taskPlanModel.js';
import { adjust, loadDays, span, sumHours, workFor, sharedWork, type Adjustment, type ScheduleData, type ScheduleItem, type Project, type ScheduleState, type Work, type scheduleIdentity } from './personalScheduleModel.js';
import { capacity, PersonalScheduleDialog, workName, type DialogState } from './PersonalScheduleDialogs.js';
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
type Gesture = { lastDelta?: number; pointer: number; item: ScheduleItem; works: Work[]; mode: Adjustment; day: number; x: number; top: number; positions: number[] };
const dateLabel = (d: number) => taskScheduleDate(d).slice(5).replace('-', '/');
const tint = (index: number) => ({ '--ps-color': ['var(--astra-accent)', '#16877c', '#8155cc', '#bc7026', '#3378b9'][index % 5] }) as CSSProperties;
function difference(data: ScheduleData, item: ScheduleItem, work: Work[]): ScheduleData {
  const entries = { ...data.entries };
  if (work.length === 1 && !work[0].project && work[0].start == null) delete entries[item.id];
  else entries[item.id] = { item, work };
  return { ...data, entries };
}
export function PersonalSchedule({ zh, items, projects, schedule, directory, identity, scopeFields, loading }: Props) {
  const { data } = schedule;
  const [first, setFirst] = useState(() => planPeriod(todayForPlan(), 'week').first);
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<PlanKind | ''>('');
  const [hidden, setHidden] = useState(new Set<string>());
  const [side, setSide] = useState(true);
  const [pendingLimit, setPendingLimit] = useState(60);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [preview, setPreview] = useState<{ next: ScheduleData; label: string; left: number; top: number; warn: boolean } | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const board = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppress = useRef(false);
  const backlog = useRef<{ item: ScheduleItem; work: Work } | null>(null);
  const today = taskScheduleDay(todayForPlan())!;
  const days = Array.from({ length: 7 }, (_, k) => first + k);
  const last = first + 6;
  const current = preview?.next ?? data;
  const loads = loadDays(items, current);
  const week = days.reduce((sum, d) => sum + (loads.get(d) ?? 0), 0);
  const spare = days.filter((d) => d >= today).reduce((sum, d) => sum + Math.max(0, capacity(d, data.limit) - (loads.get(d) ?? 0)), 0);
  const active = items.filter((i) => !data.ignored[i.group]);
  const groups = new Map(directory);
  for (const i of items) if (i.group.startsWith('zt:')) groups.set(i.group, i.groupName);
  for (const [id, name] of Object.entries(data.ignored)) if (Array.from(identity.accounts.keys()).some((key) => id.startsWith(identity.prefix(key)))) groups.set(id, name);
  const options = new Map(active.map((i) => [i.group, i.groupName]));
  const selected = options.has(project) ? project : '';
  const codes = projects.map((p) => ({ value: p.id, label: p.name }));
  codes.push({ value: sharedWork, label: zh ? '跨端联调' : 'Integration' });
  const filtered = active.filter((i) => (!selected || i.group === selected) && (!kind || i.kind === kind) && (!query.trim() || (i.code + ' ' + i.title + ' ' + i.groupName).toLowerCase().includes(query.trim().toLowerCase())));
  const shown = (item: ScheduleItem) => workFor(item, current).filter((w) => !code || (w.project || item.codeProject) === code);
  const pending = filtered
    .filter((i) => !i.complete)
    .flatMap((item) =>
      shown(item)
        .filter((w) => w.start == null)
        .map((work) => ({ item, work })),
    );
  const lanes = new Map<string, ScheduleItem[]>();
  for (const item of filtered) {
    const rows = shown(item),
      range = span(rows);
    if (!rows.length) continue;
    const visible = range && range.start <= last && range.end >= first;
    const original = item.start != null && item.end != null ? item.start <= last && item.end >= first : days.includes(item.end ?? item.start ?? NaN);
    if (!visible && (!original || item.complete)) continue;
    if (!lanes.has(item.group)) lanes.set(item.group, []);
    lanes.get(item.group)!.push(item);
  }
  function cancel() {
    gesture.current = null;
    setPreview(null);
  }
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && gesture.current) {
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
    const changed = new Set(work.flatMap((w) => Object.keys(w.hours).map(Number)));
    const before = loadDays(items, data);
    const warnings: string[] = [];
    for (const d of changed) {
      const extra = sumHours(work, d, d) - sumHours(prior, d, d);
      const total = (before.get(d) ?? 0) + extra;
      if (extra > 0 && total > capacity(d, data.limit)) warnings.push(dateLabel(d) + ' · ' + total + ' / ' + capacity(d, data.limit) + ' h');
    }
    if (item.end != null && range && range.end > item.end && range.end > (span(prior)?.end ?? -Infinity)) warnings.push((zh ? '超过原截止日 ' : 'Past deadline ') + dateLabel(item.end));
    return warnings;
  }
  function change(item: ScheduleItem, work: Work[]) {
    if (work.some((w) => Object.values(w.hours).some((h) => h > 24))) {
      setMessage(zh ? '单项每日不能超过 24 小时' : 'Maximum 24 hours per item per day');
      return;
    }
    const next = difference(data, item, work);
    const problems = warnings(item, work);
    const apply = () => {
      if (!save(next)) return;
      const range = span(work);
      if (range && (range.start > last || range.end < first)) setFirst(planPeriod(taskScheduleDate(range.start), 'week').first);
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
  function edit(item: ScheduleItem, work: Work, d?: number) {
    const day = d ?? days.find((x) => work.hours[x]) ?? (today >= first && today <= last ? today : first);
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
    return days[columns().findIndex((r) => r.left <= x && x < r.right)];
  }
  function begin(event: PointerEvent<HTMLButtonElement>, item: ScheduleItem, works: Work[], mode: Adjustment) {
    if (!event.isPrimary || event.button !== 0) return;
    suppress.current = false;
    const range = span(works)!;
    const day = mode === 'move' ? (dayAt(event.clientX) ?? first) : range[mode];
    const positions = columns().map((rect) => (mode === 'move' ? (rect.left + rect.right) / 2 : mode === 'start' ? rect.left : rect.right));
    gesture.current = { pointer: event.pointerId, item, works, mode, day, x: event.clientX, top: event.currentTarget.getBoundingClientRect().top, positions };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function movement(event: PointerEvent<HTMLDivElement>, done: boolean) {
    const state = gesture.current;
    if (!state || state.pointer !== event.pointerId) return;
    const { item, works, mode, day, positions, top } = state;
    const dx = event.clientX - state.x;
    if (Math.abs(dx) > 4) suppress.current = true;
    const x = positions[day - first] + dx;
    let k = 0;
    while (k < 6 && x > (positions[k] + positions[k + 1]) / 2) k++;
    if (mode !== 'move' && k === 6 && x > positions[6]) k += Math.round((x - positions[6]) / (positions[6] - positions[5]));
    if (mode !== 'move' && k === 0 && x < positions[0]) k -= Math.round((positions[0] - x) / (positions[1] - positions[0]));
    const delta = first + k - day;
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
    setPreview({ next: difference(data, item, work), left: event.clientX, top, label: dateLabel(range.start) + ' – ' + dateLabel(range.end) + ' · ' + sumHours(works) + ' h' + (warn.length ? ' · ' + warn[0] : ''), warn: !!warn.length });
  }
  function bar(item: ScheduleItem, works: Work[], summary: boolean) {
    const range = span(works);
    if (!range || range.end < first || range.start > last) return null;
    const { start, end } = range;
    const name = summary || !works[0].project ? item.title : workName(works[0], projects, zh);
    const label = name + ' · ' + dateLabel(start) + ' – ' + dateLabel(end) + ' · ' + sumHours(works) + ' h';
    const details = days.flatMap((d) => (sumHours(works, d, d) ? [dateLabel(d) + ' ' + sumHours(works, d, d) + ' h'] : [])).join(' · ');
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
        style={{ gridColumn: Math.max(start, first) - first + 2 + ' / ' + (Math.min(end, last) - first + 3) }}
        data-left={start < first || undefined}
        data-right={end > last || undefined}
      >
        <button
          title={label + '\n' + details}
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
          {sumHours(works)} h
        </button>
        {handle('start')}
        {handle('end')}
      </div>
    );
  }
  function row(item: ScheduleItem, works: Work[], summary: boolean) {
    const w = works[0],
      child = !summary && !!w.project;
    const open = !hidden.has(item.id);
    const name = child ? workName(w, projects, zh) : item.title;
    const split = () => setDialog({ type: 'split', item });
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
            {summary ? open ? <CaretDownIcon /> : <CaretRightIcon /> : child ? <i /> : <TaskPlanTypeIcon kind={item.kind} />}
            <span>
              <b>{name}</b>
              {!child && (
                <small>{[item.code, item.priority, summary ? (zh ? works.length + ' 项工作' : works.length + ' parts') : '', item.end != null ? (zh ? '截止 ' : 'Due ') + dateLabel(item.end) : ''].filter(Boolean).join(' · ')}</small>
              )}
            </span>
          </button>
          {!child && (
            <button className="ps-link" onClick={split}>
              {summary ? (zh ? '管理' : 'Manage') : zh ? '拆分' : 'Split'}
            </button>
          )}
        </div>
        {days.map((d, k) => {
          const reference = !child && item.start != null && item.end != null && d >= item.start && d <= item.end;
          return (
            <div className="ps-cell" key={d} style={{ gridColumn: k + 2 }} data-today={d === today || undefined} data-active={target === d || undefined} data-weekend={k >= 5 || undefined}>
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
          options={[{ value: '', label: zh ? '全部项目' : 'All projects' }, ...Array.from(options, ([value, label]) => ({ value, label }))]}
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
        <Button aria-label={zh ? '上一周' : 'Previous week'} onClick={() => setFirst(first - 7)}>
          <CaretLeftIcon />
        </Button>
        <Button aria-label={zh ? '下一周' : 'Next week'} onClick={() => setFirst(first + 7)}>
          <CaretRightIcon />
        </Button>
        <strong>{formatPlanRange({ startDate: taskScheduleDate(first), endDate: taskScheduleDate(last) }, zh ? 'zh-CN' : 'en-US', true)}</strong>
        <Button onClick={() => setFirst(planPeriod(todayForPlan(), 'week').first)}>{zh ? '本周' : 'This week'}</Button>
        <div className="ps-right" />
        <Button onClick={() => setDialog({ type: 'scope' })}>
          {zh ? '排期范围' : 'Scope'}
          {ignored ? ' · ' + (zh ? '已忽略 ' : 'Ignored ') + ignored : ''}
        </Button>
        <Button onClick={() => setDialog({ type: 'limit' })}>
          {zh ? '工作日 ' : 'Weekdays '}
          {data.limit} h
        </Button>
        <Button aria-pressed={side} onClick={() => setSide(!side)}>
          {zh ? '待安排' : 'Pending'} {pending.length}
        </Button>
        <Button
          title={zh ? '撤销' : 'Undo'}
          aria-label={zh ? '撤销' : 'Undo'}
          disabled={!schedule.canUndo}
          onClick={() => {
            if (schedule.undo()) setMessage(zh ? '已撤销' : 'Undone');
          }}
        >
          <ArrowCounterClockwiseIcon />
        </Button>
      </div>
      {schedule.failed && (
        <div role="alert" className="ps-warn">
          {zh ? '本机排期读取或保存失败，未覆盖已有记录。' : 'Unable to read or save this schedule. Existing records are unchanged.'}
        </div>
      )}
      <div className="ps-frame">
        <div
          className="ps-board"
          ref={board}
          onPointerMove={(e) => movement(e, false)}
          onPointerUp={(e) => movement(e, true)}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onDragOver={(e) => {
            if (backlog.current) {
              e.preventDefault();
              setTarget(dayAt(e.clientX) ?? null);
            }
          }}
          onDrop={(e) => {
            const d = dayAt(e.clientX);
            if (backlog.current && d != null) {
              e.preventDefault();
              edit(backlog.current.item, backlog.current.work, d);
            }
            setTarget(null);
            backlog.current = null;
          }}
        >
          <div className="ps-grid ps-head">
            <div>
              <strong>{zh ? '我的投入' : 'My workload'}</strong>
              <small>{zh ? '全部已纳入项目' : 'All included projects'}</small>
              <b>
                {week} / {data.limit * 5} h
              </b>
              <small>{last < today ? (zh ? '历史排期' : 'Past week') : (zh ? '剩余可排 ' : 'Available ') + spare + ' h'}</small>
            </div>
            {days.map((d, k) => {
              const h = loads.get(d) ?? 0,
                limit = capacity(d, data.limit);
              return (
                <div key={d} className="ps-day" data-today={d === today || undefined} data-weekend={k > 4 || undefined} data-active={target === d || undefined} data-over={h > limit || undefined}>
                  <span>{d === today ? (zh ? '今天' : 'Today') : zh ? '周' + '一二三四五六日'[k] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][k]}</span> <b>{Number(taskScheduleDate(d).slice(-2))}</b>
                  <small>{h || limit ? h + ' / ' + limit + ' h' : zh ? '休息' : 'Off'}</small>
                  <div>
                    <i style={{ width: Math.min(100, (h * 100) / (limit || 0.01)) + '%' }} />
                  </div>
                  <small>{h > limit ? (zh ? '超出 ' : 'Over ') + (h - limit) + ' h' : h && h === limit ? (zh ? '已排满' : 'Full') : ''}</small>
                </div>
              );
            })}
          </div>
          {Array.from(lanes, ([id, rows]) => (
            <section key={id}>
              <div className="ps-group ps-line">
                <button onClick={() => toggle(id)} aria-expanded={!hidden.has(id)}>
                  {hidden.has(id) ? <CaretRightIcon /> : <CaretDownIcon />}
                  <b>{rows[0].groupName}</b>
                  <small>{rows.length}</small>
                  <small className="ps-right">{rows.reduce((n, i) => n + sumHours(shown(i), first, last), 0)} h</small>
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
                    split = !!works[0].project;
                  return (
                    <div key={item.id}>
                      {row(item, works, split)}
                      {split && !hidden.has(item.id) && works.map((w) => row(item, [w], false))}
                    </div>
                  );
                })}
            </section>
          ))}
          {!counts && (
            <div className="ps-empty">
              {loading ? (zh ? '读取事项中…' : 'Loading…') : pending.length ? (zh ? '本周暂无排期，可从待安排中选择工作' : 'Choose a pending item to schedule') : zh ? '本周暂无匹配的排期' : 'No matching schedule this week'}
            </div>
          )}
        </div>
        {side && (
          <aside>
            <strong>
              {zh ? '待安排' : 'Pending'} · {pending.length}
            </strong>
            <small>{zh ? '拖到日期列，或点击安排时间' : 'Drop on a day or click to schedule'}</small>
            {pending.slice(0, pendingLimit).map(({ item, work }) => (
              <button
                className="ps-card"
                key={JSON.stringify([item.id, work.project])}
                draggable
                onClick={() => edit(item, work)}
                onDragStart={(e) => {
                  backlog.current = { item, work };
                  e.dataTransfer.setData('text/plain', item.code || item.title);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => {
                  backlog.current = null;
                  setTarget(null);
                }}
              >
                <small>
                  <TaskPlanTypeIcon kind={item.kind} /> {item.code} {item.priority}
                  {item.end != null && (
                    <span className="ps-right">
                      {dateLabel(item.end)} {zh ? '截止' : 'Due'}
                    </span>
                  )}
                </small>
                <b>
                  {work.project ? workName(work, projects, zh) + ' · ' : ''}
                  {item.title}
                </b>
                <small>{item.groupName}</small>
              </button>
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
        <span className="ps-right">{zh ? '拖两端改起止 · 拖中间平移 · 点击调工时' : 'Drag edges to resize · Drag to move · Click to edit hours'}</span>
      </div>
      {preview && (
        <div className="ps-toast" style={{ left: Math.min(window.innerWidth - 140, Math.max(140, preview.left)), top: Math.max(10, preview.top - 48) }} data-over={preview.warn || undefined}>
          {preview.label}
        </div>
      )}
      {message && !preview && (
        <div role="status" className="ps-toast">
          {message}
        </div>
      )}
      {dialog && (
        <PersonalScheduleDialog
          key={dialog.type}
          state={dialog}
          items={items}
          groups={groups}
          projects={projects}
          first={first}
          loads={loads}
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
