import {
  formatTaskManagementStatusLabel,
  normalizeTaskSchedule,
  temporaryWorkspaceId,
  type TaskManagementStatusDefinition,
  type TaskSchedule,
  type TaskType,
  type ZentaoInstanceRecord,
  type ZentaoLinkKind,
  type ZentaoPlanItem,
} from '@astra/shared';
import { Alert, Button, Empty, Form, Input, Segmented, Select, Table, Tag, type TableColumnsType } from '@skylight-f/tl-design';
import { CaretLeftIcon } from '@phosphor-icons/react/dist/csr/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppShellSettings } from '../features/settings/settingsContracts.js';
import { TLDesignScope } from '../ui/TLDesignScope.js';
import { useAsyncAction } from '../ui/useAsyncAction.js';
import type { TaskRecord, UpdateTaskRelationshipsRequest, UpdateTaskRequest } from '../features/tasks/taskContracts.js';
import type { TaskEditResult } from './TaskDetailPaneContent.js';
import { TaskPlanTimeline, TaskPlanTypeIcon, type PlanTimelineRow } from './TaskPlanTimeline.js';
import { buildPlanItems, formatPlanRange, planPeriod, stepPlanPeriod, todayForPlan, type PlanItem, type PlanKind, type PlanScale } from './taskPlanModel.js';
import { resolveTaskManagementStatus } from './taskWorkspaceModel.js';
import { useZentaoPlanFeed, type ZentaoPlanClient } from './useZentaoPlanFeed.js';
import './task-plan.css';

type Language = 'zh-CN' | 'en-US';
type PlanView = PlanKind | 'all' | 'gantt';
type PlanProject = { id: string; name: string };
type PlanSource = 'all' | 'zentao' | 'local';
type PlanColumn = 'title' | 'source' | 'project' | 'requirement' | 'severity' | 'status' | 'priority' | 'dates';
type PlanTableRow = Partial<Record<PlanColumn, ReactNode>> & { key: string; group?: PlanKind; selected?: boolean; fullWidth?: boolean };

const planKinds: readonly PlanKind[] = ['requirement', 'task', 'defect'];
const views: readonly PlanView[] = ['all', ...planKinds, 'gantt'];
const zentaoKinds: Record<PlanKind, ZentaoLinkKind> = { requirement: 'story', task: 'task', defect: 'bug' };
const participationBatchSize = 40;
const planKindsByZentao: Record<ZentaoLinkKind, PlanKind> = { story: 'requirement', task: 'task', bug: 'defect' };
const viewLabels = {
  'zh-CN': { all: '全部计划', requirement: '需求池', task: '任务', defect: 'Bug', gantt: '甘特图' },
  'en-US': { all: 'All plans', requirement: 'Backlog', task: 'Tasks', defect: 'Bugs', gantt: 'Gantt' },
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
  onCreate(type: TaskType, projectId: string, parent?: TaskRecord): void;
  onImport?(projectId: string, tasks: TaskRecord[]): void;
  onOpenSource(url: string): Promise<boolean>;
  onOpen(task: TaskRecord): void;
  onContinue(task: TaskRecord): Promise<void>;
  onUpdateSchedule(id: string, input: UpdateTaskRequest): Promise<TaskEditResult>;
  onUpdateRelationship(id: string, input: UpdateTaskRelationshipsRequest): Promise<TaskEditResult>;
}

