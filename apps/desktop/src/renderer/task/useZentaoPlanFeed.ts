import type { ZentaoInstanceRecord, ZentaoLinkKind, ZentaoPlanItemsRequest } from '@astra/shared';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { CachedQuery } from '../cachedQuery.js';
import type { IntegrationApiClient } from '../features/integrations/integrationApiClient.js';
import { AstraApiError } from '../transport/localApiTransport.js';
import { readPlanFeedCache, writePlanFeedCache } from './zentaoPlanFeedCache.js';

export type ZentaoPlanClient = Pick<IntegrationApiClient, 'loadZentaoProjects' | 'loadZentaoExecutions' | 'loadZentaoPlanItems'>;
type ZentaoPlanScope = ZentaoPlanItemsRequest['scope'];

type PlanResources = {
  projects: Awaited<ReturnType<ZentaoPlanClient['loadZentaoProjects']>>;
  executions: Awaited<ReturnType<ZentaoPlanClient['loadZentaoExecutions']>>;
  items: Awaited<ReturnType<ZentaoPlanClient['loadZentaoPlanItems']>>;
};
type PlanCache = { [Key in keyof PlanResources]: Map<string, CachedQuery<PlanResources[Key]>> };

const planFreshForMs = 5 * 60_000;
const planCacheByClient = new WeakMap<ZentaoPlanClient, PlanCache>();
const subscribeEmpty = () => () => {};
const readEmpty = () => undefined;

function planQuery<Key extends keyof PlanResources>(client: ZentaoPlanClient, resource: Key, key: string, load: () => Promise<PlanResources[Key]>) {
  const cache = planCacheByClient.get(client) ?? { projects: new Map(), executions: new Map(), items: new Map() };
  planCacheByClient.set(client, cache);
  const queries: PlanCache[Key] = cache[resource];
  /** 成功取数写回本地副本；重启后由快照首帧显示，旧快照立即触发后台刷新。 */
  const query =
    queries.get(key) ??
    new CachedQuery<PlanResources[Key]>(
      async () => {
        const value = await load();
        writePlanFeedCache(resource, key, value);
        return value;
      },
      planFreshForMs,
      readPlanFeedCache(resource, key),
    );
  queries.delete(key);
  queries.set(key, query);
  if (queries.size > 32) queries.delete(queries.keys().next().value!);
  return query;
}

function usePlanResource<Key extends keyof PlanResources>(client: ZentaoPlanClient | undefined, resource: Key, key: string, load: (client: ZentaoPlanClient) => Promise<PlanResources[Key]>) {
  const query = useMemo(() => (client && key ? planQuery(client, resource, key, () => load(client)) : undefined), [client, key, load, resource]);
  const result = useSyncExternalStore(query?.subscribe ?? subscribeEmpty, query?.getSnapshot ?? readEmpty);
  useEffect(() => {
    void query?.load().catch(() => {});
  }, [query]);
  const denied = result?.error instanceof AstraApiError && [401, 403, 404].includes(result.error.status);
  return {
    /** 认证失效但已有本地副本时继续展示，避免同步失败清空列表。 */
    data: denied && !result?.hasValue ? undefined : (result?.value ?? undefined),
    loading: Boolean(query && !result?.hasValue && !result?.error),
    refreshing: result?.refreshing ?? false,
    failed: Boolean(result?.error),
    refresh: () => void query?.load(true).catch(() => {}),
  };
}

function useZentaoPlanItems(client: ZentaoPlanClient | undefined, instanceKey: string, instanceId: string, kind: ZentaoLinkKind, scope: ZentaoPlanScope, enabled: boolean, projectId: string, executionId?: string) {
  const load = useCallback((api: ZentaoPlanClient) => api.loadZentaoPlanItems(instanceId, scope === 'project' ? { kind, scope, projectId, executionId } : { kind, scope }), [instanceId, kind, scope, projectId, executionId]);
  const canRead = enabled && instanceId && (scope !== 'project' || (projectId && (kind !== 'task' || executionId)));
  return usePlanResource(client, 'items', canRead ? JSON.stringify([instanceKey, kind, scope, projectId, executionId]) : '', load);
}

