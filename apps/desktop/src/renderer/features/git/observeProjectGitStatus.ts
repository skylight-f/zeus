import { projectGitWorkbenchCacheEntry, subscribeProjectGitRefresh, type ProjectGitQueryClient } from '../../git/projectGitWorkbenchState.js';
import type { ProjectGitWorkbenchSnapshot } from './gitContracts.js';

/** 源码和搜索只消费仓库状态。插件写入后通过同一缓存刷新。 */
export function observeProjectGitStatus(client: ProjectGitQueryClient, projectId: string, publish: (snapshot: ProjectGitWorkbenchSnapshot | null) => void): () => void {
  const entry = projectGitWorkbenchCacheEntry(client, projectId);
  function sync(): void {
    const { value } = entry.getSnapshot();
    publish(value?.projectId === projectId ? value : null);
  }
  const unsubscribe = entry.subscribe(sync);
  sync();

  function refresh(force = false): void {
    if (force) entry.invalidate();
    // 后台状态刷新失败保留上次有效值，打开工作台时由工作台展示具体错误。
    void entry.load(force).catch(() => undefined);
  }
  const stop = subscribeProjectGitRefresh(projectId, refresh);
  refresh();
  return () => {
    stop();
    unsubscribe();
  };
}