function usePlanTasks(projectIds: string, loadTasks: TaskPlanWorkspaceProps['loadProjectTasks'], knownTasks: readonly TaskRecord[]) {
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

export function TaskPlanWorkspace(props: TaskPlanWorkspaceProps) {
  const lang = props.language;
  const zh = lang === 'zh-CN';
  const [view, setView] = useState<PlanView>('all');
  const [projectFilter, setProjectFilter] = useState('');
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<PlanSource>('all');
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [participationLimits, setParticipationLimits] = useState<Partial<Record<PlanKind, number>>>({});
  const [requirementFilter, setRequirementFilter] = useState('unscheduled');
  const [onlyUnscheduled, setOnlyUnscheduled] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const groupSections = useRef<Partial<Record<PlanKind, HTMLElement | null>>>({});
  const [collapsedPlanGroups, setCollapsedPlanGroups] = useState<ReadonlySet<PlanKind>>(new Set());
  const [anchor, setAnchor] = useState(todayForPlan);
  const [scale, setScale] = useState<PlanScale>('week');
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const requests = useRef(new Set<string>());
  const [feedback, setFeedback] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const projects = useMemo(() => props.projects.filter((project) => project.id !== temporaryWorkspaceId), [props.projects]);
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const scope = projectNames.has(projectFilter) ? projectFilter : '';
  const createProject = scope || (props.activeProjectId && projectNames.has(props.activeProjectId) ? props.activeProjectId : projects[0]?.id);
  const projectIds = projects
    .map((project) => project.id)
    .sort()
    .join('\n');
  const { tasks, loading, failed, reload } = usePlanTasks(projectIds, props.loadProjectTasks, props.knownTasks);
  const items = useMemo(() => buildPlanItems(tasks), [tasks]);
  const byId = useMemo(() => new Map(items.map((item) => [item.task.id, item])), [items]);
  const showZentao = view !== 'gantt' && sourceFilter !== 'local' && Boolean(props.zentaoClient);
  const remoteKind = showZentao ? (view === 'all' ? 'all' : zentaoKinds[view]) : undefined;
  const feed = useZentaoPlanFeed(props.zentaoClient, props.zentaoInstances, remoteKind);
  const remoteItems = useMemo(() => new Map(feed.items.map((item) => [zentaoPlanKey(item), item])), [feed.items]);
  const scopedItems = items.filter((item) => !scope || item.task.projectId === scope);
  const remoteKeyOf = (item: PlanItem) => (item.source?.instanceId === feed.instanceId ? zentaoPlanKey(item.source) : '');
  const linkedKeys = new Set(scopedItems.map(remoteKeyOf));
  const snapshotOf = (item: PlanItem) => remoteItems.get(remoteKeyOf(item));
  const isInZentaoScope = (item: PlanItem) => view === 'gantt' || feed.scope === 'project' || !item.fromZentao || Boolean(snapshotOf(item));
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
      (sourceFilter === 'all' || item.fromZentao === (sourceFilter === 'zentao')) &&
      isInZentaoScope(item) &&
      (view === 'gantt' || !status || (remote ? `zentao:${remote.status}` : `local:${resolveTaskManagementStatus(task)}`) === status) &&
      (view === 'gantt' || !priorityFilter || (remote ? zentaoPlanPriority(remote.priority) : task.priority) === priorityFilter) &&
      (!search || [remote?.title, task.title, task.taskCode, source?.objectId && `#${source.objectId}`, projectNames.get(task.projectId)].some((word) => word?.toLocaleLowerCase().includes(search)))
    );
  });
  const awaiting = filtered.filter((item) => !item.schedule);
  const list = filtered
    .filter((item) => (view === 'all' || item.kind === view) && (view !== 'requirement' || requirementFilter === 'all' || !item.schedule))
    .sort((a, b) => {
      const priority = (a.task.priority ?? 'p9').localeCompare(b.task.priority ?? 'p9');
      return priority || (b.task.updatedAt ?? '').localeCompare(a.task.updatedAt ?? '');
    });
  const remoteList = [...remoteItems.values()].filter(
    (item) =>
      !linkedKeys.has(zentaoPlanKey(item)) &&
      (view !== 'requirement' || requirementFilter === 'all' || !item.schedule) &&
      (!status || `zentao:${item.status}` === status) &&
      (!priorityFilter || zentaoPlanPriority(item.priority) === priorityFilter) &&
      (!search || [item.title, `#${item.objectId}`, item.projectName ?? feed.project?.name].some((word) => word?.toLocaleLowerCase().includes(search))),
  );
  const listKinds = view === 'all' ? planKinds : view === 'gantt' ? [] : [view];
  const listGroups = listKinds.map((kind) => {
    const localRows = list.filter((item) => item.kind === kind);
    const remoteRows = remoteList.filter((item) => planKindsByZentao[item.kind] === kind);
    const label = kind === 'requirement' && view === 'all' ? (zh ? '需求' : 'Requirements') : viewLabels[lang][kind];
    return { kind, label, localRows, remoteRows, count: localRows.length + remoteRows.length };
  });
  const showRelatedRequirement = view !== 'requirement';
  const showSeverity = view === 'all' || view === 'defect';
  const days = useMemo(() => planPeriod(anchor, scale), [anchor, scale]);
  const firstDate = days[0]!.date;
  const lastDate = days.at(-1)!.date;
  const timelineRows = view === 'gantt' && !onlyUnscheduled ? groupTimelineRows(filtered, byId, firstDate, lastDate, collapsed) : [];
  const selectedItem = selectedId ? byId.get(selectedId) : undefined;
  const selected = selectedItem && isInZentaoScope(selectedItem) ? selectedItem : undefined;
  const selectedChildren = selected?.kind === 'requirement' ? items.filter((item) => item.requirementId === selected.task.id) : [];
  const sameProjectRequirements = selected && selected.kind !== 'requirement' ? items.filter((item) => item.kind === 'requirement' && item.task.projectId === selected.task.projectId) : [];

  function selectItem(item: PlanItem) {
    if (!selectedId && document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    setSelectedId(item.task.id);
    setFeedback(null);
  }

  function closeDetails() {
    setSelectedId(null);
    opener.current?.focus();
    opener.current = null;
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
    return save(item, (expectedUpdatedAt) => props.onUpdateSchedule(item.task.id, { expectedUpdatedAt, schedule }));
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
    { key: 'project', title: zh ? '项目' : 'Project', width: 'clamp(104px, 14vw, 204px)' },
    { key: 'requirement', title: zh ? '关联需求' : 'Requirement', width: 'clamp(104px, 13vw, 208px)' },
    { key: 'severity', title: zh ? '严重程度' : 'Severity', width: 82 },
    { key: 'status', title: zh ? '状态' : 'Status', width: 94 },
    { key: 'priority', title: zh ? '优先级' : 'Priority', width: 66 },
    { key: 'dates', title: zh ? '计划日期' : 'Planned dates', width: 125 },
  ];
  const visibleColumns = columnDefinitions.filter(({ key }) => (key !== 'requirement' || showRelatedRequirement) && (key !== 'severity' || showSeverity));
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
            <TaskPlanTypeIcon kind={kind} />
            <span>{label}</span>
            <span className="task-plan-group-count">{count}</span>
          </Button>
        ),
      });
    }
    if (!expanded) return rows;
    for (const item of localRows) {
      const remote = snapshotOf(item);
      const code = [item.task.taskCode, item.source && `#${item.source.objectId}`].filter(Boolean).join(' · ');
      const priority = remote ? zentaoPlanPriority(remote.priority) : item.task.priority;
      rows.push({
        key: item.task.id,
        selected: item.task.id === selectedId,
        title: (
          <div className="task-plan-item-cell">
            <TaskPlanTypeIcon kind={item.kind} />
            <Button type="text" className="task-plan-item-title" onClick={() => selectItem(item)}>
              <span>{remote?.title ?? item.task.title}</span>
              {code ? <small>{code}</small> : null}
            </Button>
          </div>
        ),
        source: <PlanSourceTag zentao={item.fromZentao} language={lang} />,
        project: projectNames.get(item.task.projectId) ?? '—',
        requirement: (item.requirementId && byId.get(item.requirementId)?.task.title) || (remote && zentaoStoryLabel(remote)) || '—',
        severity: remote?.bugSeverity ?? item.source?.bugSeverity ?? '—',
        status: (
          <Tag variant="filled" className="task-plan-status" data-status={remote ? undefined : item.task.managementStatus}>
            {remote ? zentaoStatusLabel(remote, lang) : statusLabel(item)}
          </Tag>
        ),
        priority: priority?.toUpperCase() ?? '—',
        dates: (
          <Button type="text" className="task-plan-text-action" onClick={() => selectItem(item)}>
            {item.schedule ? formatPlanRange(item.schedule, lang) : zh ? '安排日期' : 'Schedule'}
          </Button>
        ),
      });
    }
    for (const item of remoteRows.slice(0, remoteLimit)) {
      rows.push({
        key: 'zentao:' + zentaoPlanKey(item),
        title: (
          <div className="task-plan-item-cell">
            <TaskPlanTypeIcon kind={planKindsByZentao[item.kind]} />
            <Button type="text" className="task-plan-item-title" title={zh ? '打开禅道原单' : 'Open in ZenTao'} onClick={() => void openSource(item.sourceUrl)}>
              <span>{item.title}</span>
              <small>#{item.objectId}</small>
            </Button>
          </div>
        ),
        source: <PlanSourceTag zentao language={lang} />,
        project: item.projectName || feed.project?.name || '—',
        requirement: zentaoStoryLabel(item),
        severity: item.bugSeverity ?? '—',
        status: (
          <Tag variant="filled" className="task-plan-status">
            {zentaoStatusLabel(item, lang)}
          </Tag>
        ),
        priority: zentaoPlanPriority(item.priority)?.toUpperCase() ?? '—',
        dates: item.schedule ? formatPlanRange(item.schedule, lang) : (item.deadline ?? '—'),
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
        <h1>{zh ? '计划' : 'Plan'}</h1>
        <div className="task-plan-heading-actions">
          {createProject && props.onImport ? <Button onClick={() => props.onImport?.(createProject, tasks)}>{zh ? '从禅道导入' : 'Import from ZenTao'}</Button> : null}
          <Button
            type="primary"
            disabled={!createProject}
            onClick={() => {
              if (createProject) props.onCreate(view === 'all' || view === 'gantt' ? 'requirement' : view, createProject);
            }}
          >
            {zh ? '新建' : 'New'}
          </Button>
        </div>
      </header>
      <div className="task-plan-tabs">
        <Segmented<PlanView> aria-label={zh ? '计划视图' : 'Planning views'} value={view} options={views.map((value) => ({ value, label: viewLabels[lang][value] }))} onChange={setView} />
      </div>
      <div className="task-plan-toolbar">
        <Select
          aria-label={zh ? 'Astra 项目' : 'Astra project'}

          value={scope}
          options={[{ value: '', label: zh ? '全部 Astra 项目' : 'All Astra projects' }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
          onChange={(value) => {
            setProjectFilter(value);
            if (value && selected?.task.projectId !== value) closeDetails();
          }}
        />
        <Select<PlanSource>
          aria-label={zh ? '来源' : 'Source'}

          value={sourceFilter}
          options={[
            { value: 'all', label: zh ? '全部来源' : 'All sources' },
            { value: 'zentao', label: zh ? '禅道' : 'ZenTao' },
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
              {zh ? '未排期' : 'Unscheduled'} {awaiting.length}
            </Button>
            <div className="task-plan-period">
              <Button onClick={() => setAnchor(todayForPlan())}>{zh ? '今天' : 'Today'}</Button>
              <div className="task-plan-period-step">
                <Button type="text" aria-label={zh ? '上一时段' : 'Previous period'} onClick={() => setAnchor(stepPlanPeriod(firstDate, scale, -1))}>
                  <CaretLeftIcon size={14} />
                </Button>
                <span>{formatPlanRange({ startDate: firstDate, endDate: lastDate }, lang)}</span>
                <Button type="text" aria-label={zh ? '下一时段' : 'Next period'} onClick={() => setAnchor(stepPlanPeriod(firstDate, scale, 1))}>
                  <CaretRightIcon size={14} />
                </Button>
              </div>
              <Select<PlanScale>
                aria-label={zh ? '日期范围' : 'Date scale'}

                value={scale}
                options={[
                  { value: 'week', label: zh ? '周' : 'Week' },
                  { value: 'month', label: zh ? '月' : 'Month' },
                ]}
                onChange={setScale}
              />
            </div>
          </>
        ) : (
          <>
            {view === 'requirement' ? (
              <Select
                aria-label={zh ? '排期状态' : 'Scheduling state'}

                value={requirementFilter}
                options={[
                  { value: 'unscheduled', label: zh ? '未排期' : 'Unscheduled' },
                  { value: 'all', label: zh ? '全部需求' : 'All requirements' },
                ]}
                onChange={setRequirementFilter}
              />
            ) : null}
            <Select aria-label={zh ? '状态' : 'Status'} value={status} options={[{ value: '', label: zh ? '全部状态' : 'All statuses' }, ...statusOptions]} onChange={setStatusFilter} />
            <Select aria-label={zh ? '优先级' : 'Priority'} value={priorityFilter} options={[{ value: '', label: zh ? '全部优先级' : 'All priorities' }, ...priorityOptions]} onChange={setPriorityFilter} />
          </>
        )}
      </div>
      {showZentao ? <ZentaoPlanScope instances={props.zentaoInstances} feed={feed} language={lang} showSetupHint={sourceFilter === 'zentao'} onScopeChange={closeDetails} /> : null}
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
              <TaskPlanTypeIcon kind={kind} />
              <span>{label}</span>
              <span className="task-plan-group-count">{count}</span>
            </Button>
          ))}
        </nav>
      ) : null}
      <div className="task-plan-content" data-view={view}>
        {view === 'gantt' ? (
          <TaskPlanTimeline
            language={lang}
            today={todayForPlan()}
            days={days}
            rows={timelineRows}
            onlyUnscheduled={onlyUnscheduled}
            unscheduled={awaiting}
            selectedId={selectedId}
            completedStatusId={props.completedStatusId}
            busyIds={busyIds}
            statusLabel={statusLabel}
            onSelect={selectItem}
            onSave={saveSchedule}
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
              size="small"
              rowKey="key"
              columns={columns}
              dataSource={tableRows}
              pagination={false}
              tableLayout="fixed"
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={zh ? '没有匹配的事项' : 'No matching items'} /> }}
              onRow={(row) => ({
                className: row.group ? 'task-plan-group-heading' : row.fullWidth ? 'task-plan-group-empty' : '',
                'data-kind': row.group,
                'data-selected': row.selected || undefined,
              })}
            />
          </div>
        )}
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
            onClose={closeDetails}
            onSelect={selectItem}
            onCreate={(kind) => props.onCreate(kind, selected.task.projectId, selected.task)}
            onOpen={() => props.onOpen(selected.task)}
            onOpenSource={openSource}
            onContinue={() => props.onContinue(selected.task)}
            onSave={(dates) => saveSchedule(selected, dates)}
            onLink={(parentTaskId) => save(selected, (expectedUpdatedAt) => props.onUpdateRelationship(selected.task.id, { expectedUpdatedAt, parentTaskId }))}
          />
        ) : null}
      </div>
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
    <Tag variant="filled" className="task-plan-source" data-zentao={zentao || undefined}>
      {zentao ? (zh ? '禅道' : 'ZenTao') : 'Astra'}
    </Tag>
  );
}