export function useZentaoPlanFeed(client: ZentaoPlanClient | undefined, instances: readonly ZentaoInstanceRecord[], kind: ZentaoLinkKind | 'all' | undefined) {
  const [selection, setSelection] = useState({ instanceId: '', projectId: '', executionId: '' });
  const [scope, setScope] = useState<ZentaoPlanScope>('assigned');
  const instance = instances.find((entry) => entry.id === selection.instanceId) ?? instances[0];
  const instanceId = instance?.id ?? '';
  // 当前已验证实例及配置版本共同隔离数据，账号或凭据变化后重新读取。
  const instanceKey = instance ? JSON.stringify([instance.id, instance.host, instance.basePath, instance.account, instance.updatedAt]) : '';
  const loadProjects = useCallback((api: ZentaoPlanClient) => api.loadZentaoProjects(instanceId), [instanceId]);
  const projects = usePlanResource(client, 'projects', kind ? instanceKey : '', loadProjects);
  const project = scope === 'project' ? (projects.data?.find((entry) => entry.id === selection.projectId) ?? projects.data?.[0]) : undefined;
  const projectId = project?.id ?? '';
  const loadExecutions = useCallback((api: ZentaoPlanClient) => api.loadZentaoExecutions(instanceId, projectId), [instanceId, projectId]);
  const includeTasks = kind === 'task' || kind === 'all';
  const showExecution = scope === 'project' && includeTasks;
  const executions = usePlanResource(client, 'executions', showExecution && projectId ? JSON.stringify([instanceKey, projectId]) : '', loadExecutions);
  const executionId = executions.data?.find((entry) => entry.id === selection.executionId)?.id ?? executions.data?.[0]?.id;
  const stories = useZentaoPlanItems(client, instanceKey, instanceId, 'story', scope, kind === 'story' || kind === 'all', projectId);
  const bugs = useZentaoPlanItems(client, instanceKey, instanceId, 'bug', scope, kind === 'bug' || kind === 'all', projectId);
  const tasks = useZentaoPlanItems(client, instanceKey, instanceId, 'task', scope, includeTasks, projectId, executionId);
  const items = useMemo(() => [...(stories.data?.items ?? []), ...(tasks.data?.items ?? []), ...(bugs.data?.items ?? [])], [stories.data, tasks.data, bugs.data]);
  const confirmed = (resource: typeof stories) => Boolean(resource.data) && !resource.failed && !resource.refreshing && !resource.data?.truncated;
  const confirmedKinds = useMemo<Record<ZentaoLinkKind, boolean>>(
    () => ({ story: confirmed(stories), task: confirmed(tasks), bug: confirmed(bugs) }),
    [stories.data, stories.failed, stories.refreshing, tasks.data, tasks.failed, tasks.refreshing, bugs.data, bugs.failed, bugs.refreshing],
  );
  return {
    instanceId,
    project,
    executionId,
    directory: projects.data,
    projects: projects.data,
    executions: executions.data,
    items,
    /** 各类型远端数据已成功返回且未被截断；缺失项可视为远端已不存在。 */
    confirmedKinds,
    scope,
    setScope,
    showExecution,
    truncated: Boolean(stories.data?.truncated || tasks.data?.truncated || bugs.data?.truncated),
    loading: (scope === 'project' && projects.loading) || executions.loading || stories.loading || tasks.loading || bugs.loading,
    refreshing: (scope === 'project' && projects.refreshing) || executions.refreshing || stories.refreshing || tasks.refreshing || bugs.refreshing,
    failed: (scope === 'project' && projects.failed) || executions.failed || stories.failed || tasks.failed || bugs.failed,
    selectInstance: (value: string) => setSelection({ instanceId: value, projectId: '', executionId: '' }),
    selectProject: (value: string) => setSelection({ instanceId, projectId: value, executionId: '' }),
    selectExecution: (value: string) => setSelection({ instanceId, projectId, executionId: value }),
    refresh: () => {
      projects.refresh();
      executions.refresh();
      stories.refresh();
      tasks.refresh();
      bugs.refresh();
    },
  };
}
