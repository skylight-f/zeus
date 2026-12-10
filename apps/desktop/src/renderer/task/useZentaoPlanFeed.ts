import type { ZentaoInstanceRecord, ZentaoLinkKind, ZentaoPlanItemsRequest } from '@astra/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { IntegrationApiClient } from '../features/integrations/integrationApiClient.js';

export type ZentaoPlanClient = Pick<IntegrationApiClient, 'loadZentaoProjects' | 'loadZentaoExecutions' | 'loadZentaoPlanItems'>;
type ZentaoPlanScope = ZentaoPlanItemsRequest['scope'];

type PlanResource<T> = { key: string; data: T; failed: false } | { key: string; data?: undefined; failed: true };

function usePlanResource<T>(client: ZentaoPlanClient | undefined, key: string, revision: number, load: (client: ZentaoPlanClient) => Promise<T>) {
  const [resource, setResource] = useState<PlanResource<T>>();
  const requestKey = key && JSON.stringify([key, revision]);
  useEffect(() => {
    if (!requestKey || !client) return;
    let current = true;
    void load(client).then(
      (data) => {
        if (current) setResource({ key: requestKey, data, failed: false });
      },
      () => {
        if (current) setResource({ key: requestKey, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [client, load, requestKey]);
  const result = requestKey && resource?.key === requestKey ? resource : undefined;
  return { data: result?.data, loading: Boolean(client && requestKey && !result), failed: result?.failed ?? false };
}

function useZentaoPlanItems(client: ZentaoPlanClient | undefined, revision: number, instanceId: string, kind: ZentaoLinkKind, scope: ZentaoPlanScope, enabled: boolean, projectId: string, executionId?: string) {
  const load = useCallback((api: ZentaoPlanClient) => api.loadZentaoPlanItems(instanceId, scope === 'project' ? { kind, scope, projectId, executionId } : { kind, scope }), [instanceId, kind, scope, projectId, executionId]);
  const canRead = enabled && instanceId && (scope !== 'project' || (projectId && (kind !== 'task' || executionId)));
  return usePlanResource(client, canRead ? JSON.stringify([instanceId, kind, scope, projectId, executionId]) : '', revision, load);
}

export function useZentaoPlanFeed(client: ZentaoPlanClient | undefined, instances: readonly ZentaoInstanceRecord[], kind: ZentaoLinkKind | 'all' | undefined) {
  const [selection, setSelection] = useState({ instanceId: '', projectId: '', executionId: '' });
  const [scope, setScope] = useState<ZentaoPlanScope>('assigned');
  const [revision, setRevision] = useState(0);
  const instanceId = instances.find((instance) => instance.id === selection.instanceId)?.id ?? instances[0]?.id ?? '';
  const loadProjects = useCallback((api: ZentaoPlanClient) => api.loadZentaoProjects(instanceId), [instanceId]);
  const projects = usePlanResource(client, kind && scope === 'project' ? instanceId : '', revision, loadProjects);
  const project = projects.data?.find((entry) => entry.id === selection.projectId) ?? projects.data?.[0];
  const projectId = project?.id ?? '';
  const loadExecutions = useCallback((api: ZentaoPlanClient) => api.loadZentaoExecutions(instanceId, projectId), [instanceId, projectId]);
  const includeTasks = kind === 'task' || kind === 'all';
  const showExecution = scope === 'project' && includeTasks;
  const executions = usePlanResource(client, showExecution && projectId ? JSON.stringify([instanceId, projectId]) : '', revision, loadExecutions);
  const executionId = executions.data?.find((entry) => entry.id === selection.executionId)?.id ?? executions.data?.[0]?.id;
  const stories = useZentaoPlanItems(client, revision, instanceId, 'story', scope, kind === 'story' || kind === 'all', projectId);
  const bugs = useZentaoPlanItems(client, revision, instanceId, 'bug', scope, kind === 'bug' || kind === 'all', projectId);
  const tasks = useZentaoPlanItems(client, revision, instanceId, 'task', scope, includeTasks, projectId, executionId);
  const items = useMemo(() => [...(stories.data?.items ?? []), ...(tasks.data?.items ?? []), ...(bugs.data?.items ?? [])], [stories.data, tasks.data, bugs.data]);
  return {
    instanceId,
    project,
    executionId,
    projects: projects.data,
    executions: executions.data,
    items,
    scope,
    setScope,
    showExecution,
    truncated: Boolean(stories.data?.truncated || tasks.data?.truncated || bugs.data?.truncated),
    loading: projects.loading || executions.loading || stories.loading || tasks.loading || bugs.loading,
    failed: projects.failed || executions.failed || stories.failed || tasks.failed || bugs.failed,
    selectInstance: (value: string) => setSelection({ instanceId: value, projectId: '', executionId: '' }),
    selectProject: (value: string) => setSelection({ instanceId, projectId: value, executionId: '' }),
    selectExecution: (value: string) => setSelection({ instanceId, projectId, executionId: value }),
    refresh: () => setRevision((value) => value + 1),
  };
}
