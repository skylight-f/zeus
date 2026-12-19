/** 只有显式指定本地工作台的开发服务器才提供这一资源路径。 */
const entry = (import.meta as ImportMeta & { env: { DEV: boolean } }).env.DEV ? document.head.querySelector<HTMLMetaElement>('meta[name="astra-dev-git"]')?.content : undefined;
export const developmentGitEntry = entry && /^\/__workbench\/[a-f0-9-]{36}\/index\.html$/.test(entry) ? entry : undefined;

import { useSyncExternalStore } from 'react';

import type { ProjectNavigationContribution } from '@astra/shared';
type PluginState = { css?: string; version?: string; entry?: string; broken?: boolean };
type State = { source?: PluginState; ready?: boolean; navigation?: ProjectNavigationContribution[]; apiVersion?: number; entry?: string; version?: string; broken?: boolean; removed?: boolean };
type Operation = 'state' | 'discover' | 'install' | 'disable' | 'enable' | 'remove';
declare global {
  interface Window {
    officialWorkbench?: {
      session(id: string, action: 'connect' | 'call' | 'abort' | 'close', value?: unknown): Promise<unknown>;
      stream(callback: (owner: string, id: number, chunk: Uint8Array) => void): () => void;
      request(action: Operation, sequence?: number, id?: 'astra-git' | 'astra-source'): Promise<State & { bytes?: number; sequence?: number }>;
      observe(callback: (value: State) => void): () => void;
    };
  }
}
// 窗口内按项目记住最后一次通过授权检查的选择，不持久化仓库路径。
export const gitSelections = new Map<string, { repositoryId: string; hash: string; path?: string }>();
let current: State = { ready: !window.officialWorkbench };
const listeners = new Set<() => void>();
function update(value: State) {
  if (value.removed) gitSelections.clear();
  current = { ...value, ready: true };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const officialWorkbench = window.officialWorkbench;
if (officialWorkbench) {
  const initial = current;
  officialWorkbench.observe(update);
  void officialWorkbench
    .request('state')
    .then((value) => {
      if (initial === current) update(value);
    })
    .catch(() => {
      if (initial === current) update({});
    });
}
export function useOfficialWorkbench() {
  return useSyncExternalStore(subscribe, () => current);
}
export function gitToolDisabled() {
  return !current.entry && (!developmentGitEntry || Boolean(current.version || current.broken || current.removed));
}

export function sourceToolDisabled() {
  return !current.source?.entry;
}
