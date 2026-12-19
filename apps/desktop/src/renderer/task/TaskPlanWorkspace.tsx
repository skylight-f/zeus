import {
  formatTaskManagementStatusLabel,
  normalizeTaskSchedule,
  taskScheduleDate,
  taskScheduleDay,
  temporaryWorkspaceId,
  type TaskManagementStatusDefinition,
  type TaskSchedule,
  type TaskType,
  type ZentaoInstanceRecord,
  type ZentaoLinkKind,
  type ZentaoPlanItem,
} from '@astra/shared';
import { Alert, Button, DatePicker, Empty, Form, Input, Segmented, Select, Table, Tag, theme, type SelectProps, type TableColumnsType } from '@skylight-f/tl-design';
import planDatePickerChineseModule from '@skylight-f/tl-design/es/date-picker/locale/zh_CN.js';
import { CaretLeftIcon } from '@phosphor-icons/react/dist/csr/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn.js';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppShellSettings } from '../features/settings/settingsContracts.js';
import { TLDesignScope } from '../ui/TLDesignScope.js';
import { PopoverSurface } from '../ui/MotionPresence.js';
import { useAsyncAction } from '../ui/useAsyncAction.js';
import type { TaskRecord, UpdateTaskRelationshipsRequest, UpdateTaskRequest } from '../features/tasks/taskContracts.js';
import type { NativeConversationChoice } from '../session/sessionTypes.js';
import type { TaskEditResult } from './TaskDetailPaneContent.js';
import { TaskPlanRowActions, TaskPlanTimeline, TaskPlanTypeTag, planStatusTagColor, type PlanTimelineItem, type PlanTimelineRow } from './TaskPlanTimeline.js';
import { buildPlanItems, formatPlanRange, planPeriod, todayForPlan, type PlanItem, type PlanKind, type PlanScale } from './taskPlanModel.js';
import { resolveTaskManagementStatus } from './taskWorkspaceModel.js';
import { useZentaoPlanFeed, type ZentaoPlanClient } from './useZentaoPlanFeed.js';
import { usePlanTasks } from './usePlanTasks.js';
import { buildScheduleItems, localScheduleItemId, scheduleIdentity, splitProjectsFor, usePersonalSchedule } from './personalScheduleModel.js';
import { PersonalSchedule } from './PersonalSchedule.js';
import { ScheduleProjectSelect, TaskProjectSplitSelect } from './TaskProjectSplitSelect.js';
import './task-plan.css';

type Language = 'zh-CN' | 'en-US';
type PlanView = PlanKind | 'personal' | 'all' | 'gantt';
type PlanProject = { id: string; name: string };
type PlanSource = 'all' | 'zentao' | 'imported' | 'local';
type PlanColumn = 'title' | 'source' | 'project' | 'requirement' | 'severity' | 'status' | 'priority' | 'dates' | 'startDate' | 'endDate' | 'actions';
type PlanTableRow = Partial<Record<PlanColumn, ReactNode>> & { key: string; group?: PlanKind; selected?: boolean; fullWidth?: boolean; indented?: boolean };

type PlanFilterOption<Value extends string> = { value: Value; label: string };

function PlanFilterSelect<Value extends string>({ options, ...props }: SelectProps<Value, PlanFilterOption<Value>> & { options: PlanFilterOption<Value>[] }) {
  const { token } = theme.useToken();
  return (
    <div className="task-plan-filter-select">
      <div className="task-plan-filter-labels" style={{ fontSize: token.fontSize, fontWeight: token.fontWeightStrong }} aria-hidden="true">
        {options.map(({ value, label }) => (
          <span key={value}>{label}</span>
        ))}
      </div>
      <Select<Value, PlanFilterOption<Value>> {...props} options={options} popupMatchSelectWidth />
    </div>
  );
}

const planKinds: readonly PlanKind[] = ['requirement', 'task', 'defect'];
const views: readonly PlanView[] = ['personal', 'all', 'gantt'];
const zentaoKinds: Record<PlanKind, ZentaoLinkKind> = { requirement: 'story', task: 'task', defect: 'bug' };
const participationBatchSize = 40;
const planKindsByZentao: Record<ZentaoLinkKind, PlanKind> = { story: 'requirement', task: 'task', bug: 'defect' };
const viewLabels = {
  'zh-CN': { personal: '我的排期', all: '事项清单', requirement: '需求池', task: '任务', defect: 'Bug', gantt: '项目甘特图' },
  'en-US': { personal: 'My schedule', all: 'Items', requirement: 'Backlog', task: 'Tasks', defect: 'Bugs', gantt: 'Gantt' },
};

interface TaskPlanWorkspaceProps {
  projects: readonly PlanProject[];
  activeProjectId?: string;
  knownTasks: readonly TaskRecord[];
  loadProjectTasks?: (projectId: string) => Promise<TaskRecord[]>;
  statusDefinitions: readonly TaskManagementStatusDefinition[];
  completedStatusId: string;
  language: Language;
  appearance: AppShellSettings['appearance'];
  zentaoInstances: readonly ZentaoInstanceRecord[];
  zentaoClient?: ZentaoPlanClient;
  /** 无已认证禅道实例时，三个禅道操作按钮统一跳转此回调进入设置页。 */
  onOpenZentaoSettings(): void;
  onCreate(type: TaskType, projectId: string, parent?: TaskRecord): void;
  onImport?(projectId: string, tasks: TaskRecord[]): void;
  onImportStory?(projectId: string, tasks: TaskRecord[]): void;
  onOpenSource(url: string): Promise<boolean>;
  onOpen(task: TaskRecord): void;
  onContinue(task: TaskRecord): Promise<void>;
  /** 操作列的快捷删除；由工作台决定子任务处理策略并弹出确认。 */
  onDeleteTask?(taskId: string): void | Promise<void>;
  onUpdateContent(id: string, input: UpdateTaskRequest): Promise<TaskEditResult>;
  onUpdateRelationship(id: string, input: UpdateTaskRelationshipsRequest): Promise<TaskEditResult>;
  /** 每个需求/事项关联的会话，用于需求详情与作为执行片段继续。 */
  conversationsByTask?: ReadonlyMap<string, readonly NativeConversationChoice[]>;
  onOpenConversation?: (conversation: NativeConversationChoice) => void;
}

function usesLocalRequirementTitle(item: PlanItem): boolean {
  return item.kind === 'requirement' && (!item.fromZentao || item.source?.kind === 'story');
}

