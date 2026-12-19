import { useState } from 'react';
import { Button, FormDialog } from '../toolPageHost.js';
import { useOfficialWorkbench } from '../../features/git/officialWorkbench.js';

export function OfficialGitPlugin({ zh, market = false }: { zh: boolean; market?: boolean }) {
  const state = useOfficialWorkbench();
  const [release, setRelease] = useState<{ version?: string; bytes?: number; sequence?: number }>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  if (!window.officialWorkbench || (!market && !state.version && !state.broken)) return null;
  async function run(action: 'discover' | 'install' | 'disable' | 'enable' | 'remove') {
    setBusy(true);
    setError('');
    try {
      const response = await window.officialWorkbench!.request(action, action === 'install' ? release?.sequence : undefined);
      if (action === 'discover') setRelease(response);
    } catch (reason) {
      setError((zh ? '操作失败，请重试。' : 'Operation failed. Try again. ') + String(reason).replace(/^Error: Error invoking remote method .*?: Error: /, ''));
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  return (
    <article className="extension-marketplace-source">
      <header>
        <span>
          <strong>{market ? (zh ? '官方工作台 · 预览通道' : 'Official workbenches · Preview') : 'Astra Git · ' + (state.version ?? '—')}</strong>
          <small>{zh ? 'Astra Git · 所有项目 · 只读访问历史和差异' : 'Astra Git · All projects · Read history and diffs'}</small>
        </span>
        {market ? (
          <Button size="compact" variant="secondary" disabled={busy} onClick={() => run('discover')}>
            {release ? (zh ? '刷新预览' : 'Refresh preview') : zh ? '浏览预览插件' : 'Browse preview plugins'}
          </Button>
        ) : null}
      </header>
      {busy ? (
        <div role="status" className="extension-component-row">
          {zh ? '正在处理…' : 'Working…'}
        </div>
      ) : null}
      {error ? (
        <p className="skills-inline-error" role="alert">
          {error}
        </p>
      ) : null}
      {state.broken ? <p role="alert">{zh ? '安装包校验失败，请卸载后重新安装。' : 'Verification failed. Remove and reinstall.'}</p> : null}
      {market && release ? (
        <div className="extension-component-row">
          <span>
            <strong>Astra Git · {release.version}</strong>
            <small>
              {Math.ceil((release.bytes ?? 0) / 1024)} KiB · git.read · {zh ? '支持 Astra 0.1.108 至 0.1.x，安装后从项目 Git 打开' : 'Astra 0.1.108–0.1.x · Open from project Git'}
            </small>
          </span>
          <Button size="compact" variant="primary" disabled={busy || state.version === release.version || state.broken} onClick={() => run('install')}>
            {state.version === release.version ? (zh ? '已安装' : 'Installed') : state.version ? (zh ? '更新 Astra Git' : 'Update Astra Git') : zh ? '安装 Astra Git' : 'Install Astra Git'}
          </Button>
        </div>
      ) : null}
      {!market ? (
        <div className="extension-component-row">
          <span>
            <strong>{state.entry ? (zh ? '已启用 · 项目 Git' : 'Enabled · Project Git') : zh ? '已停用' : 'Disabled'}</strong>
            <small>git.read · {zh ? '官方预览' : 'Official preview'}</small>
          </span>
          {state.version ? (
            <Button size="compact" variant="secondary" disabled={busy} onClick={() => run(state.entry ? 'disable' : 'enable')}>
              {state.entry ? (zh ? '停用' : 'Disable') : zh ? '启用' : 'Enable'}
            </Button>
          ) : null}
          <Button size="compact" variant="secondary" disabled={busy} onClick={() => setConfirm(true)}>
            {zh ? '卸载' : 'Uninstall'}
          </Button>
        </div>
      ) : null}
      {confirm ? (
        <FormDialog
          title={zh ? '卸载 Astra Git？' : 'Uninstall Astra Git?'}
          description={zh ? '将移除工作台及其本地安装包，项目文件不受影响。' : 'Remove the workbench and package. Project files are unchanged.'}
          zh={zh}
          busy={busy}
          danger
          submitLabel={zh ? '卸载' : 'Uninstall'}
          onClose={() => setConfirm(false)}
          onSubmit={(e) => {
            e.preventDefault();
            return run('remove');
          }}
        />
      ) : null}
    </article>
  );
}
