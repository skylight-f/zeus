import { useState } from 'react';
import { taskScheduleDay, type ZentaoInstanceRecord, type ZentaoLinkKind, type ZentaoPlanItem } from '@astra/shared';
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
};
export type Work = { project: string; hours: Record<number, number>; start?: number; end?: number };
export type Allocation = { item: ScheduleItem; work: Work[] };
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
    for (const w of work) {
      if (typeof w.project !== 'string' || !dictionary(w.hours) || Object.entries(w.hours).some(([day, h]) => !Number.isSafeInteger(Number(day)) || !Number.isFinite(h) || h <= 0 || h > 24)) throw Error();
      if (w.start != null || w.end != null) {
        if (!Number.isSafeInteger(w.start) || !Number.isSafeInteger(w.end) || w.start! > w.end!) throw Error();
      }
    }
  }
  return state;
}
export function usePersonalSchedule() {
  const [initial] = useState(() => {
    try {
      return { data: readSchedule(), error: false };
    } catch {
      return { data: empty(), error: true };
    }
  });
  const [history, setHistory] = useState([initial.data]);
  const [failed, setFailed] = useState(initial.error);
  const data = history.at(-1)!;
  function save(next: ScheduleData, undo = false) {
    if (initial.error) return false;
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
      setFailed(false);
      setHistory(undo ? history.slice(0, -1) : [...history.slice(-30), next]);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  }
  return { data, save, failed, canUndo: history.length > 1, undo: () => history.length > 1 && save(history.at(-2)!, true) };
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
/** 把已归属需求的会话所在项目补入计划拆分，保留既有工时与手动拆分。 */
export function syncRequirementScheduleSplits(data: ScheduleData, items: readonly ScheduleItem[], requirements: readonly { itemId: string; projectIds: readonly string[] }[]): ScheduleData | null {
  const byId = new Map(items.map((item) => [item.id, item]));
  let changed = false;
  const entries = { ...data.entries };
  for (const { itemId, projectIds } of requirements) {
    const item = byId.get(itemId);
    if (!item || !projectIds.length) continue;
    const work = entries[itemId]?.work ?? [{ project: '', hours: {} }];
    if (projectIds.every((project) => work.some((entry) => entry.project === project))) continue;
    const kept = work.filter((entry) => entry.project || entry.start != null || Object.keys(entry.hours).length > 0);
    const assigned = kept.filter((entry) => entry.project);
    const unassigned = kept.filter((entry) => !entry.project);
    const next = [...assigned];
    for (const project of projectIds) if (!next.some((entry) => entry.project === project)) next.push({ project, hours: {} });
    next.push(...unassigned);
    entries[itemId] = { item, work: next };
    changed = true;
  }
  return changed ? { ...data, entries } : null;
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
  const unknown = zh ? '项目待确认' : 'Unassigned project';
  const localKey = (i: PlanItem) => localScheduleItemId(i, identity);
  const localGroups = new Map(local.map((i) => [i.task.id, i.source ? identity.project(i.source.instanceId, i.source.projectId) : undefined]));
  for (const i of local) {
    const { source, task } = i;
    const id = localKey(i);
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
      codeProject: task.projectId,
      start: day(i.schedule?.startDate),
      end: day(i.schedule?.endDate),
      complete: task.managementStatus === completed,
    });
  }
  const stories = new Map(remote.filter((i) => i.kind === 'story').map((i) => [i.objectId, i]));
  for (const r of remote) {
    const id = identity.issue(instance, r.kind, r.objectId);
    const existing = result.get(id);
    const story = r.storyId ? stories.get(r.storyId) : undefined;
    const original = identity.project(instance, r.projectId || story?.projectId);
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
export function workFor(item: ScheduleItem, data: ScheduleData): Work[] {
  return data.entries[item.id]?.work ?? [{ project: '', hours: {} }];
}
export function span(work: Work[]) {
  const planned = work.filter((w) => w.start != null && w.end != null);
  if (!planned.length) return null;
  return { start: Math.min(...planned.map((w) => w.start!)), end: Math.max(...planned.map((w) => w.end!)) };
}
export function setHours(w: Work, day: number, value: number, from?: number): Work {
  const hours = { ...w.hours };
  if (from != null) delete hours[from];
  if (value) hours[day] = value;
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
