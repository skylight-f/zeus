import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { WarningIcon } from '@phosphor-icons/react/dist/csr/Warning';
import { isManagedWorkspaceId, type ProjectLocationCheck } from '@astra/shared';
import type { ProjectRecord } from '../../apiClient.js';
import type { ProjectApiClient } from '../projects/projectApiClient.js';
import { AstraSelect } from '../../AstraSelect.js';
import './projectLocation.css';

export const ProjectLocationContext = createContext<{ projectId: string; notice: ReactNode } | null>(null);

export function ComposerLocationNotice({ projectId }: { projectId?: string | null }) {
  const location = useContext(ProjectLocationContext);
  return location && location.projectId === projectId ? location.notice : null;
}

type Check = ProjectApiClient['checkProjectLocation'];

export function useProjectLocation(project: ProjectRecord | undefined, check?: Check) {
  const [issues, setIssues] = useState<Record<string, ProjectLocationCheck>>({});
  const [ignored, setIgnored] = useState<string[]>([]);
  const id = project?.id;
  const path = project?.localPath;
  const key = JSON.stringify([id, path]);
  useEffect(() => {
    if (!id || !check || isManagedWorkspaceId(id)) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void check(id)
        .then((result) => {
          if (current !== revision) return;
          setIssues((previous) => ({ ...previous, [key]: result }));
          if (!result.reason) setIgnored((previous) => (previous.includes(key) ? previous.filter((item) => item !== key) : previous));
        })
        .catch(() => {
          /* 查询失败不等于目录丢失，窗口重新聚焦时再检查。 */
        });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      revision++;
      window.removeEventListener('focus', refresh);
    };
  }, [check, id, key]);
  return {
    issue: ignored.includes(key) ? undefined : issues[key],
    ignore: () => setIgnored((previous) => [...previous, key]),
    hasIssue: (item: ProjectRecord) => Boolean(issues[JSON.stringify([item.id, item.localPath])]?.reason),
    reveal: () => setIgnored((previous) => previous.filter((item) => item !== key)),
  };
}

type Preview = NonNullable<ProjectLocationCheck['preview']>;

