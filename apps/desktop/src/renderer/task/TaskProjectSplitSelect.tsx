import { useMemo } from 'react';
import type { ZentaoInstanceRecord } from '@astra/shared';
import { AstraSelect } from '../AstraSelect.js';
import type { TaskRecord } from '../features/tasks/taskContracts.js';
import { scheduleIdentity, scheduleItemForTask, sharedWork, splitProjectsFor, updateScheduleItemProjects, usePersonalSchedule, workFor, type ScheduleItem } from './personalScheduleModel.js';

interface TaskProjectSplitSelectProps {
  task: TaskRecord;
  projects: readonly { id: string; name: string }[];
  zentaoInstances: readonly ZentaoInstanceRecord[];
  language: 'zh-CN' | 'en-US';
  /** 计划页已有当前事项的排期投影，任务详情可从任务记录即时生成。 */
  item?: ScheduleItem;
  className?: string;
  triggerClassName?: string;
  ariaLabel?: string;
}

/** 项目字段与我的排期「管理拆分」共用同一份选择，列表与详情均可编辑。 */
export function TaskProjectSplitSelect(props: TaskProjectSplitSelectProps) {
  const schedule = usePersonalSchedule();
  const zh = props.language === 'zh-CN';
  const identity = useMemo(() => scheduleIdentity(props.zentaoInstances), [props.zentaoInstances]);
  const projectNames = useMemo(() => new Map(props.projects.map((project) => [project.id, project.name])), [props.projects]);
  const item = useMemo(() => props.item ?? scheduleItemForTask(props.task, identity, projectNames, zh), [props.item, props.task, identity, projectNames, zh]);
  const selected = splitProjectsFor(item, schedule.data);
  const work = workFor(item, schedule.data);
  const hasPlannedWork = (project: string) => work.some((entry) => entry.project === project && (entry.start != null || Object.keys(entry.hours).length > 0));
  const options = props.projects.map((project) => ({
    value: project.id,
    label: project.name,
    disabled: selected.includes(project.id) && hasPlannedWork(project.id),
  }));
  const sharedLabel = zh ? '跨端联调' : 'Integration';
  if (!options.some((option) => option.value === sharedWork)) options.push({ value: sharedWork, label: sharedLabel, disabled: selected.includes(sharedWork) && hasPlannedWork(sharedWork) });
  for (const project of selected) {
    if (options.some((option) => option.value === project) || project === sharedWork) continue;
    options.push({ value: project, label: zh ? `已移除项目 · ${project}` : `Removed project · ${project}`, disabled: hasPlannedWork(project) });
  }
  const label = selected.length > 0 ? selected.map((project) => (project === sharedWork ? sharedLabel : (projectNames.get(project) ?? project))).join(zh ? '、' : ', ') : zh ? '未拆分' : 'Unsplit';
  return (
    <AstraSelect
      ariaLabel={props.ariaLabel ?? (zh ? '拆分到代码项目' : 'Split by project')}
      className={props.className}
      triggerClassName={props.triggerClassName}
      size="compact"
      value={selected[0] ?? ''}
      selectedValues={selected}
      triggerLabel={label}
      options={options}
      searchPlaceholder={zh ? '搜索项目' : 'Search projects'}
      emptyLabel={zh ? '没有项目' : 'No projects'}
      onChange={(value) => {
        if (selected.includes(value) && hasPlannedWork(value)) return;
        const nextSelected = selected.includes(value) ? selected.filter((project) => project !== value) : [...selected, value];
        const next = updateScheduleItemProjects(schedule.data, item, nextSelected);
        if (next) schedule.save(next);
      }}
    />
  );
}
