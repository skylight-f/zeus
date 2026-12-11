import { useEffect, useMemo, useState } from 'react';
import type { TaskRecord } from '../features/tasks/taskContracts.js';

/** 计划与日历使用同一批项目任务，并优先呈现工作台已收到的更新。 */
export function usePlanTasks(projectIds: string, loadTasks: ((projectId: string) => Promise<TaskRecord[]>) | undefined, knownTasks: readonly TaskRecord[]) {
  const [revision, setRevision] = useState(0);
  const key = projectIds + ':' + revision;
  const [loaded, setLoaded] = useState<{ key: string; tasks: TaskRecord[]; failed: number } | null>(null);
  useEffect(() => {
    if (!projectIds || !loadTasks) return;
    let current = true;
    void Promise.allSettled(projectIds.split('\n').map((projectId) => loadTasks(projectId))).then((results) => {
      if (!current) return;
      setLoaded({ key, tasks: results.flatMap((result) => (result.status === 'fulfilled' ? result.value : [])), failed: results.filter((result) => result.status === 'rejected').length });
    });
    return () => {
      current = false;
    };
  }, [key, loadTasks, projectIds]);

  const tasks = useMemo(() => {
    const allowed = new Set(projectIds.split('\n'));
    const rows = new Map(loaded?.tasks.filter((task) => allowed.has(task.projectId)).map((task) => [task.id, task]));
    for (const task of knownTasks) {
      if (!allowed.has(task.projectId)) continue;
      const previous = rows.get(task.id);
      if (!previous || (task.updatedAt ?? '') >= (previous.updatedAt ?? '')) rows.set(task.id, { ...previous, ...task });
    }
    return [...rows.values()];
  }, [knownTasks, loaded, projectIds]);

  return { tasks, loading: Boolean(loadTasks && projectIds && loaded?.key !== key), failed: loaded?.key === key ? loaded.failed : 0, reload: () => setRevision((value) => value + 1) };
}
