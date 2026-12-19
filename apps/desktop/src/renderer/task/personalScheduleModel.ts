import { useSyncExternalStore } from 'react';
import { parseZentaoSourceLink, taskScheduleDay, type ZentaoInstanceRecord, type ZentaoLinkKind, type ZentaoPlanItem } from '@astra/shared';
import type { PlanItem, PlanKind } from './taskPlanModel.js';

export type Project = { id: string; name: string };
export type ScheduleItem = {
  id: string;
  title: string;
  code: string;
  kind: PlanKind;
  group: string;
  groupName: string;
  start?: number;
  end?: number;
  complete: boolean;
  priority: string;
  codeProject?: string;
  relatedProjects?: string[];
};
export type Work = { project: string; hours: Record<number, number>; start?: number; end?: number };
export type Allocation = { item: ScheduleItem; work: Work[]; manual?: boolean };
export type ScheduleData = { limit: number; ignored: Record<string, string>; entries: Record<string, Allocation> };
export const sharedWork = ':integration';
const key = 'astra:personal-schedule:v1';
const empty = (): ScheduleData => ({ limit: 8, ignored: {}, entries: {} });
const dictionary = (v: unknown) => v != null && typeof v === 'object' && !Array.isArray(v);
function readSchedule(): ScheduleData {
  const raw = window.localStorage.getItem(key);
  if (!raw) return empty();
  const state = JSON.parse(raw) as ScheduleData;
  if (!Number.isFinite(state.limit) || state.limit <= 0 || state.limit > 24 || !dictionary(state.entries) || !dictionary(state.ignored) || Object.values(state.ignored).some((name) => typeof name !== 'string')) throw Error();
  for (const [id, { item, work }] of Object.entries(state.entries)) {
    if (item.id !== id || ![item.title, item.code, item.group, item.groupName, item.priority].every((x) => typeof x === 'string') || !['requirement', 'task', 'defect'].includes(item.kind) || !Array.isArray(work) || !work.length)
      throw Error();
    if (new Set(work.map((w) => w.project)).size !== work.length) throw Error();
    if (item.relatedProjects != null && (!Array.isArray(item.relatedProjects) || item.relatedProjects.some((project) => typeof project !== 'string'))) throw Error();
    for (const w of work) {
      if (typeof w.project !== 'string' || !dictionary(w.hours) || Object.entries(w.hours).some(([day, h]) => !Number.isSafeInteger(Number(day)) || !Number.isFinite(h) || h <= 0 || h > 24)) throw Error();
      const days = Object.keys(w.hours).map(Number);
      if (days.length && w.start == null && w.end == null) {
        w.start = Math.min(...days);
        w.end = Math.max(...days);
      }
      if (w.start != null || w.end != null) {
        if (!Number.isSafeInteger(w.start) || !Number.isSafeInteger(w.end) || w.start! > w.end!) throw Error();
      }
    }
  }
  return state;
}
type ScheduleSnapshot = { data: ScheduleData; failed: boolean; canUndo: boolean };
let scheduleStore: { data: ScheduleData; history: ScheduleData[]; failed: boolean; initialFailed: boolean; snapshot: ScheduleSnapshot } | null = null;
const scheduleListeners = new Set<() => void>();
function ensureScheduleStore() {
  if (!scheduleStore) {
    try {
      const data = readSchedule();
      scheduleStore = { data, history: [data], failed: false, initialFailed: false, snapshot: { data, failed: false, canUndo: false } };
    } catch {
      const data = empty();
      scheduleStore = { data, history: [data], failed: true, initialFailed: true, snapshot: { data, failed: true, canUndo: false } };
    }
  }
  return scheduleStore;
}
function publishScheduleStore() {
  const store = ensureScheduleStore();
  store.snapshot = { data: store.data, failed: store.failed, canUndo: store.history.length > 1 };
  for (const listener of scheduleListeners) listener();
}
function savePersonalSchedule(next: ScheduleData): boolean {
  const store = ensureScheduleStore();
  if (store.initialFailed) return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
    store.failed = false;
    store.history = [...store.history.slice(-30), next];
    store.data = next;
    publishScheduleStore();
    return true;
  } catch {
    store.failed = true;
    publishScheduleStore();
    return false;
  }
}
function undoPersonalSchedule(): boolean {
  const store = ensureScheduleStore();
  if (store.initialFailed || store.history.length <= 1) return false;
  const previous = store.history[store.history.length - 2]!;
  try {
    window.localStorage.setItem(key, JSON.stringify(previous));
    store.failed = false;
    store.history = store.history.slice(0, -1);
    store.data = previous;
    publishScheduleStore();
    return true;
  } catch {
    store.failed = true;
    publishScheduleStore();
    return false;
  }
}
/** 计划页、事项清单和任务详情共用同一份本机拆分数据，任一入口编辑后同步刷新。 */
export function usePersonalSchedule() {
  const snapshot = useSyncExternalStore(
    (listener) => {
      scheduleListeners.add(listener);
      return () => scheduleListeners.delete(listener);
    },
    () => ensureScheduleStore().snapshot,
    () => ensureScheduleStore().snapshot,
  );
  return { data: snapshot.data, save: savePersonalSchedule, failed: snapshot.failed, canUndo: snapshot.canUndo, undo: undoPersonalSchedule };
}
export type ScheduleState = ReturnType<typeof usePersonalSchedule>;

