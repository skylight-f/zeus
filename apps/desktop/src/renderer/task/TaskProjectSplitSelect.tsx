import { useMemo } from 'react';
import type { ZentaoInstanceRecord } from '@astra/shared';
import { AstraSelect } from '../AstraSelect.js';
import type { TaskRecord } from '../features/tasks/taskContracts.js';
import { hasPlannedWork, scheduleIdentity, scheduleItemForTask, sharedWork, splitProjectsFor, updateScheduleItemProjects, usePersonalSchedule, workFor, type ScheduleItem } from './personalScheduleModel.js';

interface TaskProjectSplitSelectProps {
  task: TaskRecord;
  projects: readonly { id: string; name: string }[];
  zentaoInstances: readonly ZentaoInstanceRecord[];
  language: 'zh-CN' | 'en-US';
  /** 计划页已有当前事项的排期投影，任务详情可从任务记录即时生成。 */
  item?: ScheduleItem;
  conversations?: readonly { projectId: string }[];
  className?: string;
  triggerClassName?: string;
  ariaLabel?: string;
}

/** 项目字段与我的排期「管理拆分」共用同一份选择，列表与详情均可编辑。 */
export function TaskProjectSplitSelect(props: TaskProjectSplitSelectProps) {
  const zh = props.language === 'zh-CN';
  const identity = useMemo(() => scheduleIdentity(props.zentaoInstances), [props.zentaoInstances]);
  const projectNames = useMemo(() => new Map(props.projects.map((project) => [project.id, project.name])), [props.projects]);
  const item = useMemo(
    () => props.item ?? { ...scheduleItemForTask(props.task, identity, projectNames, zh), relatedProjects: props.conversations?.map((c) => c.projectId).filter((id) => projectNames.has(id)) },
    [props.conversations, props.item, props.task, identity, projectNames, zh],
  );
  return <ScheduleProjectSelect {...props} item={item} />;
}

export function ScheduleProjectSelect(props: Pick<TaskProjectSplitSelectProps, 'projects' | 'language' | 'className' | 'triggerClassName' | 'ariaLabel'> & { item: ScheduleItem }) {
  const { item } = props;
  const schedule = usePersonalSchedule();
  const zh = props.language === 'zh-CN';
  const projectNames = useMemo(() => new Map(props.projects.map((project) => [project.id, project.name])), [props.projects]);
  const selected = splitProjectsFor(item, schedule.data);
  const work = workFor(item, schedule.data);
  const planned = (project: string) => work.some((entry) => entry.project === project && hasPlannedWork(entry));
  const options = props.projects.map((project) => ({
    value: project.id,
    label: project.name,
    disabled: selected.includes(project.id) && planned(project.id),
  }));
  const sharedLabel = zh ? '跨端联调' : 'Integration';
  if (!options.some((option) => option.value === sharedWork)) options.push({ value: sharedWork, label: sharedLabel, disabled: selected.includes(sharedWork) && planned(sharedWork) });
  for (const project of selected) {
    if (options.some((option) => option.value === project) || project === sharedWork) continue;
    options.push({ value: project, label: zh ? `已移除项目 · ${project}` : `Removed project · ${project}`, disabled: planned(project) });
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
        if (selected.includes(value) && planned(value)) return;
        const nextSelected = selected.includes(value) ? selected.filter((project) => project !== value) : [...selected, value];
        const next = updateScheduleItemProjects(schedule.data, item, nextSelected);
        if (next) schedule.save(next);
      }}
    />
  );
}
