import { useEffect, useMemo, useState } from 'react';
import type { GitRebasePlanEntry, ProjectGitHistoryAction, ProjectGitLogInfo } from '@astra/git-core';
import type { ProjectGitRepositoryWorkbenchItem } from '../apiClient.js';
import { FilePreview } from '../code/FilePreview.js';
import { Button } from '../ui/Button.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { GitLogPathTree, readGitLogInfo } from './GitLogControls.js';

/** Dialog 保存操作打开时的仓库快照，执行器会重新确认当前 HEAD。 */
export interface GitHistoryDialogTarget {
  kind: 'reset' | 'interactive' | 'revision';
  repository: ProjectGitRepositoryWorkbenchItem;
  revision: string;
}

/** 历史动作共用工作台确认和 Git 实际选项。 */
export function GitHistoryDialog(props: { zh: boolean; target: GitHistoryDialogTarget; projectId: string; onClose: () => void; onExecute: (action: ProjectGitHistoryAction, title: string) => Promise<boolean> }) {
  const { kind, repository, revision } = props.target;
  const label = (cn: string, en: string) => (props.zh ? cn : en);
  const [mode, setMode] = useState<NonNullable<ProjectGitHistoryAction['mode']>>('mixed');
  const [plan, setPlan] = useState<GitRebasePlanEntry[]>([]);
  const [data, setData] = useState<ProjectGitLogInfo>();
  const [file, setFile] = useState('');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (kind === 'reset') return;
    let active = true;
    void readGitLogInfo(props.projectId, repository.id, { kind: kind === 'revision' ? 'tree' : 'rebase', ref: revision })
      .then((result) => {
        if (!active) return;
        setData(result);
        setPlan((result.commits ?? []).map((commit) => ({ revision: commit.hash, action: 'pick' })));
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
    };
  }, [kind, props.projectId, repository.id, revision]);
  const title = {
    reset: label('将当前分支重置到此处', 'Reset Current Branch to Here'),
    interactive: label('从这里开始交互式变基', 'Interactively Rebase from Here'),
    revision: label('指定版本的仓库', 'Repository at Revision'),
  }[kind];
  /** 计划可覆盖长历史，标题通过 ID 直接定位。 */
  const summaries = useMemo(() => new Map(data?.commits?.map((commit) => [commit.hash, commit.subject])), [data]);
  const incomplete = plan.some((entry) => entry.action === 'reword' && !entry.message?.trim());
  /** 只在选择 Reword 时读取该提交的完整说明。 */
  function chooseAction(revision: string, action: GitRebasePlanEntry['action']): void {
    setPlan((current) => current.map((entry) => (entry.revision === revision ? { ...entry, action } : entry)));
    if (action !== 'reword' || plan.find((entry) => entry.revision === revision)?.message !== undefined) return;
    void readGitLogInfo(props.projectId, repository.id, { kind: 'message', ref: revision })
      .then((result) => {
        setPlan((current) => current.map((entry) => (entry.revision === revision && entry.message === undefined ? { ...entry, message: result.content ?? '' } : entry)));
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }
  /** 只移动已加载计划中的行，Git 仍会验证操作顺序和权限。 */
  function move(index: number, offset: number): void {
    setPlan((previous) => {
      const next = [...previous];
      const moved = next[index]!;
      next[index] = next[index + offset]!;
      next[index + offset] = moved;
      return next;
    });
  }
  /** 在用户确认后提交已选模式或计划。 */
  async function execute(): Promise<void> {
    if (kind === 'revision' || busy) return;
    setBusy(true);
    try {
      const completed = await props.onExecute({ type: 'history_edit', operation: kind, revision, expectedBranch: repository.snapshot.branch, expectedHeadSha: repository.snapshot.headSha, mode, plan }, title);
      if (completed) props.onClose();
      else setError(label('请到 Git 工作台查看操作结果。', 'See the Git workbench for the operation result.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalPortal rootClassName="project-git-modal-root" backdropClassName="project-git-modal-backdrop" onDismiss={props.onClose} dismissDisabled={busy} role="dialog" aria-label={title}>
      <section className={'project-git-reference-dialog git-history-action-dialog' + (kind === 'revision' ? ' is-revision' : '')} data-modal-surface="dialog">
        <header>
          <strong>{title}</strong>
          <small>
            {repository.name} · {revision.slice(0, 12)}
          </small>
        </header>
        <main>
          {kind === 'reset' ? (
            <>
              <label>
                {label('重置类型', 'Reset Type')}
                <select value={mode} onChange={(event) => setMode(event.currentTarget.value as typeof mode)}>
                  <option value="soft">{label('软重置', 'Soft')}</option>
                  <option value="mixed">{label('混合重置', 'Mixed')}</option>
                  <option value="hard">{label('硬重置', 'Hard')}</option>
                  <option value="keep">{label('保留', 'Keep')}</option>
                </select>
              </label>
              <p>
                {
                  {
                    soft: label('移动 HEAD，保留暂存区和工作区。', 'Move HEAD and preserve the index and working tree.'),
                    mixed: label('移动 HEAD 并重置暂存区，保留工作区改动。', 'Move HEAD and reset the index. Keep working tree changes.'),
                    hard: label('移动 HEAD，覆盖暂存区和工作区中已跟踪的改动。', 'Move HEAD and overwrite tracked changes in the index and working tree.'),
                    keep: label('移动 HEAD，在 Git 允许时保留本地改动。', 'Move HEAD and keep local changes when Git can do so.'),
                  }[mode]
                }
              </p>
            </>
          ) : null}
          {kind === 'interactive' && data ? (
            <>
              {data.rebaseMerges ? (
                <p className="git-rebase-merge-notice" role="status">
                  {label('Git 将逐个重放提交，并移除', 'Git will replay the individual commits and remove')} {data.rebaseMerges} {data.rebaseMerges === 1 ? label('个合并提交', 'merge commit') : label('个合并提交', 'merge commits')}.
                </p>
              ) : null}
              <div className="git-rebase-plan">
                {plan.map((entry, index) => (
                  <div key={entry.revision}>
                    <select
                      aria-label={label('操作：', 'Action for ') + entry.revision.slice(0, 8)}
                      value={entry.action}
                      disabled={busy}
                      onChange={(event) => {
                        const action = event.currentTarget.value as GitRebasePlanEntry['action'];
                        chooseAction(entry.revision, action);
                      }}
                    >
                      {(['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'] as const).map((action) => (
                        <option key={action} value={action}>
                          {action[0]!.toUpperCase() + action.slice(1)}
                        </option>
                      ))}
                    </select>
                    <code>{entry.revision.slice(0, 8)}</code>
                    <span data-icon-tooltip={summaries.get(entry.revision)}>{summaries.get(entry.revision)}</span>
                    <Button unstyled type="button" aria-label={label('上移提交', 'Move commit up')} disabled={busy || index === 0} onClick={() => move(index, -1)}>
                      ↑
                    </Button>
                    <Button unstyled type="button" aria-label={label('下移提交', 'Move commit down')} disabled={busy || index === plan.length - 1} onClick={() => move(index, 1)}>
                      ↓
                    </Button>
                    {entry.action === 'reword' ? (
                      <textarea
                        aria-label={label('提交说明：', 'Commit message for ') + entry.revision.slice(0, 8)}
                        value={entry.message ?? ''}
                        rows={3}
                        maxLength={4096}
                        disabled={busy}
                        onChange={(event) => {
                          const message = event.currentTarget.value;
                          setPlan((current) => current.map((item) => (item.revision === entry.revision ? { ...item, message } : item)));
                        }}
                      />
                    ) : null}
                  </div>
                ))}
                {!plan.length ? <p role="status">{label('所选版本之后没有提交', 'No commits after the selected revision')}</p> : null}
              </div>
            </>
          ) : null}
          {kind === 'revision' && data ? (
            <div className="git-revision-browser">
              <aside>
                <input autoFocus type="search" placeholder={label('搜索路径', 'Search paths')} aria-label={label('搜索路径', 'Search paths')} value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
                <GitLogPathTree paths={data.paths ?? []} search={search.trim().toLocaleLowerCase()} selected={file ? [file] : []} onChange={() => {}} onOpen={setFile} />
              </aside>
              <div aria-label={label('指定版本的文件', 'File at revision')}>
                {file && data.revision ? (
                  <FilePreview zh={props.zh} request={{ kind: 'project-git', projectId: props.projectId, repositoryId: repository.id, path: file, snapshotRef: data.revision }} />
                ) : (
                  <p>{label('选择文件', 'Select a file')}</p>
                )}
              </div>
            </div>
          ) : null}
          {kind !== 'reset' && !data && !error ? <span role="status">{label('加载中…', 'Loading...')}</span> : null}
          {error ? <p role="alert">{error}</p> : null}
        </main>
        <footer>
          {kind === 'interactive' && data ? (
            <Button variant="secondary" disabled={busy} onClick={() => setPlan((data.commits ?? []).map((commit) => ({ revision: commit.hash, action: 'pick' })))}>
              {label('重置', 'Reset')}
            </Button>
          ) : null}
          <Button variant="secondary" disabled={busy} onClick={props.onClose}>
            {kind === 'revision' ? label('关闭', 'Close') : label('取消', 'Cancel')}
          </Button>
          {kind !== 'revision' ? (
            <Button variant={kind === 'reset' && mode === 'hard' ? 'danger' : 'primary'} busy={busy} disabled={busy || (kind === 'interactive' && (!plan.length || incomplete))} onClick={execute}>
              {kind === 'reset' ? label('重置', 'Reset') : label('开始变基', 'Start Rebase')}
            </Button>
          ) : null}
        </footer>
      </section>
    </ModalPortal>
  );
}