// 禅道项目与代码项目分开标识。同一原单导入不同工作区后仍共用一份排期。
export function scheduleIdentity(instances: readonly ZentaoInstanceRecord[]) {
  const accounts = new Map(instances.map((v) => [v.id, JSON.stringify([v.id, v.host, v.basePath, v.account])]));
  const prefix = (id: string) => 'zt:' + (accounts.get(id) ?? JSON.stringify([id])) + ':';
  return {
    prefix,
    issue: (instance: string, kind: string, id: string) => prefix(instance) + kind + ':' + id,
    project: (instance: string, id?: string) => (id && id !== '0' ? prefix(instance) + 'project:' + id : 'unknown'),
    accounts,
  };
}
type Identity = ReturnType<typeof scheduleIdentity>;
/** 本地事项在排期数据中的稳定键，供归属需求后的项目拆分同步复用。 */
export function localScheduleItemId(item: PlanItem, identity: Identity): string {
  return item.source ? identity.issue(item.source.instanceId, item.source.kind, item.source.objectId) : 'local:' + item.task.id;
}
function taskSourceLink(task: Pick<PlanItem['task'], 'sourceContextJson'>) {
  if (!task.sourceContextJson) return null;
  try {
    const context: unknown = JSON.parse(task.sourceContextJson);
    if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
    return parseZentaoSourceLink((context as Record<string, unknown>).zentao);
  } catch {
    return null;
  }
}
export function scheduleItemIdForTask(task: Pick<PlanItem['task'], 'id' | 'sourceContextJson'>, identity: Identity): string {
  const source = taskSourceLink(task);
  return source ? identity.issue(source.instanceId, source.kind, source.objectId) : 'local:' + task.id;
}
/** 从任务记录还原计划页使用的拆分项，供任务详情等独立入口编辑同一份排期。 */
export function scheduleItemForTask(task: PlanItem['task'], identity: Identity, projectNames: ReadonlyMap<string, string>, zh: boolean): ScheduleItem {
  const source = taskSourceLink(task);
  const id = scheduleItemIdForTask(task, identity);
  const sourceProject = source ? identity.project(source.instanceId, source.projectId) : '';
  const group = sourceProject || 'astra:' + task.projectId;
  const groupName =
    group === 'unknown'
      ? zh
        ? '未关联禅道项目'
        : 'No linked ZenTao project'
      : group.startsWith('astra:')
        ? (projectNames.get(task.projectId) ?? (zh ? '未命名项目' : 'Unnamed project'))
        : zh
          ? '禅道 #' + group.split(':').at(-1)
          : 'ZenTao #' + group.split(':').at(-1);
  const kind: PlanKind = task.taskType === 'defect' ? 'defect' : task.taskType === 'requirement' ? 'requirement' : source?.kind === 'bug' ? 'defect' : source?.kind === 'story' ? 'requirement' : 'task';
  const day = (date?: string) => (date ? (taskScheduleDay(date) ?? undefined) : undefined);
  return {
    id,
    title: task.title,
    kind,
    code: source ? '#' + source.objectId : task.taskCode || '',
    priority: task.priority?.toUpperCase() ?? '',
    group,
    groupName,
    codeProject: task.projectId,
    start: day(task.schedule?.startDate),
    end: day(task.schedule?.endDate),
    complete: task.status === 'completed',
  };
}
/** 会话只提供默认拆分，打开页面不写入本地数据，手动选择后以用户决定为准。 */
export function workFor(item: ScheduleItem, data: ScheduleData): Work[] {
  const saved = data.entries[item.id];
  const rows = saved?.work ?? [];
  const assigned = rows.filter((w) => w.project);
  const projects = new Set(assigned.map((w) => w.project));
  if (!saved?.manual) {
    if (!projects.size && item.codeProject) projects.add(item.codeProject);
    for (const id of item.relatedProjects ?? []) projects.add(id);
  }
  const work = [...projects].map((project) => assigned.find((w) => w.project === project) ?? { project, hours: {} });
  const original = rows.find((w) => !w.project);
  if (!work.length) return [original ?? { project: '', hours: {} }];
  if (original && hasPlannedWork(original)) {
    // 旧数据仅在唯一代码项目没有独立投入时继承，其他情况等待显式归属。
    if (work.length === 1 && work[0].project !== sharedWork && !hasPlannedWork(work[0])) return [{ ...original, project: work[0].project }];
    work.push(original);
  }
  return work;
}
export function splitProjectsFor(item: ScheduleItem, data: ScheduleData): string[] {
  return workFor(item, data)
    .map((w) => w.project)
    .filter(Boolean);
}
export function hasPlannedWork(work: Work): boolean {
  return work.start != null || Object.keys(work.hours).length > 0;
}
export function pendingWork(item: ScheduleItem, rows: Work[]) {
  return item.complete ? [] : rows.filter((w) => !hasPlannedWork(w));
}
export function scheduleGroupName(item: ScheduleItem, zh: boolean) {
  if (item.group === 'unknown') return zh ? '未关联禅道项目' : 'No linked ZenTao project';
  if (item.group.startsWith('astra:')) return (zh ? '来源项目 · ' : 'Source project · ') + item.groupName;
  if (/^(禅道|ZenTao) #/.test(item.groupName)) return item.groupName;
  return (zh ? '禅道项目 · ' : 'ZenTao project · ') + item.groupName;
}
/** 调整已有归属时保留日期范围，同日投入累加。超出单日上限时拒绝整次写入。 */
function combineWork(target: Work, original: Work): Work {
  const hours = { ...target.hours };
  for (const [day, value] of Object.entries(original.hours)) hours[+day] = (hours[+day] ?? 0) + value;
  return { project: target.project, hours, ...span([target, original]) };
}
export function validHours(rows: Work[]) {
  return rows.every((w) => Object.values(w.hours).every((h) => Number.isFinite(h) && h > 0 && h <= 24));
}
export function updateScheduleItemProjects(data: ScheduleData, item: ScheduleItem, projectIds: readonly string[], destination?: string): ScheduleData | null {
  const work = workFor(item, data);
  const wanted = new Set(projectIds.filter(Boolean));
  for (const w of work) if (w.project && hasPlannedWork(w)) wanted.add(w.project);
  const next: Work[] = [...wanted].map((project) => work.find((w) => w.project === project) ?? { project, hours: {} });
  const active = work.find((w) => !w.project && hasPlannedWork(w));
  if (active) {
    const target = next.findIndex((w) => w.project === destination || (!destination && next.length === 1 && w.project !== sharedWork && !hasPlannedWork(w)));
    if (target < 0) next.push(active);
    else next[target] = combineWork(next[target], active);
  }
  if (!validHours(next)) return null;
  if (!next.length) next.push({ project: '', hours: {} });
  return { ...data, entries: { ...data.entries, [item.id]: { item, work: next, manual: true } } };
}
export function buildScheduleItems(
  local: readonly PlanItem[],
  remote: readonly ZentaoPlanItem[],
  identity: Identity,
  instance: string,
  names: Map<string, string>,
  directory: Map<string, string>,
  completed: string,
  data: ScheduleData,
  zh: boolean,
  confirmedKinds: Readonly<Record<ZentaoLinkKind, boolean>>,
) {
  const result = new Map<string, ScheduleItem>();
  const day = (date?: string) => (date ? (taskScheduleDay(date) ?? undefined) : undefined);
  const unknown = zh ? '未关联禅道项目' : 'No linked ZenTao project';
  const localKey = (i: PlanItem) => localScheduleItemId(i, identity);
  const localGroups = new Map(local.map((i) => [i.task.id, i.source ? identity.project(i.source.instanceId, i.source.projectId) : undefined]));
  for (const i of local) {
    const { source, task } = i;
    const id = localKey(i);
    const previous = result.get(id);
    let group = localGroups.get(task.id);
    if (!group || group === 'unknown') group = (i.requirementId && localGroups.get(i.requirementId)) || data.entries[id]?.item.group || group || 'astra:' + task.projectId;
    const groupName =
      directory.get(group) ??
      (group.startsWith('astra:') ? names.get(task.projectId) : undefined) ??
      (data.entries[id]?.item.group === group ? data.entries[id]?.item.groupName : undefined) ??
      (group === 'unknown' ? unknown : (zh ? '禅道 #' : 'ZenTao #') + group.split(':').at(-1));
    result.set(id, {
      id,
      title: task.title,
      kind: i.kind,
      code: source ? '#' + source.objectId : task.taskCode || '',
      priority: task.priority?.toUpperCase() ?? '',
      group,
      groupName,
      codeProject: previous?.codeProject ?? task.projectId,
      relatedProjects: previous ? [...new Set([...(previous.relatedProjects ?? []), task.projectId])] : [],
      start: day(i.schedule?.startDate),
      end: day(i.schedule?.endDate),
      complete: (previous?.complete ?? true) && task.managementStatus === completed,
    });
  }
  const stories = new Map(remote.filter((i) => i.kind === 'story').map((i) => [i.objectId, i]));
  for (const r of remote) {
    const id = identity.issue(instance, r.kind, r.objectId);
    const existing = result.get(id);
    const story = r.storyId ? stories.get(r.storyId) : undefined;
    const original = identity.project(instance, r.projectId && r.projectId !== '0' ? r.projectId : story?.projectId);
    const saved = data.entries[id]?.item;
    const group = original === 'unknown' ? (existing?.group ?? saved?.group ?? original) : original;
    const groupName =
      group === 'unknown' ? unknown : directory.get(group) || r.projectName || story?.projectName || (existing?.group === group && existing.groupName) || (saved?.group === group && saved.groupName) || 'ZenTao #' + group.split(':').at(-1);
    result.set(id, {
      ...existing,
      id,
      group,
      groupName,
      code: '#' + r.objectId,
      kind: r.kind === 'story' ? 'requirement' : r.kind === 'bug' ? 'defect' : 'task',
      title: existing?.title ?? r.title,
      priority: existing?.priority || r.priority,
      start: day(r.startDate ?? r.schedule?.startDate) ?? existing?.start,
      end: day(r.deadline ?? r.schedule?.endDate) ?? existing?.end,
      complete: ['closed', 'done', 'cancel', 'resolved'].includes(r.status) || Boolean(existing?.complete),
    });
  }
  // 远端成功返回且完整时，缺失的远端事项不再回填；读取失败、未完成或被截断时保留本地已安排记录。
  for (const { item } of Object.values(data.entries)) {
    if (result.has(item.id) || !item.id.startsWith(identity.prefix(instance))) continue;
    const remoteKind: ZentaoLinkKind = item.kind === 'requirement' ? 'story' : item.kind === 'defect' ? 'bug' : 'task';
    if (confirmedKinds[remoteKind]) continue;
    result.set(item.id, item);
  }
  return [...result.values()];
}
export function span(work: Work[]) {
  const planned = work.filter((w) => w.start != null && w.end != null);
  if (!planned.length) return null;
  return { start: Math.min(...planned.map((w) => w.start!)), end: Math.max(...planned.map((w) => w.end!)) };
}
export function setHours(w: Work, day: number, value: number, from?: number): Work {
  const hours = { ...w.hours };
  if (from != null) delete hours[from];
  if (value) hours[day] = (hours[day] ?? 0) + value;
  const days = Object.keys(hours).map(Number);
  const start = days.length ? Math.min(...days) : undefined,
    end = days.length ? Math.max(...days) : undefined;
  return { project: w.project, hours, start: start != null && w.start != null && from !== w.start ? Math.min(start, w.start) : start, end: end != null && w.end != null && from !== w.end ? Math.max(end, w.end) : end };
}
export type Adjustment = 'start' | 'end' | 'move';
// 拉长不增加工时，缩短时仅移动越界投入。汇总条调整时不平摊或重复计算子项工时。
export function adjust(work: Work[], which: Adjustment, delta: number) {
  const range = span(work);
  if (!delta || !range) return work;
  const start = Math.min(range.start + delta, range.end),
    end = Math.max(range.end + delta, range.start);
  return work.map((w) => {
    if (w.start == null || w.end == null) return w;
    if (which === 'move') return { ...w, start: w.start + delta, end: w.end + delta, hours: Object.fromEntries(Object.entries(w.hours).map(([key, h]) => [+key + delta, h])) };
    const a = which === 'start' ? (w.start === range.start ? start : Math.max(start, w.start)) : Math.min(end, w.start);
    const b = which === 'end' ? (w.end === range.end ? end : Math.min(end, w.end)) : Math.max(start, w.end);
    if (a === w.start && b === w.end) return w;
    const hours: Record<number, number> = {};
    for (const [key, h] of Object.entries(w.hours)) {
      const day = Math.max(a, Math.min(+key, b));
      hours[day] = (hours[day] ?? 0) + h;
    }
    return { ...w, start: a, end: b, hours };
  });
}