export function ProjectLocationNotice({
  project,
  projects,
  issue,
  check,
  choose,
  ignore,
  confirm,
  zh,
}: {
  project: ProjectRecord;
  projects: ProjectRecord[];
  issue: ProjectLocationCheck;
  check: Check;
  choose?: () => Promise<string | undefined | null>;
  ignore: () => void;
  confirm: (preview: Preview, name: string) => Promise<void>;
  zh: boolean;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const owner = preview?.owner;
  const paths = issue.candidates;
  const registered = projects.filter((item) => item.id !== project.id && !isManagedWorkspaceId(item.id) && !paths.includes(item.localPath));
  const options = [
    ...(paths.length > 1 ? paths.map((path) => ({ value: path, label: path.split(/[\\/]/).pop() || path, searchText: path, group: zh ? '附近的仓库' : 'Nearby repositories' })) : []),
    ...registered.map((item) => ({ value: item.localPath, label: item.name, searchText: item.localPath, description: item.localPath, group: zh ? '已添加的项目' : 'Existing projects' })),
  ];
  const oldName = project.localPath.split(/[\\/]/).pop();
  const newName = (project.name === oldName && preview?.path.split(/[\\/]/).pop()) || project.name;
  const reasons = {
    missing: zh ? '找不到项目目录，可能已移动或重命名' : 'Project folder missing. It may have moved or been renamed.',
    inaccessible: zh ? '无法访问项目目录，请检查权限或磁盘连接' : 'Check folder permissions or the drive connection.',
    repository: zh ? '原目录中找不到 Git 仓库，项目可能已移动或重命名' : 'Git repository missing. The project may have moved or been renamed.',
  };
  const blocks = {
    busy: zh ? '请等两个项目的会话和终端结束后重新预览。' : 'Wait for sessions and terminals to finish, then preview again.',
    archived: zh ? '请先恢复已归档的目标项目。' : 'Restore the archived project first.',
    dependencies: zh ? '目标项目有关联工作区、集成或授权，无法安全合并。请选择其他目录。' : 'Linked workspaces, integrations or permissions prevent merging. Choose another folder.',
    taskConflict: zh ? '两个项目的任务编号重复，无法安全合并。请选择其他目录。' : 'Task codes overlap. Choose a different folder.',
  };
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (reason) {
      setPreview(undefined);
      setError(reason instanceof Error ? reason.message : zh ? '操作失败，请重试。' : 'Operation failed. Try again.');
    } finally {
      setBusy(false);
    }
  }
  function inspect(candidate?: string) {
    void run(async () => {
      const destination = candidate ?? (await choose?.());
      if (!destination) return;
      const result = await check(project.id, destination);
      if (!result.preview) throw new Error(zh ? '目录暂不可用。' : 'Folder unavailable.');
      setPreview(result.preview);
    });
  }
  if (!issue.reason) return null;
  return (
    <aside className="project-location-notice" aria-live="polite" aria-busy={busy}>
      <strong>
        <WarningIcon size={16} aria-hidden />
        {preview ? (owner ? (zh ? '合并项目预览' : 'Review merge') : zh ? '确认重新关联' : 'Review relink') : reasons[issue.reason]}
      </strong>
      <div dir="auto">
        {project.localPath}
        {preview ? ' → ' + preview.path : ''}
      </div>
      {preview ? (
        <>
          {owner && (
            <div>
              {zh
                ? `将「${owner.name}」的 ${owner.conversations} 个会话、${owner.tasks} 个任务并入「${project.name}」，并移除「${owner.name}」的独立入口。目标项目的设置和授权不会合并。`
                : `Move ${owner.conversations} conversations and ${owner.tasks} tasks from ${owner.name} into ${project.name}. Remove the separate entry without importing its settings or permissions.`}
            </div>
          )}
          <div>{zh ? `保留原项目的历史和配置，显示为「${newName}」。请确认这是同一项目。不会移动磁盘文件。` : `Keep original history and settings as “${newName}”. Verify this is the same project. No files will move.`}</div>
          {preview.blocked && <div role="alert">{blocks[preview.blocked]}</div>}
        </>
      ) : paths.length === 1 ? (
        <div>
          {zh ? '可能的新位置 ' : 'Possible location '}
          {paths[0]}
        </div>
      ) : null}
      {error && <div role="alert">{error}</div>}
      <div className="project-location-actions">
        {preview ? (
          <>
            {!preview.blocked && (
              <button type="button" disabled={busy} onClick={() => void run(() => confirm(preview, newName))}>
                {owner ? (zh ? '确认合并并关联' : 'Merge and relink') : zh ? '确认关联' : 'Relink'}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => setPreview(undefined)}>
              {zh ? '返回' : 'Back'}
            </button>
          </>
        ) : (
          <>
            {paths.length === 1 && (
              <button type="button" disabled={busy} onClick={() => inspect(paths[0])}>
                {zh ? '重新关联' : 'Relink'}
              </button>
            )}
            {options.length > 0 && (
              <AstraSelect
                ariaLabel={zh ? '候选目录' : 'Possible folders'}
                triggerLabel={paths.length > 1 ? (zh ? '选择新位置' : 'Choose location') : zh ? '选择已有项目' : 'Choose existing project'}
                disabled={busy}
                value=""
                options={options}
                onChange={inspect}
                searchable
                searchPlaceholder={zh ? '搜索目录' : 'Search folders'}
                popoverMinWidth={260}
                size="compact"
              />
            )}
            {choose && (
              <button type="button" disabled={busy} onClick={() => inspect()}>
                {zh ? '手动选择目录' : 'Choose folder'}
              </button>
            )}
            <button type="button" disabled={busy} onClick={ignore}>
              {zh ? '忽略' : 'Dismiss'}
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
