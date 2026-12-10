export interface TaskSchedule {
  startDate: string;
  endDate: string;
}

const millisecondsPerDay = 86_400_000;

/** 排期按日历日存储，计算坐标时不受时区及夏令时影响。 */
export function taskScheduleDay(date: unknown): number | null {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date) || date.startsWith('0000')) return null;
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time / millisecondsPerDay : null;
}

export function taskScheduleDate(day: number): string {
  return new Date(day * millisecondsPerDay).toISOString().slice(0, 10);
}

export function normalizeTaskSchedule(value: unknown): TaskSchedule | null {
  if (!value || typeof value !== 'object' || !('startDate' in value) || !('endDate' in value)) return null;
  const { startDate, endDate } = value;
  const start = taskScheduleDay(startDate);
  const end = taskScheduleDay(endDate);
  return start === null || end === null || end < start ? null : { startDate: taskScheduleDate(start), endDate: taskScheduleDate(end) };
}
