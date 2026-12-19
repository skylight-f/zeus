import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { todayForPlan } from './taskPlanModel.js';
import { taskScheduleDay, taskScheduleDate } from '@astra/shared';
import {
  updateScheduleItemProjects,
  scheduleGroupName,
  pendingWork,
  hasPlannedWork,
  validHours,
  setHours,
  sharedWork,
  splitProjectsFor,
  workFor,
  type Project,
  type ScheduleData,
  type ScheduleItem,
  type Work,
} from './personalScheduleModel.js';

export type DialogState = { type: 'edit'; item: ScheduleItem; work: Work; day: number } | { type: 'split'; item: ScheduleItem } | { type: 'scope'; exclude?: string } | { type: 'confirm'; message: string; apply: () => void };

type Common = { zh: boolean; close: () => void };
function Panel({ title, zh, children, close, submit, disabled = false, action }: Common & { title: string; children: ReactNode; submit: () => void; disabled?: boolean; action?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className="ps-modal"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>{title}</h2>
        {children}
        <footer>
          <button type="button" onClick={close}>
            {zh ? '取消' : 'Cancel'}
          </button>
          <button type="submit" className="ps-primary" disabled={disabled}>
            {action ?? (zh ? '保存' : 'Save')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
type Props = Common & {
  state: DialogState;
  data: ScheduleData;
  items: ScheduleItem[];
  projects: readonly Project[];
  groups: Map<string, string>;
  save: (data: ScheduleData) => void;
  change: (item: ScheduleItem, work: Work[]) => void;
  split: (item: ScheduleItem) => void;
};
export function workName(work: Work, projects: readonly Project[], zh: boolean) {
  if (work.project === sharedWork) return zh ? '跨端联调' : 'Integration';
  return projects.find((p) => p.id === work.project)?.name ?? (work.project ? (zh ? '已移除的代码项目' : 'Removed project') : zh ? '未指定项目' : 'No project');
}
export function PersonalScheduleDialog(p: Props) {
  const { state, data, save, close, zh, items, groups, projects, change } = p;
  const [date, setDate] = useState(() => (state.type === 'edit' ? taskScheduleDate(state.day) : ''));
  const [query, setQuery] = useState('');
  const [onlyIgnored, setOnlyIgnored] = useState(false);
  const [draft, setDraft] = useState(() => ({ ...data.ignored, ...(state.type === 'scope' && state.exclude ? { [state.exclude]: groups.get(state.exclude)! } : {}) }));
  const [selected, setSelected] = useState(() => (state.type === 'split' ? splitProjectsFor(state.item, data) : []));
  const [hours, setInputHours] = useState(() => String(state.type === 'edit' ? (state.work.hours[state.day] ?? 1) : 1));
  const [destination, setDestination] = useState('');
  const common = { zh, close };
  if (state.type === 'confirm')
    return (
      <Panel {...common} title={zh ? '确认调整排期' : 'Confirm change'} submit={state.apply} action={zh ? '确认调整' : 'Confirm'}>
        <p className="ps-warn">{state.message}</p>
      </Panel>
    );
  if (state.type === 'scope') {
    const counts = new Map<string, { items: number; pending: number }>();
    for (const item of items) {
      const stat = counts.get(item.group) ?? { items: 0, pending: 0 };
      const work = workFor(item, data);
      stat.items++;
      stat.pending += pendingWork(item, work).length;
      counts.set(item.group, stat);
    }
    const stats = (ignored: Record<string, string>) => Array.from(counts).reduce((n, [id, s]) => (ignored[id] ? n : { items: n.items + s.items, pending: n.pending + s.pending }), { items: 0, pending: 0 });
    const before = stats(data.ignored),
      after = stats(draft);
    const rows = Array.from(groups).filter(([key, name]) => (!onlyIgnored || draft[key]) && name.toLowerCase().includes(query.trim().toLowerCase()));
    const changed = Array.from(groups.keys()).some((key) => !!data.ignored[key] !== !!draft[key]);
    return (
      <Panel {...common} title={zh ? '我的排期范围' : 'Schedule scope'} disabled={!changed} submit={() => save({ ...data, ignored: draft })}>
        <p>{zh ? '忽略整个禅道项目及其各端工作。仅影响我的视图，保留已安排的工时，不改变禅道指派。' : 'Hide a ZenTao project across all workspaces. Hours and assignments are preserved.'}</p>
        <div className="ps-line">
          <input type="search" aria-label={zh ? '搜索禅道项目' : 'Find project'} placeholder={zh ? '搜索禅道项目' : 'Find project'} value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="button" aria-pressed={onlyIgnored} onClick={() => setOnlyIgnored(!onlyIgnored)}>
            {zh ? '已忽略' : 'Ignored'} {Object.keys(draft).length}
          </button>
        </div>
        <section className="ps-choices">
          {rows.map(([id, name]) => {
            const s = counts.get(id);
            return (
              <div className="ps-line" key={id}>
                <div>
                  <strong>{name}</strong>
                  <small>
                    {zh ? '当前数据' : 'Current selection'} · {s?.items ?? 0} {zh ? '项' : 'items'} · {zh ? '待安排' : 'Pending'} {s?.pending ?? 0}
                  </small>
                </div>
                <button
                  type="button"
                  className="ps-right"
                  aria-pressed={!!draft[id]}
                  onClick={() => {
                    const next = { ...draft };
                    if (next[id]) delete next[id];
                    else next[id] = name;
                    setDraft(next);
                  }}
                >
                  {draft[id] ? (zh ? '恢复' : 'Restore') : zh ? '忽略' : 'Ignore'}
                </button>
              </div>
            );
          })}
          {!rows.length && <p>{zh ? '没有匹配的禅道项目' : 'No matching ZenTao projects'}</p>}
        </section>
        <p role="status">
          {zh ? '范围内事项' : 'Items in scope'} {before.items} → {after.items} · {zh ? '待安排' : 'Pending'} {before.pending} → {after.pending}
        </p>
        <small>{zh ? '对所有周次生效。项目未确认的事项单独保留。' : 'Applies to all weeks. Items without a known project remain visible.'}</small>
      </Panel>
    );
  }
  const { item } = state;
  const all = workFor(item, data);
  const heading = item.code + ' ' + item.title;
  if (state.type === 'split') {
    const active = all.find((w) => !w.project && hasPlannedWork(w));
    const choices = new Map(projects.map((project) => [project.id, project.name]));
    for (const w of all) if (w.project && !choices.has(w.project)) choices.set(w.project, workName(w, projects, zh));
    choices.set(sharedWork, zh ? '跨端联调（共享工时）' : 'Integration (shared)');
    const target = selected.length === 1 ? selected[0] : destination;
    const valid = !active || !selected.length || selected.includes(target);
    const next = valid ? updateScheduleItemProjects(data, item, selected, target) : null;
    return (
      <Panel
        {...common}
        title={zh ? '分配到代码项目' : 'Assign to code projects'}
        disabled={!next}
        submit={() => {
          if (next) save(next);
        }}
      >
        <strong>{heading}</strong>
        <p>{zh ? '分别安排各端开发时间，联调只计一次。移除项目之前，请先移除对应工时。' : 'Schedule each project separately. Count integration once. Remove allocated hours before removing a project.'}</p>
        <section className="ps-choices">
          {Array.from(choices).map(([id, name]) => {
            const planned = all.find((w) => w.project === id && hasPlannedWork(w));
            return (
              <label key={id} className="ps-line">
                <input type="checkbox" disabled={!!planned} checked={selected.includes(id)} onChange={(e) => setSelected(e.target.checked ? [...selected, id] : selected.filter((x) => x !== id))} />
                {name}
                {planned && <small className="ps-right">{zh ? '已安排' : 'Scheduled'}</small>}
              </label>
            );
          })}
        </section>
        {active && selected.length > 0 && <p>{zh ? '未指定项目的排期将合并到所选工作，同日工时累加。' : 'Unassigned dates and hours will be added to the selected work.'}</p>}
        {valid && !next && <p className="ps-warn">{zh ? '合并后单日超过 24 小时，请先调整工时。' : 'Merged hours exceed 24 in a day.'}</p>}
        {active && selected.length > 1 && (
          <label>
            {zh ? '原有工时保留在' : 'Assign existing hours to'}
            <select required value={selected.includes(destination) ? destination : ''} onChange={(e) => setDestination(e.target.value)}>
              <option value="">{zh ? '选择一项工作' : 'Choose work'}</option>
              {selected.map((k) => (
                <option key={k} value={k}>
                  {choices.get(k)}
                </option>
              ))}
            </select>
          </label>
        )}
      </Panel>
    );
  }
  const { day } = state;
  const work = all.find((w) => w.project === state.work.project);
  if (!work)
    return (
      <Panel {...common} title={zh ? '项目分配已变化' : 'Assignment changed'} submit={close} action={zh ? '关闭' : 'Close'}>
        <p>{zh ? '请重新打开排期。' : 'Reopen to edit.'}</p>
      </Panel>
    );
  const target = taskScheduleDay(date);
  const existing = work.hours[day];
  const next = target == null ? [] : all.map((w) => (w === work ? setHours(w, target, Number(hours), day) : w));
  const valid = target != null && Number(hours) > 0 && validHours(next);
  return (
    <Panel
      {...common}
      title={zh ? '个人排期' : 'Schedule work'}
      disabled={!valid}
      submit={() => {
        if (valid) change(item, next);
      }}
    >
      <strong>{heading}</strong>
      <div className="ps-line">
        <small>
          {scheduleGroupName(item, zh)} · {workName(work, projects, zh)}
        </small>
        <button type="button" onClick={() => p.split(item)}>
          {zh ? '分配项目' : 'Assign'}
        </button>
      </div>
      <label>
        {zh ? '工作日期' : 'Date'}
        <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <div className="ps-line ps-presets">
        {([0, 1] as const).map((delta) => {
          const value = taskScheduleDate(taskScheduleDay(todayForPlan())! + delta);
          return (
            <button key={delta} type="button" aria-pressed={value === date} onClick={() => setDate(value)}>
              {delta ? (zh ? '明天' : 'Tomorrow') : zh ? '今天' : 'Today'}
            </button>
          );
        })}
        {item.end != null && (
          <button type="button" onClick={() => setDate(taskScheduleDate(item.end!))}>
            {zh ? '截止日' : 'Due date'}
          </button>
        )}
      </div>
      <label>
        {zh ? '投入工时' : 'Hours'}
        <input type="number" required min="0" max="24" step="any" value={hours} onChange={(e) => setInputHours(e.target.value)} />
      </label>
      <div className="ps-line ps-presets">
        {[1, 2, 4, 8].map((h) => (
          <button type="button" key={h} aria-pressed={Number(hours) === h} onClick={() => setInputHours(String(h))}>
            {h}h
          </button>
        ))}
      </div>
      {target != null && target !== day && work.hours[target] != null && <small>{zh ? '所选日期已有工时，保存时将合并。' : 'Hours will be added to existing work on this date.'}</small>}
      {target != null && Number(hours) > 0 && !valid && <p className="ps-warn">{zh ? '合并后单日超过 24 小时，请选择其他日期。' : 'More than 24 hours. Choose another date.'}</p>}
      {existing != null && (
        <button
          type="button"
          className="ps-warn"
          onClick={() =>
            change(
              item,
              all.map((w) => (w === work ? setHours(w, day, 0, day) : w)),
            )
          }
        >
          {zh ? '移除此日安排' : 'Remove this day'}
        </button>
      )}
      <small>{zh ? '仅保存在本机，不修改禅道或项目原始排期。' : 'Saved locally. Original dates are unchanged.'}</small>
    </Panel>
  );
}
