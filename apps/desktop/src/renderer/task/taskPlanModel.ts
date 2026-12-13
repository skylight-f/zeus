import { parseZentaoSourceLink, taskScheduleDate, taskScheduleDay, type TaskSchedule } from '@astra/shared';
import type { TaskRecord } from '../features/tasks/taskContracts.js';
import { readSourceContext } from './ZentaoSyncModal.js';

export type PlanKind = 'requirement' | 'task' | 'defect';
export type PlanScale = 'week' | 'month';
export type PlanDay = { date: string; weekend: boolean };
export type PlanItem = {
  task: TaskRecord;
  kind: PlanKind;
  source: ReturnType<typeof parseZentaoSourceLink>;
  fromZentao: boolean;
  requirementId: string | null;
  schedule: TaskSchedule | null;
};

export function buildPlanItems(tasks: readonly TaskRecord[]): PlanItem[] {
  const items: PlanItem[] = tasks.map((task) => {
    const context = readSourceContext(task.sourceContextJson);
    const source = parseZentaoSourceLink(context.zentao);
    const fromZentao = context.type === 'zentao' || (task.taskType === 'requirement' && source?.kind === 'story');
    const localKind = task.taskType === 'defect' || task.taskType === 'requirement' ? task.taskType : 'task';
    const kind = fromZentao && source ? (source.kind === 'bug' ? 'defect' : source.kind === 'story' ? 'requirement' : 'task') : localKind;
    return { task, kind, source, fromZentao, requirementId: null, schedule: task.schedule ?? null };
  });
  const byId = new Map(items.map((item) => [item.task.id, item]));
  const ranges = new Map<string, TaskSchedule>();
  for (const item of items) {
    const seen = new Set([item.task.id]);
    let parentId = item.task.parentTaskId;
    while (parentId && !seen.has(parentId)) {
      const parent = byId.get(parentId);
      if (!parent || parent.task.projectId !== item.task.projectId) break;
      seen.add(parentId);
      if (parent.kind === 'requirement') {
        item.requirementId ??= parentId;
        if (item.schedule) {
          const range = ranges.get(parentId);
          const { startDate, endDate } = item.schedule;
          ranges.set(parentId, {
            startDate: range && range.startDate < startDate ? range.startDate : startDate,
            endDate: range && range.endDate > endDate ? range.endDate : endDate,
          });
        }
      }
      parentId = parent.task.parentTaskId;
    }
  }
  for (const item of items) item.schedule ??= ranges.get(item.task.id) ?? null;
  return items;
}

function calendarDate(date: string): Date {
  return new Date(date + 'T00:00:00Z');
}

/** 本地的今天用于选中日，跨日和跨月计算都使用 UTC 日历。 */
export function todayForPlan(): string {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

export function planPeriod(anchor: string, scale: PlanScale, step: -1 | 0 | 1 = 0) {
  const date = calendarDate(anchor);
  if (scale === 'month') date.setUTCMonth(date.getUTCMonth() + step, 1);
  else date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7) + step * 7);
  const first = taskScheduleDay(date.toISOString().slice(0, 10))!;
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const length = scale === 'week' ? 7 : taskScheduleDay(end.toISOString().slice(0, 10))! - first;
  return { scale, first, length, focus: step ? first : taskScheduleDay(anchor)! };
}

export function planDays(first: number, length: number): PlanDay[] {
  return Array.from({ length }, (_, index) => {
    const day = taskScheduleDate(first + index);
    const weekday = calendarDate(day).getUTCDay();
    return { date: day, weekend: weekday === 0 || weekday === 6 };
  });
}

export function formatPlanDate(date: string, language: 'zh-CN' | 'en-US', includeWeekday = false): string {
  return new Intl.DateTimeFormat(language, includeWeekday ? { day: '2-digit', weekday: 'short', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(calendarDate(date));
}

export function formatPlanRange(schedule: TaskSchedule, language: 'zh-CN' | 'en-US', includeYear = false): string {
  if (includeYear) {
    const formatter = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
    return formatter.formatRange(calendarDate(schedule.startDate), calendarDate(schedule.endDate));
  }
  const start = formatPlanDate(schedule.startDate, language);
  return schedule.startDate === schedule.endDate ? start : start + ' – ' + formatPlanDate(schedule.endDate, language);
}