function zentaoPlanKey(item: Pick<ZentaoPlanItem, 'kind' | 'objectId'>) {
  return `${item.kind}:${item.objectId}`;
}

function ZentaoPlanScope({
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
    return showSetupHint ? <div className="task-plan-feedback">{zh ? '在设置中连接禅道账号后，这里会显示指派给你的事项。' : 'Connect a ZenTao account in Settings to see items assigned to you.'}</div> : null;
  }
  const projectScope = feed.scope === 'project';
  const message = feed.failed
    ? zh
      ? '禅道读取失败，请重试。'
      : 'Could not load ZenTao. Try again.'
    : feed.loading
      ? zh
        ? '正在读取禅道…'
        : 'Loading ZenTao…'
      : projectScope && !feed.project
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
  return (
    <div className="task-plan-toolbar task-plan-zentao-scope" aria-label={zh ? '禅道范围' : 'ZenTao scope'}>
      <span>{zh ? '禅道范围' : 'ZenTao scope'}</span>
      <Select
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
        <Select aria-label={zh ? '禅道账号' : 'ZenTao account'} value={feed.instanceId} options={instances.map((entry) => ({ value: entry.id, label: `${entry.account} · ${new URL(entry.host).host}` }))} onChange={feed.selectInstance} />
      ) : null}
      {projectScope ? (
        <>
          <span>{zh ? '禅道项目' : 'ZenTao project'}</span>
          <Select
            aria-label={zh ? '禅道项目' : 'ZenTao project'}
            value={feed.project?.id ?? ''}
            options={feed.projects?.map((entry) => ({ value: entry.id, label: entry.name })) ?? []}
            disabled={!feed.projects?.length}
            onChange={feed.selectProject}
          />
        </>
      ) : null}
      {feed.showExecution ? (
        <>
          <span>{zh ? '执行' : 'Execution'}</span>
          <Select
            aria-label={zh ? '禅道执行' : 'ZenTao execution'}
            value={feed.executionId ?? ''}
            options={feed.executions?.map((entry) => ({ value: entry.id, label: entry.name })) ?? []}
            disabled={!feed.executions?.length}
            onChange={feed.selectExecution}
          />
        </>
      ) : null}
      <Button disabled={feed.loading} onClick={feed.refresh}>
        {feed.failed ? (zh ? '重试' : 'Retry') : zh ? '刷新禅道' : 'Refresh ZenTao'}
      </Button>
      {message ? <span role={feed.failed ? 'alert' : 'status'}>{message}</span> : null}
    </div>
  );
}