export function TaskPlanWorkspace(props: TaskPlanWorkspaceProps) {
  const lang = props.language;
  const zh = lang === 'zh-CN';
  const [view, setView] = useState<PlanView>('personal');
  const personal = view === 'personal';
  const schedule = usePersonalSchedule();
  const [projectFilter, setProjectFilter] = useState('');
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<PlanSource>('all');
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [participationLimits, setParticipationLimits] = useState<Partial<Record<PlanKind, number>>>({});
  const [requirementFilter, setRequirementFilter] = useState('unscheduled');
  const [onlyUnscheduled, setOnlyUnscheduled] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOpener, setDetailOpener] = useState<HTMLElement | null>(null);
  const detailId = useId();
  const detailAnchor = `--task-plan-item-${detailId.replace(/[^\w-]/gu, '')}`;
  const detailPopover = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const groupSections = useRef<Partial<Record<PlanKind, HTMLElement | null>>>({});
  const [collapsedPlanGroups, setCollapsedPlanGroups] = useState<ReadonlySet<PlanKind>>(new Set());
  const [period, setPeriod] = useState(() => planPeriod(todayForPlan(), 'week'));
  const [visibleRange, setVisibleRange] = useState({ first: period.first, last: period.first + period.length - 1 });
  const { scale } = period;
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const requests = useRef(new Set<string>());
  const [feedback, setFeedback] = useState<string | null>(null);

  const projects = useMemo(() => props.projects.filter((project) => project.id !== temporaryWorkspaceId), [props.projects]);
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const scope = !personal && projectNames.has(projectFilter) ? projectFilter : '';
  const createProject = scope || (projects.length === 1 ? projects[0].id : '');
  const importProject = scope || (props.activeProjectId && projectNames.has(props.activeProjectId) ? props.activeProjectId : projects[0]?.id);
  const projectIds = projects
    .map((project) => project.id)
    .sort()
    .join('\n');
  const { tasks, loading, failed, reload } = usePlanTasks(projectIds, props.loadProjectTasks, props.knownTasks);
  const items = useMemo(() => buildPlanItems(tasks), [tasks]);
  const byId = useMemo(() => new Map(items.map((item) => [item.task.id, item])), [items]);
  const showZentao = (personal || (sourceFilter !== 'local' && sourceFilter !== 'imported')) && Boolean(props.zentaoClient);
  /** 三按钮常驻渲染，仅用已认证实例数决定点击走原流程还是进入设置。 */
  const hasZentaoInstances = props.zentaoInstances.length > 0;
  const remoteKind = showZentao ? (view === 'personal' || view === 'all' || view === 'gantt' ? 'all' : zentaoKinds[view]) : undefined;
  const feed = useZentaoPlanFeed(props.zentaoClient, props.zentaoInstances, remoteKind);
  const remoteItems = useMemo(() => new Map(feed.items.map((item) => [zentaoPlanKey(item), item])), [feed.items]);
  const identity = useMemo(() => scheduleIdentity(props.zentaoInstances), [props.zentaoInstances]);
  const directory = useMemo(() => new Map(feed.directory?.map((p) => [identity.project(feed.instanceId, p.id), p.name])), [feed.directory, feed.instanceId, identity]);
  const scheduleItems = useMemo(
    () => buildScheduleItems(items, feed.items, identity, feed.instanceId, projectNames, directory, props.completedStatusId, schedule.data, zh, feed.confirmedKinds),
    [items, feed.items, identity, feed.instanceId, projectNames, directory, props.completedStatusId, schedule.data, zh, feed.confirmedKinds],
  );
  const projectedItems = useMemo(() => {
    const related = new Map<string, Set<string>>();
    for (const item of items) {
      const id = localScheduleItemId(item, identity);
      for (const conversation of props.conversationsByTask?.get(item.task.id) ?? []) {
        if (!projectNames.has(conversation.projectId)) continue;
        const ids = related.get(id) ?? new Set<string>();
        ids.add(conversation.projectId);
        related.set(id, ids);
      }
    }
    return scheduleItems.map((item) => ({ ...item, relatedProjects: [...new Set([...(item.relatedProjects ?? []), ...(related.get(item.id) ?? [])])] }));
  }, [identity, items, projectNames, props.conversationsByTask, scheduleItems]);
  const scheduleItemsById = useMemo(() => new Map(projectedItems.map((item) => [item.id, item])), [projectedItems]);
  const excluded = new Set(projectedItems.filter((i) => schedule.data.ignored[i.group]).map((i) => i.id));
  const matchesProject = (id: string, project: string) => {
    const item = scheduleItemsById.get(id);
    return !project || (!!item && splitProjectsFor(item, schedule.data).includes(project));
  };
  const scopedItems = items.filter((i) => {
    const id = localScheduleItemId(i, identity);
    return matchesProject(id, scope) && !excluded.has(id);
  });
  const remoteKeyOf = (item: PlanItem) => (item.source?.instanceId === feed.instanceId ? zentaoPlanKey(item.source) : '');
  const linkedKeys = new Set(items.map(remoteKeyOf));
  const snapshotOf = (item: PlanItem) => (item.kind === 'requirement' && !item.fromZentao ? undefined : remoteItems.get(remoteKeyOf(item)));
  // 按编号导入的需求已归入 Astra 项目，即使禅道当前范围未返回原单也要保留。
  const isInZentaoScope = (item: PlanItem) => view === 'gantt' || sourceFilter === 'imported' || feed.scope === 'project' || !item.fromZentao || item.source?.kind === 'story' || Boolean(snapshotOf(item));
  const statuses = useMemo(() => new Map(props.statusDefinitions.map((status) => [status.id, formatTaskManagementStatusLabel(status, lang)])), [lang, props.statusDefinitions]);
  const remoteStatuses = new Map(feed.items.map((item) => [item.status, zentaoStatusLabel(item, lang)]));
  const hasLocalStatuses = sourceFilter !== 'zentao' || scopedItems.some((item) => (view === 'all' || item.kind === view) && item.fromZentao && !snapshotOf(item));
  const statusOptions = [
    ...(hasLocalStatuses ? [...statuses].map(([value, label]) => ({ value: `local:${value}`, label })) : []),
    ...[...remoteStatuses].map(([value, label]) => ({ value: `zentao:${value}`, label: `${zh ? '禅道' : 'ZenTao'} · ${label}` })),
  ];
  const status = statusOptions.some((option) => option.value === statusFilter) ? statusFilter : '';
  const priorityOptions = ['p0', 'p1', 'p2', 'p3', 'p4'].map((value) => ({ value, label: value.toUpperCase() }));
  const statusLabel = (item: PlanItem) => {
    const status = resolveTaskManagementStatus(item.task);
    return statuses.get(status) ?? status;
  };
  const search = query.trim().toLocaleLowerCase();
  const filtered = scopedItems.filter((item) => {
    const { task, source } = item;
    const remote = snapshotOf(item);
    return (
      (sourceFilter === 'all' || item.fromZentao === (sourceFilter !== 'local')) &&
      isInZentaoScope(item) &&
      (view === 'gantt' || !status || (remote ? `zentao:${remote.status}` : `local:${resolveTaskManagementStatus(task)}`) === status) &&
      (view === 'gantt' || !priorityFilter || (remote ? zentaoPlanPriority(remote.priority) : task.priority) === priorityFilter) &&
      (!search || [remote?.title, task.title, task.taskCode, source?.objectId && `#${source.objectId}`, projectNames.get(task.projectId)].some((word) => word?.toLocaleLowerCase().includes(search)))
    );
  });
  const list = filtered
    .filter((item) => (view === 'all' || item.kind === view) && (view !== 'requirement' || requirementFilter === 'all' || !item.schedule))
    .sort((a, b) => {
      const priority = (a.task.priority ?? 'p9').localeCompare(b.task.priority ?? 'p9');
      return priority || (b.task.updatedAt ?? '').localeCompare(a.task.updatedAt ?? '');
    });
  const remoteList = [...remoteItems.values()].filter(
    (item) =>
      matchesProject(identity.issue(feed.instanceId, item.kind, item.objectId), scope) &&
      !excluded.has(identity.issue(feed.instanceId, item.kind, item.objectId)) &&
      !linkedKeys.has(zentaoPlanKey(item)) &&
      (view !== 'requirement' || requirementFilter === 'all' || !item.schedule) &&
      (view === 'gantt' || !status || `zentao:${item.status}` === status) &&
      (view === 'gantt' || !priorityFilter || zentaoPlanPriority(item.priority) === priorityFilter) &&
      (!search || [item.title, `#${item.objectId}`, item.projectName ?? feed.project?.name].some((word) => word?.toLocaleLowerCase().includes(search))),
  );
  const listKinds = view === 'all' ? planKinds : personal || view === 'gantt' ? [] : [view];
  const listGroups = listKinds.map((kind) => {
    const localRows = list.filter((item) => item.kind === kind);
    const remoteRows = remoteList.filter((item) => planKindsByZentao[item.kind] === kind);
    const label = kind === 'requirement' && view === 'all' ? (zh ? '需求' : 'Requirements') : viewLabels[lang][kind];
    return { kind, label, localRows, remoteRows, count: localRows.length + remoteRows.length };
  });
  const showRelatedRequirement = view !== 'requirement';
  const showSeverity = view === 'all' || view === 'defect';
  const firstDate = taskScheduleDate(visibleRange.first);
  const lastDate = taskScheduleDate(visibleRange.last);
  const middleDate = taskScheduleDate(Math.floor((visibleRange.first + visibleRange.last) / 2));
  const today = todayForPlan();
  const year = today.slice(0, 4);
  const timelineById = new Map<string, PlanTimelineItem>();
  const timelineItems: PlanTimelineItem[] = [];
  if (view === 'gantt') {
    const linkedStories = new Map<string, string>();
    for (const item of scopedItems) {
      const { task, source } = item;
      if (item.kind === 'requirement' && source?.kind === 'story' && source.instanceId === feed.instanceId) {
        linkedStories.set(source.objectId, task.id);
      }
      timelineById.set(task.id, {
        id: task.id,
        title: task.title,
        code: task.taskCode,
        kind: item.kind,
        parentId: item.requirementId ?? undefined,
        schedule: item.schedule,
        status: statusLabel(item),
        statusId: task.managementStatus,
        complete: task.managementStatus === props.completedStatusId,
        busy: busyIds.has(task.id),
        onOpen: (trigger) => selectItem(item, trigger),
        onEdit: () => props.onOpen(task),
        onDelete: props.onDeleteTask ? () => props.onDeleteTask?.(task.id) : undefined,
        onSave: task.schedule ? (dates) => saveSchedule(item, dates) : undefined,
      });
    }
    for (const item of filtered) timelineItems.push(timelineById.get(item.task.id)!);
    for (const item of remoteList) {
      if (item.kind === 'story') linkedStories.set(item.objectId, 'zentao:' + zentaoPlanKey(item));
    }
    for (const item of remoteList) {
      // 禅道只给出一端日期时，在该日显示事项。
      const schedule = item.schedule ?? normalizeTaskSchedule({ startDate: item.startDate ?? item.deadline, endDate: item.deadline ?? item.startDate });
      const row: PlanTimelineItem = {
        id: 'zentao:' + zentaoPlanKey(item),
        title: item.title,
        code: `#${item.objectId}`,
        kind: planKindsByZentao[item.kind],
        parentId: item.kind !== 'story' && item.storyId ? linkedStories.get(item.storyId) : undefined,
        schedule,
        complete: ['done', 'closed', 'cancel', 'resolved'].includes(item.status),
        status: zentaoStatusLabel(item, lang),
        sourceUrl: item.sourceUrl,
        onOpen: () => void openSource(item.sourceUrl),
      };
      timelineById.set(row.id, row);
      timelineItems.push(row);
    }
  }
  const awaiting = timelineItems.filter((item) => !item.complete && !item.schedule);
  let fitFirst: number | null = null;
  for (const item of timelineItems) {
    if (!item.schedule || item.complete) continue;
    const start = taskScheduleDay(item.schedule.startDate);
    if (start !== null && (fitFirst === null || start - 3 < fitFirst)) fitFirst = start - 3;
  }
  const timelineRows = !onlyUnscheduled ? groupTimelineRows(timelineItems, timelineById, collapsed) : [];
  const selectedItem = selectedId ? byId.get(selectedId) : undefined;
  const selected = selectedItem && isInZentaoScope(selectedItem) ? selectedItem : undefined;
  const hasDetails = Boolean(selected);
  const selectedChildren = selected?.kind === 'requirement' ? items.filter((item) => item.requirementId === selected.task.id) : [];
  const sameProjectRequirements = selected && selected.kind !== 'requirement' ? items.filter((item) => item.kind === 'requirement' && item.task.projectId === selected.task.projectId) : [];

  useLayoutEffect(() => {
    if (!detailOpener) return;
    detailOpener.style.setProperty('anchor-name', detailAnchor);
    return () => {
      detailOpener.style.removeProperty('anchor-name');
    };
  }, [detailAnchor, detailOpener]);

  useLayoutEffect(() => {
    const popover = detailPopover.current;
    if (!popover) return;
    const open = popover.matches(':popover-open');
    if (hasDetails && !open) popover.showPopover();
    if (!hasDetails && open) popover.hidePopover();
  }, [hasDetails, selectedId, detailOpener]);

  function selectItem(item: PlanItem, trigger?: HTMLElement) {
    if (trigger) setDetailOpener(trigger);
    setSelectedId(item.task.id);
    setFeedback(null);
  }

  function closeDetails() {
    setSelectedId(null);
    setDetailOpener(null);
  }

  function jumpToGroup(kind: PlanKind) {
    setCollapsedPlanGroups((current) => {
      if (!current.has(kind)) return current;
      const next = new Set(current);
      next.delete(kind);
      return next;
    });
    groupSections.current[kind]?.scrollIntoView({ block: 'start', inline: 'nearest' });
  }

  function togglePlanGroup(kind: PlanKind) {
    setCollapsedPlanGroups((current) => {
      const next = new Set(current);
      if (!next.delete(kind)) next.add(kind);
      return next;
    });
  }

  async function save(item: PlanItem, mutation: (updatedAt: string) => Promise<TaskEditResult>) {
    const { task } = item;
    if (requests.current.has(task.id) || !task.updatedAt) return false;
    requests.current.add(task.id);
    setBusyIds(new Set(requests.current));
    setFeedback(null);
    try {
      const result = await mutation(task.updatedAt);
      if (result.kind === 'updated') return true;
      setFeedback(zh ? '事项已更新，请核对最新内容后重试。' : 'This item changed. Review the latest version and retry.');
    } catch {
      setFeedback(zh ? '保存失败，请重试。' : 'Could not save. Try again.');
    } finally {
      requests.current.delete(task.id);
      setBusyIds(new Set(requests.current));
    }
    return false;
  }

  function saveSchedule(item: PlanItem, schedule: TaskSchedule | null) {
    return save(item, (expectedUpdatedAt) => props.onUpdateContent(item.task.id, { expectedUpdatedAt, schedule }));
  }

  async function openSource(url: string) {
    setFeedback(null);
    try {
      if (await props.onOpenSource(url)) return;
    } catch {
      // 由计划页显示打开失败反馈。
    }
    setFeedback(zh ? '无法打开禅道原单，请重试。' : 'Could not open the ZenTao item. Try again.');
  }

  const columnDefinitions: { key: PlanColumn; title: string; width?: number | string }[] = [
    { key: 'title', title: zh ? '事项' : 'Item' },
    { key: 'source', title: zh ? '来源' : 'Source', width: 80 },
    { key: 'project', title: zh ? '代码项目' : 'Code project', width: 'clamp(104px, 14vw, 204px)' },
    { key: 'requirement', title: zh ? '关联需求' : 'Requirement', width: 'clamp(104px, 13vw, 208px)' },
    { key: 'severity', title: zh ? '严重程度' : 'Severity', width: 82 },
    { key: 'status', title: zh ? '状态' : 'Status', width: 94 },
    { key: 'priority', title: zh ? '优先级' : 'Priority', width: 66 },
    { key: 'dates', title: zh ? '计划日期' : 'Planned dates', width: 125 },
    { key: 'startDate', title: zh ? '开始时间' : 'Start date', width: 112 },
    { key: 'endDate', title: zh ? '结束时间' : 'End date', width: 112 },
    { key: 'actions', title: zh ? '操作' : 'Actions', width: 128 },
  ];
  const visibleColumns = columnDefinitions.filter(({ key }) => {
    if (key === 'dates') return view !== 'all';
    if (key === 'startDate' || key === 'endDate') return view === 'all';
    return (key !== 'requirement' || showRelatedRequirement) && (key !== 'severity' || showSeverity);
  });
  const columns: TableColumnsType<PlanTableRow> = visibleColumns.map(({ key, title, width }) => ({
    key,
    title,
    width,
    dataIndex: key,
    onCell: (row) => (row.fullWidth ? { colSpan: key === 'title' ? visibleColumns.length : 0 } : {}),
  }));
  const tableRows = listGroups.flatMap(({ kind, label, localRows, remoteRows, count }) => {
    const grouped = view === 'all';
    const expanded = !grouped || !collapsedPlanGroups.has(kind);
    const remoteLimit = feed.scope === 'participated' ? (participationLimits[kind] ?? participationBatchSize) : remoteRows.length;
    const rows: PlanTableRow[] = [];
    if (grouped) {
      rows.push({
        key: 'group:' + kind,
        group: kind,
        fullWidth: true,
        title: (
          <Button
            type="text"
            className="task-plan-group-label"
            aria-expanded={expanded}
            ref={(button) => {
              groupSections.current[kind] = button;
            }}
            onClick={() => togglePlanGroup(kind)}
          >
            <CaretRightIcon className="task-plan-group-caret" size={14} aria-hidden="true" />
            <TaskPlanTypeTag kind={kind} language={lang} label={label} />
            <span className="task-plan-group-count">{count}</span>
          </Button>
        ),
      });
    }
    if (!expanded) return rows;
    for (const item of localRows) {
      const remote = snapshotOf(item);
      const sourceCode = item.source && `#${item.source.objectId}`;
      const code = item.source?.kind === 'story' ? sourceCode : [item.task.taskCode, sourceCode].filter(Boolean).join(' · ');
      const priority = remote ? zentaoPlanPriority(remote.priority) : item.task.priority;
      const title = usesLocalRequirementTitle(item) ? item.task.title : (remote?.title ?? item.task.title);
      rows.push({
        key: item.task.id,
        indented: grouped,
        selected: item.task.id === selectedId,
        title: (
          <div className="task-plan-item-cell">
            <TaskPlanTypeTag kind={item.kind} language={lang} />
            <Button type="link" className="task-plan-item-title" title={title} aria-haspopup="dialog" onClick={(event) => selectItem(item, event.currentTarget)}>
              {code ? <small>{code}</small> : null}
              <span>{title}</span>
            </Button>
            {item.kind === 'requirement' && (props.conversationsByTask?.get(item.task.id)?.length ?? 0) > 0 ? (
              <small className="task-plan-conversation-count">{zh ? `${props.conversationsByTask?.get(item.task.id)?.length ?? 0} 个会话` : `${props.conversationsByTask?.get(item.task.id)?.length ?? 0} conv`}</small>
            ) : null}
          </div>
        ),
        source: <PlanSourceTag zentao={item.fromZentao} language={lang} />,
        project: <TaskProjectSplitSelect task={item.task} item={scheduleItemsById.get(localScheduleItemId(item, identity))} projects={projects} zentaoInstances={props.zentaoInstances} language={lang} className="task-plan-project-select" />,
        requirement: (item.requirementId && byId.get(item.requirementId)?.task.title) || (remote && zentaoStoryLabel(remote)) || '—',
        severity: remote?.bugSeverity ?? item.source?.bugSeverity ?? '—',
        status: (
          <Tag variant="outlined" color={remote ? undefined : planStatusTagColor(item.task.managementStatus)} className="task-plan-status">
            {remote ? zentaoStatusLabel(remote, lang) : statusLabel(item)}
          </Tag>
        ),
        priority: priority?.toUpperCase() ?? '—',
        dates: item.schedule ? formatPlanRange(item.schedule, lang) : '—',
        startDate: item.schedule?.startDate ?? '—',
        endDate: item.schedule?.endDate ?? '—',
        actions: <TaskPlanRowActions title={item.task.title} language={lang} onEdit={() => props.onOpen(item.task)} onDelete={props.onDeleteTask ? () => props.onDeleteTask?.(item.task.id) : undefined} />,
      });
    }
    for (const item of remoteRows.slice(0, remoteLimit)) {
      const allocation = scheduleItemsById.get(identity.issue(feed.instanceId, item.kind, item.objectId));
      rows.push({
        key: 'zentao:' + zentaoPlanKey(item),
        indented: grouped,
        title: (
          <div className="task-plan-item-cell">
            <TaskPlanTypeTag kind={planKindsByZentao[item.kind]} language={lang} />
            <Button
              type="link"
              className="task-plan-item-title"
              title={item.title}
              aria-label={zh ? `打开禅道原单 #${item.objectId} ${item.title}` : `Open #${item.objectId} ${item.title} in ZenTao`}
              onClick={() => void openSource(item.sourceUrl)}
            >
              <small>#{item.objectId}</small>
              <span>{item.title}</span>
            </Button>
          </div>
        ),
        source: <PlanSourceTag zentao language={lang} />,
        project: allocation ? <ScheduleProjectSelect item={allocation} projects={projects} language={lang} className="task-plan-project-select" /> : '—',
        requirement: zentaoStoryLabel(item),
        severity: item.bugSeverity ?? '—',
        status: (
          <Tag variant="outlined" className="task-plan-status">
            {zentaoStatusLabel(item, lang)}
          </Tag>
        ),
        priority: zentaoPlanPriority(item.priority)?.toUpperCase() ?? '—',
        dates: item.schedule ? formatPlanRange(item.schedule, lang) : (item.deadline ?? '—'),
        startDate: item.schedule?.startDate ?? item.startDate ?? '—',
        endDate: item.schedule?.endDate ?? item.deadline ?? '—',
        actions: <TaskPlanRowActions title={item.title} language={lang} remote onEdit={() => void openSource(item.sourceUrl)} />,
      });
    }
    if (remoteRows.length > remoteLimit) {
      rows.push({
        key: 'more:' + kind,
        fullWidth: true,
        title: (
          <Button size="small" onClick={() => setParticipationLimits((current) => ({ ...current, [kind]: (current[kind] ?? participationBatchSize) + participationBatchSize }))}>
            {zh ? `显示更多${label}（${remoteLimit}/${remoteRows.length}）` : `Show more ${label.toLowerCase()} (${remoteLimit}/${remoteRows.length})`}
          </Button>
        ),
      });
    }
    if (grouped && !count && !loading && !feed.loading) {
      rows.push({ key: 'empty:' + kind, fullWidth: true, title: zh ? '没有匹配的事项' : 'No matching items' });
    }
    return rows;
  });

  const workspace = (
    <section className="task-plan" aria-label={zh ? '计划工作区' : 'Planning workspace'}>
      <header className="task-plan-heading">
        <div className="task-plan-heading-main">
          <h1>{zh ? '计划' : 'Plan'}</h1>
          <div className="task-view-tabs">
            <Segmented<PlanView>
              aria-label={zh ? '计划视图' : 'Planning views'}
              value={view === 'personal' || view === 'gantt' ? view : 'all'}
              options={views.map((value) => ({ value, label: viewLabels[lang][value] }))}
              onChange={(value) => {
                closeDetails();
                setView(value);
                if (value === 'personal') feed.setScope('assigned');
              }}
            />
          </div>
        </div>
        <div className="task-plan-heading-actions">
          <ZentaoPlanRefreshAction instances={props.zentaoInstances} feed={feed} language={lang} onOpenSettings={props.onOpenZentaoSettings} />
          {importProject && (personal || view === 'all' || view === 'requirement') ? (
            <Button onClick={() => (hasZentaoInstances ? props.onImportStory?.(importProject, tasks) : props.onOpenZentaoSettings())}>{zh ? '按编号导入需求' : 'Import requirement by ID'}</Button>
          ) : null}
          {importProject && view !== 'requirement' ? (
            <Button onClick={() => (hasZentaoInstances ? props.onImport?.(importProject, tasks) : props.onOpenZentaoSettings())}>{zh ? '导入禅道任务 / Bug' : 'Import ZenTao tasks / bugs'}</Button>
          ) : null}
          <Button
            type="primary"
            disabled={!projects.length}
            onClick={() => {
              props.onCreate(view === 'personal' || view === 'all' || view === 'gantt' ? 'requirement' : view, createProject);
            }}
          >
            {zh ? '新建' : 'New'}
          </Button>
        </div>
      </header>
      {!personal && (
        <div className="task-plan-toolbar">
          {view !== 'gantt' && (
            <Segmented<PlanView>
              aria-label={zh ? '事项类型' : 'Item type'}
              value={view}
              options={(['all', ...planKinds] as PlanView[]).map((value) => ({ value, label: value === 'all' ? (zh ? '全部' : 'All') : viewLabels[lang][value] }))}
              onChange={(value) => {
                closeDetails();
                setView(value);
              }}
            />
          )}
          <PlanFilterSelect
            aria-label={zh ? '代码项目' : 'Code project'}
            value={scope}
            options={[{ value: '', label: zh ? '全部代码项目' : 'All code projects' }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
            onChange={(value) => {
              setProjectFilter(value);
              if (selected && !matchesProject(localScheduleItemId(selected, identity), value)) closeDetails();
            }}
          />
          <PlanFilterSelect<PlanSource>
            aria-label={zh ? '来源' : 'Source'}
            value={sourceFilter}
            options={[
              { value: 'all', label: zh ? '全部来源' : 'All sources' },
              { value: 'zentao', label: zh ? '禅道' : 'ZenTao' },
              { value: 'imported', label: zh ? '已导入的禅道事项' : 'Imported ZenTao items' },
              { value: 'local', label: 'Astra' },
            ]}
            onChange={(value) => {
              setSourceFilter(value);
              setStatusFilter('');
            }}
          />
          <Input
            className="task-plan-search"

            prefix={<MagnifyingGlassIcon size={16} aria-hidden="true" />}
            aria-label={zh ? '搜索编号或标题' : 'Search by ID or title'}
            placeholder={zh ? '搜索编号或标题' : 'Search by ID or title'}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {view === 'gantt' ? (
            <>
              <Button aria-pressed={onlyUnscheduled} onClick={() => setOnlyUnscheduled(!onlyUnscheduled)}>
                {zh ? '未设置项目日期' : 'No project dates'} {awaiting.length}
              </Button>
              <div className="task-plan-period">
                <Button onClick={() => setPeriod(planPeriod(todayForPlan(), scale))}>{zh ? '今天' : 'Today'}</Button>
                <div className="task-plan-period-step">
                  <Button type="text" aria-label={zh ? '上一时段' : 'Previous period'} onClick={() => setPeriod(planPeriod(middleDate, scale, -1))}>
                    <CaretLeftIcon size={14} />
                  </Button>
                  <span>{formatPlanRange({ startDate: firstDate, endDate: lastDate }, lang, !firstDate.startsWith(year) || !lastDate.startsWith(year))}</span>
                  <Button type="text" aria-label={zh ? '下一时段' : 'Next period'} onClick={() => setPeriod(planPeriod(middleDate, scale, 1))}>
                    <CaretRightIcon size={14} />
                  </Button>
                </div>
                <div className="task-view-tabs">
                  <Segmented<PlanScale>
                    aria-label={zh ? '日期范围' : 'Date scale'}
                    value={scale}
                    options={[
                      { value: 'week', label: zh ? '周' : 'Week' },
                      { value: 'month', label: zh ? '月' : 'Month' },
                    ]}
                    onChange={(next) => setPeriod(planPeriod(today >= firstDate && today <= lastDate ? today : middleDate, next))}
                  />
                </div>
              </div>
            </>
          ) : (
            <>
              {view === 'requirement' ? (
                <PlanFilterSelect
                  aria-label={zh ? '排期状态' : 'Scheduling state'}
                  value={requirementFilter}
                  options={[
                    { value: 'unscheduled', label: zh ? '未排期' : 'Unscheduled' },
                    { value: 'all', label: zh ? '全部需求' : 'All requirements' },
                  ]}
                  onChange={setRequirementFilter}
                />
              ) : null}
              <PlanFilterSelect aria-label={zh ? '状态' : 'Status'} value={status} options={[{ value: '', label: zh ? '全部状态' : 'All statuses' }, ...statusOptions]} onChange={setStatusFilter} />
              <PlanFilterSelect aria-label={zh ? '优先级' : 'Priority'} value={priorityFilter} options={[{ value: '', label: zh ? '全部优先级' : 'All priorities' }, ...priorityOptions]} onChange={setPriorityFilter} />
            </>
          )}
          {showZentao ? <ZentaoPlanScopeFields instances={props.zentaoInstances} feed={feed} language={lang} showSetupHint={sourceFilter === 'zentao'} onScopeChange={closeDetails} /> : null}
        </div>
      )}
      {loading || failed || feedback ? (
        <Alert
          className="task-plan-feedback"
          type={feedback || failed ? 'warning' : 'info'}
          role={feedback || failed ? 'alert' : 'status'}
          title={feedback ?? (failed ? (zh ? '部分项目的事项读取失败。' : 'Some projects could not be loaded.') : zh ? '正在读取项目事项…' : 'Loading project items…')}
          action={failed ? <Button onClick={reload}>{zh ? '重试' : 'Retry'}</Button> : undefined}
        />
      ) : null}
      {view === 'all' ? (
        <nav className="task-plan-group-navigation" aria-label={zh ? '定位分组' : 'Jump to a group'}>
          {listGroups.map(({ kind, label, count }) => (
            <Button type="text" key={kind} data-kind={kind} aria-label={zh ? `定位${label}，${count} 条` : `Jump to ${label}, ${count} items`} onClick={() => jumpToGroup(kind)}>
              <TaskPlanTypeTag kind={kind} language={lang} label={label} />
              <span className="task-plan-group-count">{count}</span>
            </Button>
          ))}
        </nav>
      ) : null}
      <div className="task-plan-content" data-view={view}>
        {personal ? (
          <PersonalSchedule
            zh={zh}
            items={projectedItems}
            projects={projects}
            schedule={schedule}
            directory={directory}
            identity={identity}
            loading={loading || feed.loading}
            scopeFields={showZentao ? <ZentaoPlanScopeFields instances={props.zentaoInstances} feed={feed} language={lang} showSetupHint={false} onScopeChange={closeDetails} /> : null}
          />
        ) : view === 'gantt' ? (
          <TaskPlanTimeline
            language={lang}
            today={today}
            period={period}
            onRangeChange={setVisibleRange}
            rows={timelineRows}
            fitFirst={fitFirst}
            onlyUnscheduled={onlyUnscheduled}
            unscheduled={awaiting}
            selectedId={selectedId}
            onToggle={(id) =>
              setCollapsed((current) => {
                const next = new Set(current);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          />
        ) : (
          <div className="task-plan-scroll" role="region" aria-label={viewLabels[lang][view]}>
            <Table<PlanTableRow>
              className="task-plan-list"
              size="medium"
              rowKey="key"
              columns={columns}
              dataSource={tableRows}
              pagination={false}
              tableLayout="fixed"
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={zh ? '没有匹配的事项' : 'No matching items'} /> }}
              onRow={(row) => ({
                className: row.group ? 'task-plan-group-heading' : row.fullWidth ? 'task-plan-group-empty' : row.indented ? 'task-plan-group-item' : '',
                'data-kind': row.group,
                'data-selected': row.selected || undefined,
              })}
            />
          </div>
        )}
      </div>
      <PopoverSurface
        ref={detailPopover}
        id={detailId}
        popover="auto"
        role="dialog"
        aria-label={zh ? '事项详情' : 'Item details'}
        className="task-plan-details"
        style={{ positionAnchor: detailAnchor }}
        onToggle={(event) => {
          if (!event.currentTarget.matches(':popover-open')) closeDetails();
        }}
      >
        {selected ? (
          <PlanDetails
            key={selected.task.id}
            item={selected}
            language={lang}
            project={projectNames.get(selected.task.projectId)}
            status={statusLabel(selected)}
            children={selectedChildren}
            requirements={sameProjectRequirements}
            busy={busyIds.has(selected.task.id)}
            onClose={() => {
              closeDetails();
              detailOpener?.focus();
            }}
            onSelect={selectItem}
            onCreate={(kind) => props.onCreate(kind, selected.task.projectId, selected.task)}
            onOpen={() => props.onOpen(selected.task)}
            onOpenSource={openSource}
            onContinue={() => props.onContinue(selected.task)}
            onSave={(dates) => saveSchedule(selected, dates)}
            onLink={(parentTaskId) => save(selected, (expectedUpdatedAt) => props.onUpdateRelationship(selected.task.id, { expectedUpdatedAt, parentTaskId }))}
            conversations={props.conversationsByTask?.get(selected.task.id) ?? []}
            onOpenConversation={(conversation) => props.onOpenConversation?.(conversation)}
          />
        ) : null}
      </PopoverSurface>
    </section>
  );
  return (
    <TLDesignScope appearance={props.appearance} controlHeight={32}>
      {workspace}
    </TLDesignScope>
  );
}

const zentaoStatusLabels: Record<string, string> = {
  active: '激活',
  cancel: '已取消',
  closed: '已关闭',
  doing: '进行中',
  done: '已完成',
  draft: '草稿',
  pause: '已暂停',
  resolved: '已解决',
  reviewing: '评审中',
  wait: '未开始',
};

function zentaoStatusLabel(item: ZentaoPlanItem, language: Language): string {
  if (language !== 'zh-CN') return item.status;
  return item.statusLabel ?? (Object.hasOwn(zentaoStatusLabels, item.status) ? zentaoStatusLabels[item.status]! : item.status);
}

function zentaoPlanPriority(value: string): string | undefined {
  const priority = value.trim().toLowerCase();
  if (/^p[0-4]$/u.test(priority)) return priority;
  if (/^[1-5]$/u.test(priority)) return `p${Number(priority) - 1}`;
  return undefined;
}

function zentaoStoryLabel(item: ZentaoPlanItem) {
  return item.storyTitle || (item.storyId ? `#${item.storyId}` : '—');
}

function PlanSourceTag({ zentao, language }: { zentao: boolean; language: Language }) {
  const zh = language === 'zh-CN';
  return (
    <Tag variant="outlined" color={zentao ? 'cyan' : 'blue'}>
      {zentao ? (zh ? '禅道' : 'ZenTao') : 'Astra'}
    </Tag>
  );
}

function zentaoPlanKey(item: Pick<ZentaoPlanItem, 'kind' | 'objectId'>) {
  return `${item.kind}:${item.objectId}`;
}

function zentaoFeedMessage(feed: ReturnType<typeof useZentaoPlanFeed>, zh: boolean): string | null {
  return feed.failed
    ? zh
      ? feed.items.length
        ? '禅道部分数据读取失败，已读取的事项仍可查看。'
        : '禅道读取失败，请重试。'
      : feed.items.length
        ? 'Some ZenTao data could not be loaded. Previously loaded items are still available.'
        : 'Could not load ZenTao. Try again.'
    : feed.loading
      ? zh
        ? '正在读取禅道…'
        : 'Loading ZenTao…'
      : feed.scope === 'project' && !feed.project
        ? zh
          ? '当前账号没有可选的进行中项目。'
          : 'This account has no active projects.'
        : feed.showExecution && !feed.executionId
          ? zh
            ? '这个禅道项目没有可选的执行。'
            : 'This ZenTao project has no available executions.'
          : feed.truncated
            ? zh
              ? '每类最多显示禅道返回的前 2,000 条。'
              : 'Showing up to 2,000 ZenTao items per type.'
            : null;
}

// 禅道范围等筛选并入计划页筛选行，右端与状态、优先级并列。
function ZentaoPlanScopeFields({
  instances,
  feed,
  language,
  showSetupHint,
  onScopeChange,
}: {
  instances: readonly ZentaoInstanceRecord[];
  feed: ReturnType<typeof useZentaoPlanFeed>;
  language: Language;
  showSetupHint: boolean;
  onScopeChange(): void;
}) {
  const zh = language === 'zh-CN';
  if (!instances.length) {
    return showSetupHint ? <span className="task-plan-zentao-message">{zh ? '在设置中连接禅道账号后，这里会显示指派给你的事项。' : 'Connect a ZenTao account in Settings to see items assigned to you.'}</span> : null;
  }
  return (
    <>
      <PlanFilterSelect
        aria-label={zh ? '禅道范围' : 'ZenTao scope'}
        value={feed.scope}
        options={[
          { value: 'assigned', label: zh ? '指派给我' : 'Assigned to me' },
          { value: 'participated', label: zh ? '我参与的' : 'Participated in' },
          { value: 'project', label: zh ? '全部项目事项' : 'All project items' },
        ]}
        onChange={(scope) => {
          feed.setScope(scope);
          onScopeChange();
        }}
      />
      {instances.length > 1 ? (
        <PlanFilterSelect
          aria-label={zh ? '禅道账号' : 'ZenTao account'}
          value={feed.instanceId}
          options={instances.map((entry) => ({ value: entry.id, label: `${entry.account} · ${new URL(entry.host).host}` }))}
          onChange={feed.selectInstance}
        />
      ) : null}
      {feed.scope === 'project' ? (
        <PlanFilterSelect
          aria-label={zh ? '禅道项目' : 'ZenTao project'}
          value={feed.project?.id ?? ''}
          options={feed.projects?.map((entry) => ({ value: entry.id, label: entry.name })) ?? []}
          disabled={!feed.projects?.length}
          onChange={feed.selectProject}
        />
      ) : null}
      {feed.showExecution ? (
        <PlanFilterSelect
          aria-label={zh ? '禅道执行' : 'ZenTao execution'}
          value={feed.executionId ?? ''}
          options={feed.executions?.map((entry) => ({ value: entry.id, label: entry.name })) ?? []}
          disabled={!feed.executions?.length}
          onChange={feed.selectExecution}
        />
      ) : null}
    </>
  );
}

// 刷新动作与读取状态放在标题操作区，和导入、新建按钮并列。
function ZentaoPlanRefreshAction({ instances, feed, language, onOpenSettings }: { instances: readonly ZentaoInstanceRecord[]; feed: ReturnType<typeof useZentaoPlanFeed>; language: Language; onOpenSettings(): void }) {
  const zh = language === 'zh-CN';
  const message = zentaoFeedMessage(feed, zh);
  return (
    <>
      <Button disabled={feed.loading || feed.refreshing} onClick={() => (instances.length ? feed.refresh() : onOpenSettings())}>
        {instances.length && feed.failed ? (zh ? '重试' : 'Retry') : zh ? '刷新禅道' : 'Refresh ZenTao'}
      </Button>
      {message ? (
        <span className="task-plan-zentao-message" role={feed.failed ? 'alert' : 'status'}>
          {message}
        </span>
      ) : null}
    </>
  );
}

function groupTimelineRows(items: PlanTimelineItem[], byId: ReadonlyMap<string, PlanTimelineItem>, collapsed: ReadonlySet<string>): PlanTimelineRow[] {
  const visible = new Map<string, PlanTimelineItem>();
  for (const item of items) {
    if (!item.schedule) continue;
    let ancestor: PlanTimelineItem | undefined = item;
    while (ancestor && !visible.has(ancestor.id)) {
      visible.set(ancestor.id, ancestor);
      ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
    }
  }
  const children = new Map<string | null, PlanTimelineItem[]>();
  for (const item of visible.values()) {
    const parent = item.parentId && visible.has(item.parentId) ? item.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(item);
    children.set(parent, siblings);
  }
  const rows: PlanTimelineRow[] = [];
  function addRows(parentId: string | null) {
    for (const item of children.get(parentId) ?? []) {
      const expandable = children.has(item.id);
      const isCollapsed = expandable && collapsed.has(item.id);
      rows.push({ item, nested: parentId !== null, expandable, collapsed: isCollapsed });
      if (expandable && !isCollapsed) addRows(item.id);
    }
  }
  addRows(null);
  return rows;
}

interface PlanDetailsProps {
  item: PlanItem;
  language: Language;
  project?: string;
  status: string;
  children: PlanItem[];
  requirements: PlanItem[];
  busy: boolean;
  onClose(): void;
  onSelect(item: PlanItem): void;
  onCreate(kind: 'task' | 'defect'): void;
  onOpen(): void;
  onOpenSource(url: string): Promise<void>;
  onContinue(): Promise<void>;
  onSave(schedule: TaskSchedule | null): Promise<boolean>;
  onLink(id: string | null): Promise<boolean>;
  conversations: readonly NativeConversationChoice[];
  onOpenConversation(conversation: NativeConversationChoice): void;
}

const planDateFormat = 'YYYY-MM-DD';
const planDatePickerChinese = planDatePickerChineseModule.default ?? planDatePickerChineseModule;
const firstPlanDate = dayjs(new Date('0001-01-01T00:00:00'));
const lastPlanDate = dayjs(new Date('9999-12-31T00:00:00'));

function planPickerDate(value: string) {
  return value ? dayjs(new Date(`${value}T00:00:00`)) : null;
}

function planDetailsPopupContainer(trigger: HTMLElement): HTMLElement {
  return trigger.closest<HTMLElement>('.task-plan-details') ?? trigger;
}

/** 需求详情里只展示会话自身的运行状态，计划状态仍归需求。 */
function planConversationStateLabel(state: string, zh: boolean): string {
  const labels: Record<string, [string, string]> = {
    connecting: ['连接中', 'Connecting'],
    reconnecting: ['重连中', 'Reconnecting'],
    paused: ['已暂停', 'Paused'],
    queued: ['排队中', 'Queued'],
    streaming: ['进行中', 'Responding'],
    pending_approval: ['等待批准', 'Approval required'],
    pending_user_input: ['待回复', 'Waiting for input'],
    error: ['异常', 'Error'],
    legacy_readonly: ['旧会话只读', 'Legacy read-only'],
  };
  return labels[state]?.[zh ? 0 : 1] ?? state;
}

function PlanDetails(props: PlanDetailsProps) {
  const { item, busy } = props;
  const zh = props.language === 'zh-CN';
  const [draft, setDraft] = useState<TaskSchedule | null>(null);
  const dates = draft ?? item.schedule ?? { startDate: '', endDate: '' };
  const startDate = planPickerDate(dates.startDate);
  const endDate = planPickerDate(dates.endDate);
  const validated = normalizeTaskSchedule(dates);
  const description = item.kind === 'defect' ? item.task.defectCurrentState : item.task.description;
  const zentaoStory = item.source?.kind === 'story' ? item.source : null;
  const detailCode = zentaoStory ? (zh ? `禅道需求 #${zentaoStory.objectId}` : `ZenTao requirement #${zentaoStory.objectId}`) : item.task.taskCode;
  const sourceUrl = item.source?.sourceUrl;
  const sourceSafe = sourceUrl && /^https?:\/\//iu.test(sourceUrl);
  const continueAction = useAsyncAction(props.onContinue);
  const linked = props.requirements.some((entry) => entry.task.id === item.requirementId) ? (item.requirementId ?? '') : '';
  const requirementConversations = props.conversations.filter((conversation) => !conversation.archived);

  async function submit() {
    if (!validated || busy) return;
    if (await props.onSave(validated)) setDraft(null);
  }

  return (
    <div className="task-plan-details-body">
      <header>
        <div>
          <small>{[props.project, detailCode].filter(Boolean).join(' · ')}</small>
          <h2>{item.task.title}</h2>
        </div>
        <Button type="text" className="task-plan-close" aria-label={zh ? '关闭详情' : 'Close details'} onClick={props.onClose}>
          <XIcon size={18} />
        </Button>
      </header>
      <div className="task-plan-detail-status">
        <Tag variant="outlined" color={planStatusTagColor(item.task.managementStatus)} className="task-plan-status">
          {props.status}
        </Tag>
      </div>
      <Form className="task-plan-date-form" onFinish={() => void submit()}>
        <label>
          {zh ? '计划开始' : 'Planned start'}
          <DatePicker
            className="task-plan-date-picker"
            size="small"
            format={planDateFormat}
            locale={zh ? planDatePickerChinese : undefined}
            minDate={firstPlanDate}
            maxDate={endDate ?? lastPlanDate}
            value={startDate}
            getPopupContainer={planDetailsPopupContainer}
            onChange={(date) => setDraft({ ...dates, startDate: date?.format(planDateFormat) ?? '' })}
          />
        </label>
        <label>
          {zh ? '计划结束' : 'Planned end'}
          <DatePicker
            className="task-plan-date-picker"
            size="small"
            format={planDateFormat}
            locale={zh ? planDatePickerChinese : undefined}
            minDate={startDate ?? firstPlanDate}
            maxDate={lastPlanDate}
            value={endDate}
            getPopupContainer={planDetailsPopupContainer}
            onChange={(date) => setDraft({ ...dates, endDate: date?.format(planDateFormat) ?? '' })}
          />
        </label>
        <div className="task-plan-detail-actions">
          <Button htmlType="submit" size="small" type="primary" disabled={!validated || busy} loading={busy}>
            {zh ? '保存排期' : 'Save schedule'}
          </Button>
          {item.task.schedule ? (
            <Button
              size="small"
              disabled={busy}
              onClick={async () => {
                if (await props.onSave(null)) setDraft(null);
              }}
            >
              {zh ? '清除排期' : 'Clear schedule'}
            </Button>
          ) : null}
          {item.schedule && !item.task.schedule ? <small>{zh ? '由子项汇总' : 'Calculated from children'}</small> : null}
        </div>
      </Form>
      {item.kind !== 'requirement' ? (
        <Select
          aria-label={zh ? '关联需求' : 'Linked requirement'}
          size="small"
          value={linked}
          options={[{ value: '', label: zh ? '未关联需求' : 'No linked requirement' }, ...props.requirements.map((entry) => ({ value: entry.task.id, label: entry.task.title }))]}
          getPopupContainer={planDetailsPopupContainer}
          onChange={(value) => {
            if (value !== linked) void props.onLink(value || null);
          }}
          disabled={busy || props.requirements.length === 0}
        />
      ) : (
        <>
          <div className="task-plan-detail-actions">
            <Button size="small" onClick={() => props.onCreate('task')}>
              {zh ? '拆任务' : 'Add task'}
            </Button>
            <Button size="small" onClick={() => props.onCreate('defect')}>
              {zh ? '登记 Bug' : 'Add bug'}
            </Button>
          </div>
          {props.children.length ? (
            <ul className="task-plan-child-list">
              {props.children.map((child) => (
                <li key={child.task.id}>
                  <TaskPlanTypeTag kind={child.kind} language={props.language} />
                  <Button type="text" className="task-plan-item-title" onClick={() => props.onSelect(child)}>
                    <span>{child.task.title}</span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
      {description?.trim() ? <p className="task-plan-description">{description}</p> : null}
      {item.kind === 'requirement' ? (
        <section className="task-plan-conversations" aria-label={zh ? '需求会话' : 'Requirement conversations'}>
          <header>
            <strong>{zh ? `需求会话${requirementConversations.length ? ` · ${requirementConversations.length}` : ''}` : `Conversations${requirementConversations.length ? ` · ${requirementConversations.length}` : ''}`}</strong>
          </header>
          {requirementConversations.length ? (
            <ul className="task-plan-conversation-list">
              {requirementConversations.map((conversation) => (
                <li key={conversation.id}>
                  <Button type="text" className="task-plan-conversation-item" onClick={() => props.onOpenConversation(conversation)}>
                    <span>{conversation.title.trim() || item.task.title}</span>
                    {conversation.listRuntimeState && conversation.listRuntimeState !== 'ready' ? <small>{planConversationStateLabel(conversation.listRuntimeState, zh)}</small> : null}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="task-plan-conversation-empty">{zh ? '还没有会话。点击“开始会话”会在需求分支下创建第一个会话。' : 'No conversations yet. Start a conversation to work on this requirement.'}</p>
          )}
        </section>
      ) : null}
      <footer className="task-plan-detail-actions">
        <Button size="small" loading={continueAction.pending} onClick={continueAction.execute}>
          {item.kind === 'requirement' ? (requirementConversations.length ? (zh ? '继续会话' : 'Continue conversation') : zh ? '开始会话' : 'Start conversation') : zh ? '继续开发' : 'Continue development'}
        </Button>
        <Button size="small" onClick={props.onOpen}>
          {item.kind === 'requirement' ? (zh ? '需求详情' : 'Requirement details') : zh ? '任务详情' : 'Task details'}
        </Button>
        {sourceSafe ? (
          <Button size="small" onClick={() => void props.onOpenSource(sourceUrl)}>
            {zh ? '禅道原单' : 'Open in ZenTao'}
          </Button>
        ) : null}
      </footer>
    </div>
  );
}
