import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { taskScheduleDay, taskScheduleDate } from '@astra/shared';
import { setHours, sharedWork, workFor, type Project, type ScheduleData, type ScheduleItem, type Work } from './personalScheduleModel.js';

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
  return projects.find((p) => p.id === work.project)?.name ?? (work.project ? (zh ? '已移除的代码项目' : 'Removed project') : zh ? '未拆分' : 'Unsplit');
}
export function PersonalScheduleDialog(p: Props) {
  const { state, data, save, close, zh, items, groups, projects, change } = p;
  const [date, setDate] = useState(() => (state.type === 'edit' ? taskScheduleDate(state.day) : ''));
  const [query, setQuery] = useState('');
  const [onlyIgnored, setOnlyIgnored] = useState(false);
  const [draft, setDraft] = useState(() => ({ ...data.ignored, ...(state.type === 'scope' && state.exclude ? { [state.exclude]: groups.get(state.exclude)! } : {}) }));
  const [selected, setSelected] = useState(() =>
    state.type === 'split'
      ? workFor(state.item, data)
          .map((w) => w.project)
          .filter(Boolean)
      : [],
  );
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
      stat.pending += item.complete ? 0 : work.filter((w) => w.start == null).length;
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
          {zh ? '本周事项' : 'This week'} {before.items} → {after.items} · {zh ? '待安排' : 'Pending'} {before.pending} → {after.pending}
        </p>
        <small>{zh ? '对所有周次生效。项目未确认的事项单独保留。' : 'Applies to all weeks. Items without a known project remain visible.'}</small>
      </Panel>
    );
  }
  const { item } = state;
  const all = workFor(item, data);
  const heading = item.code + ' ' + item.title;
  if (state.type === 'split') {
    const active = all.find((w) => !w.project && w.start != null);
    const choices = new Map(projects.map((project) => [project.id, project.name]));
    for (const w of all) if (w.project && !choices.has(w.project)) choices.set(w.project, workName(w, projects, zh));
    choices.set(sharedWork, zh ? '跨端联调（共享工时）' : 'Integration (shared)');
    const target = selected.length === 1 ? selected[0] : destination;
    const valid = !active || !selected.length || selected.includes(target);
    return (
      <Panel
        {...common}
        title={zh ? '拆分到代码项目' : 'Split by project'}
        disabled={!valid}
        submit={() => {
          const next = selected.map((project) => all.find((w) => w.project === project) ?? (active && target === project ? { ...active, project } : { project, hours: {} }));
          change(item, next.length ? next : [active ?? { project: '', hours: {} }]);
        }}
      >
        <strong>{heading}</strong>
        <p>{zh ? '分别安排各端开发时间，联调只计一次。移除项目之前，请先移除对应工时。' : 'Schedule each project separately. Count integration once. Remove allocated hours before removing a project.'}</p>
        <section className="ps-choices">
          {Array.from(choices).map(([id, name]) => {
            const planned = all.find((w) => w.project === id && w.start != null);
            return (
              <label key={id} className="ps-line">
                <input type="checkbox" disabled={!!planned} checked={selected.includes(id)} onChange={(e) => setSelected(e.target.checked ? [...selected, id] : selected.filter((x) => x !== id))} />
                {name}
                {planned && <small className="ps-right">{zh ? '已安排' : 'Scheduled'}</small>}
              </label>
            );
          })}
        </section>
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
  const { work, day } = state;
  const target = taskScheduleDay(date);
  const existing = work.hours[day];
  const update = (n: number) => {
    if (target != null)
      change(
        item,
        all.map((w) => (w.project === work.project ? setHours(w, target, n, day) : w)),
      );
  };
  return (
    <Panel {...common} title={zh ? '个人排期' : 'Schedule work'} disabled={target == null} submit={() => update(1)}>
      <strong>{heading}</strong>
      <div className="ps-line">
        <small>
          {item.groupName} · {workName(work, projects, zh)}
        </small>
        <button type="button" onClick={() => p.split(item)}>
          {zh ? '管理拆分' : 'Split'}
        </button>
      </div>
      <label>
        {zh ? '工作日期' : 'Date'}
        <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      {existing != null && (
        <button type="button" className="ps-warn" onClick={() => update(0)}>
          {zh ? '移除此日安排' : 'Remove this day'}
        </button>
      )}
      <small>{zh ? '仅保存在本机，不修改禅道或项目原始排期。' : 'Saved locally. Original dates are unchanged.'}</small>
    </Panel>
  );
}