function groupTimelineRows(items: PlanItem[], byId: ReadonlyMap<string, PlanItem>, firstDate: string, lastDate: string, collapsed: ReadonlySet<string>): PlanTimelineRow[] {
  const visible = new Map<string, PlanItem>();
  for (const item of items) {
    if (!item.schedule || item.schedule.startDate > lastDate || item.schedule.endDate < firstDate) continue;
    let ancestor: PlanItem | undefined = item;
    while (ancestor && !visible.has(ancestor.task.id)) {
      visible.set(ancestor.task.id, ancestor);
      ancestor = ancestor.requirementId ? byId.get(ancestor.requirementId) : undefined;
    }
  }
  const children = new Map<string | null, PlanItem[]>();
  for (const item of visible.values()) {
    const parent = item.requirementId && visible.has(item.requirementId) ? item.requirementId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(item);
    children.set(parent, siblings);
  }
  const rows: PlanTimelineRow[] = [];
  function addRows(parentId: string | null) {
    for (const item of children.get(parentId) ?? []) {
      const expandable = children.has(item.task.id);
      const isCollapsed = expandable && collapsed.has(item.task.id);
      rows.push({ item, nested: parentId !== null, expandable, collapsed: isCollapsed });
      if (expandable && !isCollapsed) addRows(item.task.id);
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
}

function PlanDetails(props: PlanDetailsProps) {
  const { item, busy } = props;
  const zh = props.language === 'zh-CN';
  const [draft, setDraft] = useState<TaskSchedule | null>(null);
  const dates = draft ?? item.schedule ?? { startDate: '', endDate: '' };
  const validated = normalizeTaskSchedule(dates);
  const description = item.kind === 'defect' ? item.task.defectCurrentState : item.task.description;
  const sourceUrl = item.source?.sourceUrl;
  const sourceSafe = sourceUrl && /^https?:\/\//iu.test(sourceUrl);
  const continueAction = useAsyncAction(props.onContinue);
  const linked = props.requirements.some((entry) => entry.task.id === item.requirementId) ? (item.requirementId ?? '') : '';

  async function submit() {
    if (!validated || busy) return;
    if (await props.onSave(validated)) setDraft(null);
  }

  return (
    <aside className="task-plan-details" aria-label={zh ? '事项详情' : 'Item details'}>
      <header>
        <div>
          <small>{[props.project, item.task.taskCode].filter(Boolean).join(' · ')}</small>
          <h2>{item.task.title}</h2>
        </div>
        <Button type="text" className="task-plan-close" aria-label={zh ? '关闭详情' : 'Close details'} onClick={props.onClose}>
          <XIcon size={18} />
        </Button>
      </header>
      <div className="task-plan-detail-status">
        <Tag variant="filled" className="task-plan-status" data-status={item.task.managementStatus}>
          {props.status}
        </Tag>
      </div>
      <Form className="task-plan-date-form" onFinish={() => void submit()}>
        <label>
          {zh ? '计划开始' : 'Planned start'}
          <Input type="date" size="small" required min="0001-01-01" max={dates.endDate || '9999-12-31'} value={dates.startDate} onChange={(event) => setDraft({ ...dates, startDate: event.target.value })} />
        </label>
        <label>
          {zh ? '计划结束' : 'Planned end'}
          <Input type="date" size="small" required min={dates.startDate || '0001-01-01'} max="9999-12-31" value={dates.endDate} onChange={(event) => setDraft({ ...dates, endDate: event.target.value })} />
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
                  <TaskPlanTypeIcon kind={child.kind} />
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
      <footer className="task-plan-detail-actions">
        {item.kind !== 'requirement' ? (
          <Button size="small" loading={continueAction.pending} onClick={continueAction.execute}>
            {zh ? '继续开发' : 'Continue development'}
          </Button>
        ) : null}
        <Button size="small" onClick={props.onOpen}>
          {zh ? '打开任务' : 'Open task'}
        </Button>
        {sourceSafe ? (
          <Button size="small" onClick={() => void props.onOpenSource(sourceUrl)}>
            {zh ? '禅道原单' : 'Open in ZenTao'}
          </Button>
        ) : null}
      </footer>
    </aside>
  );
}
