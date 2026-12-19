import { projectGitWorkbenchCacheEntry, subscribeProjectGitRefresh, type ProjectGitQueryClient } from '../../git/projectGitWorkbenchState.js';
import type { ProjectGitWorkbenchSnapshot } from './gitContracts.js';

/** 源码和搜索只消费仓库状态。旧工作台接管刷新时仍由同一缓存发布写入回执。 */
export function observeProjectGitStatus(client: ProjectGitQueryClient, projectId: string, publish: (snapshot: ProjectGitWorkbenchSnapshot | null) => void, panelOwnsRefresh: boolean): () => void {
  const entry = projectGitWorkbenchCacheEntry(client, projectId);
  function sync(): void {
    const { value } = entry.getSnapshot();
    publish(value?.projectId === projectId ? value : null);
  }
  const unsubscribe = entry.subscribe(sync);
  sync();
  if (panelOwnsRefresh) return unsubscribe;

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
