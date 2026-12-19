import { useSyncExternalStore } from 'react';

type State = { apiVersion?: number; entry?: string; version?: string; broken?: boolean; removed?: boolean };
type Operation = 'state' | 'discover' | 'install' | 'disable' | 'enable' | 'remove';
declare global {
  interface Window {
    officialWorkbench?: {
      session(id: string, action: 'connect' | 'call' | 'abort' | 'close', value?: unknown): Promise<unknown>;
      stream(callback: (owner: string, id: number, chunk: Uint8Array) => void): () => void;
      request(action: Operation, sequence?: number): Promise<State & { bytes?: number; sequence?: number }>;
      observe(callback: (value: State) => void): () => void;
    };
  }
}
// 窗口内按项目记住最后一次通过授权检查的选择，不持久化仓库路径。
export const gitSelections = new Map<string, { repositoryId: string; hash: string; path?: string }>();
let current: State = {};
const listeners = new Set<() => void>();
function update(value: State) {
  if (value.removed) gitSelections.clear();
  current = value;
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
      /* 非项目窗口不注册插件。 */
    });
}
export function useOfficialWorkbench() {
  return useSyncExternalStore(subscribe, () => current);
}
export function gitToolDisabled() {
  return Boolean(current.broken || current.removed || (current.version && !current.entry));
}
