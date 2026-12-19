import { useCallback, useSyncExternalStore } from 'react';

// 项目终端按项目共享：同一项目内所有会话看到的都是同一个终端面板与后台会话。
const openProjectTerminals = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useProjectTerminalVisibility(projectId: string | undefined) {
  const getSnapshot = useCallback(() => (projectId ? openProjectTerminals.has(projectId) : false), [projectId]);
  const open = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const setOpen = useCallback(
    (visible: boolean): void => {
      if (!projectId || openProjectTerminals.has(projectId) === visible) return;
      if (visible) openProjectTerminals.add(projectId);
      else openProjectTerminals.delete(projectId);
      for (const listener of listeners) listener();
    },
    [projectId],
  );
  return [open, setOpen] as const;
}
