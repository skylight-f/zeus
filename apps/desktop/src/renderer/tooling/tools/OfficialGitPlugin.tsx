import { useState } from 'react';
import { Button, FormDialog } from '../toolPageHost.js';
import { officialWorkbench, useOfficialWorkbench } from '../toolPageHost.js';

export function OfficialGitPlugin({ zh, market = false }: { zh: boolean; market?: boolean }) {
  const state = useOfficialWorkbench();
  const autoFetchKey = 'astra.git.auto-fetch';
  const [autoFetch, setAutoFetch] = useState(() => localStorage.getItem(autoFetchKey) !== 'false');
  const [release, setRelease] = useState<{ version?: string; bytes?: number; sequence?: number }>();
  const [busy, setBusy] = useState(false);
  const [authorization, authorize] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  if (!officialWorkbench || (!market && !state.version && !state.broken)) return null;
  async function run(action: 'discover' | 'install' | 'disable' | 'enable' | 'remove') {
    setBusy(true);
    setError('');
    try {
      const response = await officialWorkbench!.request(action, action === 'install' ? release?.sequence : undefined);
      if (action === 'discover') setRelease(response);
    } catch (reason) {
      setError((zh ? '操作失败，请重试。' : 'Operation failed. Try again. ') + String(reason).replace(/^Error: Error invoking remote method .*?: Error: /, ''));
    } finally {
      setBusy(false);
      setConfirm(false);
      authorize(false);
    }
  }
  return (
    <article className="extension-marketplace-source">
      <header>
        <span>
          <strong>{market ? (zh ? '官方工作台 · 预览通道' : 'Official workbenches · Preview') : 'Astra Git · ' + (state.version ?? '—')}</strong>
          <small>{zh ? 'Astra Git · 使用当前项目的仓库' : 'Astra Git · Current project repositories'}</small>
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
              {Math.ceil((release.bytes ?? 0) / 1024)} KiB · {zh ? '分支、提交、暂存、贮藏、冲突处理和代码评审' : 'Branches, commits, staging, stash, conflicts and review'}
            </small>
          </span>
          <Button size="compact" variant="primary" disabled={busy || state.version === release.version || state.broken} onClick={() => authorize(true)}>
            {state.version === release.version ? (zh ? '已安装' : 'Installed') : state.version ? (zh ? '更新 Astra Git' : 'Update Astra Git') : zh ? '安装 Astra Git' : 'Install Astra Git'}
          </Button>
        </div>
      ) : null}
      {!market ? (
        <div className="extension-component-row">
          <span>
            <strong>{state.entry ? (zh ? '已启用 · 项目 Git' : 'Enabled · Project Git') : zh ? '已停用' : 'Disabled'}</strong>
            <small>
              {state.apiVersion === 2 ? (zh ? '读写与远端操作' : 'Read, write and remotes') : 'git.read'} · {zh ? '官方预览' : 'Official preview'}
            </small>
          </span>
          {state.navigation?.length ? (
            <label>
              <input
                type="checkbox"
                checked={autoFetch}
                onChange={(event) => {
                  setAutoFetch(event.currentTarget.checked);
                  localStorage.setItem(autoFetchKey, String(event.currentTarget.checked));
                }}
              />{' '}
              {zh ? '自动抓取远程更新（下次打开生效）' : 'Auto-fetch on next open'}
            </label>
          ) : null}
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
      {authorization ? (
        <FormDialog
          title={zh ? '允许 Astra Git 访问项目仓库？' : 'Allow Astra Git to access project repositories?'}
          description={
            zh
              ? '此版本可读取和修改文件、暂存、提交、切换分支、操作远端、调用 Git 工具和打开文件。使用 AI 生成提交说明或评审时，会将选定内容发送给配置的模型。权限适用于启用插件的所有项目。'
              : 'Read and change files, stage, commit, switch branches, access remotes, invoke Git tools and open files. AI messages and reviews send selected content to your configured model. Applies across projects.'
          }
          zh={zh}
          busy={busy}
          submitLabel={zh ? '允许并安装' : 'Allow and install'}
          onClose={() => authorize(false)}
          onSubmit={(e) => {
            e.preventDefault();
            return run('install');
          }}
        />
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
