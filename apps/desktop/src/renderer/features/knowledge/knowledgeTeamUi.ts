import { useRef, useState } from 'react';

export function useTeamAction(zh: boolean) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : zh ? '团队操作失败。' : 'Team operation failed.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

export function teamRoleLabel(role: string, zh: boolean) {
  if (!zh) return role === 'admin' ? 'Admin' : role === 'editor' ? 'Editor' : 'Viewer';
  return role === 'admin' ? '管理员' : role === 'editor' ? '可编辑' : '只读';
}
